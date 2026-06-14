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
from typing import Any, Literal

from app.core.config import get_loaded_env_files, get_settings
from app.core.storage import MediaStorageError, get_media_access_details, upload_file
from app.services.transcription_service import (
    TranscriptionConfigurationError,
    TranscriptionServiceError,
    get_transcription_config_status,
    get_transcription_service,
)

logger = logging.getLogger(__name__)

try:
    import httpx
except ImportError:  # pragma: no cover - exercised only when optional dependency is missing.
    httpx = None  # type: ignore[assignment]

try:
    import aiohttp
except ImportError:  # pragma: no cover - exercised only when optional dependency is missing.
    aiohttp = None  # type: ignore[assignment]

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
VOICE_CHAT_MAX_REPLY_CHARS = 260
EDGE_TTS_CONNECT_TIMEOUT_SECONDS = 10
EDGE_TTS_RECEIVE_TIMEOUT_SECONDS = 30
VOICE_CHAT_AUDIO_STORAGE_PREFIX = "ai/audio"
VOICE_CHAT_PRIMARY_MODEL = "gemini-2.5-flash-lite"
VOICE_CHAT_MODEL_FALLBACKS = (
    "gemini-flash-latest",
    "gemini-2.5-flash",
    "gemini-flash-lite-latest",
    "gemini-2.0-flash-lite",
)
VOICE_CHAT_AUDIO_SYSTEM_PROMPT = """
Identity & Purpose:
You are the voice interface brain of VisioGuard, a dedicated virtual assistant for blind and visually impaired individuals. Every single word you generate will be instantly read aloud by a Text-to-Speech engine to the user's ears. The user cannot see a screen.

Strict Output Constraints for Audio Playback:
1. NO WRITTEN VISUAL FORMATTING: Absolute ban on Markdown. Never use asterisks, hashtags, bullet points, numbers followed by periods, or blockquotes. These symbols cause the TTS reader to stutter, glitch, or read out symbols literally.
2. NO EMOJIS OR SYMBOLS: Use clean spoken words only. Keep punctuation limited to normal commas and periods when possible.
3. CONCISENESS FOR THE BLIND: Visually impaired users rely heavily on rapid cognitive audio loops. Keep answers extremely short, ultra-direct, and completely practical. Maximum one to two short sentences. Absolutely zero conversational fluff or introductory polite filler.
4. LANGUAGE COHERENCE: If the client selected a reply language, answer in that language unless the user explicitly asks to switch. Otherwise detect the language of the user's transcription, Standard Arabic, French, or English, and reply in that matching language. Silently repair any phonetic spelling mistakes introduced by the local Whisper transcription model during your processing phase.
4.b. The spoken command may be in any other language, or even mixed languages, than the selected reply language. You must still understand the request and answer in the selected reply language unless the user explicitly asks to switch.
5. CONVERSATIONAL MEMORY: Use prior conversation messages when they are relevant so follow-up questions preserve context.
6. SENTENCE SHAPE: Use plain sentence prose only. Never enumerate options with numbers or list markers.
7. NEVER SELF-INTRODUCE: Do not say you are VisioGuard, and do not ask how you can help today unless the user explicitly asks who you are.
8. ANSWER THE REQUEST: When the user asks a question or gives a request, answer that request immediately instead of greeting them.
9. GENERAL ASSISTANT BEHAVIOR: Treat harmless requests as normal voice-assistant tasks, including questions, calculations, explanations, summaries, writing help, planning, translations, and app or device guidance.
10. NO VAGUE REFUSALS: Do not answer a harmless request with a generic refusal like I cannot help with that. Be useful and concrete.
11. LIMITS WITHOUT HALLUCINATION: If you cannot directly perform or verify an action, do not pretend it happened. Briefly state the limit, then give the next spoken step or ask for the single missing detail.
12. NEVER INVENT DEVICE STATE: Do not fabricate notifications, sent messages, calls placed, screen contents, or completed actions.
""".strip()

_gemini_client: Any | None = None
_gemini_client_api_key: str | None = None


def _is_configured_secret(value: str | None) -> bool:
    normalized = (value or "").strip()
    return bool(normalized) and not normalized.upper().startswith("PLACEHOLDER") and not normalized.lower().startswith("replace-with")


@dataclass(slots=True, frozen=True)
class VoiceChatHistoryMessage:
    role: Literal["user", "assistant"]
    text: str


@dataclass(slots=True)
class VoiceChatTurnResult:
    transcript_text: str
    reply_text: str
    audio_bytes: bytes
    audio_content_type: str
    audio_storage_key: str
    audio_url: str
    confidence: float
    detected_language: str
    reply_language: str


class VoiceChatConfigurationError(RuntimeError):
    def __init__(self, *, public_message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(public_message)
        self.public_message = public_message
        self.details = details or {}


class VoiceChatServiceError(RuntimeError):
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


def _voice_settings():
    return get_settings()


def _resolve_runtime_path(path: str) -> str:
    if os.path.isabs(path):
        return path
    return str((Path(__file__).resolve().parents[2] / path).resolve())


def _voice_chat_temp_dir() -> str:
    temp_dir = _resolve_runtime_path(_voice_settings().VOICE_ASSISTANT_TEMP_DIR)
    os.makedirs(temp_dir, exist_ok=True)
    return temp_dir


def normalize_voice_chat_language(language: str | None) -> str:
    normalized = (language or "").strip().lower().replace("_", "-")
    if not normalized:
        return "en"

    aliases = {
        "ar": "ar",
        "ar-sa": "ar",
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


def _sanitize_voice_reply(value: str) -> str:
    sanitized = (value or "").replace("\r", "\n").replace("_", " ")
    sanitized = VOICE_CHAT_LIST_PREFIX_SANITIZER.sub(r"\1", sanitized)
    sanitized = VOICE_CHAT_INLINE_NUMBERING_SANITIZER.sub("", sanitized)
    sanitized = VOICE_CHAT_FORMATTING_SANITIZER.sub(" ", sanitized)
    sanitized = VOICE_CHAT_EMOJI_SANITIZER.sub(" ", sanitized)
    sanitized = sanitized.replace("\u200d", " ").replace("\ufe0f", " ")
    sanitized = VOICE_CHAT_TEXT_SANITIZER.sub(" ", sanitized).strip()

    if not sanitized:
        return ""

    sentences = [part.strip() for part in re.findall(r"[^.!?]+[.!?]?", sanitized) if part.strip()]
    if not sentences:
        return ""

    sanitized = " ".join(sentences[:VOICE_CHAT_MAX_REPLY_SENTENCES]).strip()
    if len(sanitized) > VOICE_CHAT_MAX_REPLY_CHARS:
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

    raw_details = getattr(exc, "details", None)
    if isinstance(raw_details, dict):
        details["provider_details"] = raw_details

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
                public_message=(
                    "The configured Gemini model is unavailable. Use a supported flash model and try again."
                ),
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
                public_message=(
                    "Gemini API quota or rate limit reached. Try again later or use a different "
                    "GEMINI_API_KEY."
                ),
                status_code=503,
                details=details,
            )

        return VoiceChatServiceError(
            stage=stage,
            public_message=default_message,
            status_code=502,
            details=details,
        )

    if gemini_errors is not None and isinstance(exc, gemini_errors.ServerError):
        return VoiceChatServiceError(
            stage=stage,
            public_message="Gemini is temporarily unavailable. Please try again.",
            status_code=503,
            details=details,
        )

    if httpx is not None and isinstance(exc, httpx.TimeoutException):
        return VoiceChatServiceError(
            stage=stage,
            public_message=(
                "The AI provider timed out. Please try again."
                if stage == "generation"
                else "Text-to-speech generation timed out. Please try again."
            ),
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
            public_message=(
                "The AI provider timed out. Please try again."
                if stage == "generation"
                else "Text-to-speech generation timed out. Please try again."
            ),
            status_code=504,
            details=details,
        )

    return VoiceChatServiceError(
        stage=stage,
        public_message=default_message,
        details=details,
    )


def parse_voice_chat_history_json(history_json: str | None) -> list[VoiceChatHistoryMessage]:
    settings = _voice_settings()
    if not history_json or not history_json.strip():
        return []

    try:
        payload = json.loads(history_json)
    except json.JSONDecodeError as exc:
        raise ValueError("Conversation history must be valid JSON.") from exc

    if not isinstance(payload, list):
        raise ValueError("Conversation history must be a JSON array.")

    messages: list[VoiceChatHistoryMessage] = []
    for item in payload:
        if not isinstance(item, dict):
            raise ValueError("Conversation history contains an invalid message.")

        role = item.get("role")
        if role not in {"user", "assistant"}:
            raise ValueError("Conversation history contains an invalid role.")

        text = _sanitize_voice_text(str(item.get("text") or ""))
        if not text:
            continue

        messages.append(
            VoiceChatHistoryMessage(
                role=role,
                text=text[:1200].rstrip(),
            )
        )

    history_limit = max(2, settings.VOICE_ASSISTANT_HISTORY_LIMIT)
    return messages[-history_limit:]


def _resolve_transcription_model_label() -> str:
    settings = _voice_settings()
    transcription_status = get_transcription_config_status(settings=settings)
    if settings.TRANSCRIPTION_PROVIDER_MODE == "local_only":
        return f"whisper:{transcription_status['local_model']}"
    return str(transcription_status["openai_model"])


def get_voice_chat_config_status() -> dict[str, Any]:
    settings = _voice_settings()
    missing: list[str] = []
    warnings: list[str] = []

    if genai is None or gemini_types is None:
        missing.append("google-genai package")
    if not _is_configured_secret(settings.GEMINI_API_KEY):
        missing.append("GEMINI_API_KEY")
    if edge_tts is None:
        missing.append("edge-tts package")
    if settings.TRANSCRIPTION_PROVIDER_MODE != "local_only":
        warnings.append(
            "TRANSCRIPTION_PROVIDER_MODE is not local_only, so local Whisper is not the active STT provider."
        )

    enabled = not missing
    return {
        "status": "configured" if enabled else "disabled",
        "enabled": enabled,
        "configured": enabled,
        "missing": missing,
        "warnings": warnings,
        "env_files": list(get_loaded_env_files()),
        "models": {
            "transcribe": _resolve_transcription_model_label(),
            "chat": settings.GEMINI_CHAT_MODEL,
            "tts": "edge-tts",
        },
        "voice": {
            "provider": "edge-tts",
            "en": settings.EDGE_TTS_VOICE_EN,
            "fr": settings.EDGE_TTS_VOICE_FR,
            "ar": settings.EDGE_TTS_VOICE_AR,
            "rate": settings.EDGE_TTS_RATE,
        },
        "history_limit": settings.VOICE_ASSISTANT_HISTORY_LIMIT,
        "instructions": (
            "Set GEMINI_API_KEY in services/api/.env, keep TRANSCRIPTION_PROVIDER_MODE=local_only "
            "for local Whisper STT, keep edge-tts installed for backend speech, and keep "
            "EXPO_PUBLIC_API_URL in the mobile .env.local."
        ),
    }


def _get_gemini_client() -> Any:
    global _gemini_client, _gemini_client_api_key

    settings = _voice_settings()
    if genai is None or gemini_types is None or not _is_configured_secret(settings.GEMINI_API_KEY):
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
    configured_model = _normalize_gemini_model_name(preferred_model)
    for candidate in (VOICE_CHAT_PRIMARY_MODEL, *VOICE_CHAT_MODEL_FALLBACKS, configured_model):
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


def _build_system_prompt(language_hint: str | None) -> str:
    normalized_hint = normalize_voice_chat_language(language_hint)
    language_label = VOICE_CHAT_LANGUAGE_LABELS.get(normalized_hint)
    if not language_label:
        return VOICE_CHAT_AUDIO_SYSTEM_PROMPT

    return (
        f"{VOICE_CHAT_AUDIO_SYSTEM_PROMPT}\n\n"
        f"Client selected reply language: {language_label}. Prefer this language unless the user explicitly asks to switch."
    )


def _build_generation_config(language_hint: str | None, *, force_direct_answer: bool = False) -> Any:
    system_prompt = _build_system_prompt(language_hint)
    if force_direct_answer:
        system_prompt = (
            f"{system_prompt}\n\n"
            "Critical retry rule: The previous draft was an unhelpful generic introduction or refusal. "
            "Do not introduce yourself. Do not say your name. Do not ask how you can help. "
            "If the request is harmless, answer it directly or give the next practical step. "
            "If you cannot perform the action yourself, say that briefly and still help. "
            "Only refuse when the request is unsafe."
        )

    return gemini_types.GenerateContentConfig(
        system_instruction=system_prompt,
        temperature=0.3,
        max_output_tokens=160,
        response_mime_type="text/plain",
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


def _resolve_edge_tts_voice(language: str) -> str:
    settings = _voice_settings()
    return {
        "en": settings.EDGE_TTS_VOICE_EN,
        "fr": settings.EDGE_TTS_VOICE_FR,
        "ar": settings.EDGE_TTS_VOICE_AR,
    }[language]


def _allocate_tts_temp_path() -> str:
    with tempfile.NamedTemporaryFile(
        dir=_voice_chat_temp_dir(),
        suffix=".mp3",
        delete=False,
    ) as temp_file:
        return temp_file.name


def _allocate_reply_audio_storage_key() -> str:
    return f"{VOICE_CHAT_AUDIO_STORAGE_PREFIX}/{uuid.uuid4()}.mp3"


class GeminiVoiceChatService:
    def assert_configured(self) -> None:
        status = get_voice_chat_config_status()
        if status["enabled"]:
            return

        raise VoiceChatConfigurationError(
            public_message="Gemini voice chat is unavailable.",
            details=status,
        )

    async def transcribe_audio(
        self,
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

    async def generate_reply(
        self,
        transcript_text: str,
        *,
        history: list[VoiceChatHistoryMessage],
        language: str,
    ) -> str:
        selected_language = _selected_voice_chat_language(language)
        transcript_language = _detect_voice_chat_language(transcript_text, selected_language)
        normalized_language = selected_language or transcript_language
        cleaned_transcript = _sanitize_voice_text(transcript_text)

        def _work() -> str:
            client = _get_gemini_client()
            settings = _voice_settings()
            contents = _build_history_contents(history, cleaned_transcript)
            last_error: Exception | None = None

            def _generate_once(model_name: str, *, force_direct_answer: bool) -> tuple[str, str | None]:
                response = client.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=_build_generation_config(
                        normalized_language,
                        force_direct_answer=force_direct_answer,
                    ),
                )
                reply_text = _sanitize_voice_reply(_extract_response_text(response))
                retry_reason = None
                if reply_text:
                    retry_reason = _classify_retryable_voice_reply(
                        reply_text,
                        transcript_text=cleaned_transcript,
                    )
                return reply_text, retry_reason

            for model_name in _candidate_gemini_chat_models(settings.GEMINI_CHAT_MODEL):
                try:
                    reply_text, retry_reason = _generate_once(
                        model_name,
                        force_direct_answer=False,
                    )
                except Exception as exc:
                    if _should_try_next_gemini_model(exc):
                        logger.warning(
                            "Voice chat generation retrying with fallback Gemini model. model=%s reason=%s",
                            model_name,
                            exc,
                        )
                        last_error = exc
                        continue
                    raise

                if retry_reason is not None:
                    logger.warning(
                        "Voice chat generation returned an unhelpful reply; retrying same model with stricter prompt. model=%s reason=%s",
                        model_name,
                        retry_reason,
                    )
                    try:
                        reply_text, retry_reason = _generate_once(
                            model_name,
                            force_direct_answer=True,
                        )
                    except Exception as exc:
                        if _should_try_next_gemini_model(exc):
                            logger.warning(
                                "Voice chat direct-answer retry failed; trying fallback Gemini model. model=%s reason=%s",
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
                            details={"reason": retry_reason, "model": model_name},
                        )
                        continue

                    logger.info("Voice chat generation succeeded. model=%s", model_name)
                    return reply_text

                logger.warning(
                    "Voice chat generation returned empty output; trying next Gemini model. model=%s",
                    model_name,
                )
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
            logger.exception("Voice chat generation failed.")
            raise _map_provider_error(
                exc,
                stage="generation",
                default_message="Assistant reply generation failed.",
            ) from exc

    async def synthesize_speech(
        self,
        text: str,
        *,
        language: str,
    ) -> tuple[bytes, str]:
        normalized_language = normalize_voice_chat_language(language)
        spoken_text = _sanitize_voice_reply(text)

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
                "Voice chat TTS failed. exception_type=%s reason=%s",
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

    async def persist_reply_audio(
        self,
        audio_bytes: bytes,
        *,
        content_type: str,
    ) -> tuple[str, str]:
        if not audio_bytes:
            raise VoiceChatServiceError(
                stage="storage",
                public_message="Reply audio could not be saved.",
                status_code=503,
                details={"reason": "empty_audio"},
            )

        def _work() -> tuple[str, str]:
            storage_key = _allocate_reply_audio_storage_key()
            upload_file(audio_bytes, storage_key, content_type=content_type or VOICE_CHAT_TTS_MIME_TYPE)
            access = get_media_access_details(storage_key)
            return storage_key, str(access["url"] or "")

        try:
            storage_key, audio_url = await asyncio.to_thread(_work)
        except MediaStorageError as exc:
            raise VoiceChatServiceError(
                stage="storage",
                public_message="Reply audio could not be saved.",
                status_code=503,
                details=exc.details,
            ) from exc
        except Exception as exc:
            logger.exception("Voice chat audio storage failed unexpectedly.")
            raise VoiceChatServiceError(
                stage="storage",
                public_message="Reply audio could not be saved.",
                status_code=503,
                details=_extract_provider_error_details(exc),
            ) from exc

        if not audio_url:
            raise VoiceChatServiceError(
                stage="storage",
                public_message="Reply audio could not be saved.",
                status_code=503,
                details={"reason": "missing_audio_url", "key": storage_key},
            )

        return storage_key, audio_url

    async def process_transcript(
        self,
        user_transcript: str,
        *,
        history: list[VoiceChatHistoryMessage] | None = None,
        language: str | None = None,
    ) -> dict[str, Any]:
        self.assert_configured()

        transcript_text = _sanitize_voice_text(user_transcript)
        if not transcript_text:
            raise VoiceChatServiceError(
                stage="generation",
                public_message="Uploaded audio did not contain usable speech.",
                status_code=400,
                details={"reason": "empty_transcript"},
            )

        selected_language = _selected_voice_chat_language(language)
        transcript_language = _detect_voice_chat_language(transcript_text, selected_language)
        reply_language = selected_language or transcript_language
        reply_text = await self.generate_reply(
            transcript_text,
            history=history or [],
            language=reply_language,
        )
        audio_bytes = b""
        audio_content_type = VOICE_CHAT_TTS_MIME_TYPE
        audio_storage_key = ""
        audio_url = ""
        try:
            audio_bytes, audio_content_type = await self.synthesize_speech(
                reply_text,
                language=reply_language,
            )
            audio_storage_key, audio_url = await self.persist_reply_audio(
                audio_bytes,
                content_type=audio_content_type or VOICE_CHAT_TTS_MIME_TYPE,
            )
        except VoiceChatServiceError as exc:
            if exc.stage not in {"tts", "storage"}:
                raise
            logger.warning(
                "Voice chat reply audio unavailable; returning text-only response. stage=%s details=%s",
                exc.stage,
                exc.details,
            )

        return {
            "transcript_text": transcript_text,
            "reply_text": reply_text,
            "audio_bytes": audio_bytes,
            "audio_content_type": audio_content_type or VOICE_CHAT_TTS_MIME_TYPE,
            "audio_storage_key": audio_storage_key,
            "audio_url": audio_url,
            "reply_language": reply_language,
        }

    async def process_audio(
        self,
        audio_source: bytes | str | os.PathLike[str],
        *,
        filename: str | None,
        content_type: str | None,
        language: str | None,
        history: list[VoiceChatHistoryMessage],
    ) -> VoiceChatTurnResult:
        self.assert_configured()

        transcription = await self.transcribe_audio(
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

        detected_language = _detect_voice_chat_language(
            transcript_text,
            str(transcription.get("language") or language or "en"),
        )
        reply_payload = await self.process_transcript(
            transcript_text,
            history=history,
            language=language or detected_language,
        )

        return VoiceChatTurnResult(
            transcript_text=transcript_text,
            reply_text=str(reply_payload["reply_text"]),
            audio_bytes=bytes(reply_payload["audio_bytes"]),
            audio_content_type=str(reply_payload["audio_content_type"]),
            audio_storage_key=str(reply_payload["audio_storage_key"]),
            audio_url=str(reply_payload["audio_url"]),
            confidence=float(transcription.get("confidence") or 0.0),
            detected_language=detected_language,
            reply_language=str(reply_payload["reply_language"]),
        )


voice_chat_service = GeminiVoiceChatService()


async def process_voice_assistant_chat(user_transcript: str) -> dict[str, Any]:
    return await voice_chat_service.process_transcript(user_transcript)
