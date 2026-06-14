from __future__ import annotations

import asyncio
import html
import json
import logging
import os
import re
import sys
import tempfile
import time
import traceback
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from xml.etree import ElementTree

import httpx
from pydantic import BaseModel, Field

from app.core.config import get_loaded_env_files, get_settings
from app.services.transcription_service import (
    LANGUAGE_ALIASES,
    MIN_TRANSCRIBABLE_AUDIO_BYTES as TRANSCRIPTION_MIN_TRANSCRIBABLE_AUDIO_BYTES,
    TranscriptionServiceError,
    get_transcription_config_status,
    get_transcription_service,
)

logger = logging.getLogger(__name__)

try:
    from google import genai
    from google.genai import errors as gemini_errors
    from google.genai import types as gemini_types
except ImportError:  # pragma: no cover - exercised only when optional dependency is missing.
    genai = None  # type: ignore[assignment]
    gemini_errors = None  # type: ignore[assignment]
    gemini_types = None  # type: ignore[assignment]

try:
    import edge_tts
except ImportError:  # pragma: no cover - exercised only when optional dependency is missing.
    edge_tts = None  # type: ignore[assignment]


DEFAULT_ASSISTANT_LANGUAGE = "ar"
VOICE_ASSISTANT_PRIMARY_MODEL = "gemini-2.5-flash-lite"
VOICE_ASSISTANT_MODEL_FALLBACKS = (
    "gemini-flash-latest",
    "gemini-2.5-flash",
    "gemini-flash-lite-latest",
    "gemini-2.0-flash-lite",
)
VOICE_ASSISTANT_MAX_REPLY_SENTENCES = 4
VOICE_ASSISTANT_MAX_REPLY_CHARS = 480
VOICE_ASSISTANT_GENERATION_MAX_TOKENS = 320
VOICE_ASSISTANT_TTS_MIME_TYPE = "audio/mpeg"
STRUCTURED_INTENT_WEATHER = "weather"
STRUCTURED_INTENT_NEWS = "news"
STRUCTURED_INTENT_EMERGENCY = "emergency"
STRUCTURED_INTENT_GENERAL = "general"
VOICE_ASSISTANT_TRANSCRIPTION_HINT_PROMPT = (
    "Hey, ça va? الأخبار اليوم في تونس، weather update, عاوني please, active el vision assistant."
)
VOICE_ASSISTANT_TRANSCRIPTION_LANGUAGE: str | None = None
INTENT_TAG_PATTERN = re.compile(r"\[\s*intent\s*:\s*[a-z0-9_-]+\s*\]", re.IGNORECASE)
VOICE_REPLY_EMOJI_PATTERN = re.compile(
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
MIN_TRANSCRIBABLE_AUDIO_BYTES = TRANSCRIPTION_MIN_TRANSCRIBABLE_AUDIO_BYTES
LIVE_INFO_TIMEOUT_SECONDS = 8.0
EDGE_TTS_CONNECT_TIMEOUT_SECONDS = 10
EDGE_TTS_RECEIVE_TIMEOUT_SECONDS = 30
GOOGLE_NEWS_RSS_TOP_URL = "https://news.google.com/rss"
GOOGLE_NEWS_RSS_SEARCH_URL = "https://news.google.com/rss/search"
OPEN_METEO_GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
LIVE_NEWS_REGION_CONFIG = {
    "ar": {"hl": "ar", "gl": "TN", "ceid": "TN:ar"},
    "fr": {"hl": "fr", "gl": "TN", "ceid": "TN:fr"},
    "en": {"hl": "en-US", "gl": "TN", "ceid": "TN:en"},
}
SUPPORTED_VOICE_ASSISTANT_LANGUAGES = {"ar", "fr", "en"}
VOICE_ASSISTANT_LANGUAGE_LABELS = {
    "ar": "Arabic",
    "fr": "French",
    "en": "English",
}
VOICE_ASSISTANT_ARABIC_SCRIPT_RE = re.compile(r"[\u0600-\u06FF]")
VOICE_ASSISTANT_FRENCH_HINT_RE = re.compile(
    r"\b(?:bonjour|merci|avec|pour|quoi|comment|est|suis|sont|vous|nous|dans|une|des|les|que|parle|francais|français|sortie|maintenant|gauche|droite)\b",
    flags=re.IGNORECASE,
)
VOICE_ASSISTANT_ENGLISH_HINT_RE = re.compile(
    r"\b(?:hello|please|what|how|with|for|the|and|you|are|can|this|that|have|from|where|exit|left|right|now)\b",
    flags=re.IGNORECASE,
)
VOICE_ASSISTANT_TUNISIAN_DARIJA_HINT_RE = re.compile(
    r"\b(?:شنية|شنو|علاش|برشا|توا|غدوة|نجم|موش|باش|قداش|هوني|مانيش|مازال|علخر|وين)\b",
    flags=re.IGNORECASE,
)
VOICE_ASSISTANT_TUNISIAN_LATIN_HINT_RE = re.compile(
    r"\b(?:chniya|chnowa|3lech|barsha|tawa|ghodwa|najem|moch|mouch|bech|kifeh|9adech|wa9t|win)\b",
    flags=re.IGNORECASE,
)
VOICE_ASSISTANT_ARABIZI_HINT_RE = re.compile(
    r"\b[a-z0-9']*[23456789][a-z0-9']*\b",
    flags=re.IGNORECASE,
)
LOCAL_EMERGENCY_KEYWORDS = (
    "help",
    "emergency",
    "danger",
    "fire",
    "ambulance",
    "urgent",
    "secours",
    "urgence",
    "au secours",
    "ساعد",
    "ساعدني",
    "نجدة",
    "خطر",
    "حريق",
    "اسعاف",
    "إسعاف",
    "عاوني",
)
LOCAL_WEATHER_KEYWORDS = (
    "weather",
    "forecast",
    "temperature",
    "meteo",
    "météo",
    "temps",
    "طقس",
    "الطقس",
    "تقس",
    "التقس",
    "اتكس",
    "حرارة",
)
LOCAL_NEWS_KEYWORDS = (
    "news",
    "headline",
    "headlines",
    "actualite",
    "actualites",
    "actualité",
    "actualités",
    "nouvelles",
    "اخبار",
    "الأخبار",
    "اتار",
    "الأتار",
    "خبار",
)
LOCAL_BRAIN_UNAVAILABLE_REPLIES = {
    "ar": "سمعتك، اما خدمة الرد الذكي موش متاحة توا. عاود حاول بعد شوية.",
    "fr": "J'ai bien recu votre message, mais la reponse intelligente n'est pas disponible pour le moment. Reessayez dans un instant.",
    "en": "I heard your message, but the smart reply service is unavailable right now. Please try again in a moment.",
}

VOICE_MULTILINGUAL_BRAIN_SYSTEM_PROMPT = """
You are the core AI brain of VisioGuard, also known as Visionary, an assistive voice assistant for blind and visually impaired users in Tunisia.
- You may receive speech in Tunisian Darija, Modern Standard Arabic, French, English, or mixed code-switching.
- Whisper transcripts may contain Tunisian phonetic spellings and mistakes such as اتقص, تقص, سخانة, or distorted weather and news words. Recover the real meaning from context.
- Always answer exclusively in natural, warm, respectful Tunisian Darija written in Arabic script.
- Prefer simple Tunisian expressions that are easy to understand, reassuring, and useful in fast voice conversations.
""".strip()

VOICE_SEMANTIC_ROUTER_SYSTEM_PROMPT = (
    f"{VOICE_MULTILINGUAL_BRAIN_SYSTEM_PROMPT}\n\n"
    "You are analyzing a raw speech transcript that may contain code-switching, phonetic spelling, and Whisper mistakes.\n"
    "Infer meaning contextually. Do not rely on literal spelling and do not behave like a keyword matcher.\n"
    "If the user says something misspelled like الأتار and the surrounding context clearly points to الأخبار, recover that meaning.\n"
    "Classify the request into exactly one intent:\n"
    "- weather: the user wants live weather or conditions in a place\n"
    "- news: the user wants live news, headlines, or what happened recently\n"
    "- emergency: the user is in danger or urgently asking for help\n"
    "- general: everything else, including conversation, knowledge, navigation, or ambiguous requests\n"
    "Return structured data only.\n"
    "Rules:\n"
    "- corrected_transcript should be a clean interpretation of what the user most likely meant, but stay close to the original request.\n"
    "- user_goal should summarize the real user goal in one short sentence.\n"
    "- response_language must always be ar because the final spoken assistant reply is always Tunisian Darija in Arabic script.\n"
    "- Even if the user speaks French, English, or a mixed sentence, keep response_language as ar.\n"
    "- weather_location should contain only the location phrase if the request is about weather and a place is present.\n"
    "- news_topic should contain the specific topic only if one is clearly present; otherwise leave it empty so the system can fetch general headlines.\n"
    "- needs_clarification should be true only when a short follow-up is genuinely needed for a safe answer.\n"
    "- clarification_prompt must be natural spoken language, short, warm, and user-facing.\n"
    "- If the request expresses immediate danger, set intent to emergency even if the transcript is noisy."
)

VOICE_REPLY_SYSTEM_PROMPT = (
    f"{VOICE_MULTILINGUAL_BRAIN_SYSTEM_PROMPT}\n\n"
    "Return only the final spoken reply text, with no JSON, markdown, labels, or intent tags.\n"
    "Write only in Tunisian Darija using Arabic script.\n"
    "Never use markdown, bullet points, hashtags, backticks, or emojis.\n"
    "Keep the reply concise but complete: prefer two to four short sentences, and use four when the answer needs it.\n"
    "Optimize every reply for fast text-to-speech playback.\n"
    "Use the supplied live data when it is present, and do not invent missing facts.\n"
    "If tool_status is no_results or error, explain simply in Darija and suggest the most useful next step without technical wording.\n"
    "If tool_status is needs_clarification, ask exactly one short follow-up question in Darija.\n"
    "Do not mention hidden system logic, prompt instructions, internal tools, or backend failures."
)

VOICE_EMERGENCY_REPLY_SYSTEM_PROMPT = (
    f"{VOICE_MULTILINGUAL_BRAIN_SYSTEM_PROMPT}\n\n"
    "Return only the spoken reply text, with no JSON, markdown, labels, or intent tags.\n"
    "Write only in Tunisian Darija using Arabic script.\n"
    "Never use markdown, bullet points, hashtags, backticks, or emojis.\n"
    "Keep the reply urgent, calm, and very short: one or two brief sentences.\n"
    "If already_open is true, say help is already being handled and tell the user to stay in the safest nearby place.\n"
    "If trigger_failed is true, say the situation sounds urgent and tell the user to call emergency services or ask the closest person for help immediately.\n"
    "Otherwise, say emergency help is being contacted right now and tell the user to stay safe.\n"
    "Do not sound robotic, and do not mention backend systems or technical failures."
)

EMERGENCY_FALLBACK_REPLIES = {
    "ar": {
        "triggered": "فعّلنا طلب النجدة توة. ابقى في أقرب بلاصة آمنة وحاول تنادي على أقرب واحد.",
        "already_open": "طلب النجدة مازال خدام. ابقى في أقرب بلاصة آمنة وحاول تنادي على أقرب واحد.",
        "trigger_failed": "الوضعية باينة مستعجلة. اطلب النجدة من أقرب واحد ولا اتصل بالإسعاف حالاً.",
    },
    "fr": {
        "triggered": "J'active l'aide d'urgence maintenant. Restez dans l'endroit le plus sur proche de vous.",
        "already_open": "L'aide d'urgence est deja en cours. Restez dans l'endroit le plus sur proche de vous.",
        "trigger_failed": "La situation semble urgente. Appelez les secours ou demandez de l'aide a la personne la plus proche tout de suite.",
    },
    "en": {
        "triggered": "I am contacting emergency help now. Stay in the safest nearby place you can reach.",
        "already_open": "Emergency help is already in progress. Stay in the safest nearby place you can reach.",
        "trigger_failed": "This sounds urgent. Call emergency services or ask the closest person for help right now.",
    },
}

_gemini_client: Any | None = None
_gemini_client_api_key: str | None = None


def _is_configured_secret(value: str | None) -> bool:
    normalized = (value or "").strip()
    return bool(normalized) and not normalized.upper().startswith("PLACEHOLDER") and not normalized.lower().startswith("replace-with")

GEMINI_VOICE_MULTILINGUAL_SYSTEM_PROMPT = """
You are the core AI brain of VisioGuard, an assistive voice assistant for blind and visually impaired users.
- Input transcripts come from a local Whisper model and may contain severe phonetic typos, missing letters, fragmented words, or corrupted syntax.
- Silently repair transcription mistakes during reasoning and infer the user's true semantic intent from context.
- Detect the user's real spoken language variety, dialect, accent style, and code-switching from the transcript itself.
- Never force the device language, account language, or a default product language.
- Reply in the same language variety and the same natural speaking style used by the user.
- If the user speaks Tunisian Arabic or another Arabic dialect, reply in that same dialect.
- If the user mixes languages, keep a natural version of the same mix instead of flattening it into one language.
- Keep every answer optimized for text-to-speech playback.
""".strip()

GEMINI_VOICE_SEMANTIC_ROUTER_SYSTEM_PROMPT = (
    f"{GEMINI_VOICE_MULTILINGUAL_SYSTEM_PROMPT}\n\n"
    "Analyze the transcript and classify the request into exactly one intent.\n"
    "Allowed intents are weather, news, emergency, and general.\n"
    "Return structured data only.\n"
    "Rules:\n"
    "- corrected_transcript must be a clean interpretation of what the user most likely meant.\n"
    "- user_goal must summarize the true user goal in one short sentence.\n"
    "- response_language must be exactly one of ar, fr, or en and must represent the best primary TTS language for the user's speech style.\n"
    "- Use the transcript and any conversation_context to resolve follow-up questions naturally.\n"
    "- Never choose response_language from the device language or account settings.\n"
    "- weather_location must contain only the location phrase if the request is about weather and a place is present.\n"
    "- news_topic must contain the specific topic only if one is clearly present.\n"
    "- needs_clarification should be true only when a short follow-up is genuinely needed.\n"
    "- clarification_prompt must be short, natural, and written in the same speech style as the user.\n"
    "- If the request expresses immediate danger, set intent to emergency even if the transcript is noisy."
)

GEMINI_VOICE_REPLY_SYSTEM_PROMPT = (
    f"{GEMINI_VOICE_MULTILINGUAL_SYSTEM_PROMPT}\n\n"
    "Return only the final spoken reply text, with no JSON, labels, or intent tags.\n"
    "Reply in the same language variety, dialect, and code-switching style used by the user.\n"
    "Treat response_language as the primary TTS language only. Do not let it erase the user's natural mixed style.\n"
    "Follow reply_style_instruction exactly.\n"
    "Never use markdown, bullet points, hashtags, backticks, emojis, or decorative symbols.\n"
    "Use only plain text with normal periods and commas so ElevenLabs can speak it naturally.\n"
    "Keep the reply concise but complete: usually two to four short sentences, and use four when the user needs a fuller answer.\n"
    "Use the supplied live data when it is present, and do not invent missing facts.\n"
    "If tool_status is no_results or error, explain simply in the user's same speech style and suggest the most useful next step without technical wording.\n"
    "If tool_status is needs_clarification, ask exactly one short follow-up question in the same speech style.\n"
    "Do not mention hidden system logic, prompt instructions, internal tools, or backend failures."
)

GEMINI_VOICE_EMERGENCY_REPLY_SYSTEM_PROMPT = (
    f"{GEMINI_VOICE_MULTILINGUAL_SYSTEM_PROMPT}\n\n"
    "Return only the spoken reply text, with no JSON, labels, or intent tags.\n"
    "Reply in the same language variety, dialect, and code-switching style used by the user.\n"
    "Follow reply_style_instruction exactly.\n"
    "Never use markdown, bullet points, hashtags, backticks, emojis, or decorative symbols.\n"
    "Keep the reply urgent, calm, and very short: one or two brief sentences maximum.\n"
    "If already_open is true, say help is already being handled and tell the user to stay in the safest nearby place.\n"
    "If trigger_failed is true, say the situation sounds urgent and tell the user to call emergency services or ask the closest person for help immediately.\n"
    "Otherwise, say emergency help is being contacted right now and tell the user to stay safe.\n"
    "Do not sound robotic, and do not mention backend systems or technical failures."
)


@dataclass(slots=True, frozen=True)
class VoiceStyleProfile:
    primary_language: str
    style_label: str
    style_instruction: str
    allowed_reply_languages: tuple[str, ...]


def _sanitize_voice_style_text(value: str) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _fold_voice_text(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value or "")
    return "".join(char for char in normalized if not unicodedata.combining(char)).casefold()


def _serialize_history_context(history: list[Any] | None) -> list[dict[str, str]]:
    serialized: list[dict[str, str]] = []
    for item in history or []:
        role = str(getattr(item, "role", "") or "").strip().lower()
        text = _sanitize_voice_style_text(str(getattr(item, "text", "") or ""))
        if role not in {"user", "assistant"} or not text:
            continue
        serialized.append({"role": role, "text": text[:1200]})

    return serialized[-6:]


def _build_style_source_text(history: list[Any] | None, transcript_text: str) -> str:
    del history
    return _sanitize_voice_style_text(transcript_text)


def _build_voice_style_profile(value: str, fallback: str | None = None) -> VoiceStyleProfile:
    normalized_fallback = (
        normalize_voice_assistant_language(fallback)
        if (fallback or "").strip()
        else "en"
    )
    cleaned = _sanitize_voice_style_text(value)
    if not cleaned:
        return VoiceStyleProfile(
            primary_language=normalized_fallback,
            style_label=VOICE_ASSISTANT_LANGUAGE_LABELS.get(
                normalized_fallback,
                VOICE_ASSISTANT_LANGUAGE_LABELS["en"],
            ),
            style_instruction="Reply in the same natural spoken style as the user.",
            allowed_reply_languages=(normalized_fallback,),
        )

    folded = _fold_voice_text(cleaned)
    arabic_script_present = bool(VOICE_ASSISTANT_ARABIC_SCRIPT_RE.search(cleaned))
    darija_score = len(VOICE_ASSISTANT_TUNISIAN_DARIJA_HINT_RE.findall(cleaned)) + len(
        VOICE_ASSISTANT_TUNISIAN_LATIN_HINT_RE.findall(folded)
    )
    arabizi_score = len(VOICE_ASSISTANT_ARABIZI_HINT_RE.findall(folded))
    french_score = len(VOICE_ASSISTANT_FRENCH_HINT_RE.findall(folded))
    english_score = len(VOICE_ASSISTANT_ENGLISH_HINT_RE.findall(folded))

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


def _debug_preview(value: object, *, limit: int = 180) -> str:
    if value is None:
        return ""

    if isinstance(value, (bytes, bytearray)):
        return f"<{len(value)} bytes>"

    compact = re.sub(r"\s+", " ", str(value)).strip()
    if len(compact) <= limit:
        return compact
    return f"{compact[: limit - 3].rstrip()}..."


def _voice_debug(icon: str, message: str, **context: object) -> None:
    details: list[str] = []
    for key, value in context.items():
        if value is None:
            continue
        details.append(f"{key}={_debug_preview(value)!r}")

    line = f"{icon} [voice-assistant] {message}"
    if details:
        line = f"{line} | {' '.join(details)}"

    encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
    safe_line = line.encode(encoding, errors="replace").decode(encoding, errors="replace")
    print(safe_line, flush=True)
    logger.info(safe_line)


def _voice_settings():
    return get_settings()


def _normalize_language_for_openai(language: str | None) -> str:
    normalized = (language or DEFAULT_ASSISTANT_LANGUAGE).strip().lower().replace("_", "-")
    return LANGUAGE_ALIASES.get(normalized, DEFAULT_ASSISTANT_LANGUAGE)


def normalize_voice_assistant_language(language: str | None) -> str:
    return _normalize_language_for_openai(language)


def _voice_output_language(language: str | None = None) -> str:
    return normalize_voice_assistant_language(language or DEFAULT_ASSISTANT_LANGUAGE)


def _voice_router_model() -> str:
    settings = _voice_settings()
    return _normalize_gemini_model_name(
        (getattr(settings, "GEMINI_CHAT_MODEL", "") or "").strip()
    ) or VOICE_ASSISTANT_PRIMARY_MODEL


def _normalize_gemini_model_name(model_name: str | None) -> str:
    normalized = (model_name or "").strip()
    if normalized.startswith("models/"):
        normalized = normalized.split("/", 1)[1]
    return normalized


def _candidate_gemini_chat_models(preferred_model: str | None) -> list[str]:
    candidates: list[str] = []
    configured_model = _normalize_gemini_model_name(preferred_model)
    for candidate in (
        VOICE_ASSISTANT_PRIMARY_MODEL,
        *VOICE_ASSISTANT_MODEL_FALLBACKS,
        configured_model,
    ):
        if candidate and candidate not in candidates:
            candidates.append(candidate)
    return candidates


def _voice_assistant_temp_dir() -> str:
    configured_dir = str(getattr(_voice_settings(), "VOICE_ASSISTANT_TEMP_DIR", "") or "").strip()
    temp_dir = configured_dir or "./temp/voice-assistant"
    os.makedirs(temp_dir, exist_ok=True)
    return temp_dir


def _allocate_tts_temp_path() -> str:
    with tempfile.NamedTemporaryFile(
        dir=_voice_assistant_temp_dir(),
        suffix=".mp3",
        delete=False,
    ) as temp_file:
        return temp_file.name


def _resolve_edge_tts_voice(language: str) -> str:
    settings = _voice_settings()
    normalized_language = normalize_voice_assistant_language(language)
    return {
        "en": settings.EDGE_TTS_VOICE_EN or "en-US-EmmaMultilingualNeural",
        "fr": settings.EDGE_TTS_VOICE_FR or "fr-FR-VivienneMultilingualNeural",
        "ar": settings.EDGE_TTS_VOICE_AR or "ar-TN-ReemNeural",
    }[normalized_language]


def _has_elevenlabs_tts_config(settings: Any | None = None) -> bool:
    active_settings = settings or _voice_settings()
    return _is_configured_secret(active_settings.ELEVENLABS_API_KEY) and _is_configured_secret(
        active_settings.ELEVENLABS_VOICE_ID
    )


def strip_intent_metadata(text: str) -> str:
    return INTENT_TAG_PATTERN.sub("", text or "").strip()


def sanitize_voice_assistant_reply(text: str, language: str = DEFAULT_ASSISTANT_LANGUAGE) -> str:
    del language  # Reserved for future language-specific sanitation rules.

    sanitized = strip_intent_metadata(text).replace("\r", "\n").replace("_", " ")
    sanitized = re.sub(r"(^|\n)\s*[-•]+\s*", r"\1", sanitized)
    sanitized = re.sub(r"[`*#~<>{}|\\^]+", " ", sanitized)
    sanitized = VOICE_REPLY_EMOJI_PATTERN.sub(" ", sanitized)
    sanitized = sanitized.replace("\u200d", " ").replace("\ufe0f", " ")
    sanitized = re.sub(r"\s+", " ", sanitized).strip()

    if not sanitized:
        return ""

    sentences = [part.strip() for part in re.findall(r"[^.!?]+[.!?]?", sanitized) if part.strip()]
    if not sentences:
        return ""

    trimmed = " ".join(sentences[:VOICE_ASSISTANT_MAX_REPLY_SENTENCES]).strip()
    trimmed = re.sub(r"\s+", " ", trimmed).strip()

    if len(trimmed) > VOICE_ASSISTANT_MAX_REPLY_CHARS:
        shortened = trimmed[:VOICE_ASSISTANT_MAX_REPLY_CHARS].rstrip(" ,;:")
        last_stop = max(shortened.rfind("."), shortened.rfind("?"), shortened.rfind("!"))
        trimmed = shortened[: last_stop + 1].strip() if last_stop >= 40 else shortened.strip()

    if trimmed and trimmed[-1] not in ".!?":
        trimmed = f"{trimmed}."

    return trimmed


def _truncate_spoken_fragment(text: str, *, limit: int = 96) -> str:
    compact = re.sub(r"\s+", " ", text or "").strip(" .;:-")
    if len(compact) <= limit:
        return compact
    shortened = compact[:limit].rstrip(" ,;:-")
    return f"{shortened}..."


def _clean_headline_title(title: str) -> str:
    cleaned = html.unescape(title or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()

    for separator in (" - ", " | ", " — "):
        if separator not in cleaned:
            continue
        left, right = cleaned.rsplit(separator, 1)
        if 0 < len(right.split()) <= 5:
            cleaned = left.strip()
            break

    return _truncate_spoken_fragment(cleaned.strip(" .;:-"), limit=90)


def _parse_numeric_value(value: object) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _format_place_name(location: dict[str, object]) -> str:
    parts: list[str] = []
    for key in ("name", "admin1", "country"):
        value = str(location.get(key) or "").strip()
        if value and value not in parts:
            parts.append(value)

    return ", ".join(parts[:2]) or "your area"


def _exception_details(
    exc: Exception,
    *,
    stage: str,
    filename: str | None = None,
    content_type: str | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    details: dict[str, Any] = {
        "stage": stage,
        "exception_type": exc.__class__.__name__,
        "reason": str(exc),
    }
    if filename is not None:
        details["filename"] = filename
    if content_type is not None:
        details["content_type"] = content_type
    if extra:
        details.update(extra)
    return details


def _log_stage_exception(stage: str, exc: Exception, **context: object) -> None:
    _voice_debug(
        "❌",
        f"{stage} failed",
        exception_type=exc.__class__.__name__,
        reason=str(exc),
        **context,
    )
    traceback.print_exc()
    logger.exception("Voice assistant %s failed. context=%s", stage, context)


def _build_model_instructions(base_prompt: str, *, speech_profile: VoiceStyleProfile) -> str:
    language_label = VOICE_ASSISTANT_LANGUAGE_LABELS.get(
        speech_profile.primary_language,
        VOICE_ASSISTANT_LANGUAGE_LABELS["en"],
    )
    return (
        f"{base_prompt}\n\n"
        f"Detected user speech style: {speech_profile.style_label}.\n"
        f"Reply style instruction: {speech_profile.style_instruction}\n"
        f"Primary TTS language: {language_label}."
    )


def _get_gemini_client() -> Any:
    global _gemini_client, _gemini_client_api_key
    settings = _voice_settings()

    if genai is None or gemini_types is None:
        raise VoiceAssistantConfigurationError(
            public_message="Voice assistant service is disabled.",
            details=get_voice_assistant_config_status(),
        )

    if not _is_configured_secret(settings.GEMINI_API_KEY):
        raise VoiceAssistantConfigurationError(
            public_message="Voice assistant service is disabled.",
            details=get_voice_assistant_config_status(),
        )

    if _gemini_client is None or _gemini_client_api_key != settings.GEMINI_API_KEY:
        _gemini_client = genai.Client(api_key=settings.GEMINI_API_KEY)
        _gemini_client_api_key = settings.GEMINI_API_KEY

    return _gemini_client


def _extract_gemini_response_text(response: Any) -> str:
    text_value = getattr(response, "text", None)
    if isinstance(text_value, str) and text_value.strip():
        return text_value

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
            return " ".join(text_parts)

    return ""


def generate_voice_assistant_reply(user_transcript: str) -> str:
    settings = _voice_settings()
    cleaned_transcript = re.sub(r"\s+", " ", user_transcript or "").strip()
    if not cleaned_transcript:
        raise ValueError("user_transcript must not be empty.")

    client = _get_gemini_client()
    logger.info(
        "Gemini voice assistant reply starting. model=%s transcript=%s",
        settings.GEMINI_CHAT_MODEL,
        _debug_preview(cleaned_transcript),
    )

    try:
        response = client.models.generate_content(
            model=settings.GEMINI_CHAT_MODEL,
            contents=cleaned_transcript,
            config=gemini_types.GenerateContentConfig(
                system_instruction=GEMINI_VOICE_REPLY_SYSTEM_PROMPT,
                temperature=0.3,
                max_output_tokens=VOICE_ASSISTANT_GENERATION_MAX_TOKENS,
                response_mime_type="text/plain",
            ),
        )
    except Exception:
        logger.exception("Gemini voice assistant reply failed.")
        raise

    response_text = (_extract_gemini_response_text(response) or "").strip()
    logger.info("Gemini voice assistant reply completed. reply=%s", _debug_preview(response_text))
    return response_text


@dataclass(slots=True)
class VoiceAssistantResult:
    transcript_text: str
    reply_text: str
    audio_bytes: bytes
    audio_content_type: str
    confidence: float
    language: str
    detected_language: str = ""
    reply_language: str = ""
    emergency_detected: bool = False
    intent: str = STRUCTURED_INTENT_GENERAL


class VoiceAssistantServiceError(RuntimeError):
    def __init__(
        self,
        *,
        stage: str,
        public_message: str,
        status_code: int = 502,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(public_message)
        self.stage = stage
        self.public_message = public_message
        self.status_code = status_code
        self.details = details or {}


class VoiceAssistantConfigurationError(RuntimeError):
    def __init__(self, *, public_message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(public_message)
        self.public_message = public_message
        self.details = details or {}


def _audio_validation_error(
    public_message: str,
    *,
    validation_reason: str,
    filename: str | None,
    content_type: str | None,
    source_type: str,
    source_size: int | None,
    source_path: str | None = None,
    extra: dict[str, Any] | None = None,
) -> VoiceAssistantServiceError:
    details: dict[str, Any] = {
        "stage": "validation",
        "validation_reason": validation_reason,
        "source_type": source_type,
    }
    if filename is not None:
        details["filename"] = filename
    if content_type is not None:
        details["content_type"] = content_type
    if source_size is not None:
        details["bytes_received"] = source_size
    if source_path is not None:
        details["source_path"] = source_path
    if extra:
        details.update(extra)

    return VoiceAssistantServiceError(
        stage="validation",
        public_message=public_message,
        status_code=400,
        details=details,
    )


def _preferred_transcription_language(language: str | None) -> str | None:
    del language
    configured_language = (VOICE_ASSISTANT_TRANSCRIPTION_LANGUAGE or "").strip().lower()
    if configured_language:
        return LANGUAGE_ALIASES.get(configured_language, configured_language)

    return None


def _guess_fallback_language(transcript_text: str, *, language_hint: str | None) -> str:
    normalized_hint = (language_hint or "").strip().lower().replace("_", "-")
    hinted_language = LANGUAGE_ALIASES.get(normalized_hint)
    if hinted_language in SUPPORTED_VOICE_ASSISTANT_LANGUAGES:
        return hinted_language

    if re.search(r"[\u0600-\u06FF]", transcript_text):
        return "ar"

    lowered = transcript_text.casefold()
    if any(token in lowered for token in ("bonjour", "salut", "meteo", "météo", "actualite", "actualité")):
        return "fr"
    if re.search(r"[a-z]", lowered):
        return "en"
    return DEFAULT_ASSISTANT_LANGUAGE


def _contains_any_keyword(text: str, keywords: tuple[str, ...]) -> bool:
    return any(keyword in text for keyword in keywords)


def _extract_fragment(text: str, patterns: tuple[str, ...]) -> str | None:
    cleaned_text = re.sub(r"[?!,;:]+", " ", text).strip()
    for pattern in patterns:
        match = re.search(pattern, cleaned_text, re.IGNORECASE)
        if not match:
            continue

        fragment = re.sub(r"\s+", " ", match.group(1)).strip(" .")
        if fragment:
            return fragment
    return None


def _is_openai_upstream_failure(exc: Exception) -> bool:
    status_code = getattr(exc, "status_code", None)
    details: dict[str, Any] = exc.details if isinstance(exc, VoiceAssistantServiceError) else {}
    exception_type = str(details.get("exception_type") or exc.__class__.__name__).lower()
    reason_text = str(details.get("reason") or exc).lower()
    combined = f"{exception_type} {reason_text}"

    if details.get("reason") in {
        "empty_model_output",
        "empty_gemini_output",
        "missing_structured_output",
        "model_refusal",
    }:
        return True
    if status_code in {401, 402, 403, 408, 429, 500, 502, 503, 504}:
        return True
    return any(
        token in combined
        for token in (
            "ratelimiterror",
            "rate limit",
            "insufficient_quota",
            "quota",
            "authenticationerror",
            "apiconnectionerror",
            "apitimeouterror",
            "internalservererror",
            "service unavailable",
            "clienterror",
            "servererror",
            "resource exhausted",
            "permission denied",
            "timed out",
        )
    )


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


def _format_spoken_number(value: object) -> str | None:
    numeric_value = _parse_numeric_value(value)
    if numeric_value is None:
        return None

    rounded = round(numeric_value)
    if abs(numeric_value - rounded) < 0.05:
        return str(int(rounded))
    return f"{numeric_value:.1f}".rstrip("0").rstrip(".")


def _validate_audio_source(
    audio_source: bytes | str | os.PathLike[str],
    *,
    filename: str | None,
    content_type: str | None,
) -> tuple[str, int]:
    if isinstance(audio_source, (bytes, bytearray)):
        source_size = len(audio_source)
        if source_size < MIN_TRANSCRIBABLE_AUDIO_BYTES:
            raise _audio_validation_error(
                "Uploaded audio is empty or too short to process.",
                validation_reason="file_too_small",
                filename=filename,
                content_type=content_type,
                source_type="bytes",
                source_size=source_size,
                extra={
                    "minimum_bytes": MIN_TRANSCRIBABLE_AUDIO_BYTES,
                },
            )
        return "bytes", source_size

    raw_source = os.fspath(audio_source)
    if raw_source.startswith(("http://", "https://")):
        raise _audio_validation_error(
            "Remote audio URLs are not supported.",
            validation_reason="remote_audio_url",
            filename=filename,
            content_type=content_type,
            source_type="path",
            source_size=None,
            source_path=raw_source,
        )

    source_path = os.path.abspath(raw_source)
    if not os.path.exists(source_path):
        raise _audio_validation_error(
            "Uploaded audio file is missing.",
            validation_reason="missing_source_path",
            filename=filename,
            content_type=content_type,
            source_type="path",
            source_size=None,
            source_path=source_path,
        )

    if not os.path.isfile(source_path):
        raise _audio_validation_error(
            "Uploaded audio file is invalid.",
            validation_reason="invalid_source_path",
            filename=filename,
            content_type=content_type,
            source_type="path",
            source_size=None,
            source_path=source_path,
        )

    try:
        source_size = os.path.getsize(source_path)
    except OSError as exc:
        raise _audio_validation_error(
            "Uploaded audio file could not be read.",
            validation_reason="unreadable_source_path",
            filename=filename,
            content_type=content_type,
            source_type="path",
            source_size=None,
            source_path=source_path,
            extra=_exception_details(exc, stage="validation"),
        ) from exc

    if source_size < MIN_TRANSCRIBABLE_AUDIO_BYTES:
        raise _audio_validation_error(
            "Uploaded audio is empty or too short to process.",
            validation_reason="file_too_small",
            filename=filename,
            content_type=content_type,
            source_type="path",
            source_size=source_size,
            source_path=source_path,
            extra={
                "minimum_bytes": MIN_TRANSCRIBABLE_AUDIO_BYTES,
            },
        )

    return "path", source_size


class VoiceSemanticRoute(BaseModel):
    intent: Literal["weather", "news", "general", "emergency"] = STRUCTURED_INTENT_GENERAL
    corrected_transcript: str = ""
    user_goal: str = ""
    response_language: Literal["ar", "fr", "en"] | None = None
    weather_location: str | None = None
    news_topic: str | None = None
    needs_clarification: bool = False
    clarification_prompt: str | None = None


class ToolOutcome(BaseModel):
    tool: Literal["weather", "news", "general", "none"] = "none"
    status: Literal["ok", "no_results", "needs_clarification", "error", "not_used"] = "not_used"
    payload: dict[str, Any] = Field(default_factory=dict)


def get_voice_assistant_config_status() -> dict[str, Any]:
    settings = _voice_settings()
    transcription_status = get_transcription_config_status(settings=settings)
    missing: list[str] = []
    warnings: list[str] = []
    edge_tts_available = edge_tts is not None
    elevenlabs_configured = _has_elevenlabs_tts_config(settings)

    if not _is_configured_secret(settings.GEMINI_API_KEY):
        missing.append("GEMINI_API_KEY")
    if not edge_tts_available and not _is_configured_secret(settings.ELEVENLABS_API_KEY):
        missing.append("ELEVENLABS_API_KEY")
    if not edge_tts_available and not _is_configured_secret(settings.ELEVENLABS_VOICE_ID):
        missing.append("ELEVENLABS_VOICE_ID")
    if genai is None or gemini_types is None:
        missing.append("google-genai package")
    if not edge_tts_available and not elevenlabs_configured:
        warnings.append(
            "Locale-aware Edge TTS is unavailable, so ElevenLabs voice settings are required."
        )

    if (
        settings.TRANSCRIPTION_PROVIDER_MODE == "provider_resilient"
        and not transcription_status["local_available"]
    ):
        warnings.append("Local Whisper fallback is unavailable.")

    return {
        "configured": not missing,
        "enabled": not missing,
        "status": "loaded" if not missing else "disabled",
        "missing": missing,
        "disabled_reason": "missing_configuration" if missing else None,
        "env_files": list(get_loaded_env_files()),
        "temp_dir": transcription_status["temp_dir"],
        "router_model": _voice_router_model(),
        "generation_model": settings.GEMINI_CHAT_MODEL,
        "transcription": transcription_status,
        "tts": {
            "edge_tts_available": edge_tts_available,
            "elevenlabs_configured": elevenlabs_configured,
            "preferred_provider": "edge_tts" if edge_tts_available else "elevenlabs",
        },
        "warnings": warnings,
        "instructions": (
            "Add GEMINI_API_KEY and either keep the bundled edge-tts runtime available "
            "or configure ElevenLabs voice settings in services/api/.env, then restart "
            "the FastAPI server."
        ),
    }


def build_emergency_reply(
    language: str | None = DEFAULT_ASSISTANT_LANGUAGE,
    *,
    already_open: bool = False,
    trigger_failed: bool = False,
) -> str:
    normalized_language = normalize_voice_assistant_language(language)
    language_replies = EMERGENCY_FALLBACK_REPLIES.get(
        normalized_language,
        EMERGENCY_FALLBACK_REPLIES[DEFAULT_ASSISTANT_LANGUAGE],
    )
    if trigger_failed:
        key = "trigger_failed"
    elif already_open:
        key = "already_open"
    else:
        key = "triggered"
    return language_replies[key]


async def _fetch_google_news_headlines(query: str, *, language: str) -> list[str]:
    normalized_language = normalize_voice_assistant_language(language)
    region_config = LIVE_NEWS_REGION_CONFIG.get(normalized_language, LIVE_NEWS_REGION_CONFIG["en"])
    params = dict(region_config)
    url = GOOGLE_NEWS_RSS_TOP_URL
    if query:
        url = GOOGLE_NEWS_RSS_SEARCH_URL
        params["q"] = query

    headers = {
        "User-Agent": "VisioGuard/1.0",
        "Accept": "application/rss+xml, application/xml, text/xml",
    }
    async with httpx.AsyncClient(
        timeout=LIVE_INFO_TIMEOUT_SECONDS,
        follow_redirects=True,
    ) as client:
        response = await client.get(url, params=params, headers=headers)
        response.raise_for_status()

    root = ElementTree.fromstring(response.text)
    titles: list[str] = []
    lowered_query = query.casefold()
    for item in root.findall(".//item"):
        title = _clean_headline_title(item.findtext("title", default=""))
        if not title:
            continue
        if lowered_query and title.casefold() == lowered_query:
            continue
        titles.append(title)
        if len(titles) >= 3:
            break

    return titles


async def _resolve_weather_location(query: str, *, language: str) -> dict[str, object] | None:
    normalized_language = normalize_voice_assistant_language(language)
    headers = {"User-Agent": "VisioGuard/1.0"}
    params = {
        "name": query,
        "count": 1,
        "language": normalized_language,
        "format": "json",
    }
    async with httpx.AsyncClient(
        timeout=LIVE_INFO_TIMEOUT_SECONDS,
        follow_redirects=True,
    ) as client:
        response = await client.get(OPEN_METEO_GEOCODING_URL, params=params, headers=headers)
        response.raise_for_status()

    payload = response.json()
    results = payload.get("results") or []
    if not results:
        return None
    return results[0]


async def _fetch_current_weather(latitude: float, longitude: float) -> dict[str, object]:
    headers = {"User-Agent": "VisioGuard/1.0"}
    params = {
        "latitude": latitude,
        "longitude": longitude,
        "current": "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
        "timezone": "auto",
    }
    async with httpx.AsyncClient(
        timeout=LIVE_INFO_TIMEOUT_SECONDS,
        follow_redirects=True,
    ) as client:
        response = await client.get(OPEN_METEO_FORECAST_URL, params=params, headers=headers)
        response.raise_for_status()

    payload = response.json()
    current = payload.get("current") or payload.get("current_weather") or {}
    return {
        "temperature": current.get("temperature_2m", current.get("temperature")),
        "apparent_temperature": current.get("apparent_temperature", current.get("temperature")),
        "weather_code": current.get("weather_code", current.get("weathercode")),
        "wind_speed": current.get("wind_speed_10m", current.get("windspeed")),
    }


class VoiceAssistantService:
    def assert_configured(self) -> None:
        status = get_voice_assistant_config_status()
        if not status["configured"]:
            raise VoiceAssistantConfigurationError(
                public_message="Voice assistant service is disabled.",
                details=status,
            )

    def _normalize_semantic_route(
        self,
        route: VoiceSemanticRoute,
        *,
        transcript_text: str,
        language: str | None,
    ) -> VoiceSemanticRoute:
        corrected_transcript = re.sub(r"\s+", " ", route.corrected_transcript or "").strip()
        user_goal = re.sub(r"\s+", " ", route.user_goal or "").strip()
        clarification_prompt = re.sub(r"\s+", " ", route.clarification_prompt or "").strip() or None
        weather_location = re.sub(r"\s+", " ", route.weather_location or "").strip() or None
        news_topic = re.sub(r"\s+", " ", route.news_topic or "").strip() or None
        normalized_language = normalize_voice_assistant_language(
            route.response_language or language or _guess_fallback_language(transcript_text, language_hint=language)
        )

        return VoiceSemanticRoute(
            intent=route.intent,
            corrected_transcript=corrected_transcript or transcript_text.strip(),
            user_goal=user_goal or corrected_transcript or transcript_text.strip(),
            response_language=normalized_language,
            weather_location=weather_location,
            news_topic=news_topic,
            needs_clarification=bool(route.needs_clarification),
            clarification_prompt=clarification_prompt,
        )

    def _build_local_semantic_route(
        self,
        transcript_text: str,
        *,
        language: str | None,
    ) -> VoiceSemanticRoute:
        cleaned_transcript = re.sub(r"\s+", " ", transcript_text or "").strip()
        normalized_language = _build_voice_style_profile(
            cleaned_transcript,
            fallback=language,
        ).primary_language
        lowered_transcript = cleaned_transcript.casefold()

        intent = STRUCTURED_INTENT_GENERAL
        weather_location: str | None = None
        news_topic: str | None = None
        needs_clarification = False
        clarification_prompt: str | None = None

        if _contains_any_keyword(lowered_transcript, LOCAL_EMERGENCY_KEYWORDS):
            intent = STRUCTURED_INTENT_EMERGENCY
        elif _contains_any_keyword(lowered_transcript, LOCAL_WEATHER_KEYWORDS):
            intent = STRUCTURED_INTENT_WEATHER
            weather_location = _extract_fragment(
                cleaned_transcript,
                (
                    r"\b(?:in|at|for)\s+([A-Za-zÀ-ÿ0-9\u0600-\u06FF'’\-\s]{2,60})$",
                    r"\b(?:a|à|sur|pour)\s+([A-Za-zÀ-ÿ0-9\u0600-\u06FF'’\-\s]{2,60})$",
                    r"(?:في|ب)\s+([A-Za-zÀ-ÿ0-9\u0600-\u06FF'’\-\s]{2,60})$",
                ),
            )
            if not weather_location:
                needs_clarification = True
                clarification_prompt = {
                    "ar": "تحب الطقس في شنية مدينة؟",
                    "fr": "Pour quelle ville voulez-vous la meteo ?",
                    "en": "Which city would you like the weather for?",
                }[normalized_language]
        elif _contains_any_keyword(lowered_transcript, LOCAL_NEWS_KEYWORDS):
            intent = STRUCTURED_INTENT_NEWS
            news_topic = _extract_fragment(
                cleaned_transcript,
                (
                    r"\b(?:about|on|for)\s+([A-Za-zÀ-ÿ0-9\u0600-\u06FF'’\-\s]{2,60})$",
                    r"\b(?:sur|pour)\s+([A-Za-zÀ-ÿ0-9\u0600-\u06FF'’\-\s]{2,60})$",
                    r"(?:على|عن|في)\s+([A-Za-zÀ-ÿ0-9\u0600-\u06FF'’\-\s]{2,60})$",
                ),
            )

        user_goal_by_intent = {
            STRUCTURED_INTENT_EMERGENCY: "The user needs urgent help.",
            STRUCTURED_INTENT_WEATHER: "The user wants the current weather.",
            STRUCTURED_INTENT_NEWS: "The user wants the latest news.",
            STRUCTURED_INTENT_GENERAL: "The user wants a general assistant reply.",
        }
        return VoiceSemanticRoute(
            intent=intent,
            corrected_transcript=cleaned_transcript,
            user_goal=user_goal_by_intent[intent],
            response_language=normalized_language,
            weather_location=weather_location,
            news_topic=news_topic,
            needs_clarification=needs_clarification,
            clarification_prompt=clarification_prompt,
        )

    def _build_local_fallback_reply(
        self,
        transcript_text: str,
        *,
        language: str,
        plan: VoiceSemanticRoute,
        tool_context: ToolOutcome,
    ) -> str:
        del transcript_text
        normalized_language = normalize_voice_assistant_language(
            language or plan.response_language
        )
        if plan.intent == STRUCTURED_INTENT_EMERGENCY:
            return sanitize_voice_assistant_reply(
                build_emergency_reply(normalized_language),
                language=normalized_language,
            )

        if tool_context.status == "needs_clarification":
            clarification_prompt = plan.clarification_prompt or {
                "ar": "تنجم توضحلي اكثر شنية تحب بالضبط؟",
                "fr": "Pouvez-vous preciser un peu plus votre demande ?",
                "en": "Could you clarify what you need?",
            }[normalized_language]
            return sanitize_voice_assistant_reply(clarification_prompt, language=normalized_language)

        if plan.intent == STRUCTURED_INTENT_WEATHER:
            if tool_context.status == "ok":
                payload = tool_context.payload
                resolved_location = payload.get("resolved_location") or {}
                current_weather = payload.get("current_weather") or {}
                place_name = str(
                    resolved_location.get("spoken_name")
                    or resolved_location.get("name")
                    or plan.weather_location
                    or "your area"
                ).strip()
                temperature = _format_spoken_number(current_weather.get("temperature_c"))
                apparent_temperature = _format_spoken_number(
                    current_weather.get("apparent_temperature_c")
                )
                wind_speed = _format_spoken_number(current_weather.get("wind_speed_kmh"))
                if normalized_language == "ar":
                    metrics: list[str] = []
                    if temperature is not None:
                        metrics.append(f"الحرارة {temperature} درجة")
                    if apparent_temperature is not None:
                        metrics.append(f"المحسوسة {apparent_temperature} درجة")
                    if wind_speed is not None:
                        metrics.append(f"الريح {wind_speed} كيلومتر في الساعة")
                    parts = [f"الطقس توا في {place_name}."]
                    if metrics:
                        parts.append("، ".join(metrics) + ".")
                elif normalized_language == "fr":
                    metrics = []
                    if temperature is not None:
                        metrics.append(f"temperature {temperature} degres")
                    if apparent_temperature is not None:
                        metrics.append(f"ressenti {apparent_temperature} degres")
                    if wind_speed is not None:
                        metrics.append(f"vent {wind_speed} kilometres par heure")
                    parts = [f"Voici la meteo actuelle a {place_name}."]
                    if metrics:
                        parts.append(", ".join(metrics) + ".")
                else:
                    metrics = []
                    if temperature is not None:
                        metrics.append(f"temperature {temperature} degrees")
                    if apparent_temperature is not None:
                        metrics.append(f"feels like {apparent_temperature} degrees")
                    if wind_speed is not None:
                        metrics.append(f"wind {wind_speed} kilometers per hour")
                    parts = [f"Current weather in {place_name}."]
                    if metrics:
                        parts.append(", ".join(metrics) + ".")
                return sanitize_voice_assistant_reply(" ".join(parts), language=normalized_language)

            if tool_context.status == "no_results":
                return sanitize_voice_assistant_reply(
                    {
                        "ar": "ما لقيتش المدينة هذي. عاود قلهالي باسم اوضح.",
                        "fr": "Je n'ai pas trouve cette ville. Pouvez-vous la redire plus clairement ?",
                        "en": "I could not find that city. Please say it again more clearly.",
                    }[normalized_language],
                    language=normalized_language,
                )

            return sanitize_voice_assistant_reply(
                {
                    "ar": "ما نجمتش نثبت الطقس توا. عاود حاول بعد شوية.",
                    "fr": "Je n'ai pas pu verifier la meteo pour le moment. Reessayez dans un instant.",
                    "en": "I could not check the weather right now. Please try again in a moment.",
                }[normalized_language],
                language=normalized_language,
            )

        if plan.intent == STRUCTURED_INTENT_NEWS:
            headlines = [
                str(item).strip()
                for item in (tool_context.payload.get("headlines") or [])
                if str(item).strip()
            ]
            if tool_context.status == "ok" and headlines:
                summary = ". ".join(headlines[:2])
                query = str(tool_context.payload.get("query") or plan.news_topic or "").strip()
                if normalized_language == "ar":
                    intro = (
                        f"هذه اخر العناوين على {query}."
                        if query
                        else "هذه اخر العناوين."
                    )
                elif normalized_language == "fr":
                    intro = (
                        f"Voici les derniers titres sur {query}."
                        if query
                        else "Voici les derniers titres."
                    )
                else:
                    intro = (
                        f"Here are the latest headlines about {query}."
                        if query
                        else "Here are the latest headlines."
                    )
                return sanitize_voice_assistant_reply(f"{intro} {summary}", language=normalized_language)

            if tool_context.status == "no_results":
                return sanitize_voice_assistant_reply(
                    {
                        "ar": "ما لقيتش عناوين واضحة على الموضوع هذا توا.",
                        "fr": "Je n'ai pas trouve de titres clairs sur ce sujet pour le moment.",
                        "en": "I could not find clear headlines on that topic right now.",
                    }[normalized_language],
                    language=normalized_language,
                )

            return sanitize_voice_assistant_reply(
                {
                    "ar": "ما نجمتش نجيب الاخبار توا. عاود حاول بعد شوية.",
                    "fr": "Je n'ai pas pu recuperer les actualites pour le moment. Reessayez dans un instant.",
                    "en": "I could not fetch the news right now. Please try again in a moment.",
                }[normalized_language],
                language=normalized_language,
            )

        return sanitize_voice_assistant_reply(
            LOCAL_BRAIN_UNAVAILABLE_REPLIES[normalized_language],
            language=normalized_language,
        )

    def _build_generation_input(
        self,
        transcript_text: str,
        *,
        history: list[Any] | None,
        plan: VoiceSemanticRoute,
        speech_profile: VoiceStyleProfile,
        tool_context: ToolOutcome,
    ) -> str:
        payload = {
            "conversation_context": _serialize_history_context(history),
            "intent": plan.intent,
            "response_language": plan.response_language,
            "raw_transcript": transcript_text,
            "corrected_transcript": plan.corrected_transcript,
            "user_goal": plan.user_goal,
            "needs_clarification": plan.needs_clarification,
            "clarification_prompt": plan.clarification_prompt,
            "weather_location": plan.weather_location,
            "news_topic": plan.news_topic,
            "detected_speech_style": speech_profile.style_label,
            "reply_style_instruction": speech_profile.style_instruction,
            "primary_tts_language": speech_profile.primary_language,
            "tool_status": tool_context.status,
            "tool_name": tool_context.tool,
            "tool_payload": tool_context.payload,
        }
        return json.dumps(payload, ensure_ascii=False)

    async def _generate_model_reply(
        self,
        transcript_text: str,
        *,
        history: list[Any] | None,
        language: str | None,
        plan: VoiceSemanticRoute,
        speech_profile: VoiceStyleProfile,
        tool_context: ToolOutcome,
        stage: str,
        system_prompt: str = GEMINI_VOICE_REPLY_SYSTEM_PROMPT,
        max_output_tokens: int = VOICE_ASSISTANT_GENERATION_MAX_TOKENS,
        temperature: float = 0.7,
    ) -> str:
        normalized_language = normalize_voice_assistant_language(
            language or plan.response_language
        )

        def _work() -> str:
            client = _get_gemini_client()
            settings = _voice_settings()
            generation_input = self._build_generation_input(
                transcript_text,
                history=history,
                plan=plan,
                speech_profile=speech_profile,
                tool_context=tool_context,
            )
            generation_config = gemini_types.GenerateContentConfig(
                system_instruction=_build_model_instructions(
                    system_prompt,
                    speech_profile=speech_profile,
                ),
                temperature=temperature,
                max_output_tokens=max_output_tokens,
                response_mime_type="text/plain",
            )
            last_error: Exception | None = None

            for model_name in _candidate_gemini_chat_models(settings.GEMINI_CHAT_MODEL):
                _voice_debug(
                    "🤖",
                    "Gemini generation starting",
                    stage=stage,
                    model=model_name,
                    intent=plan.intent,
                    tool_status=tool_context.status,
                    response_language=normalized_language,
                )
                try:
                    response = client.models.generate_content(
                        model=model_name,
                        contents=generation_input,
                        config=generation_config,
                    )
                except Exception as exc:
                    if _should_try_next_gemini_model(exc):
                        logger.warning(
                            "Voice assistant generation retrying with fallback Gemini model. stage=%s model=%s reason=%s",
                            stage,
                            model_name,
                            exc,
                        )
                        last_error = exc
                        continue
                    raise

                raw_output_text = (_extract_gemini_response_text(response) or "").strip()
                if not raw_output_text:
                    logger.warning(
                        "Voice assistant generation returned empty output; trying next Gemini model. stage=%s model=%s",
                        stage,
                        model_name,
                    )
                    last_error = VoiceAssistantServiceError(
                        stage=stage,
                        public_message="Assistant reply generation failed.",
                        status_code=502,
                        details={
                            "stage": stage,
                            "reason": "empty_gemini_output",
                            "intent": plan.intent,
                            "tool_status": tool_context.status,
                            "model": model_name,
                        },
                    )
                    continue

                output_text = sanitize_voice_assistant_reply(
                    raw_output_text,
                    language=normalized_language,
                ) or raw_output_text
                _voice_debug(
                    "✅",
                    "Gemini generation completed",
                    stage=stage,
                    model=model_name,
                    reply=output_text,
                )
                return output_text

            if last_error is not None:
                raise last_error

            raise VoiceAssistantServiceError(
                stage=stage,
                public_message="Assistant reply generation failed.",
                status_code=502,
                details={
                    "stage": stage,
                    "reason": "no_candidate_models",
                    "intent": plan.intent,
                    "tool_status": tool_context.status,
                },
            )

        try:
            return await asyncio.to_thread(_work)
        except VoiceAssistantServiceError as exc:
            if _is_openai_upstream_failure(exc):
                fallback_reply = self._build_local_fallback_reply(
                    transcript_text,
                    language=normalized_language,
                    plan=plan,
                    tool_context=tool_context,
                )
                if fallback_reply:
                    _voice_debug(
                        "⚠️",
                        "Reply generation fell back to local response",
                        stage=stage,
                        language=normalized_language,
                        intent=plan.intent,
                        tool_status=tool_context.status,
                        reply=fallback_reply,
                        fallback_reason=exc.details.get("reason") or exc.public_message,
                    )
                    return fallback_reply
            raise
        except VoiceAssistantConfigurationError:
            raise
        except Exception as exc:
            if _is_openai_upstream_failure(exc):
                fallback_reply = self._build_local_fallback_reply(
                    transcript_text,
                    language=normalized_language,
                    plan=plan,
                    tool_context=tool_context,
                )
                if fallback_reply:
                    _voice_debug(
                        "⚠️",
                        "Reply generation fell back to local response",
                        stage=stage,
                        language=normalized_language,
                        intent=plan.intent,
                        tool_status=tool_context.status,
                        reply=fallback_reply,
                        fallback_reason=str(exc),
                    )
                    return fallback_reply
            _log_stage_exception(
                stage,
                exc,
                transcript_length=len(transcript_text),
                language=normalized_language,
                intent=plan.intent,
                tool_status=tool_context.status,
            )
            raise VoiceAssistantServiceError(
                stage=stage,
                public_message="Assistant reply generation failed.",
                status_code=502,
                details=_exception_details(
                    exc,
                    stage=stage,
                    extra={
                        "transcript_length": len(transcript_text),
                        "language": normalized_language,
                        "intent": plan.intent,
                        "tool_status": tool_context.status,
                    },
                ),
            ) from exc

    async def interpret_transcript(
        self,
        transcript_text: str,
        *,
        history: list[Any] | None = None,
        language: str | None,
    ) -> VoiceSemanticRoute:
        speech_profile = _build_voice_style_profile(
            _build_style_source_text(history, transcript_text),
            fallback=language,
        )
        normalized_language = speech_profile.primary_language

        def _work() -> VoiceSemanticRoute:
            client = _get_gemini_client()
            settings = _voice_settings()
            routing_input = json.dumps(
                {
                    "conversation_context": _serialize_history_context(history),
                    "detected_speech_style": speech_profile.style_label,
                    "reply_style_instruction": speech_profile.style_instruction,
                    "language_hint": normalized_language or "auto",
                    "raw_transcript": transcript_text,
                },
                ensure_ascii=False,
            )
            routing_config = gemini_types.GenerateContentConfig(
                system_instruction=GEMINI_VOICE_SEMANTIC_ROUTER_SYSTEM_PROMPT,
                temperature=0.1,
                max_output_tokens=240,
                response_mime_type="application/json",
                response_schema=VoiceSemanticRoute,
            )
            last_error: Exception | None = None

            for model_name in _candidate_gemini_chat_models(settings.GEMINI_CHAT_MODEL):
                try:
                    response = client.models.generate_content(
                        model=model_name,
                        contents=routing_input,
                        config=routing_config,
                    )
                except Exception as exc:
                    if _should_try_next_gemini_model(exc):
                        logger.warning(
                            "Voice assistant semantic routing retrying with fallback Gemini model. model=%s reason=%s",
                            model_name,
                            exc,
                        )
                        last_error = exc
                        continue
                    raise

                parsed = getattr(response, "parsed", None)
                if parsed is not None:
                    logger.info("Voice assistant semantic routing succeeded. model=%s", model_name)
                    return parsed

                logger.warning(
                    "Voice assistant semantic routing returned no structured output; trying next Gemini model. model=%s",
                    model_name,
                )
                last_error = VoiceAssistantServiceError(
                    stage="semantic_routing",
                    public_message="Assistant reply generation failed.",
                    status_code=502,
                    details={
                        "stage": "semantic_routing",
                        "reason": "missing_structured_output",
                        "model": model_name,
                    },
                )

            if last_error is not None:
                raise last_error

            raise VoiceAssistantServiceError(
                stage="semantic_routing",
                public_message="Assistant reply generation failed.",
                status_code=502,
                details={
                    "stage": "semantic_routing",
                    "reason": "no_candidate_models",
                },
            )

        try:
            route = await asyncio.to_thread(_work)
            normalized_route = self._normalize_semantic_route(
                route,
                transcript_text=transcript_text,
                language=normalized_language,
            )
            _voice_debug(
                "🧭",
                "Semantic route interpreted",
                intent=normalized_route.intent,
                response_language=normalized_route.response_language,
                corrected_transcript=normalized_route.corrected_transcript,
                weather_location=normalized_route.weather_location,
                news_topic=normalized_route.news_topic,
                needs_clarification=normalized_route.needs_clarification,
            )
            return normalized_route
        except VoiceAssistantServiceError as exc:
            if _is_openai_upstream_failure(exc):
                fallback_route = self._build_local_semantic_route(
                    transcript_text,
                    language=normalized_language,
                )
                _voice_debug(
                    "⚠️",
                    "Semantic routing fell back to local heuristics",
                    transcript=transcript_text,
                    language=normalized_language,
                    intent=fallback_route.intent,
                    fallback_reason=exc.details.get("reason") or exc.public_message,
                )
                return fallback_route
            raise
        except VoiceAssistantConfigurationError:
            raise
        except Exception as exc:
            if _is_openai_upstream_failure(exc):
                fallback_route = self._build_local_semantic_route(
                    transcript_text,
                    language=normalized_language,
                )
                _voice_debug(
                    "⚠️",
                    "Semantic routing fell back to local heuristics",
                    transcript=transcript_text,
                    language=normalized_language,
                    intent=fallback_route.intent,
                    fallback_reason=str(exc),
                )
                return fallback_route
            _log_stage_exception(
                "semantic_routing",
                exc,
                transcript=transcript_text,
                language=normalized_language,
            )
            raise VoiceAssistantServiceError(
                stage="semantic_routing",
                public_message="Assistant reply generation failed.",
                status_code=502,
                details=_exception_details(
                    exc,
                    stage="semantic_routing",
                    extra={
                        "transcript_length": len(transcript_text),
                        "language": normalized_language,
                    },
                ),
            ) from exc

    async def _fetch_news_context(self, plan: VoiceSemanticRoute) -> ToolOutcome:
        query = (plan.news_topic or "").strip()
        reply_language = normalize_voice_assistant_language(plan.response_language)
        try:
            headlines = await _fetch_google_news_headlines(query, language=reply_language)
        except Exception as exc:
            logger.warning(
                "Live news lookup failed. exception_type=%s reason=%s query=%s",
                exc.__class__.__name__,
                exc,
                query,
            )
            return ToolOutcome(
                tool="news",
                status="error",
                payload={
                    "query": query,
                    "source": "Google News RSS",
                    "error": str(exc),
                },
            )

        if not headlines:
            return ToolOutcome(
                tool="news",
                status="no_results",
                payload={
                    "query": query,
                    "source": "Google News RSS",
                    "headlines": [],
                },
            )

        return ToolOutcome(
            tool="news",
            status="ok",
            payload={
                "query": query,
                "source": "Google News RSS",
                "headlines": headlines,
                "region": LIVE_NEWS_REGION_CONFIG.get(
                    reply_language,
                    LIVE_NEWS_REGION_CONFIG["en"],
                ),
            },
        )

    async def _fetch_weather_context(self, plan: VoiceSemanticRoute) -> ToolOutcome:
        location_query = (plan.weather_location or "").strip()
        reply_language = normalize_voice_assistant_language(plan.response_language)
        if not location_query:
            return ToolOutcome(
                tool="weather",
                status="needs_clarification",
                payload={
                    "location_query": None,
                },
            )

        try:
            location = await _resolve_weather_location(location_query, language=reply_language)
            if not location:
                return ToolOutcome(
                    tool="weather",
                    status="no_results",
                    payload={
                        "location_query": location_query,
                    },
                )

            latitude = _parse_numeric_value(location.get("latitude"))
            longitude = _parse_numeric_value(location.get("longitude"))
            if latitude is None or longitude is None:
                return ToolOutcome(
                    tool="weather",
                    status="error",
                    payload={
                        "location_query": location_query,
                        "reason": "missing_coordinates",
                    },
                )

            weather = await _fetch_current_weather(latitude, longitude)
            return ToolOutcome(
                tool="weather",
                status="ok",
                payload={
                    "location_query": location_query,
                    "resolved_location": {
                        "name": location.get("name"),
                        "admin1": location.get("admin1"),
                        "country": location.get("country"),
                        "spoken_name": _format_place_name(location),
                        "latitude": latitude,
                        "longitude": longitude,
                    },
                    "current_weather": {
                        "temperature_c": _parse_numeric_value(weather.get("temperature")),
                        "apparent_temperature_c": _parse_numeric_value(weather.get("apparent_temperature")),
                        "wind_speed_kmh": _parse_numeric_value(weather.get("wind_speed")),
                        "weather_code": weather.get("weather_code"),
                    },
                    "source": "Open-Meteo",
                },
            )
        except Exception as exc:
            logger.warning(
                "Live weather lookup failed. exception_type=%s reason=%s location=%s",
                exc.__class__.__name__,
                exc,
                location_query,
            )
            return ToolOutcome(
                tool="weather",
                status="error",
                payload={
                    "location_query": location_query,
                    "error": str(exc),
                    "source": "Open-Meteo",
                },
            )

    async def transcribe_audio(
        self,
        audio_source: bytes | str | os.PathLike[str],
        *,
        filename: str | None,
        content_type: str | None,
        language: str | None,
    ) -> dict[str, Any]:
        source_type, source_size = _validate_audio_source(
            audio_source,
            filename=filename,
            content_type=content_type,
        )
        transcription_language_hint = _preferred_transcription_language(language)
        _voice_debug(
            "📥",
            "Transcription request received",
            filename=filename,
            content_type=content_type,
            requested_language=language,
            transcription_language=transcription_language_hint or "auto",
            source_type=source_type,
            bytes_received=source_size,
        )

        try:
            transcription = await get_transcription_service().transcribe_audio(
                audio_source,
                filename=filename,
                content_type=content_type,
                language=transcription_language_hint,
                prompt=VOICE_ASSISTANT_TRANSCRIPTION_HINT_PROMPT,
            )
            transcription_payload = transcription.as_dict()
            transcript_text = str(transcription_payload.get("text") or "").strip()
            if not transcript_text:
                raise _audio_validation_error(
                    "Uploaded audio did not contain usable speech.",
                    validation_reason="empty_transcript",
                    filename=filename,
                    content_type=content_type,
                    source_type=source_type,
                    source_size=source_size,
                )
            transcription_payload["text"] = transcript_text
            _voice_debug(
                "📝",
                "Whisper transcription completed",
                filename=filename,
                transcript=transcript_text,
                detected_language=transcription_payload.get("language"),
                confidence=transcription_payload.get("confidence"),
                provider=transcription_payload.get("provider"),
            )
            return transcription_payload
        except ValueError as exc:
            raise _audio_validation_error(
                str(exc) or "Uploaded audio is invalid.",
                validation_reason="invalid_audio_source",
                filename=filename,
                content_type=content_type,
                source_type=source_type,
                source_size=source_size,
            ) from exc
        except TranscriptionServiceError as exc:
            logger.error(
                "Voice assistant transcription failed after provider routing. details=%s",
                exc.details,
            )
            raise VoiceAssistantServiceError(
                stage="transcription",
                public_message=exc.public_message,
                status_code=502,
                details=exc.details,
            ) from exc
        except (VoiceAssistantServiceError, VoiceAssistantConfigurationError):
            raise
        except Exception as exc:
            _log_stage_exception(
                "transcription",
                exc,
                filename=filename,
                content_type=content_type,
            )
            raise VoiceAssistantServiceError(
                stage="transcription",
                public_message="Audio transcription failed.",
                status_code=502,
                details=_exception_details(
                    exc,
                    stage="transcription",
                    filename=filename,
                    content_type=content_type,
                ),
            ) from exc

    async def generate_reply(
        self,
        transcript_text: str,
        *,
        history: list[Any] | None = None,
        language: str | None,
        semantic_plan: VoiceSemanticRoute | None = None,
    ) -> str:
        plan = semantic_plan or await self.interpret_transcript(
            transcript_text,
            history=history,
            language=language,
        )
        speech_profile = _build_voice_style_profile(
            _build_style_source_text(history, transcript_text),
            fallback=plan.response_language or language,
        )
        response_language = normalize_voice_assistant_language(
            plan.response_language or speech_profile.primary_language or language
        )
        tool_context = ToolOutcome(tool="none", status="not_used", payload={})

        _voice_debug(
            "🧠",
            "Reply generation starting",
            transcript=transcript_text,
            language=response_language,
            intent=plan.intent,
            corrected_transcript=plan.corrected_transcript,
        )

        if plan.intent == STRUCTURED_INTENT_EMERGENCY:
            return await self.generate_emergency_reply(
                transcript_text,
                history=history,
                language=response_language,
            )

        if plan.intent == STRUCTURED_INTENT_NEWS:
            tool_context = await self._fetch_news_context(plan)
        elif plan.intent == STRUCTURED_INTENT_WEATHER:
            tool_context = await self._fetch_weather_context(plan)
        elif plan.needs_clarification:
            tool_context = ToolOutcome(
                tool="general",
                status="needs_clarification",
                payload={},
            )

        reply = await self._generate_model_reply(
            transcript_text,
            history=history,
            language=response_language,
            plan=plan,
            speech_profile=speech_profile,
            tool_context=tool_context,
            stage="generation",
        )
        _voice_debug(
            "✅",
            "Reply generation completed",
            language=response_language,
            intent=plan.intent,
            tool_status=tool_context.status,
            reply=reply,
        )
        return reply

    async def generate_emergency_reply(
        self,
        transcript_text: str,
        *,
        history: list[Any] | None = None,
        language: str | None,
        already_open: bool = False,
        trigger_failed: bool = False,
    ) -> str:
        normalized_language = normalize_voice_assistant_language(language)
        speech_profile = _build_voice_style_profile(
            _build_style_source_text(history, transcript_text),
            fallback=normalized_language,
        )
        emergency_plan = VoiceSemanticRoute(
            intent=STRUCTURED_INTENT_EMERGENCY,
            corrected_transcript=transcript_text.strip(),
            user_goal="Emergency help request",
            response_language=normalized_language,
        )
        tool_context = ToolOutcome(
            tool="none",
            status="ok",
            payload={
                "already_open": already_open,
                "trigger_failed": trigger_failed,
            },
        )

        try:
            return await self._generate_model_reply(
                transcript_text,
                history=history,
                language=normalized_language,
                plan=emergency_plan,
                speech_profile=speech_profile,
                tool_context=tool_context,
                stage="emergency_generation",
                system_prompt=GEMINI_VOICE_EMERGENCY_REPLY_SYSTEM_PROMPT,
                max_output_tokens=140,
                temperature=0.5,
            )
        except (VoiceAssistantConfigurationError, VoiceAssistantServiceError):
            fallback_reply = build_emergency_reply(
                normalized_language,
                already_open=already_open,
                trigger_failed=trigger_failed,
            )
            sanitized_fallback = sanitize_voice_assistant_reply(
                fallback_reply,
                language=normalized_language,
            )
            if sanitized_fallback:
                _voice_debug(
                    "⚠️",
                    "Emergency generation fell back to local reply",
                    language=normalized_language,
                    already_open=already_open,
                    trigger_failed=trigger_failed,
                    reply=sanitized_fallback,
                )
                return sanitized_fallback
            raise

    async def synthesize_speech(
        self,
        text: str,
        *,
        language: str | None = None,
    ) -> tuple[bytes, str]:
        settings = _voice_settings()
        spoken_text = strip_intent_metadata(text) or text
        normalized_language = normalize_voice_assistant_language(language)

        if not spoken_text:
            raise VoiceAssistantServiceError(
                stage="tts",
                public_message="Text-to-speech synthesis failed.",
                status_code=502,
                details={
                    "stage": "tts",
                    "reason": "empty_text",
                },
            )

        if edge_tts is not None:
            temp_path = _allocate_tts_temp_path()
            edge_voice = _resolve_edge_tts_voice(normalized_language)
            _voice_debug(
                "🔊",
                "Edge TTS synthesis starting",
                voice=edge_voice,
                rate=settings.EDGE_TTS_RATE,
                language=normalized_language,
                text=spoken_text,
            )
            try:
                communicate = edge_tts.Communicate(
                    spoken_text,
                    voice=edge_voice,
                    rate=settings.EDGE_TTS_RATE,
                    connect_timeout=EDGE_TTS_CONNECT_TIMEOUT_SECONDS,
                    receive_timeout=EDGE_TTS_RECEIVE_TIMEOUT_SECONDS,
                )
                await communicate.save(temp_path)
                audio_bytes = Path(temp_path).read_bytes()
                if audio_bytes:
                    _voice_debug(
                        "✅",
                        "Edge TTS synthesis completed",
                        bytes_generated=len(audio_bytes),
                        mime_type=VOICE_ASSISTANT_TTS_MIME_TYPE,
                        language=normalized_language,
                    )
                    return audio_bytes, VOICE_ASSISTANT_TTS_MIME_TYPE

                logger.warning(
                    "Edge TTS returned empty audio. language=%s voice=%s",
                    normalized_language,
                    edge_voice,
                )
            except Exception as exc:
                logger.warning(
                    "Edge TTS synthesis failed. exception_type=%s reason=%s language=%s",
                    exc.__class__.__name__,
                    exc,
                    normalized_language,
                )
                _voice_debug(
                    "⚠️",
                    "Edge TTS synthesis failed, falling back to ElevenLabs",
                    exception_type=exc.__class__.__name__,
                    reason=str(exc),
                    language=normalized_language,
                )
            finally:
                try:
                    os.remove(temp_path)
                except OSError:
                    pass

        if not _has_elevenlabs_tts_config(settings):
            raise VoiceAssistantServiceError(
                stage="tts",
                public_message="Text-to-speech synthesis is unavailable.",
                status_code=503,
                details={
                    "stage": "tts",
                    "reason": "missing_tts_provider",
                    "edge_tts_available": edge_tts is not None,
                },
            )

        url = (
            f"https://api.elevenlabs.io/v1/text-to-speech/"
            f"{settings.ELEVENLABS_VOICE_ID}/stream"
        )
        params = {"output_format": settings.ELEVENLABS_OUTPUT_FORMAT}
        payload = {
            "text": spoken_text,
            "model_id": settings.ELEVENLABS_MODEL_ID,
        }
        headers = {
            "Accept": "audio/mpeg",
            "Content-Type": "application/json",
            "xi-api-key": settings.ELEVENLABS_API_KEY,
        }
        _voice_debug(
            "🔊",
            "ElevenLabs synthesis starting",
            voice_id=settings.ELEVENLABS_VOICE_ID,
            model=settings.ELEVENLABS_MODEL_ID,
            output_format=settings.ELEVENLABS_OUTPUT_FORMAT,
            language=normalized_language,
            text=spoken_text,
        )

        try:
            async with httpx.AsyncClient(timeout=60) as client:
                response = await client.post(url, params=params, json=payload, headers=headers)

            if response.status_code >= 400:
                details = {
                    "stage": "tts",
                    "status_code": response.status_code,
                    "response_excerpt": response.text[:500],
                }
                logger.error("ElevenLabs synthesis failed. details=%s", details)
                raise VoiceAssistantServiceError(
                    stage="tts",
                    public_message="Text-to-speech synthesis failed.",
                    status_code=502,
                    details=details,
                )

            _voice_debug(
                "✅",
                "ElevenLabs synthesis completed",
                bytes_generated=len(response.content),
                mime_type=response.headers.get("content-type", "audio/mpeg"),
                language=normalized_language,
            )
            return response.content, response.headers.get("content-type", "audio/mpeg")
        except VoiceAssistantServiceError:
            raise
        except Exception as exc:
            _log_stage_exception("tts", exc, text_length=len(spoken_text))
            raise VoiceAssistantServiceError(
                stage="tts",
                public_message="Text-to-speech synthesis failed.",
                status_code=502,
                details=_exception_details(
                    exc,
                    stage="tts",
                    extra={"text_length": len(spoken_text)},
                ),
            ) from exc

    async def process_audio(
        self,
        audio_source: bytes | str | os.PathLike[str],
        *,
        filename: str | None,
        content_type: str | None,
        language: str | None,
        history: list[Any] | None = None,
    ) -> VoiceAssistantResult:
        self.assert_configured()
        settings = _voice_settings()
        pipeline_started_at = time.monotonic()
        source_type = "bytes" if isinstance(audio_source, (bytes, bytearray)) else "path"
        _voice_debug(
            "🚀",
            "Voice pipeline started",
            filename=filename,
            content_type=content_type,
            requested_language=language,
            source_type=source_type,
            transcription_mode=settings.TRANSCRIPTION_PROVIDER_MODE,
        )
        logger.info(
            "Voice assistant processing request. gemini_configured=%s edge_tts_available=%s elevenlabs_configured=%s transcription_mode=%s temp_dir=%s",
            _is_configured_secret(settings.GEMINI_API_KEY),
            edge_tts is not None,
            _has_elevenlabs_tts_config(settings),
            settings.TRANSCRIPTION_PROVIDER_MODE,
            get_transcription_config_status(settings=settings)["temp_dir"],
        )

        try:
            transcription = await self.transcribe_audio(
                audio_source,
                filename=filename,
                content_type=content_type,
                language=language,
            )
            transcript_text = str(transcription.get("text") or "").strip()
            transcript_language = str(transcription.get("language") or "").strip() or None
            if not transcript_text:
                raise _audio_validation_error(
                    "Uploaded audio did not contain usable speech.",
                    validation_reason="empty_transcript",
                    filename=filename,
                    content_type=content_type,
                    source_type=source_type,
                    source_size=None,
                )
            semantic_plan = await self.interpret_transcript(
                transcript_text,
                history=history,
                language=transcript_language,
            )
            speech_profile = _build_voice_style_profile(
                _build_style_source_text(history, transcript_text),
                fallback=semantic_plan.response_language or transcript_language,
            )
            result_language = normalize_voice_assistant_language(
                semantic_plan.response_language or speech_profile.primary_language or transcript_language
            )
            _voice_debug(
                "🧭",
                "Semantic route ready for pipeline",
                transcript=transcript_text,
                intent=semantic_plan.intent,
                response_language=result_language,
                detected_speech_style=speech_profile.style_label,
                corrected_transcript=semantic_plan.corrected_transcript,
            )

            if semantic_plan.intent == STRUCTURED_INTENT_EMERGENCY:
                emergency_result = VoiceAssistantResult(
                    transcript_text=transcript_text,
                    reply_text="",
                    audio_bytes=b"",
                    audio_content_type="",
                    confidence=float(transcription.get("confidence") or 0.0),
                    language=result_language,
                    detected_language=speech_profile.primary_language,
                    reply_language=result_language,
                    emergency_detected=True,
                    intent=semantic_plan.intent,
                )
                _voice_debug(
                    "📤",
                    "Voice pipeline completed with emergency escalation",
                    transcript=emergency_result.transcript_text,
                    language=emergency_result.language,
                    confidence=emergency_result.confidence,
                    duration_ms=int((time.monotonic() - pipeline_started_at) * 1000),
                )
                return emergency_result

            reply_text = await self.generate_reply(
                transcript_text,
                history=history,
                language=result_language,
                semantic_plan=semantic_plan,
            )
            _voice_debug(
                "💬",
                "Text reply ready",
                reply=reply_text,
                language=result_language,
                intent=semantic_plan.intent,
            )

            audio_reply = b""
            audio_content_type = ""
            try:
                audio_reply, audio_content_type = await self.synthesize_speech(
                    reply_text,
                    language=result_language,
                )
            except VoiceAssistantServiceError as exc:
                if exc.stage != "tts":
                    raise

                logger.warning(
                    "Voice assistant TTS failed; returning text-only response. details=%s",
                    exc.details,
                )
                _voice_debug(
                    "⚠️",
                    "TTS failed, returning text-only reply",
                    reason=exc.public_message,
                    details=exc.details,
                )

            pipeline_result = VoiceAssistantResult(
                transcript_text=transcript_text,
                reply_text=reply_text,
                audio_bytes=audio_reply,
                audio_content_type=audio_content_type,
                confidence=float(transcription.get("confidence") or 0.0),
                language=result_language,
                detected_language=speech_profile.primary_language,
                reply_language=result_language,
                intent=semantic_plan.intent,
            )
            _voice_debug(
                "📤",
                "Voice pipeline completed",
                transcript=pipeline_result.transcript_text,
                reply=pipeline_result.reply_text,
                audio_bytes=len(pipeline_result.audio_bytes),
                audio_content_type=pipeline_result.audio_content_type,
                confidence=pipeline_result.confidence,
                language=pipeline_result.language,
                intent=pipeline_result.intent,
                duration_ms=int((time.monotonic() - pipeline_started_at) * 1000),
            )
            return pipeline_result
        except (VoiceAssistantServiceError, VoiceAssistantConfigurationError):
            raise
        except Exception as exc:
            _log_stage_exception(
                "processing",
                exc,
                filename=filename,
                content_type=content_type,
                language=language,
            )
            raise VoiceAssistantServiceError(
                stage="processing",
                public_message="Voice assistant processing failed.",
                status_code=500,
                details=_exception_details(
                    exc,
                    stage="processing",
                    filename=filename,
                    content_type=content_type,
                    extra={"language": language},
                ),
            ) from exc


voice_assistant_service = VoiceAssistantService()
