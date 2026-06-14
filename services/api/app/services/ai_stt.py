import logging
from typing import Any

from app.services.transcription_service import (
    TranscriptionServiceError,
    get_transcription_service,
)

logger = logging.getLogger(__name__)


class STTServiceError(RuntimeError):
    def __init__(
        self,
        *,
        public_message: str,
        status_code: int,
        error_code: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(public_message)
        self.public_message = public_message
        self.status_code = status_code
        self.error_code = error_code
        self.details = details or {}


class STTService:
    async def transcribe_audio(
        self,
        audio_bytes: bytes,
        language: str = "fr",
        *,
        filename: str | None = None,
        content_type: str | None = None,
    ) -> dict:
        try:
            transcription = await get_transcription_service().transcribe_audio(
                audio_bytes,
                filename=filename,
                content_type=content_type,
                language=language,
            )
            transcription_payload = transcription.as_dict()
            transcript_text = str(transcription_payload.get("text") or "").strip()
            if not transcript_text:
                raise STTServiceError(
                    public_message="Uploaded audio did not contain usable speech.",
                    status_code=422,
                    error_code="NO_SPEECH_DETECTED",
                    details={
                        "stage": "validation",
                        "validation_reason": "empty_transcript",
                        "bytes_received": len(audio_bytes),
                        "filename": filename,
                        "content_type": content_type,
                        "requested_language": language,
                        "detected_language": transcription_payload.get("language"),
                        "provider": transcription_payload.get("provider"),
                        "confidence": transcription_payload.get("confidence"),
                    },
                )

            transcription_payload["text"] = transcript_text
            return transcription_payload
        except ValueError as exc:
            raise STTServiceError(
                public_message=str(exc) or "Uploaded audio is invalid.",
                status_code=400,
                error_code="INVALID_AUDIO",
                details={
                    "stage": "validation",
                    "validation_reason": "invalid_audio_source",
                    "bytes_received": len(audio_bytes),
                    "filename": filename,
                    "content_type": content_type,
                    "requested_language": language,
                },
            ) from exc
        except STTServiceError:
            raise
        except TranscriptionServiceError as exc:
            logger.error("STT transcription failed after provider routing. details=%s", exc.details)
            raise STTServiceError(
                public_message=exc.public_message,
                status_code=503,
                error_code="TRANSCRIPTION_UNAVAILABLE",
                details={
                    **exc.details,
                    "bytes_received": len(audio_bytes),
                    "filename": filename,
                    "content_type": content_type,
                    "requested_language": language,
                },
            ) from exc
        except Exception as exc:
            logger.exception("STT transcription failed unexpectedly: %s", exc)
            raise STTServiceError(
                public_message="Audio transcription failed.",
                status_code=503,
                error_code="TRANSCRIPTION_UNAVAILABLE",
                details={
                    "stage": "transcription",
                    "exception_type": exc.__class__.__name__,
                    "reason": str(exc),
                    "bytes_received": len(audio_bytes),
                    "filename": filename,
                    "content_type": content_type,
                    "requested_language": language,
                    "provider": "none",
                },
            ) from exc


stt_service = STTService()
