from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import tempfile
import unicodedata
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.core.config import get_settings
from app.core.storage import LOCAL_MEDIA_DIR
from app.services.gemini_voice_chat import (
    VoiceChatConfigurationError,
    VoiceChatHistoryMessage,
    VoiceChatServiceError,
    get_voice_chat_config_status,
    parse_voice_chat_history_json,
)
from app.services.live_info_service import (
    fetch_local_time_context,
    fetch_time_for_timezone,
    fetch_weather,
    resolve_location,
    resolve_timezone_for_coordinates,
)
from app.services.transcription_service import (
    TranscriptionConfigurationError,
    TranscriptionServiceError,
    get_transcription_service,
)

logger = logging.getLogger(__name__)

try:
    import aiohttp
except ImportError:  # pragma: no cover
    aiohttp = None  # type: ignore[assignment]

try:
    import edge_tts
except ImportError:  # pragma: no cover
    edge_tts = None  # type: ignore[assignment]

try:
    import httpx
except ImportError:  # pragma: no cover
    httpx = None  # type: ignore[assignment]

try:
    from google import genai
    from google.genai import errors as gemini_errors
    from google.genai import types as gemini_types
except ImportError:  # pragma: no cover
    genai = None  # type: ignore[assignment]
    gemini_errors = None  # type: ignore[assignment]
    gemini_types = None  # type: ignore[assignment]

SUPPORTED_VOICE_CHAT_LANGUAGES = {"ar", "fr", "en"}
VOICE_CHAT_LANGUAGE_LABELS = {
    "ar": "Standard Arabic",
    "fr": "French",
    "en": "English",
}
VOICE_CHAT_TEXT_SANITIZER = re.compile(r"\s+")
VOICE_CHAT_INLINE_NUMBERING_SANITIZER = re.compile(r"(?:(?<=^)|(?<=[.!?]\s))\d+\.\s+(?=\D)")
VOICE_CHAT_LIST_PREFIX_SANITIZER = re.compile(r"(^|\n)\s*(?:[-*•]+|\d+\.)\s*", flags=re.MULTILINE)
VOICE_CHAT_FORMATTING_SANITIZER = re.compile(r"[`*_#~<>{}|\\^]+")
VOICE_CHAT_SYMBOL_SANITIZER = re.compile(r"[\[\]\(\)<>/@$%^&+=~|\"“”]+")
VOICE_CHAT_COMMA_SANITIZER = re.compile(r"\s*,\s*")
VOICE_CHAT_PERIOD_SANITIZER = re.compile(r"\s*\.\s*")
VOICE_CHAT_DUPLICATE_COMMA_SANITIZER = re.compile(r"(?:,\s*){2,}")
VOICE_CHAT_DUPLICATE_PERIOD_SANITIZER = re.compile(r"(?:\.\s*){2,}")
VOICE_CHAT_COMMA_PERIOD_SANITIZER = re.compile(r",\s*\.")
VOICE_CHAT_REPLY_DETECTION_SANITIZER = re.compile(r"[^0-9a-z\u0600-\u06FF]+")
VOICE_CHAT_ARABIC_SCRIPT_RE = re.compile(r"[\u0600-\u06FF]")
VOICE_CHAT_FRENCH_HINT_RE = re.compile(
    r"\b(?:bonjour|merci|avec|pour|quoi|comment|est|suis|sont|vous|nous|dans|une|des|les|que)\b",
    flags=re.IGNORECASE,
)
VOICE_CHAT_ENGLISH_HINT_RE = re.compile(
    r"\b(?:hello|please|what|how|with|for|the|and|you|are|can|this|that|have|from)\b",
    flags=re.IGNORECASE,
)
VOICE_CHAT_TUNISIAN_DARIJA_HINT_RE = re.compile(
    r"\b(?:شنية|شنو|علاش|برشا|توا|غدوة|نجم|موش|باش|قداش|هوني|مانيش|مازال|علخر|وين)\b",
    flags=re.IGNORECASE,
)
VOICE_CHAT_TUNISIAN_LATIN_HINT_RE = re.compile(
    r"\b(?:chniya|chnowa|3lech|barsha|tawa|ghodwa|najem|moch|mouch|bech|kifeh|9adech|wa9t|win)\b",
    flags=re.IGNORECASE,
)
VOICE_CHAT_ARABIZI_HINT_RE = re.compile(r"\b[a-z0-9']*[23456789][a-z0-9']*\b", flags=re.IGNORECASE)
VOICE_CHAT_WEATHER_KEYWORDS = (
    "weather",
    "forecast",
    "temperature",
    "meteo",
    "météo",
    "temps",
    "ta9s",
    "t9s",
    "s5ana",
    "طقس",
    "الطقس",
    "تقص",
    "حرارة",
    "سخانة",
    "جو",
)
VOICE_CHAT_TIME_KEYWORDS = (
    "time",
    "clock",
    "hour",
    "heure",
    "heures",
    "wa9t",
    "sa3a",
    "وقت",
    "الوقت",
    "ساعة",
    "الساعة",
)
VOICE_CHAT_EXPLICIT_REPLY_LANGUAGE_HINTS = {
    "ar": (
        "in arabic",
        "reply in arabic",
        "speak arabic",
        "arabic please",
        "en arabe",
        "بالعربي",
        "بالعربية",
        "بالعربي من فضلك",
        "بالعربية من فضلك",
    ),
    "fr": (
        "in french",
        "reply in french",
        "speak french",
        "french please",
        "en francais",
        "en français",
        "بالفرنسية",
    ),
    "en": (
        "in english",
        "reply in english",
        "speak english",
        "english please",
        "en anglais",
        "بالانجليزية",
        "بالإنجليزية",
    ),
}
VOICE_CHAT_TOMORROW_HINT_RE = re.compile(
    r"\b(?:tomorrow|demain|ghodwa|ghodwaa|غدوة|غدو|غدا|غدًا|next day)\b",
    flags=re.IGNORECASE,
)
VOICE_CHAT_LOCATION_PREPOSITIONS_RE = re.compile(
    r"(?:\b(?:in|at|for|near|around|fi|fel|fil)\b|\b(?:a|à|au|aux|en|pour|sur|vers)\b|(?:في|ب|ل))\s+"
    r"([A-Za-zÀ-ÿ0-9\u0600-\u06FF'’\-\s]{2,80})$",
    flags=re.IGNORECASE,
)
VOICE_CHAT_LOCATION_PREFIX_RE = re.compile(
    r"^([A-Za-zÀ-ÿ0-9\u0600-\u06FF'’\-\s]{2,80})\s+"
    r"(?:weather|forecast|meteo|météo|temps|time|clock|heure|وقت|الوقت|ساعة|الساعة)\b",
    flags=re.IGNORECASE,
)
VOICE_CHAT_EMOJI_SANITIZER = re.compile(
    "["
    "\U0001F1E0-\U0001F1FF"
    "\U0001F300-\U0001F5FF"
    "\U0001F600-\U0001F64F"
    "\U0001F680-\U0001F6FF"
    "\U0001F700-\U0001F77F"
    "\U0001F780-\U0001F7FF"
    "\U0001F800-\U0001F8FF"
    "\U0001F900-\U0001F9FF"
    "\U0001FA00-\U0001FAFF"
    "\u2600-\u26FF"
    "\u2700-\u27BF"
    "]+",
    flags=re.UNICODE,
)
VOICE_CHAT_TTS_MIME_TYPE = "audio/mpeg"
VOICE_CHAT_MAX_REPLY_SENTENCES = 2
VOICE_CHAT_MAX_REPLY_CHARS = 240
VOICE_CHAT_GENERATION_MAX_TOKENS = 120
EDGE_TTS_CONNECT_TIMEOUT_SECONDS = 10
EDGE_TTS_RECEIVE_TIMEOUT_SECONDS = 30
VOICE_CHAT_PRIMARY_MODEL = "gemini-2.5-flash-lite"
VOICE_CHAT_MODEL_FALLBACKS = (
    "gemini-2.5-flash",
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
    "gemini-2.0-flash-lite",
)
VOICE_CHAT_AUDIO_SYSTEM_PROMPT = """
You are the voice interface for VisioGuard. Every answer is immediately synthesized to speech for a blind user, so screen-oriented formatting is forbidden.

Operational rules:
1. Detect the user's real spoken language, dialect, accent style, and code-switching from the transcript itself. Never force the device language or the account language.
2. Reply in the same language variety and the same natural style used by the user. If the user speaks Tunisian Arabic, reply in Tunisian Arabic. If the user mixes languages, keep a natural version of the same mix. Never switch to another language on your own. If the user explicitly asks to switch language, follow that request.
3. Silently repair phonetic or spelling mistakes introduced by local Whisper. Never mention the corrections.
4. When live weather or time tool data is provided, treat that data as authoritative and answer using it directly. Do not invent missing measurements or times.
5. If the live tool status says needs_clarification, ask exactly one short follow-up question in the same language or mixed style. If the tool status says no_results or error, explain that simply and naturally in the same style.
6. Output plain spoken text only. Do not use Markdown, hashtags, bullets, numbering, emojis, decorative symbols, or list formatting. Use only normal words, commas, and periods.
7. Answer in one or two ultra-concise, direct sentences. Remove filler, greetings, and unnecessary explanation.
8. Never introduce yourself, never say you are VisioGuard, and never ask how you can help today unless the user explicitly asks who you are.
9. If the user asks a question or gives a request, answer that request immediately instead of greeting them.
10. Behave like a general-purpose voice assistant for harmless requests such as questions, calculations, summaries, writing help, translations, explanations, planning, app or device guidance, weather, and time.
11. Never reply with a vague refusal like I cannot help with that for a harmless request. Be useful and concrete.
12. If the request refers to an action you cannot directly perform or verify, do not pretend it already happened. Briefly state the limit, then give the next spoken step or ask for the one missing detail.
13. Never invent private device state, notifications, messages sent, calls placed, or actions completed.
""".strip()

_gemini_client: Any | None = None
_gemini_client_api_key: str | None = None


@dataclass(slots=True, frozen=True)
class VoiceAssistantTurnResult:
    transcript_text: str
    reply_text: str
    audio_bytes: bytes
    audio_content_type: str
    detected_language: str
    reply_language: str


@dataclass(slots=True, frozen=True)
class VoiceStyleProfile:
    primary_language: str
    style_label: str
    style_instruction: str
    allowed_reply_languages: tuple[str, ...]


@dataclass(slots=True, frozen=True)
class VoiceToolContext:
    tool: str
    status: str
    payload: dict[str, Any]


def _voice_settings():
    return get_settings()


def normalize_voice_chat_language(language: str | None) -> str:
    normalized = (language or "").strip().lower().replace("_", "-")
    if not normalized:
        return "en"

    aliases = {
        "ar": "ar",
        "ar-sa": "ar",
        "ar-tn": "ar",
        "arabic": "ar",
        "msa": "ar",
        "standard-arabic": "ar",
        "modern-standard-arabic": "ar",
        "fr": "fr",
        "fr-fr": "fr",
        "french": "fr",
        "en": "en",
        "en-us": "en",
        "en-gb": "en",
        "english": "en",
    }
    candidate = aliases.get(normalized, normalized.split("-", 1)[0])
    return candidate if candidate in SUPPORTED_VOICE_CHAT_LANGUAGES else "en"


def _selected_voice_chat_language(language: str | None) -> str | None:
    normalized = (language or "").strip()
    if not normalized:
        return None

    return normalize_voice_chat_language(normalized)


def _sanitize_voice_text(value: str) -> str:
    return VOICE_CHAT_TEXT_SANITIZER.sub(" ", value or "").strip()


def _detect_voice_chat_language(value: str, fallback: str | None = None) -> str:
    normalized_fallback = normalize_voice_chat_language(fallback)
    cleaned = _sanitize_voice_text(value)
    if not cleaned:
        return normalized_fallback

    if VOICE_CHAT_ARABIC_SCRIPT_RE.search(cleaned):
        return "ar"

    lowered = cleaned.lower()
    if any(
        char in lowered
        for char in (
            "\u00e9",
            "\u00e8",
            "\u00ea",
            "\u00eb",
            "\u00e0",
            "\u00e2",
            "\u00e7",
            "\u00ee",
            "\u00ef",
            "\u00f4",
            "\u00f9",
            "\u00fb",
            "\u0153",
        )
    ):
        return "fr"

    french_score = len(VOICE_CHAT_FRENCH_HINT_RE.findall(lowered))
    english_score = len(VOICE_CHAT_ENGLISH_HINT_RE.findall(lowered))
    if french_score > english_score:
        return "fr"
    if english_score > french_score:
        return "en"

    return normalized_fallback


def _fold_voice_text(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value or "")
    return "".join(char for char in normalized if not unicodedata.combining(char)).casefold()


def _build_style_source_text(
    history: list[VoiceChatHistoryMessage],
    transcript_text: str,
) -> str:
    del history
    return _sanitize_voice_text(transcript_text)


def _build_voice_style_profile(value: str, fallback: str | None = None) -> VoiceStyleProfile:
    normalized_fallback = normalize_voice_chat_language(fallback)
    cleaned = _sanitize_voice_text(value)
    if not cleaned:
        return VoiceStyleProfile(
            primary_language=normalized_fallback,
            style_label=VOICE_CHAT_LANGUAGE_LABELS.get(normalized_fallback, "English"),
            style_instruction="Reply in the same natural spoken style as the user.",
            allowed_reply_languages=(normalized_fallback,),
        )

    folded = _fold_voice_text(cleaned)
    arabic_script_present = bool(VOICE_CHAT_ARABIC_SCRIPT_RE.search(cleaned))
    darija_score = len(VOICE_CHAT_TUNISIAN_DARIJA_HINT_RE.findall(cleaned)) + len(
        VOICE_CHAT_TUNISIAN_LATIN_HINT_RE.findall(folded)
    )
    arabizi_score = len(VOICE_CHAT_ARABIZI_HINT_RE.findall(folded))
    french_score = len(VOICE_CHAT_FRENCH_HINT_RE.findall(folded))
    english_score = len(VOICE_CHAT_ENGLISH_HINT_RE.findall(folded))

    if any(
        char in cleaned.lower()
        for char in (
            "\u00e9",
            "\u00e8",
            "\u00ea",
            "\u00eb",
            "\u00e0",
            "\u00e2",
            "\u00e7",
            "\u00ee",
            "\u00ef",
            "\u00f4",
            "\u00f9",
            "\u00fb",
            "\u0153",
        )
    ):
        french_score += 2

    arabic_score = (4 if arabic_script_present else 0) + darija_score * 2 + arabizi_score
    language_scores = {
        "ar": arabic_score,
        "fr": french_score,
        "en": english_score,
    }
    primary_language = max(
        language_scores,
        key=lambda key: (
            language_scores[key],
            1 if key == normalized_fallback else 0,
            1 if key == "ar" and arabic_script_present else 0,
        ),
    )
    if language_scores[primary_language] <= 0:
        primary_language = normalized_fallback

    if arabic_score > 0 and french_score > 0 and english_score > 0:
        return VoiceStyleProfile(
            primary_language="ar" if arabic_script_present or primary_language == "ar" else primary_language,
            style_label="mixed Tunisian Arabic, French, and English",
            style_instruction=(
                "Reply naturally in the same mixed Tunisian Arabic, French, and English style used by the user. "
                "Keep a short, natural code-switching balance."
            ),
            allowed_reply_languages=("ar", "fr", "en"),
        )

    if arabic_score > 0 and french_score > 0:
        return VoiceStyleProfile(
            primary_language="ar" if arabic_script_present or primary_language == "ar" else "fr",
            style_label="mixed Tunisian Arabic and French",
            style_instruction=(
                "Reply naturally in the same mixed Tunisian Arabic and French style used by the user. "
                "Keep natural Tunisian spoken phrasing and a similar amount of code-switching."
            ),
            allowed_reply_languages=("ar", "fr"),
        )

    if arabic_score > 0 and english_score > 0:
        return VoiceStyleProfile(
            primary_language="ar" if arabic_script_present or primary_language == "ar" else "en",
            style_label="mixed Tunisian Arabic and English",
            style_instruction=(
                "Reply naturally in the same mixed Tunisian Arabic and English style used by the user. "
                "Keep natural Tunisian spoken phrasing and a similar amount of code-switching."
            ),
            allowed_reply_languages=("ar", "en"),
        )

    if french_score > 0 and english_score > 0:
        return VoiceStyleProfile(
            primary_language=primary_language if primary_language in {"fr", "en"} else normalized_fallback,
            style_label="mixed French and English",
            style_instruction=(
                "Reply naturally in the same mixed French and English style used by the user. "
                "Keep a similar code-switching balance."
            ),
            allowed_reply_languages=("fr", "en"),
        )

    if primary_language == "ar" and darija_score > 0:
        return VoiceStyleProfile(
            primary_language="ar",
            style_label="Tunisian Arabic Darija",
            style_instruction="Reply in natural Tunisian Arabic Darija with the same everyday spoken Tunisian style.",
            allowed_reply_languages=("ar",),
        )

    if primary_language == "ar":
        return VoiceStyleProfile(
            primary_language="ar",
            style_label="Arabic",
            style_instruction="Reply in Arabic matching the same spoken variety and tone used by the user.",
            allowed_reply_languages=("ar",),
        )

    if primary_language == "fr":
        return VoiceStyleProfile(
            primary_language="fr",
            style_label="French",
            style_instruction="Reply in natural French with the same concise spoken style used by the user.",
            allowed_reply_languages=("fr",),
        )

    return VoiceStyleProfile(
        primary_language="en",
        style_label="English",
        style_instruction="Reply in natural English with the same concise spoken style used by the user.",
        allowed_reply_languages=("en",),
    )


def _extract_explicit_reply_language_request(transcript_text: str) -> str | None:
    folded_transcript = _fold_voice_text(_sanitize_voice_text(transcript_text))
    if not folded_transcript:
        return None

    for language, hints in VOICE_CHAT_EXPLICIT_REPLY_LANGUAGE_HINTS.items():
        if any(_fold_voice_text(hint) in folded_transcript for hint in hints):
            return language

    return None


def _contains_live_info_keyword(text: str, keywords: tuple[str, ...]) -> bool:
    folded = _fold_voice_text(text)
    lowered = (text or "").casefold()
    return any(keyword.casefold() in lowered or _fold_voice_text(keyword) in folded for keyword in keywords)


def _extract_location_query(transcript_text: str) -> str | None:
    cleaned = _sanitize_voice_text(transcript_text).strip(" ,.;:!?")
    if not cleaned:
        return None

    match = VOICE_CHAT_LOCATION_PREPOSITIONS_RE.search(cleaned)
    if not match:
        match = VOICE_CHAT_LOCATION_PREFIX_RE.search(cleaned)
    if not match:
        return None

    candidate = _sanitize_voice_text(match.group(1)).strip(" ,.;:!?")
    if not candidate:
        return None

    folded_candidate = _fold_voice_text(candidate)
    if folded_candidate in {
        "today",
        "tomorrow",
        "aujourd'hui",
        "aujourdhui",
        "demain",
        "اليوم",
        "غدوة",
        "غدو",
        "غدا",
    }:
        return None

    candidate = re.sub(
        r"\b(?:today|tomorrow|aujourd'hui|aujourdhui|demain|next day)\b$",
        "",
        candidate,
        flags=re.IGNORECASE,
    ).strip(" ,.;:!?")
    candidate = re.sub(r"(?:اليوم|غدوة|غدو|غدا)$", "", candidate).strip(" ,.;:!?")
    return candidate or None


def _normalize_user_location_hint(user_location: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(user_location, dict):
        return None

    try:
        latitude = float(user_location["latitude"])
        longitude = float(user_location["longitude"])
    except (KeyError, TypeError, ValueError):
        return None

    label = _sanitize_voice_text(str(user_location.get("label") or "")) or "your current area"
    timezone_name = _sanitize_voice_text(str(user_location.get("timezone") or "")) or None
    return {
        "latitude": latitude,
        "longitude": longitude,
        "label": label,
        "timezone": timezone_name,
    }


async def _resolve_weather_tool_context(
    transcript_text: str,
    *,
    speech_profile: VoiceStyleProfile,
    user_location: dict[str, Any] | None,
) -> VoiceToolContext:
    location_query = _extract_location_query(transcript_text)
    location_hint = _normalize_user_location_hint(user_location)
    requested_day = "tomorrow" if VOICE_CHAT_TOMORROW_HINT_RE.search(transcript_text) else "today"

    try:
        if location_query:
            location = await resolve_location(location_query, language=speech_profile.primary_language)
            if not location:
                return VoiceToolContext(
                    tool="weather",
                    status="no_results",
                    payload={"location_query": location_query, "requested_day": requested_day},
                )
            latitude = float(location["latitude"])
            longitude = float(location["longitude"])
            resolved_location = {
                "spoken_name": str(location.get("spoken_name") or "that place"),
                "name": str(location.get("name") or ""),
                "admin1": str(location.get("admin1") or ""),
                "country": str(location.get("country") or ""),
                "timezone": str(location.get("timezone") or ""),
                "latitude": latitude,
                "longitude": longitude,
            }
        elif location_hint:
            latitude = float(location_hint["latitude"])
            longitude = float(location_hint["longitude"])
            resolved_location = {
                "spoken_name": str(location_hint.get("label") or "your current area"),
                "name": "",
                "admin1": "",
                "country": "",
                "timezone": str(location_hint.get("timezone") or ""),
                "latitude": latitude,
                "longitude": longitude,
            }
        else:
            return VoiceToolContext(
                tool="weather",
                status="needs_clarification",
                payload={"missing": "location", "requested_day": requested_day},
            )

        weather_payload = await fetch_weather(latitude, longitude)
        return VoiceToolContext(
            tool="weather",
            status="ok",
            payload={
                "requested_day": requested_day,
                "resolved_location": resolved_location,
                "current_weather": weather_payload.get("current_weather") or {},
                "selected_weather": weather_payload.get(
                    "tomorrow_weather" if requested_day == "tomorrow" else "today_weather"
                )
                or {},
                "timezone": str(weather_payload.get("timezone") or resolved_location.get("timezone") or ""),
                "source": weather_payload.get("source") or "Open-Meteo",
            },
        )
    except Exception as exc:
        logger.warning(
            "Live weather tool failed. exception_type=%s reason=%s",
            exc.__class__.__name__,
            exc,
        )
        return VoiceToolContext(
            tool="weather",
            status="error",
            payload={
                "location_query": location_query,
                "requested_day": requested_day,
                "reason": str(exc),
                "source": "Open-Meteo",
            },
        )


async def _resolve_time_tool_context(
    transcript_text: str,
    *,
    speech_profile: VoiceStyleProfile,
    user_location: dict[str, Any] | None,
) -> VoiceToolContext:
    location_query = _extract_location_query(transcript_text)
    location_hint = _normalize_user_location_hint(user_location)

    try:
        if location_query:
            location = await resolve_location(location_query, language=speech_profile.primary_language)
            if not location:
                return VoiceToolContext(
                    tool="time",
                    status="no_results",
                    payload={"location_query": location_query},
                )
            timezone_name = _sanitize_voice_text(str(location.get("timezone") or ""))
            if not timezone_name:
                latitude = float(location["latitude"])
                longitude = float(location["longitude"])
                timezone_name = _sanitize_voice_text(
                    str(await resolve_timezone_for_coordinates(latitude, longitude) or "")
                )
            if not timezone_name:
                return VoiceToolContext(
                    tool="time",
                    status="error",
                    payload={"location_query": location_query, "reason": "missing_timezone"},
                )

            time_payload = await fetch_time_for_timezone(timezone_name)
            return VoiceToolContext(
                tool="time",
                status="ok",
                payload={
                    "resolved_location": {
                        "spoken_name": str(location.get("spoken_name") or "that place"),
                        "name": str(location.get("name") or ""),
                        "admin1": str(location.get("admin1") or ""),
                        "country": str(location.get("country") or ""),
                        "timezone": timezone_name,
                    },
                    "current_time": time_payload,
                    "source": time_payload.get("source") or "TimeAPI",
                },
            )

        if location_hint:
            timezone_name = _sanitize_voice_text(str(location_hint.get("timezone") or ""))
            if not timezone_name:
                timezone_name = _sanitize_voice_text(
                    str(
                        await resolve_timezone_for_coordinates(
                            float(location_hint["latitude"]),
                            float(location_hint["longitude"]),
                        )
                        or ""
                    )
                )

            if timezone_name:
                time_payload = await fetch_time_for_timezone(timezone_name)
            else:
                time_payload = await fetch_local_time_context()

            return VoiceToolContext(
                tool="time",
                status="ok",
                payload={
                    "resolved_location": {
                        "spoken_name": str(location_hint.get("label") or "your current area"),
                        "name": "",
                        "admin1": "",
                        "country": "",
                        "timezone": str(time_payload.get("timezone") or timezone_name or ""),
                    },
                    "current_time": time_payload,
                    "source": time_payload.get("source") or "TimeAPI",
                },
            )

        time_payload = await fetch_local_time_context()
        return VoiceToolContext(
            tool="time",
            status="ok",
            payload={
                "resolved_location": {
                    "spoken_name": "your current time",
                    "name": "",
                    "admin1": "",
                    "country": "",
                    "timezone": str(time_payload.get("timezone") or ""),
                },
                "current_time": time_payload,
                "source": time_payload.get("source") or "TimeAPI",
            },
        )
    except Exception as exc:
        logger.warning(
            "Live time tool failed. exception_type=%s reason=%s",
            exc.__class__.__name__,
            exc,
        )
        return VoiceToolContext(
            tool="time",
            status="error",
            payload={
                "location_query": location_query,
                "reason": str(exc),
                "source": "TimeAPI",
            },
        )


async def _resolve_voice_tool_context(
    transcript_text: str,
    *,
    speech_profile: VoiceStyleProfile,
    user_location: dict[str, Any] | None,
) -> VoiceToolContext:
    if _contains_live_info_keyword(transcript_text, VOICE_CHAT_WEATHER_KEYWORDS):
        return await _resolve_weather_tool_context(
            transcript_text,
            speech_profile=speech_profile,
            user_location=user_location,
        )

    if _contains_live_info_keyword(transcript_text, VOICE_CHAT_TIME_KEYWORDS):
        return await _resolve_time_tool_context(
            transcript_text,
            speech_profile=speech_profile,
            user_location=user_location,
        )

    return VoiceToolContext(tool="none", status="not_used", payload={})


def _sanitize_voice_reply(
    value: str,
    *,
    apply_sentence_limit: bool = True,
    apply_char_limit: bool = True,
) -> str:
    sanitized = (value or "").replace("\r", "\n").replace("_", " ")
    sanitized = VOICE_CHAT_LIST_PREFIX_SANITIZER.sub(r"\1", sanitized)
    sanitized = VOICE_CHAT_INLINE_NUMBERING_SANITIZER.sub("", sanitized)
    sanitized = VOICE_CHAT_FORMATTING_SANITIZER.sub(" ", sanitized)
    sanitized = VOICE_CHAT_EMOJI_SANITIZER.sub(" ", sanitized)
    sanitized = VOICE_CHAT_SYMBOL_SANITIZER.sub(" ", sanitized)
    sanitized = sanitized.translate(
        str.maketrans(
            {
                "\n": " ",
                "\t": " ",
                "،": ",",
                "؛": ",",
                ";": ",",
                ":": ",",
                "?": ".",
                "؟": ".",
                "!": ".",
                "…": ".",
            }
        )
    )
    sanitized = sanitized.replace("\u200d", " ").replace("\ufe0f", " ")
    sanitized = VOICE_CHAT_COMMA_SANITIZER.sub(", ", sanitized)
    sanitized = VOICE_CHAT_PERIOD_SANITIZER.sub(". ", sanitized)
    sanitized = VOICE_CHAT_DUPLICATE_COMMA_SANITIZER.sub(", ", sanitized)
    sanitized = VOICE_CHAT_DUPLICATE_PERIOD_SANITIZER.sub(". ", sanitized)
    sanitized = VOICE_CHAT_COMMA_PERIOD_SANITIZER.sub(".", sanitized)
    sanitized = VOICE_CHAT_TEXT_SANITIZER.sub(" ", sanitized).strip(" ,.")

    if not sanitized:
        return ""

    sentences = [part.strip() for part in re.findall(r"[^.!?]+[.!?]?", sanitized) if part.strip()]
    if not sentences:
        return ""

    if apply_sentence_limit:
        sanitized = " ".join(sentences[:VOICE_CHAT_MAX_REPLY_SENTENCES]).strip()
    else:
        sanitized = " ".join(sentences).strip()

    if apply_char_limit and len(sanitized) > VOICE_CHAT_MAX_REPLY_CHARS:
        shortened = sanitized[:VOICE_CHAT_MAX_REPLY_CHARS].rstrip(" ,;:")
        last_stop = max(shortened.rfind("."), shortened.rfind("?"), shortened.rfind("!"))
        sanitized = shortened[: last_stop + 1].strip() if last_stop >= 40 else shortened.strip()

    if sanitized and sanitized[-1] not in ".!?":
        sanitized = f"{sanitized}."

    return sanitized


def _normalize_reply_detection_text(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value or "")
    normalized = "".join(char for char in normalized if not unicodedata.combining(char))
    normalized = normalized.casefold()
    normalized = VOICE_CHAT_REPLY_DETECTION_SANITIZER.sub(" ", normalized)
    return VOICE_CHAT_TEXT_SANITIZER.sub(" ", normalized).strip()


def _is_identity_request(transcript_text: str) -> bool:
    normalized = _normalize_reply_detection_text(transcript_text)
    if not normalized:
        return False

    return any(
        pattern.search(normalized)
        for pattern in (
            re.compile(r"\b(?:who are you|what is your name|tell me your name|introduce yourself)\b"),
            re.compile(
                r"\b(?:qui es tu|qui etes vous|quel est ton nom|quel est votre nom|comment tu t appelles|presente toi)\b"
            ),
            re.compile(r"(?:من انت|ما اسمك|شنو اسمك|عرفني بنفسك)"),
        )
    )


def _is_generic_intro_reply(reply_text: str, *, transcript_text: str) -> bool:
    if _is_identity_request(transcript_text):
        return False

    normalized_reply = _normalize_reply_detection_text(reply_text)
    if not normalized_reply:
        return False

    word_count = len(normalized_reply.split())
    if word_count == 0 or word_count > 18:
        return False

    has_name_intro = bool(
        re.search(r"\b(?:i am|im|je suis)\s+visio[a-z]+\b", normalized_reply)
        or re.search(r"(?:انا|أنا)\s+visio[a-z]+", normalized_reply)
    )
    has_help_offer = any(
        pattern.search(normalized_reply)
        for pattern in (
            re.compile(r"\bhow(?:\s+\w+){0,4}\s+help(?:\s+\w+){0,3}\b"),
            re.compile(r"\bwhat(?:\s+\w+){0,4}\s+for you\b"),
            re.compile(r"\bcomment(?:\s+\w+){0,4}\s+vous\s+aid\w*\b"),
            re.compile(r"\bcomment(?:\s+\w+){0,4}\s+t(?:e|u)\s+aid\w*\b"),
            re.compile(r"(?:كيف(?:\s+\S+){0,4}\s+مساعد(?:تك|ك))"),
        )
    )
    starts_with_greeting = normalized_reply.startswith(
        ("hello ", "hi ", "hey ", "bonjour ", "salut ", "bonsoir ")
    )

    return (has_name_intro and has_help_offer) or (starts_with_greeting and has_help_offer)


def _is_generic_refusal_reply(reply_text: str, *, transcript_text: str) -> bool:
    del transcript_text

    normalized_reply = _normalize_reply_detection_text(reply_text)
    if not normalized_reply:
        return False

    word_count = len(normalized_reply.split())
    if word_count == 0 or word_count > 18:
        return False

    refusal_detected = any(
        pattern.search(normalized_reply)
        for pattern in (
            re.compile(r"\b(?:i\s+can\s+not|i\s+can\s+t|i\s+cant|unable\s+to)\s+(?:help|assist|do|open|handle)\b"),
            re.compile(
                r"\b(?:je\s+ne\s+peux\s+pas|je\s+peux\s+pas)\s+(?:vous\s+)?(?:aider|assister|faire|ouvrir|gerer)\b"
            ),
            re.compile(
                r"\b(?:this\s+request\s+is\s+not\s+supported|request\s+not\s+supported|i\s+can\s+t\s+help\s+with\s+that)\b"
            ),
            re.compile(
                r"\b(?:je\s+ne\s+peux\s+pas\s+vous\s+aider\s+avec\s+ca|je\s+ne\s+peux\s+pas\s+aider\s+avec\s+ca)\b"
            ),
        )
    )
    if not refusal_detected:
        return False

    has_helpful_followup = any(
        pattern.search(normalized_reply)
        for pattern in (
            re.compile(r"\b(?:but|instead|try|you\s+can|you\s+could|first|next)\b"),
            re.compile(r"\b(?:mais|essayez|essaie|vous\s+pouvez|tu\s+peux|d\s+abord|ensuite)\b"),
        )
    )
    return not has_helpful_followup


def _classify_retryable_voice_reply(reply_text: str, *, transcript_text: str) -> str | None:
    if _is_generic_intro_reply(reply_text, transcript_text=transcript_text):
        return "generic_intro"
    if _is_generic_refusal_reply(reply_text, transcript_text=transcript_text):
        return "generic_refusal"
    return None


def _resolve_reply_language(
    reply_text: str,
    *,
    transcript_text: str,
    speech_profile: VoiceStyleProfile,
) -> str:
    explicit_language = _extract_explicit_reply_language_request(transcript_text)
    fallback_language = explicit_language or speech_profile.primary_language
    return _detect_voice_chat_language(reply_text, fallback_language)


def _classify_reply_language_mismatch(
    reply_text: str,
    *,
    transcript_text: str,
    speech_profile: VoiceStyleProfile,
) -> str | None:
    explicit_language = _extract_explicit_reply_language_request(transcript_text)
    resolved_reply_language = _resolve_reply_language(
        reply_text,
        transcript_text=transcript_text,
        speech_profile=speech_profile,
    )

    if explicit_language is not None:
        return None if resolved_reply_language == explicit_language else "explicit_language_mismatch"

    if resolved_reply_language not in speech_profile.allowed_reply_languages:
        return "language_mismatch"

    return None


def _voice_chat_temp_dir() -> str:
    settings = _voice_settings()
    temp_dir = settings.VOICE_ASSISTANT_TEMP_DIR
    if not os.path.isabs(temp_dir):
        temp_dir = str((Path(__file__).resolve().parents[2] / temp_dir).resolve())
    os.makedirs(temp_dir, exist_ok=True)
    return temp_dir


def _voice_chat_audio_dir() -> Path:
    audio_dir = (Path(LOCAL_MEDIA_DIR) / "ai" / "audio").resolve()
    audio_dir.mkdir(parents=True, exist_ok=True)
    return audio_dir


def _build_voice_chat_audio_url(filename: str) -> str:
    normalized_filename = (filename or "").strip().replace("\\", "/")
    if not normalized_filename:
        return ""
    return f"/media_uploads/ai/audio/{normalized_filename}"


def _extract_provider_error_details(exc: Exception) -> dict[str, Any]:
    details: dict[str, Any] = {
        "exception_type": exc.__class__.__name__,
        "reason": str(exc),
    }
    for attr_name, detail_name in (
        ("code", "status_code"),
        ("status", "provider_status"),
        ("message", "provider_message"),
    ):
        value = getattr(exc, attr_name, None)
        if isinstance(value, (int, str)) and str(value).strip():
            details[detail_name] = value
    return details


def _map_provider_error(exc: Exception, *, stage: str, default_message: str) -> VoiceChatServiceError:
    details = _extract_provider_error_details(exc)
    message = str(details.get("provider_message") or exc)
    lower_message = message.lower()

    if gemini_errors is not None and isinstance(exc, gemini_errors.ClientError):
        code = int(getattr(exc, "code", 0) or 0)
        status = str(getattr(exc, "status", "") or "").upper()

        if code in {401, 403} or "api key" in lower_message or "permission" in lower_message:
            return VoiceChatServiceError(
                stage=stage,
                public_message="The configured GEMINI_API_KEY is invalid or unauthorized.",
                status_code=503,
                details=details,
            )

        if code == 404 or status == "NOT_FOUND" or "not found" in lower_message:
            return VoiceChatServiceError(
                stage=stage,
                public_message="The configured Gemini model is unavailable.",
                status_code=503,
                details=details,
            )

        if (
            code == 429
            or status == "RESOURCE_EXHAUSTED"
            or "quota" in lower_message
            or "rate limit" in lower_message
            or "resource exhausted" in lower_message
        ):
            return VoiceChatServiceError(
                stage=stage,
                public_message="Gemini API quota or rate limit reached. Please try again later.",
                status_code=503,
                details=details,
            )

    if httpx is not None and isinstance(exc, httpx.TimeoutException):
        return VoiceChatServiceError(
            stage=stage,
            public_message="The AI provider timed out. Please try again.",
            status_code=504,
            details=details,
        )

    if httpx is not None and isinstance(exc, httpx.HTTPError):
        return VoiceChatServiceError(
            stage=stage,
            public_message="Unable to reach the AI provider right now. Please try again.",
            status_code=503,
            details=details,
        )

    if aiohttp is not None and isinstance(exc, aiohttp.ClientError):
        return VoiceChatServiceError(
            stage=stage,
            public_message="Text-to-speech service is temporarily unavailable.",
            status_code=503,
            details=details,
        )

    if isinstance(exc, asyncio.TimeoutError):
        return VoiceChatServiceError(
            stage=stage,
            public_message="The AI provider timed out. Please try again.",
            status_code=504,
            details=details,
        )

    return VoiceChatServiceError(
        stage=stage,
        public_message=default_message,
        details=details,
    )


def _get_gemini_client() -> Any:
    global _gemini_client, _gemini_client_api_key

    settings = _voice_settings()
    if genai is None or gemini_types is None or not settings.GEMINI_API_KEY:
        raise VoiceChatConfigurationError(
            public_message="Gemini voice chat is unavailable.",
            details=get_voice_chat_config_status(),
        )

    if _gemini_client is None or _gemini_client_api_key != settings.GEMINI_API_KEY:
        _gemini_client = genai.Client(api_key=settings.GEMINI_API_KEY)
        _gemini_client_api_key = settings.GEMINI_API_KEY

    return _gemini_client


def _normalize_gemini_model_name(model_name: str | None) -> str:
    normalized = (model_name or "").strip()
    if normalized.startswith("models/"):
        normalized = normalized.split("/", 1)[1]
    return normalized


def _candidate_gemini_chat_models(preferred_model: str | None) -> list[str]:
    candidates: list[str] = []
    configured = _normalize_gemini_model_name(preferred_model)
    for candidate in (VOICE_CHAT_PRIMARY_MODEL, *VOICE_CHAT_MODEL_FALLBACKS, configured):
        if candidate and candidate not in candidates:
            candidates.append(candidate)
    return candidates


def _should_try_next_gemini_model(exc: Exception) -> bool:
    if gemini_errors is None:
        return False

    retryable_error_types = tuple(
        error_type
        for error_type in (
            getattr(gemini_errors, "APIError", None),
            getattr(gemini_errors, "ClientError", None),
            getattr(gemini_errors, "ServerError", None),
        )
        if isinstance(error_type, type)
    )
    if retryable_error_types and not isinstance(exc, retryable_error_types):
        return False

    code = int(getattr(exc, "code", 0) or 0)
    status = str(getattr(exc, "status", "") or "").upper()
    message = str(getattr(exc, "message", "") or exc).lower()

    return (
        code == 404
        or status == "NOT_FOUND"
        or code == 429
        or status == "RESOURCE_EXHAUSTED"
        or code == 503
        or status == "UNAVAILABLE"
        or "not found" in message
        or "quota" in message
        or "rate limit" in message
        or "resource exhausted" in message
        or "high demand" in message
        or "unavailable" in message
        or "overloaded" in message
    )


def _build_system_prompt(speech_profile: VoiceStyleProfile) -> str:
    language_label = VOICE_CHAT_LANGUAGE_LABELS.get(
        speech_profile.primary_language,
        VOICE_CHAT_LANGUAGE_LABELS["en"],
    )
    return (
        f"{VOICE_CHAT_AUDIO_SYSTEM_PROMPT}\n\n"
        f"Detected user speech style: {speech_profile.style_label}.\n"
        f"Reply style instruction: {speech_profile.style_instruction}\n"
        f"Primary TTS voice language: {language_label}."
    )


def _build_generation_config(
    speech_profile: VoiceStyleProfile,
    *,
    force_direct_answer: bool = False,
    retry_reason: str | None = None,
) -> Any:
    system_prompt = _build_system_prompt(speech_profile)
    if force_direct_answer:
        retry_message = (
            "Critical retry rule: The previous draft was an unhelpful generic introduction or refusal. "
            "Do not introduce yourself. Do not say your name. Do not ask how you can help. "
            "If the request is harmless, answer it directly or give the next practical step. "
            "If you cannot perform the action yourself, say that briefly and still help. "
            "Only refuse when the request is unsafe."
        )
        if retry_reason in {"language_mismatch", "explicit_language_mismatch"}:
            retry_message = (
                f"{retry_message} "
                "Critical language rule: The previous draft used the wrong language or dialect. "
                f"You must answer using this detected speech style exactly: {speech_profile.style_label}."
            )
        system_prompt = f"{system_prompt}\n\n{retry_message}"

    return gemini_types.GenerateContentConfig(
        system_instruction=system_prompt,
        temperature=0.3,
        max_output_tokens=VOICE_CHAT_GENERATION_MAX_TOKENS,
        response_mime_type="text/plain",
        candidate_count=1,
        automatic_function_calling=gemini_types.AutomaticFunctionCallingConfig(disable=True),
        thinking_config=gemini_types.ThinkingConfig(thinking_budget=0),
    )


def _build_generation_input(
    transcript_text: str,
    *,
    speech_profile: VoiceStyleProfile,
    tool_context: VoiceToolContext,
) -> str:
    return json.dumps(
        {
            "transcript_text": transcript_text,
            "detected_speech_style": speech_profile.style_label,
            "reply_style_instruction": speech_profile.style_instruction,
            "primary_tts_language": speech_profile.primary_language,
            "tool_name": tool_context.tool,
            "tool_status": tool_context.status,
            "tool_payload": tool_context.payload,
        },
        ensure_ascii=False,
    )


def _build_history_contents(
    history: list[VoiceChatHistoryMessage],
    transcript_text: str,
) -> list[Any]:
    if gemini_types is None:
        return []

    contents: list[Any] = []
    for history_message in history:
        role = "user" if history_message.role == "user" else "model"
        contents.append(
            gemini_types.Content(
                role=role,
                parts=[gemini_types.Part.from_text(text=history_message.text)],
            )
        )

    contents.append(
        gemini_types.Content(
            role="user",
            parts=[gemini_types.Part.from_text(text=transcript_text)],
        )
    )
    return contents


def _extract_response_text(response: Any) -> str:
    candidates: list[str] = []

    text_value = getattr(response, "text", None)
    if isinstance(text_value, str) and text_value.strip():
        candidates.append(text_value.strip())

    for candidate in getattr(response, "candidates", []) or []:
        content = getattr(candidate, "content", None)
        if content is None:
            continue

        text_parts: list[str] = []
        for part in getattr(content, "parts", []) or []:
            part_text = getattr(part, "text", None)
            if isinstance(part_text, str) and part_text.strip():
                text_parts.append(part_text)

        if text_parts:
            candidates.append(" ".join(text_parts).strip())

    unique_candidates: list[str] = []
    for candidate_text in candidates:
        if candidate_text and candidate_text not in unique_candidates:
            unique_candidates.append(candidate_text)

    if not unique_candidates:
        return ""

    return max(unique_candidates, key=len)


def _resolve_edge_tts_voice(language: str) -> str:
    settings = _voice_settings()
    return {
        "en": settings.EDGE_TTS_VOICE_EN or "en-US-EmmaMultilingualNeural",
        "fr": settings.EDGE_TTS_VOICE_FR or "fr-FR-VivienneMultilingualNeural",
        "ar": settings.EDGE_TTS_VOICE_AR or "ar-TN-ReemNeural",
    }[language]


def _allocate_tts_temp_path() -> str:
    with tempfile.NamedTemporaryFile(
        dir=_voice_chat_temp_dir(),
        suffix=".mp3",
        delete=False,
    ) as temp_file:
        return temp_file.name


async def transcribe_voice_assistant_audio(
    audio_source: bytes | str | os.PathLike[str],
    *,
    filename: str | None,
    content_type: str | None,
    language: str | None,
) -> dict[str, Any]:
    try:
        result = await get_transcription_service().transcribe_audio(
            audio_source,
            filename=filename,
            content_type=content_type,
            language=None,
        )
    except TranscriptionConfigurationError as exc:
        raise VoiceChatConfigurationError(
            public_message="Audio transcription is unavailable.",
            details=exc.details,
        ) from exc
    except TranscriptionServiceError as exc:
        raise VoiceChatServiceError(
            stage="transcription",
            public_message=exc.public_message,
            details=exc.details,
        ) from exc

    return result.as_dict() if hasattr(result, "as_dict") else dict(result)


async def generate_voice_assistant_reply(
    user_transcript: str,
    *,
    history: list[VoiceChatHistoryMessage] | None = None,
    language: str | None = None,
    user_location: dict[str, Any] | None = None,
) -> tuple[str, str]:
    cleaned_transcript = _sanitize_voice_text(user_transcript)
    if not cleaned_transcript:
        raise VoiceChatServiceError(
            stage="generation",
            public_message="Uploaded audio did not contain usable speech.",
            status_code=400,
            details={"reason": "empty_transcript"},
        )

    history_messages = history or []
    style_source_text = _build_style_source_text(history_messages, cleaned_transcript)
    speech_profile = _build_voice_style_profile(style_source_text, fallback=language)
    tool_context = await _resolve_voice_tool_context(
        cleaned_transcript,
        speech_profile=speech_profile,
        user_location=user_location,
    )
    generation_input = _build_generation_input(
        cleaned_transcript,
        speech_profile=speech_profile,
        tool_context=tool_context,
    )

    def _work() -> tuple[str, str]:
        client = _get_gemini_client()
        settings = _voice_settings()
        contents = _build_history_contents(history_messages, generation_input)
        last_error: Exception | None = None

        def _generate_once(
            model_name: str,
            *,
            force_direct_answer: bool,
            retry_reason: str | None = None,
        ) -> tuple[str, int, str | None, str]:
            response = client.models.generate_content(
                model=model_name,
                contents=contents,
                config=_build_generation_config(
                    speech_profile,
                    force_direct_answer=force_direct_answer,
                    retry_reason=retry_reason,
                ),
            )
            response_text = (getattr(response, "text", None) or "").strip()
            raw_reply_text = response_text or _extract_response_text(response)
            reply_text = _sanitize_voice_reply(raw_reply_text)
            resolved_reply_language = _resolve_reply_language(
                reply_text,
                transcript_text=cleaned_transcript,
                speech_profile=speech_profile,
            )
            retry_reason_result = None
            if reply_text:
                retry_reason_result = _classify_retryable_voice_reply(
                    reply_text,
                    transcript_text=cleaned_transcript,
                )
                if retry_reason_result is None:
                    retry_reason_result = _classify_reply_language_mismatch(
                        reply_text,
                        transcript_text=cleaned_transcript,
                        speech_profile=speech_profile,
                    )
            return reply_text, len(raw_reply_text), retry_reason_result, resolved_reply_language

        for model_name in _candidate_gemini_chat_models(settings.GEMINI_CHAT_MODEL):
            try:
                reply_text, raw_reply_chars, retry_reason, resolved_reply_language = _generate_once(
                    model_name,
                    force_direct_answer=False,
                )
            except Exception as exc:
                if _should_try_next_gemini_model(exc):
                    logger.warning(
                        "Voice assistant generation retrying with fallback Gemini model. model=%s reason=%s",
                        model_name,
                        exc,
                    )
                    last_error = exc
                    continue
                raise

            if retry_reason is not None:
                logger.warning(
                    "Voice assistant generation returned an unhelpful reply; retrying same model with stricter prompt. model=%s reason=%s",
                    model_name,
                    retry_reason,
                )
                try:
                    reply_text, raw_reply_chars, retry_reason, resolved_reply_language = _generate_once(
                        model_name,
                        force_direct_answer=True,
                        retry_reason=retry_reason,
                    )
                except Exception as exc:
                    if _should_try_next_gemini_model(exc):
                        logger.warning(
                            "Voice assistant direct-answer retry failed; trying fallback Gemini model. model=%s reason=%s",
                            model_name,
                            exc,
                        )
                        last_error = exc
                        continue
                    raise

            if reply_text:
                if retry_reason is not None:
                    last_error = VoiceChatServiceError(
                        stage="generation",
                        public_message="Assistant reply generation failed.",
                        details={
                            "reason": retry_reason,
                            "model": model_name,
                            "detected_speech_style": speech_profile.style_label,
                            "detected_speech_language": speech_profile.primary_language,
                            "reply_language": resolved_reply_language,
                        },
                    )
                    continue

                logger.info(
                    "Voice assistant generation succeeded. model=%s raw_chars=%s reply_chars=%s reply_language=%s tool=%s tool_status=%s",
                    model_name,
                    raw_reply_chars,
                    len(reply_text),
                    resolved_reply_language,
                    tool_context.tool,
                    tool_context.status,
                )
                return reply_text, resolved_reply_language

            last_error = VoiceChatServiceError(
                stage="generation",
                public_message="Assistant reply generation failed.",
                details={"reason": "empty_output", "model": model_name},
            )

        if last_error is not None:
            raise last_error

        raise VoiceChatServiceError(
            stage="generation",
            public_message="Assistant reply generation failed.",
            details={"reason": "no_candidate_models"},
        )

    try:
        return await asyncio.to_thread(_work)
    except VoiceChatConfigurationError:
        raise
    except VoiceChatServiceError:
        raise
    except Exception as exc:
        logger.exception("Voice assistant generation failed.")
        raise _map_provider_error(
            exc,
            stage="generation",
            default_message="Assistant reply generation failed.",
        ) from exc


async def synthesize_voice_assistant_speech(
    text: str,
    *,
    language: str,
) -> tuple[bytes, str]:
    normalized_language = normalize_voice_chat_language(language)
    spoken_text = _sanitize_voice_reply(
        text,
        apply_sentence_limit=False,
        apply_char_limit=False,
    )

    if edge_tts is None:
        raise VoiceChatServiceError(
            stage="tts",
            public_message="Text-to-speech synthesis is unavailable.",
            status_code=503,
            details={"reason": "missing_edge_tts"},
        )
    if not spoken_text:
        raise VoiceChatServiceError(
            stage="tts",
            public_message="Text-to-speech synthesis failed.",
            details={"reason": "empty_text"},
        )

    settings = _voice_settings()
    temp_path = _allocate_tts_temp_path()
    try:
        communicate = edge_tts.Communicate(
            spoken_text,
            voice=_resolve_edge_tts_voice(normalized_language),
            rate=settings.EDGE_TTS_RATE,
            connect_timeout=EDGE_TTS_CONNECT_TIMEOUT_SECONDS,
            receive_timeout=EDGE_TTS_RECEIVE_TIMEOUT_SECONDS,
        )
        await communicate.save(temp_path)
        audio_bytes = Path(temp_path).read_bytes()
        if not audio_bytes:
            raise VoiceChatServiceError(
                stage="tts",
                public_message="Text-to-speech synthesis failed.",
                details={"reason": "empty_audio"},
            )

        return audio_bytes, VOICE_CHAT_TTS_MIME_TYPE
    except VoiceChatServiceError:
        raise
    except Exception as exc:
        logger.warning(
            "Voice assistant TTS failed. exception_type=%s reason=%s",
            exc.__class__.__name__,
            exc,
        )
        raise _map_provider_error(
            exc,
            stage="tts",
            default_message="Text-to-speech synthesis failed.",
        ) from exc
    finally:
        try:
            os.remove(temp_path)
        except OSError:
            pass


async def persist_voice_assistant_audio(
    audio_bytes: bytes,
    *,
    content_type: str | None = None,
) -> str:
    del content_type

    if not audio_bytes:
        raise VoiceChatServiceError(
            stage="storage",
            public_message="Reply audio could not be saved.",
            status_code=503,
            details={"reason": "empty_audio"},
        )

    filename = f"{uuid.uuid4().hex}.mp3"
    target_path = _voice_chat_audio_dir() / filename

    def _work() -> None:
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_bytes(audio_bytes)
        if target_path.stat().st_size <= 0:
            raise OSError("Synthesized audio file is empty.")

    try:
        await asyncio.to_thread(_work)
    except Exception as exc:
        try:
            target_path.unlink()
        except OSError:
            pass

        logger.exception(
            "Voice assistant audio persistence failed. filename=%s path=%s",
            filename,
            target_path,
        )
        details = _extract_provider_error_details(exc)
        details.update(
            {
                "filename": filename,
                "local_path": str(target_path),
            }
        )
        raise VoiceChatServiceError(
            stage="storage",
            public_message="Reply audio could not be saved.",
            status_code=503,
            details=details,
        ) from exc

    return _build_voice_chat_audio_url(filename)


async def process_voice_assistant_chat(
    user_transcript: str,
    *,
    history: list[VoiceChatHistoryMessage] | None = None,
    language: str | None = None,
    user_location: dict[str, Any] | None = None,
) -> dict[str, Any]:
    transcript_text = _sanitize_voice_text(user_transcript)
    if not transcript_text:
        raise VoiceChatServiceError(
            stage="generation",
            public_message="Uploaded audio did not contain usable speech.",
            status_code=400,
            details={"reason": "empty_transcript"},
        )

    speech_profile = _build_voice_style_profile(
        _build_style_source_text(history or [], transcript_text),
        fallback=language,
    )
    reply_text, reply_language = await generate_voice_assistant_reply(
        transcript_text,
        history=history,
        language=language,
        user_location=user_location,
    )
    audio_url = ""
    inline_audio = False
    try:
        audio_bytes, audio_content_type = await synthesize_voice_assistant_speech(
            reply_text,
            language=reply_language,
        )
        audio_url = await persist_voice_assistant_audio(
            audio_bytes,
            content_type=audio_content_type,
        )
        inline_audio = True
    except VoiceChatServiceError as exc:
        if exc.stage not in {"tts", "storage"}:
            raise
        logger.warning(
            "Voice assistant reply audio unavailable; returning text-only response. stage=%s details=%s",
            exc.stage,
            exc.details,
        )

    return {
        "status": "success",
        "transcript": transcript_text,
        "reply": reply_text,
        "audio_url": audio_url,
        "inline_audio": inline_audio,
        "detected_language": speech_profile.primary_language,
        "reply_language": reply_language,
    }


async def process_voice_assistant_audio(
    audio_source: bytes | str | os.PathLike[str],
    *,
    filename: str | None,
    content_type: str | None,
    language: str | None = None,
    history: list[VoiceChatHistoryMessage] | None = None,
    user_location: dict[str, Any] | None = None,
) -> dict[str, Any]:
    transcription = await transcribe_voice_assistant_audio(
        audio_source,
        filename=filename,
        content_type=content_type,
        language=language,
    )
    transcript_text = _sanitize_voice_text(str(transcription.get("text") or ""))
    if not transcript_text:
        raise VoiceChatServiceError(
            stage="transcription",
            public_message="Uploaded audio did not contain usable speech.",
            status_code=400,
            details={"reason": "empty_transcript"},
        )

    return await process_voice_assistant_chat(
        transcript_text,
        history=history,
        language=str(transcription.get("language") or language or "en"),
        user_location=user_location,
    )


__all__ = [
    "VoiceAssistantTurnResult",
    "VoiceChatConfigurationError",
    "VoiceChatHistoryMessage",
    "VoiceChatServiceError",
    "generate_voice_assistant_reply",
    "get_voice_chat_config_status",
    "parse_voice_chat_history_json",
    "persist_voice_assistant_audio",
    "process_voice_assistant_audio",
    "process_voice_assistant_chat",
    "synthesize_voice_assistant_speech",
    "transcribe_voice_assistant_audio",
]
