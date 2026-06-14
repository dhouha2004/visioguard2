from __future__ import annotations

import asyncio
import logging
import os
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from app.core.config import Settings, get_settings
from app.services.media_service import MediaProcessingError, media_pipeline_service

logger = logging.getLogger(__name__)
API_ROOT_DIR = Path(__file__).resolve().parents[2]
MIN_TRANSCRIBABLE_AUDIO_BYTES = 100
LANGUAGE_HINTS = {
    "fr": "French",
    "en": "English",
    "ar": "Tunisian Arabic (Darija)",
}
LANGUAGE_ALIASES = {
    "fr": "fr",
    "fr-fr": "fr",
    "french": "fr",
    "en": "en",
    "en-us": "en",
    "en-gb": "en",
    "english": "en",
    "ar": "ar",
    "ar-tn": "ar",
    "ar_tn": "ar",
    "arabic": "ar",
    "darija": "ar",
    "tunisian": "ar",
    "tunisian-arabic": "ar",
}
CONTENT_TYPE_SUFFIXES = {
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/mp4": ".m4a",
    "audio/m4a": ".m4a",
    "audio/aac": ".aac",
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/flac": ".flac",
}

try:
    from openai import AuthenticationError as OpenAIAuthenticationError
    from openai import OpenAI
    from openai import RateLimitError as OpenAIRateLimitError
except ImportError:  # pragma: no cover - exercised only when optional dependency is missing.
    OpenAI = None  # type: ignore[assignment]
    OpenAIAuthenticationError = None  # type: ignore[assignment]
    OpenAIRateLimitError = None  # type: ignore[assignment]

try:
    import whisper as openai_whisper
except ImportError:  # pragma: no cover - exercised only when optional dependency is missing.
    openai_whisper = None  # type: ignore[assignment]


@dataclass(slots=True, frozen=True)
class TranscriptionResult:
    text: str
    confidence: float
    language: str
    provider: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "text": self.text,
            "confidence": self.confidence,
            "language": self.language,
            "provider": self.provider,
        }


class TranscriptionServiceError(RuntimeError):
    def __init__(
        self,
        *,
        public_message: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(public_message)
        self.public_message = public_message
        self.details = details or {}


class TranscriptionConfigurationError(RuntimeError):
    def __init__(self, *, public_message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(public_message)
        self.public_message = public_message
        self.details = details or {}


class TranscriptionProvider(Protocol):
    provider_name: str

    def transcribe(
        self,
        source_path: str,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> TranscriptionResult: ...


def _resolve_runtime_path(path: str) -> str:
    if os.path.isabs(path):
        return path
    return str((API_ROOT_DIR / path).resolve())


def _transcription_temp_dir(settings: Settings) -> str:
    temp_dir = _resolve_runtime_path(settings.VOICE_ASSISTANT_TEMP_DIR)
    os.makedirs(temp_dir, exist_ok=True)
    return temp_dir


def _local_whisper_cache_dir(settings: Settings) -> str:
    cache_dir = settings.LOCAL_WHISPER_CACHE_DIR or os.path.join(settings.AI_MODELS_DIR, "whisper")
    resolved_cache_dir = _resolve_runtime_path(cache_dir)
    os.makedirs(resolved_cache_dir, exist_ok=True)
    return resolved_cache_dir


def _normalize_language(language: str | None) -> str | None:
    normalized = (language or "").strip().lower().replace("_", "-")
    if not normalized or normalized in {"auto", "detect", "und"}:
        return None
    return LANGUAGE_ALIASES.get(normalized, normalized)


def _detect_audio_suffix(filename: str | None, content_type: str | None) -> str:
    if filename and "." in filename:
        candidate = os.path.splitext(filename)[1].lower()
        if candidate:
            return candidate

    if content_type:
        candidate = CONTENT_TYPE_SUFFIXES.get(content_type.lower())
        if candidate:
            return candidate

    return ".wav"


def _materialize_audio_source(
    audio_source: bytes | str | os.PathLike[str],
    *,
    filename: str | None,
    content_type: str | None,
    settings: Settings,
) -> tuple[str, bool, int, str]:
    if isinstance(audio_source, (str, os.PathLike)):
        raw_source = os.fspath(audio_source)
        if raw_source.startswith(("http://", "https://")):
            raise ValueError("Remote audio URLs are not supported. Provide upload bytes or a local file path.")

        source_path = os.path.abspath(raw_source)
        if not os.path.exists(source_path):
            raise FileNotFoundError(f"Local audio file not found: {source_path}")

        return source_path, False, os.path.getsize(source_path), "local_path"

    audio_bytes = bytes(audio_source)
    if len(audio_bytes) < MIN_TRANSCRIBABLE_AUDIO_BYTES:
        raise ValueError("File empty or too short to transcribe")

    temp_dir = _transcription_temp_dir(settings)
    with tempfile.NamedTemporaryFile(
        dir=temp_dir,
        suffix=_detect_audio_suffix(filename, content_type),
        delete=False,
    ) as temp_file:
        temp_file.write(audio_bytes)
        temp_file.flush()
        temp_path = temp_file.name

    return temp_path, True, os.path.getsize(temp_path), "bytes"


def _allocate_normalized_audio_path(*, settings: Settings) -> str:
    temp_dir = _transcription_temp_dir(settings)
    with tempfile.NamedTemporaryFile(
        dir=temp_dir,
        suffix=".wav",
        delete=False,
    ) as temp_file:
        return temp_file.name


def _exception_details(
    exc: Exception,
    *,
    stage: str,
    provider: str | None = None,
    filename: str | None = None,
    content_type: str | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    details: dict[str, Any] = {
        "stage": stage,
        "exception_type": exc.__class__.__name__,
        "reason": str(exc),
    }
    if provider is not None:
        details["provider"] = provider
    if filename is not None:
        details["filename"] = filename
    if content_type is not None:
        details["content_type"] = content_type
    if extra:
        details.update(extra)
    return details


def get_transcription_config_status(*, settings: Settings | None = None) -> dict[str, Any]:
    resolved_settings = settings or get_settings()

    openai_missing: list[str] = []
    if OpenAI is None:
        openai_missing.append("openai package")
    if not resolved_settings.OPENAI_API_KEY:
        openai_missing.append("OPENAI_API_KEY")

    local_missing: list[str] = []
    if openai_whisper is None:
        local_missing.append("openai-whisper package")

    return {
        "mode": resolved_settings.TRANSCRIPTION_PROVIDER_MODE,
        "openai_available": not openai_missing,
        "openai_missing": openai_missing,
        "openai_model": resolved_settings.OPENAI_TRANSCRIBE_MODEL,
        "local_available": not local_missing,
        "local_missing": local_missing,
        "local_model": resolved_settings.LOCAL_WHISPER_MODEL,
        "local_device": resolved_settings.LOCAL_WHISPER_DEVICE,
        "local_cache_dir": _local_whisper_cache_dir(resolved_settings),
        "preload_on_startup": resolved_settings.LOCAL_WHISPER_PRELOAD_ON_STARTUP,
        "temp_dir": _transcription_temp_dir(resolved_settings),
    }


class OpenAITranscriptionProvider:
    provider_name = "openai"

    def __init__(self, *, settings: Settings | None = None) -> None:
        self._settings = settings or get_settings()
        self._client: Any | None = None
        self._client_api_key: str | None = None

    def _get_client(self) -> Any:
        if OpenAI is None:
            raise TranscriptionConfigurationError(
                public_message="OpenAI transcription is unavailable.",
                details=get_transcription_config_status(settings=self._settings),
            )

        if not self._settings.OPENAI_API_KEY:
            raise TranscriptionConfigurationError(
                public_message="OpenAI transcription is unavailable.",
                details=get_transcription_config_status(settings=self._settings),
            )

        if self._client is None or self._client_api_key != self._settings.OPENAI_API_KEY:
            self._client = OpenAI(api_key=self._settings.OPENAI_API_KEY)
            self._client_api_key = self._settings.OPENAI_API_KEY

        return self._client

    def transcribe(
        self,
        source_path: str,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> TranscriptionResult:
        client = self._get_client()
        normalized_language = _normalize_language(language)

        with open(source_path, "rb") as audio_file:
            request_kwargs: dict[str, Any] = {
                "model": self._settings.OPENAI_TRANSCRIBE_MODEL,
                "file": audio_file,
            }
            if normalized_language:
                request_kwargs["language"] = normalized_language
            if prompt:
                request_kwargs["prompt"] = prompt

            transcript = client.audio.transcriptions.create(**request_kwargs)

        text = (getattr(transcript, "text", "") or "").strip()
        detected_language = _normalize_language(getattr(transcript, "language", None)) or normalized_language or ""
        return TranscriptionResult(
            text=text,
            confidence=0.0,
            language=detected_language,
            provider=self.provider_name,
        )


class LocalWhisperTranscriptionProvider:
    provider_name = "local_whisper"

    def __init__(self, *, settings: Settings | None = None) -> None:
        self._settings = settings or get_settings()
        self._model: Any | None = None
        self._lock = threading.Lock()

    def _get_model(self) -> Any:
        if openai_whisper is None:
            raise TranscriptionConfigurationError(
                public_message="Local Whisper transcription is unavailable.",
                details=get_transcription_config_status(settings=self._settings),
            )

        if self._model is None:
            with self._lock:
                if self._model is None:
                    logger.info(
                        "Loading local Whisper model. model=%s device=%s cache_dir=%s",
                        self._settings.LOCAL_WHISPER_MODEL,
                        self._settings.LOCAL_WHISPER_DEVICE,
                        _local_whisper_cache_dir(self._settings),
                    )
                    self._model = openai_whisper.load_model(
                        self._settings.LOCAL_WHISPER_MODEL,
                        device=self._settings.LOCAL_WHISPER_DEVICE,
                        download_root=_local_whisper_cache_dir(self._settings),
                    )

        return self._model

    def preload(self) -> None:
        self._get_model()

    def transcribe(
        self,
        source_path: str,
        *,
        language: str | None = None,
        prompt: str | None = None,
    ) -> TranscriptionResult:
        model = self._get_model()
        normalized_language = _normalize_language(language)
        del prompt
        raw = model.transcribe(
            source_path,
            task="transcribe",
            language=normalized_language,
            condition_on_previous_text=False,
            temperature=0.0,
            fp16=False,
            verbose=False,
        )
        text = str(raw.get("text") or "").strip()
        detected_language = _normalize_language(raw.get("language")) or normalized_language or ""
        return TranscriptionResult(
            text=text,
            confidence=_estimate_local_confidence(raw),
            language=detected_language,
            provider=self.provider_name,
        )


def _estimate_local_confidence(raw_result: dict[str, Any]) -> float:
    segments = raw_result.get("segments")
    if not isinstance(segments, list) or not segments:
        return 0.0

    confidences: list[float] = []
    for segment in segments:
        if not isinstance(segment, dict):
            continue
        no_speech_prob = segment.get("no_speech_prob")
        if isinstance(no_speech_prob, (int, float)):
            confidences.append(max(0.0, min(1.0, 1.0 - float(no_speech_prob))))

    if not confidences:
        return 0.0

    return round(sum(confidences) / len(confidences), 3)


class ProviderResilientTranscriptionService:
    def __init__(
        self,
        *,
        settings: Settings | None = None,
        openai_provider: TranscriptionProvider | None = None,
        local_provider: LocalWhisperTranscriptionProvider | TranscriptionProvider | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        self._openai_provider = openai_provider or OpenAITranscriptionProvider(settings=self._settings)
        self._local_provider = local_provider or LocalWhisperTranscriptionProvider(settings=self._settings)

    async def transcribe_audio(
        self,
        audio_source: bytes | str | os.PathLike[str],
        *,
        filename: str | None = None,
        content_type: str | None = None,
        language: str | None = None,
        prompt: str | None = None,
    ) -> TranscriptionResult:
        return await asyncio.to_thread(
            self._transcribe_sync,
            audio_source,
            filename=filename,
            content_type=content_type,
            language=language,
            prompt=prompt,
        )

    def preload_local_provider(self) -> None:
        preload = getattr(self._local_provider, "preload", None)
        if callable(preload):
            preload()

    def _should_switch_to_local(self, exc: Exception) -> bool:
        if isinstance(exc, TranscriptionConfigurationError):
            return True

        if OpenAIRateLimitError is not None and isinstance(exc, OpenAIRateLimitError):
            return True

        if OpenAIAuthenticationError is not None and isinstance(exc, OpenAIAuthenticationError):
            return True

        return False

    def _transcribe_sync(
        self,
        audio_source: bytes | str | os.PathLike[str],
        *,
        filename: str | None,
        content_type: str | None,
        language: str | None,
        prompt: str | None,
    ) -> TranscriptionResult:
        source_path = ""
        normalized_source_path = ""
        normalized_output_path = ""
        should_cleanup = False
        source_size = 0
        source_kind = "bytes"
        fallback_details: dict[str, Any] | None = None
        normalized_language = _normalize_language(language)
        language_label = normalized_language or "auto"

        try:
            source_path, should_cleanup, source_size, source_kind = _materialize_audio_source(
                audio_source,
                filename=filename,
                content_type=content_type,
                settings=self._settings,
            )
            normalized_output_path = _allocate_normalized_audio_path(settings=self._settings)
            normalized_source_path = media_pipeline_service.normalize_audio(
                source_path,
                normalized_output_path,
            )

            if self._settings.TRANSCRIPTION_PROVIDER_MODE == "local_only":
                result = self._local_provider.transcribe(
                    normalized_source_path,
                    language=normalized_language,
                    prompt=None,
                )
                logger.info(
                    "Local Success: mode=%s model=%s language=%s bytes=%s source_kind=%s",
                    self._settings.TRANSCRIPTION_PROVIDER_MODE,
                    self._settings.LOCAL_WHISPER_MODEL,
                    language_label,
                    source_size,
                    source_kind,
                )
                return result

            try:
                result = self._openai_provider.transcribe(
                    normalized_source_path,
                    language=normalized_language,
                    prompt=prompt,
                )
                logger.info(
                    "OpenAI Success: mode=%s model=%s language=%s bytes=%s source_kind=%s",
                    self._settings.TRANSCRIPTION_PROVIDER_MODE,
                    self._settings.OPENAI_TRANSCRIBE_MODEL,
                    language_label,
                    source_size,
                    source_kind,
                )
                return result
            except Exception as exc:
                if (
                    self._settings.TRANSCRIPTION_PROVIDER_MODE == "provider_resilient"
                    and self._should_switch_to_local(exc)
                ):
                    fallback_details = {
                        "primary_exception_type": exc.__class__.__name__,
                        "primary_reason": str(exc),
                    }
                    logger.warning(
                        "OpenAI Failed - Switching to Local: exception_type=%s reason=%s model=%s language=%s bytes=%s",
                        exc.__class__.__name__,
                        exc,
                        self._settings.OPENAI_TRANSCRIBE_MODEL,
                        language_label,
                        source_size,
                    )
                else:
                    raise

            result = self._local_provider.transcribe(
                normalized_source_path,
                language=normalized_language,
                prompt=None,
            )
            logger.info(
                "Local Success: mode=%s model=%s language=%s bytes=%s source_kind=%s",
                self._settings.TRANSCRIPTION_PROVIDER_MODE,
                self._settings.LOCAL_WHISPER_MODEL,
                language_label,
                source_size,
                source_kind,
            )
            return result
        except ValueError:
            raise
        except MediaProcessingError as exc:
            logger.error(
                "Audio normalization failed before transcription. details=%s",
                exc.details,
            )
            raise TranscriptionServiceError(
                public_message="Audio normalization failed.",
                details=_exception_details(
                    exc,
                    stage="normalization",
                    provider=(
                        "local_whisper"
                        if self._settings.TRANSCRIPTION_PROVIDER_MODE == "local_only"
                        else "openai"
                    ),
                    filename=filename,
                    content_type=content_type,
                    extra={
                        "mode": self._settings.TRANSCRIPTION_PROVIDER_MODE,
                        "source_kind": source_kind,
                        "source_size": source_size,
                        "temp_dir": _transcription_temp_dir(self._settings),
                        "normalized_path": normalized_source_path or None,
                        "normalized_output_path": normalized_output_path or None,
                        "media_details": exc.details,
                    },
                ),
            ) from exc
        except TranscriptionServiceError:
            raise
        except Exception as exc:
            raise TranscriptionServiceError(
                public_message="Audio transcription failed.",
                details=_exception_details(
                    exc,
                    stage="transcription",
                    provider=(
                        "local_whisper"
                        if fallback_details or self._settings.TRANSCRIPTION_PROVIDER_MODE == "local_only"
                        else "openai"
                    ),
                    filename=filename,
                    content_type=content_type,
                    extra={
                        "mode": self._settings.TRANSCRIPTION_PROVIDER_MODE,
                        "source_kind": source_kind,
                        "source_size": source_size,
                        "temp_dir": _transcription_temp_dir(self._settings),
                        **(fallback_details or {}),
                    },
                ),
            ) from exc
        finally:
            if normalized_source_path:
                media_pipeline_service.cleanup_temp_file(normalized_source_path)
            if normalized_output_path and normalized_output_path != normalized_source_path:
                media_pipeline_service.cleanup_temp_file(normalized_output_path)
            if should_cleanup and source_path and os.path.exists(source_path):
                os.unlink(source_path)


class TranscriptionServiceFactory:
    @staticmethod
    def create(*, settings: Settings | None = None) -> ProviderResilientTranscriptionService:
        resolved_settings = settings or get_settings()
        return ProviderResilientTranscriptionService(settings=resolved_settings)


_transcription_service: ProviderResilientTranscriptionService | None = None
_transcription_service_signature: tuple[Any, ...] | None = None


def _transcription_service_signature_for(settings: Settings) -> tuple[Any, ...]:
    return (
        settings.TRANSCRIPTION_PROVIDER_MODE,
        settings.OPENAI_API_KEY,
        settings.OPENAI_TRANSCRIBE_MODEL,
        settings.LOCAL_WHISPER_MODEL,
        settings.LOCAL_WHISPER_CACHE_DIR,
        settings.LOCAL_WHISPER_DEVICE,
        settings.VOICE_ASSISTANT_TEMP_DIR,
    )


def get_transcription_service() -> ProviderResilientTranscriptionService:
    global _transcription_service, _transcription_service_signature

    settings = get_settings()
    signature = _transcription_service_signature_for(settings)
    if _transcription_service is None or _transcription_service_signature != signature:
        _transcription_service = TranscriptionServiceFactory.create(settings=settings)
        _transcription_service_signature = signature

    return _transcription_service


async def preload_local_whisper_model() -> None:
    settings = get_settings()
    if (
        settings.TRANSCRIPTION_PROVIDER_MODE == "openai_only"
        or not settings.LOCAL_WHISPER_PRELOAD_ON_STARTUP
    ):
        return

    await asyncio.to_thread(get_transcription_service().preload_local_provider)
