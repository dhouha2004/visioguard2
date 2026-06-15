import asyncio
import base64
import logging
import sys
import time
import traceback
import uuid
from datetime import datetime, timedelta, timezone
from io import BytesIO

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import get_current_user_id
from app.core.storage import (
    MediaStorageError,
    StorageService,
    get_media_access_details,
    get_storage_service_dependency,
    resolve_local_media_path,
    upload_file,
)
from app.models.models import (
    Location,
    MEDIA_PROCESSING_STATUS_PENDING_AI,
    MediaAsset,
)
from app.schemas.schemas import (
    AIErrorResponse,
    AIMeta,
    EnvironmentAnalysisResponse,
    EnvironmentAnalysisResult,
    EmergencyAlertRequest,
    ExpiryResponse,
    ExpiryResult,
    HazardItem,
    HazardResponse,
    HazardResult,
    IntentResponse,
    IntentResult,
    OCRResponse,
    OCRResult,
    SceneResponse,
    SceneResult,
    TranscribeResponse,
    TranscribeResult,
    VoiceAssistantResponse,
    VoiceAssistantResult,
    VoiceAssistantUploadResponse,
    VoiceAssistantUploadResult,
)
from app.services.ai_intent import intent_service
from app.services.ai_ocr_gemini import extract_text_with_gemini
from app.services.ai_voice_assistant import (
    MIN_TRANSCRIBABLE_AUDIO_BYTES,
    VoiceAssistantConfigurationError,
    VoiceAssistantServiceError,
    get_voice_assistant_config_status,
    voice_assistant_service,
)
from app.services.emergency_service import get_emergency_user, trigger_emergency
from app.services.openai_voice_chat import (
    VoiceChatConfigurationError,
    VoiceChatServiceError,
    parse_voice_chat_history_json,
    process_voice_assistant_audio,
)
from app.services.ocr_text_filter import finalize_ocr_text

router = APIRouter(tags=["ai"])
logger = logging.getLogger(__name__)
OCR_LOW_CONFIDENCE_THRESHOLD = 0.35
EXPIRY_LOW_CONFIDENCE_THRESHOLD = 0.74


def _safe_console_log(message: str) -> None:
    encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
    safe_message = message.encode(encoding, errors="replace").decode(encoding, errors="replace")
    print(safe_message, flush=True)


MAX_IMAGE_SIZE = 10 * 1024 * 1024  # 10MB
MAX_AUDIO_SIZE = 25 * 1024 * 1024  # 25MB
VOICE_ASSISTANT_REQUEST_TIMEOUT_SECONDS = 90
VOICE_ASSISTANT_TTS_TIMEOUT_SECONDS = 45
CONTENT_TYPE_EXTENSIONS = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/m4a": "m4a",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
}


async def _get_latest_user_location_hint(
    db: AsyncSession,
    user_id: str,
) -> dict[str, float | str] | None:
    try:
        user_uuid = uuid.UUID(str(user_id))
    except (TypeError, ValueError):
        return None

    statement = (
        select(Location)
        .where(
            Location.user_id == user_uuid,
            Location.expires_at > datetime.now(timezone.utc),
        )
        .order_by(Location.created_at.desc())
        .limit(1)
    )
    result = await db.execute(statement)
    location = result.scalar_one_or_none()
    if location is None:
        return None

    return {
        "latitude": float(location.latitude),
        "longitude": float(location.longitude),
        "label": "your current area",
    }


def _voice_debug(message: str, icon: str = "ℹ️", **context) -> None:
    details: list[str] = []
    for key, value in context.items():
        if value is None:
            continue
        if isinstance(value, str):
            compact = " ".join(value.split())
            if len(compact) > 180:
                compact = f"{compact[:177].rstrip()}..."
            rendered = compact
        elif isinstance(value, (bytes, bytearray)):
            rendered = f"<{len(value)} bytes>"
        else:
            rendered = str(value)
        details.append(f"{key}={rendered!r}")

    line = f"{icon} [voice-endpoint] {message}"
    if details:
        line = f"{line} | {' '.join(details)}"

    _safe_console_log(line)
    logger.info(line)


def _build_inline_audio_base64(audio_bytes: bytes, *, max_bytes: int) -> str | None:
    if not audio_bytes or max_bytes <= 0 or len(audio_bytes) > max_bytes:
        return None
    return base64.b64encode(audio_bytes).decode("ascii")


def _build_media_uploads_url(file_key: str) -> str:
    normalized = (file_key or "").strip().replace("\\", "/").lstrip("/")
    if not normalized:
        return ""
    return f"/media_uploads/{normalized}"


def _get_ocr_confidence(raw: dict) -> float:
    try:
        return max(0.0, min(float(raw.get("confidence", 0.0) or 0.0), 1.0))
    except (TypeError, ValueError):
        return 0.0


def _get_expiry_confidence(raw: dict) -> float:
    try:
        return max(0.0, min(float(raw.get("confidence", 0.0) or 0.0), 1.0))
    except (TypeError, ValueError):
        return 0.0


def _should_retry_balanced_ocr(*, speed: str, raw: dict, filtered_text: str) -> bool:
    if speed != "realtime":
        return False
    return not filtered_text.strip() or _get_ocr_confidence(raw) < OCR_LOW_CONFIDENCE_THRESHOLD


def _should_retry_balanced_expiry(*, speed: str, raw: dict) -> bool:
    if speed != "realtime":
        return False

    best_guess = str(raw.get("best_guess") or "").strip()
    status = str(raw.get("status") or "unknown").strip().lower()
    if not best_guess or status == "unknown":
        return True

    return _get_expiry_confidence(raw) < EXPIRY_LOW_CONFIDENCE_THRESHOLD


def _should_try_gemini_ocr_fallback(*, raw: dict, filtered_text: str) -> bool:
    del raw
    # Only escalate to generative OCR when the local OCR stack produced no useful text.
    # If we already have readable text, returning it is both faster and more faithful.
    return not filtered_text.strip()


def _resolve_media_response_url(request: Request, value: str) -> str:
    trimmed = (value or "").strip()
    if not trimmed:
        return ""
    if trimmed.lower().startswith(("http://", "https://")):
        return trimmed
    if not trimmed.startswith("/"):
        trimmed = f"/{trimmed}"
    return f"{str(request.base_url).rstrip('/')}{trimmed}"


def _ai_error(error_code: str, message: str, status: int = 500, details: dict | None = None):
    trace_id = str(uuid.uuid4())
    return JSONResponse(
        status_code=status,
        content=AIErrorResponse(
            ok=False,
            error_code=error_code,
            message=message,
            details=details,
            trace_id=trace_id,
        ).model_dump(),
    )


def _voice_storage_error(
    *,
    stage: str,
    message: str,
    exc: Exception,
    extra_details: dict | None = None,
):
    details = {
        "stage": stage,
        "exception_type": exc.__class__.__name__,
        "reason": str(exc),
    }
    if isinstance(exc, MediaStorageError):
        details.update(exc.details)
    if extra_details:
        details.update(extra_details)

    return _ai_error("VOICE_STORAGE_FAILED", message, 503, details=details)


def _voice_precondition_error(exc: VoiceAssistantConfigurationError):
    return _ai_error(
        "VOICE_ASSISTANT_DISABLED",
        exc.public_message,
        412,
        details=exc.details,
    )


async def _commit_db_work(db: AsyncSession, *, stage: str) -> None:
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("AI database commit failed. stage=%s", stage)
        raise


async def _trigger_voice_emergency_alert(
    db: AsyncSession,
    *,
    user_id: str,
    transcript_text: str,
    language: str,
) -> dict[str, bool]:
    del language  # The spoken follow-up is generated separately after the trigger outcome is known.
    emergency_message = (transcript_text or "").strip()[:500] or None

    try:
        user = await get_emergency_user(db, uuid.UUID(user_id))
        _, session, dispatch, already_open = await trigger_emergency(
            db,
            user=user,
            body=EmergencyAlertRequest(
                alert_type="emergency",
                risk_level="HIGH",
                message=emergency_message,
                trigger_source="voice",
            ),
        )
        await _commit_db_work(db, stage="voice_assistant_emergency_alert")
        logger.warning(
            "Voice assistant triggered emergency alert. user_id=%s session_id=%s already_open=%s delivery_state=%s",
            user_id,
            getattr(session, "id", None),
            already_open,
            getattr(dispatch, "assistant_delivery_state", "unknown"),
        )
        return {
            "already_open": bool(already_open),
            "trigger_failed": False,
        }
    except HTTPException as exc:
        await db.rollback()
        logger.warning(
            "Voice assistant detected emergency but could not trigger the protocol. user_id=%s status=%s detail=%s",
            user_id,
            exc.status_code,
            exc.detail,
        )
        return {
            "already_open": False,
            "trigger_failed": True,
        }
    except Exception:
        await db.rollback()
        logger.exception(
            "Voice assistant emergency alert trigger failed unexpectedly. user_id=%s",
            user_id,
        )
        return {
            "already_open": False,
            "trigger_failed": True,
        }


def _load_image(file_bytes: bytes):
    try:
        from PIL import Image, ImageOps

        img = Image.open(BytesIO(file_bytes))
        img.verify()
        img = Image.open(BytesIO(file_bytes))  # reopen after verify
        return ImageOps.exif_transpose(img).convert("RGB")
    except ImportError:
        raise HTTPException(status_code=501, detail="PIL/Pillow not installed - AI features unavailable")
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid image file")
def _should_notify_assistant_for_expiry(raw: dict) -> bool:
    if raw.get("assistant_alert_required") is not None:
        return bool(raw.get("assistant_alert_required"))
    return raw.get("status") in {"expired", "warning"} and bool(raw.get("best_guess"))


def _build_expiry_assistant_alert_message(raw: dict) -> str:
    expiry_date_iso = str(raw.get("best_guess") or "").strip()
    days_remaining = raw.get("days_remaining")
    status = str(raw.get("status") or "unknown").strip().lower()

    if status == "expired" and isinstance(days_remaining, int):
        return (
            f"Emergency food safety alert: this product is expired. Do not use it. "
            f"Expiry date: {expiry_date_iso}."
        )

    if status == "warning" and isinstance(days_remaining, int):
        return (
            f"Food safety alert: only {days_remaining} days remaining before expiration. "
            f"Expiry date: {expiry_date_iso}."
        )

    return f"Food safety alert: check the product expiry date {expiry_date_iso}."


def _build_expiry_assistant_feedback(
    language: str,
    alert_status: str,
    *,
    emergency: bool = False,
) -> str | None:
    normalized_language = (language or "en").strip().lower()

    messages = {
        "en": {
            "realtime": (
                "Emergency alert sent to your linked assistant."
                if emergency
                else "Your assistant has been alerted automatically."
            ),
            "push": (
                "Emergency alert sent to your linked assistant's phone."
                if emergency
                else "Your assistant will receive an alert on their phone automatically."
            ),
            "offline": (
                "Your linked assistant could not be reached immediately, but the emergency alert was recorded."
                if emergency
                else "Your assistant could not be reached immediately, but the alert was recorded."
            ),
            "suppressed": (
                "Your linked assistant was already warned recently about this expired product."
                if emergency
                else "Your assistant was already notified recently."
            ),
        },
        "fr": {
            "realtime": (
                "Une alerte d'urgence a ete envoyee a votre assistant."
                if emergency
                else "Votre assistant a ete averti automatiquement."
            ),
            "push": (
                "Une alerte d'urgence sera envoyee automatiquement sur le telephone de votre assistant."
                if emergency
                else "Votre assistant recevra automatiquement une notification."
            ),
            "offline": (
                "Votre assistant n'a pas pu etre joint immediatement, mais l'alerte d'urgence a ete enregistree."
                if emergency
                else "Votre assistant n'a pas pu etre joint immediatement, mais l'alerte a ete enregistree."
            ),
            "suppressed": (
                "Votre assistant a deja ete averti recemment de ce produit expire."
                if emergency
                else "Votre assistant a deja ete averti recemment."
            ),
        },
        "ar": {
            "realtime": "تم تنبيه مساعدك تلقائيا.",
            "push": "سيتلقى مساعدك اشعارا على الهاتف تلقائيا.",
            "offline": "تعذر الوصول الى مساعدك فورا، لكن تم تسجيل التنبيه.",
            "suppressed": "تم تنبيه مساعدك مؤخرا بالفعل.",
        },
    }

    language_messages = messages.get(normalized_language, messages["en"])
    return language_messages.get(alert_status)


async def _save_media(
    db: AsyncSession,
    user_id: str,
    file_bytes: bytes,
    media_type: str,
    content_type: str,
    *,
    file_key: str | None = None,
    processing_status: str = "skipped",
    storage_service: StorageService | None = None,
) -> MediaAsset:
    settings = get_settings()
    ext = CONTENT_TYPE_EXTENSIONS.get(content_type.lower()) if content_type else None
    if not ext:
        ext = "jpg" if media_type == "image" else "wav"

    s3_key = file_key or f"ai/{media_type}/{uuid.uuid4()}.{ext}"
    if storage_service is None:
        upload_file(file_bytes, s3_key, content_type=content_type)
    else:
        storage_service.store_bytes(file_bytes, s3_key, content_type=content_type)

    media = MediaAsset(
        user_id=uuid.UUID(user_id),
        s3_key=s3_key,
        media_type=media_type,
        content_type=content_type,
        file_size=len(file_bytes),
        processing_status=processing_status,
        expires_at=datetime.now(timezone.utc) + timedelta(hours=settings.MEDIA_TTL_HOURS),
    )
    db.add(media)
    await db.flush()
    return media


def _build_voice_upload_message(*, storage: str, voice_enabled: bool) -> str:
    if not voice_enabled:
        if storage == "local":
            return "Audio saved locally for later review."
        return "Audio saved for later review."

    if storage == "local":
        return "Audio saved locally for later processing."
    return "Audio saved for later processing."


def _voice_upload_response(
    *,
    media: MediaAsset,
    media_access: dict,
    voice_enabled: bool,
    elapsed_ms: int,
) -> VoiceAssistantUploadResponse:
    storage = str(media_access.get("storage") or "local")
    return VoiceAssistantUploadResponse(
        ok=True,
        status="saved_locally" if storage == "local" else "saved",
        ai_processed=False,
        message=_build_voice_upload_message(storage=storage, voice_enabled=voice_enabled),
        result=VoiceAssistantUploadResult(
            media_asset_id=media.id,
            media_url=str(media_access["url"]),
            storage=storage,
            file_key=media.s3_key,
            content_type=media.content_type,
            file_size=media.file_size or 0,
            processing_status=media.processing_status,
            created_at=media.created_at,
        ),
        meta=AIMeta(processing_ms=elapsed_ms),
    )


@router.post("/ai/voice-assistant/chat")
async def voice_chat_endpoint(
    file: UploadFile = File(...),
    language: str = Form(default="auto"),
    history: str = Form(default="[]"),
    current_user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    file_bytes = await file.read()
    if len(file_bytes) < MIN_TRANSCRIBABLE_AUDIO_BYTES:
        return _ai_error("EMPTY_AUDIO", "File empty or too short to process", 400)
    if len(file_bytes) > MAX_AUDIO_SIZE:
        return _ai_error("INVALID_AUDIO", "Audio too large (max 25MB)", 413)

    try:
        parsed_history = parse_voice_chat_history_json(history)
    except ValueError as exc:
        return _ai_error("INVALID_HISTORY", str(exc), 400)

    input_content_type = file.content_type or "audio/mp4"
    user_location_hint = await _get_latest_user_location_hint(db, current_user_id)

    try:
        result = await asyncio.wait_for(
            process_voice_assistant_audio(
                file_bytes,
                filename=file.filename,
                content_type=input_content_type,
                language=language,
                history=parsed_history,
                user_location=user_location_hint,
            ),
            timeout=VOICE_ASSISTANT_REQUEST_TIMEOUT_SECONDS,
        )
    except VoiceChatConfigurationError as exc:
        return _ai_error("VOICE_CHAT_DISABLED", exc.public_message, 412, details=exc.details)
    except TimeoutError:
        return _ai_error(
            "VOICE_CHAT_TIMEOUT",
            "Voice chat processing timed out.",
            504,
            details={
                "stage": "processing",
                "timeout_seconds": VOICE_ASSISTANT_REQUEST_TIMEOUT_SECONDS,
                "filename": file.filename,
                "content_type": input_content_type,
            },
        )
    except ValueError as exc:
        return _ai_error("INVALID_AUDIO", str(exc), 400)
    except VoiceChatServiceError as exc:
        return _ai_error(
            f"VOICE_{exc.stage.upper()}_FAILED",
            exc.public_message,
            exc.status_code,
            details=exc.details,
        )
    except Exception as exc:
        logger.exception("Voice chat processing failed unexpectedly.")
        return _ai_error(
            "VOICE_CHAT_FAILED",
            "Voice chat processing failed unexpectedly.",
            500,
            details={
                "stage": "processing",
                "exception_type": exc.__class__.__name__,
                "reason": str(exc),
            },
        )

    return result


@router.post("/ai/ocr", response_model=OCRResponse)
async def ocr_endpoint(
    file: UploadFile = File(...),
    language: str = Form(default="fr"),
    speed: str = Form(default="realtime"),
    user_id: str = Depends(get_current_user_id),
):
    del user_id
    file_bytes = await file.read()
    if len(file_bytes) > MAX_IMAGE_SIZE:
        return _ai_error("INVALID_IMAGE", "Image too large (max 10MB)", 413)

    image = _load_image(file_bytes)

    t0 = time.monotonic()
    from app.services.ai_ocr import ocr_service
    ocr_speed = "balanced" if (speed or "").strip().lower() == "balanced" else "realtime"
    response_ocr_model: str | None = None

    try:
        raw = await ocr_service.read_text(image, language, mode=ocr_speed)
        filtered = await finalize_ocr_text(
            str(raw.get("raw_text") or raw.get("text") or ""),
            language=language,
            mode=ocr_speed,
        )
        if _should_retry_balanced_ocr(
            speed=ocr_speed,
            raw=raw,
            filtered_text=filtered.filtered_text,
        ):
            logger.info(
                "OCR realtime fast path was inconclusive; retrying balanced mode. language=%s confidence=%.3f",
                language,
                _get_ocr_confidence(raw),
            )
            raw = await ocr_service.read_text(image, language, mode="balanced")
            filtered = await finalize_ocr_text(
                str(raw.get("raw_text") or raw.get("text") or ""),
                language=language,
                mode="balanced",
            )

        if _should_try_gemini_ocr_fallback(raw=raw, filtered_text=filtered.filtered_text):
            gemini_result = await extract_text_with_gemini(image)
            if gemini_result is not None and gemini_result.text.strip():
                gemini_filtered = await finalize_ocr_text(
                    gemini_result.text,
                    language=language,
                    mode="balanced",
                )
                if gemini_filtered.has_useful_text:
                    raw = {
                        "text": gemini_result.text,
                        "raw_text": gemini_result.text,
                        "confidence": max(_get_ocr_confidence(raw), OCR_LOW_CONFIDENCE_THRESHOLD),
                        "blocks": [],
                        "language": language,
                        "provider": gemini_result.provider,
                        "ocr_profile": "gemini:vision",
                    }
                    filtered = gemini_filtered
                    response_ocr_model = gemini_result.model
                    logger.info(
                        "OCR Gemini fallback supplied useful text. model=%s filtered_chars=%s language=%s",
                        gemini_result.model,
                        len(gemini_filtered.filtered_text),
                        language,
                    )
    except Exception as exc:
        logger.exception("OCR processing failed unexpectedly. language=%s", language)
        return _ai_error(
            "AI_OCR_FAILED",
            "OCR processing failed unexpectedly.",
            500,
            details={
                "exception_type": exc.__class__.__name__,
                "language": language,
                "speed": ocr_speed,
                "reason": str(exc),
            },
        )

    elapsed = int((time.monotonic() - t0) * 1000)
    logger.info(
        "OCR text filtered. ocr_provider=%s filter_provider=%s raw_chars=%s filtered_chars=%s language=%s",
        raw.get("provider", ""),
        filtered.provider,
        len(filtered.raw_text),
        len(filtered.filtered_text),
        language,
    )

    return OCRResponse(
        ok=True,
        language=language,
        confidence=_get_ocr_confidence(raw),
        ocr_profile=str(raw.get("ocr_profile") or ""),
        ocr_provider=str(raw.get("provider") or ""),
        filter_provider=filtered.provider,
        ocr_model=response_ocr_model,
        result=OCRResult(
            full_text=filtered.filtered_text,
            blocks=raw.get("blocks", []),
        ),
        meta=AIMeta(processing_ms=elapsed),
    )


@router.post("/ai/scene", response_model=SceneResponse)
async def scene_endpoint(
    file: UploadFile = File(...),
    language: str = Form(default="fr"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    file_bytes = await file.read()
    if len(file_bytes) > MAX_IMAGE_SIZE:
        return _ai_error("INVALID_IMAGE", "Image too large (max 10MB)", 413)

    await _save_media(db, user_id, file_bytes, "image", file.content_type or "image/jpeg")
    image = _load_image(file_bytes)

    t0 = time.monotonic()
    from app.services.ai_scene import scene_service

    raw = await scene_service.analyze_scene(image, language)
    elapsed = int((time.monotonic() - t0) * 1000)

    objects = raw.get("objects", [])
    avg_conf = sum(obj.get("confidence", 0) for obj in objects) / max(len(objects), 1)

    return SceneResponse(
        ok=True,
        language=language,
        confidence=round(avg_conf, 3),
        result=SceneResult(
            objects=objects,
            colors=raw.get("colors", []),
            summary_text=raw.get("caption", ""),
        ),
        meta=AIMeta(processing_ms=elapsed),
    )


@router.post("/ai/environment", response_model=EnvironmentAnalysisResponse)
async def environment_endpoint(
    file: UploadFile = File(...),
    language: str = Form(default="fr"),
    user_profile: str = Form(default="blind"),
    analysis_mode: str = Form(default="standard"),
    user_id: str = Depends(get_current_user_id),
):
    del user_id
    file_bytes = await file.read()
    if len(file_bytes) > MAX_IMAGE_SIZE:
        return _ai_error("INVALID_IMAGE", "Image too large (max 10MB)", 413)

    image = _load_image(file_bytes)

    t0 = time.monotonic()
    from app.services.ai_environment import environment_service

    try:
        raw = await environment_service.analyze_environment(
            image,
            language=language,
            user_profile=user_profile,
            analysis_mode=analysis_mode,
        )
    except Exception as exc:
        logger.exception(
            "Environment analysis failed unexpectedly. language=%s user_profile=%s analysis_mode=%s",
            language,
            user_profile,
            analysis_mode,
        )
        return _ai_error(
            "AI_ENVIRONMENT_FAILED",
            "Environment analysis failed unexpectedly.",
            500,
            details={
                "analysis_mode": analysis_mode,
                "exception_type": exc.__class__.__name__,
                "language": language,
                "reason": str(exc),
                "user_profile": user_profile,
            },
        )

    elapsed = int((time.monotonic() - t0) * 1000)

    return EnvironmentAnalysisResponse(
        ok=True,
        language=language,
        confidence=raw.get("confidence", 0.0),
        result=EnvironmentAnalysisResult(
            summary=raw.get("summary", ""),
            spoken_alert=raw.get("spoken_alert", ""),
            risk_level=raw.get("risk_level", "none"),
            recommended_action=raw.get("recommended_action", ""),
            objects=raw.get("objects", []),
            obstacles=raw.get("obstacles", []),
            hazards=raw.get("hazards", []),
        ),
        meta=AIMeta(processing_ms=elapsed),
    )


@router.post("/ai/expiry", response_model=ExpiryResponse)
async def expiry_endpoint(
    file: UploadFile = File(...),
    language: str = Form(default="fr"),
    speed: str = Form(default="balanced"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    file_bytes = await file.read()
    if len(file_bytes) > MAX_IMAGE_SIZE:
        return _ai_error("INVALID_IMAGE", "Image too large (max 10MB)", 413)

    t0 = time.monotonic()
    from app.services.ai_expiry import build_unknown_expiry_result, expiry_service
    from app.services.assistant_alerts import dispatch_assistant_alert
    expiry_speed = "realtime" if (speed or "").strip().lower() == "realtime" else "balanced"
    should_persist_media = expiry_speed != "realtime"

    try:
        if should_persist_media:
            try:
                await _save_media(db, user_id, file_bytes, "image", file.content_type or "image/jpeg")
            except Exception:
                await db.rollback()
                logger.exception(
                    "Expiry image persistence failed. Continuing analysis without media save. user_id=%s",
                    user_id,
                )

        image = _load_image(file_bytes)
        raw = await expiry_service.detect_expiry(image, language, mode=expiry_speed)
        if _should_retry_balanced_expiry(speed=expiry_speed, raw=raw):
            logger.info(
                "Expiry realtime fast path was inconclusive; retrying balanced mode. language=%s confidence=%.3f status=%s",
                language,
                _get_expiry_confidence(raw),
                str(raw.get("status") or "unknown").strip().lower(),
            )
            raw = await expiry_service.detect_expiry(image, language, mode="balanced")
        assistant_alert_sent = False
        assistant_alert_status = "not_requested"
        assistant_alert_message = None
        paired_assistant_count = 0

        if _should_notify_assistant_for_expiry(raw):
            is_expired_alert = str(raw.get("status") or "").strip().lower() == "expired"
            try:
                assistant_alert = await dispatch_assistant_alert(
                    db,
                    blind_user_id=uuid.UUID(user_id),
                    alert_type="risk",
                    risk_level="HIGH" if is_expired_alert else "MEDIUM",
                    message=_build_expiry_assistant_alert_message(raw),
                    trigger_source="expiry",
                    notification_type="emergency" if is_expired_alert else "expiry_alert",
                    delivery_context={
                        "history_category": "expiry",
                        "history_protected": (
                            str(raw.get("status") or "").strip().lower() == "expired"
                            or (
                                isinstance(raw.get("days_remaining"), int)
                                and raw.get("days_remaining") < 10
                            )
                        ),
                        "days_remaining": raw.get("days_remaining"),
                        "expiry_date_iso": raw.get("best_guess"),
                        "expiry_status": raw.get("status"),
                        "remaining_time_text": raw.get("remaining_time_text"),
                    },
                )
                assistant_alert_sent = assistant_alert.assistant_alert_sent
                assistant_alert_status = assistant_alert.assistant_delivery_state
                assistant_alert_message = _build_expiry_assistant_feedback(
                    language,
                    assistant_alert_status,
                    emergency=is_expired_alert,
                )
                paired_assistant_count = assistant_alert.paired_assistant_count
            except Exception:
                logger.exception("Assistant expiry alert dispatch failed unexpectedly. user_id=%s", user_id)
                assistant_alert_status = "failed"
    except HTTPException:
        raise
    except Exception:
        logger.exception("Expiry endpoint failed unexpectedly. Returning fallback response. user_id=%s", user_id)
        raw = build_unknown_expiry_result(language)
        assistant_alert_sent = False
        assistant_alert_status = "not_requested"
        assistant_alert_message = None
        paired_assistant_count = 0

    elapsed = int((time.monotonic() - t0) * 1000)

    return ExpiryResponse(
        ok=True,
        language=language,
        confidence=raw.get("confidence", 0.0),
        result=ExpiryResult(
            expiry_date_iso=raw.get("best_guess"),
            current_date_iso=raw.get("current_date_iso"),
            is_expired=raw.get("is_expired"),
            days_remaining=raw.get("days_remaining"),
            remaining_time_text=raw.get("remaining_time_text"),
            all_dates=raw.get("dates", []),
            retry_hint=raw.get("retry_hint"),
            status=raw.get("status", "unknown"),
            risk_level=raw.get("risk_level", "UNKNOWN"),
            spoken_message=raw.get("spoken_message"),
            detection_source=raw.get("source", "none"),
            vibration_mode=raw.get("vibration_mode", "none"),
            assistant_alert_required=bool(raw.get("assistant_alert_required")),
            assistant_alert_sent=assistant_alert_sent,
            assistant_alert_status=assistant_alert_status,
            assistant_alert_message=assistant_alert_message,
            paired_assistant_count=paired_assistant_count,
        ),
        meta=AIMeta(processing_ms=elapsed),
    )


@router.post("/ai/hazard", response_model=HazardResponse)
async def hazard_endpoint(
    file: UploadFile = File(...),
    language: str = Form(default="fr"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    file_bytes = await file.read()
    if len(file_bytes) > MAX_IMAGE_SIZE:
        return _ai_error("INVALID_IMAGE", "Image too large (max 10MB)", 413)

    await _save_media(db, user_id, file_bytes, "image", file.content_type or "image/jpeg")
    image = _load_image(file_bytes)

    t0 = time.monotonic()
    from app.services.ai_hazard import hazard_service

    raw = await hazard_service.detect_hazards(image, language)
    elapsed = int((time.monotonic() - t0) * 1000)

    hazards_list = [
        HazardItem(type=item.get("type", ""), confidence=item.get("confidence", 0.0))
        for item in raw.get("hazards", [])
    ]
    max_conf = max((item.confidence for item in hazards_list), default=0.0)

    return HazardResponse(
        ok=True,
        language=language,
        confidence=round(max_conf, 3),
        result=HazardResult(
            hazards=hazards_list,
            severity=raw.get("severity", "LOW").upper(),
            advice_text=raw.get("advice_text", ""),
        ),
        meta=AIMeta(processing_ms=elapsed),
    )


@router.post("/stt/transcribe", response_model=TranscribeResponse)
async def transcribe_endpoint(
    file: UploadFile = File(...),
    language: str = Form(default="fr"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    file_bytes = await file.read()
    input_content_type = file.content_type or "audio/wav"
    if len(file_bytes) < MIN_TRANSCRIBABLE_AUDIO_BYTES:
        return _ai_error(
            "EMPTY_AUDIO",
            "File empty or too short to transcribe",
            400,
            details={
                "bytes_received": len(file_bytes),
                "minimum_bytes": MIN_TRANSCRIBABLE_AUDIO_BYTES,
                "filename": file.filename,
                "content_type": input_content_type,
            },
        )
    if len(file_bytes) > MAX_AUDIO_SIZE:
        return _ai_error("INVALID_AUDIO", "Audio too large (max 25MB)", 413)

    await _save_media(db, user_id, file_bytes, "audio", input_content_type)

    t0 = time.monotonic()
    from app.services.ai_stt import STTServiceError, stt_service

    try:
        raw = await stt_service.transcribe_audio(
            file_bytes,
            language,
            filename=file.filename,
            content_type=input_content_type,
        )
    except STTServiceError as exc:
        return _ai_error(
            exc.error_code,
            exc.public_message,
            exc.status_code,
            details=exc.details,
        )
    elapsed = int((time.monotonic() - t0) * 1000)
    transcript_text = str(raw.get("text") or "").strip()
    if not transcript_text:
        return _ai_error(
            "NO_SPEECH_DETECTED",
            "Uploaded audio did not contain usable speech.",
            422,
            details={
                "stage": "validation",
                "validation_reason": "empty_transcript",
                "bytes_received": len(file_bytes),
                "filename": file.filename,
                "content_type": input_content_type,
                "requested_language": language,
                "detected_language": raw.get("language"),
                "provider": raw.get("provider"),
                "confidence": raw.get("confidence"),
            },
        )

    response_language = str(raw.get("language") or language or "").strip() or language
    confidence = raw.get("confidence")

    return TranscribeResponse(
        ok=True,
        language=response_language,
        confidence=float(confidence) if isinstance(confidence, (int, float)) else 0.0,
        result=TranscribeResult(text=transcript_text),
        meta=AIMeta(processing_ms=elapsed),
    )


@router.post("/ai/voice-assistant", response_model=VoiceAssistantResponse)
async def voice_assistant_endpoint(
    request: Request,
    file: UploadFile = File(...),
    language: str = Form(default="auto"),
    history: str = Form(default="[]"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    settings = get_settings()
    requested_language = (
        (language or "").strip().lower() not in {"", "auto", "detect"}
        and (language or "").strip()
    ) or None
    try:
        parsed_history = parse_voice_chat_history_json(history)
    except ValueError as exc:
        return _ai_error("INVALID_HISTORY", str(exc), 400)

    file_bytes = await file.read()
    _voice_debug(
        "Voice request received from client",
        icon="📥",
        bytes_received=len(file_bytes),
        filename=file.filename,
        content_type=file.content_type,
        language=requested_language or "auto",
        history_messages=len(parsed_history),
        user_id=user_id,
    )
    if len(file_bytes) < MIN_TRANSCRIBABLE_AUDIO_BYTES:
        _voice_debug(
            "Voice request rejected because audio is too short",
            icon="❌",
            bytes_received=len(file_bytes),
            minimum_bytes=MIN_TRANSCRIBABLE_AUDIO_BYTES,
            filename=file.filename,
        )
        return _ai_error(
            "EMPTY_AUDIO",
            "File empty or too short to transcribe",
            400,
            details={
                "bytes_received": len(file_bytes),
                "minimum_bytes": MIN_TRANSCRIBABLE_AUDIO_BYTES,
                "filename": file.filename,
                "content_type": file.content_type,
            },
        )
    if len(file_bytes) > MAX_AUDIO_SIZE:
        _voice_debug(
            "Voice request rejected because audio is too large",
            icon="❌",
            bytes_received=len(file_bytes),
            max_bytes=MAX_AUDIO_SIZE,
            filename=file.filename,
        )
        return _ai_error("INVALID_AUDIO", "Audio too large (max 25MB)", 413)

    input_content_type = file.content_type or "audio/wav"
    try:
        voice_assistant_service.assert_configured()
    except VoiceAssistantConfigurationError as exc:
        _voice_debug(
            "Voice assistant is not configured",
            icon="❌",
            details=exc.details,
        )
        logger.warning("Voice assistant request rejected: service disabled. details=%s", exc.details)
        return _voice_precondition_error(exc)

    try:
        input_audio_asset = await _save_media(db, user_id, file_bytes, "audio", input_content_type)
        _voice_debug(
            "Uploaded voice file persisted",
            icon="✅",
            storage_key=input_audio_asset.s3_key,
            content_type=input_content_type,
            bytes_received=len(file_bytes),
        )
    except MediaStorageError as exc:
        _voice_debug(
            "Failed to store uploaded voice file",
            icon="❌",
            exception_type=exc.__class__.__name__,
            reason=str(exc),
            filename=file.filename,
        )
        traceback.print_exc()
        logger.exception(
            "Voice assistant input storage failed. filename=%s content_type=%s bytes=%s",
            file.filename,
            input_content_type,
            len(file_bytes),
        )
        return _voice_storage_error(
            stage="input_storage",
            message="Failed to store uploaded audio before processing.",
            exc=exc,
            extra_details={
                "filename": file.filename,
                "content_type": input_content_type,
                "bytes_received": len(file_bytes),
            },
        )
    except Exception as exc:
        _voice_debug(
            "Unexpected failure while storing uploaded voice file",
            icon="❌",
            exception_type=exc.__class__.__name__,
            reason=str(exc),
            filename=file.filename,
        )
        traceback.print_exc()
        logger.exception(
            "Voice assistant input storage failed. filename=%s content_type=%s bytes=%s",
            file.filename,
            input_content_type,
            len(file_bytes),
        )
        return _voice_storage_error(
            stage="input_storage",
            message="Failed to store uploaded audio before processing.",
            exc=exc,
            extra_details={
                "filename": file.filename,
                "content_type": input_content_type,
                "bytes_received": len(file_bytes),
            },
        )

    try:
        # Release SQLite's write lock before the slow transcription and model calls start.
        await _commit_db_work(db, stage="voice_assistant_input_saved")
    except Exception as exc:
        _voice_debug(
            "Failed to finalize uploaded voice file before processing",
            icon="❌",
            exception_type=exc.__class__.__name__,
            reason=str(exc),
            filename=file.filename,
        )
        return _voice_storage_error(
            stage="input_storage_commit",
            message="Failed to finalize uploaded audio before processing.",
            exc=exc,
            extra_details={
                "filename": file.filename,
                "content_type": input_content_type,
                "bytes_received": len(file_bytes),
            },
        )

    t0 = time.monotonic()
    input_audio_access = get_media_access_details(input_audio_asset.s3_key)
    audio_source = (
        resolve_local_media_path(input_audio_asset.s3_key, require_exists=True)
        if input_audio_access.get("storage") == "local"
        else None
    ) or input_audio_access.get("local_path") or file_bytes
    try:
        _voice_debug(
            "Starting voice pipeline processing",
            icon="🎙️",
            storage=input_audio_access.get("storage"),
            audio_source_type="bytes" if isinstance(audio_source, (bytes, bytearray)) else "path",
            filename=file.filename,
            language=requested_language or "auto",
        )
        process_audio_kwargs = {
            "filename": file.filename,
            "content_type": input_content_type,
            "language": requested_language,
        }
        if parsed_history:
            process_audio_kwargs["history"] = parsed_history
        result = await asyncio.wait_for(
            voice_assistant_service.process_audio(audio_source, **process_audio_kwargs),
            timeout=VOICE_ASSISTANT_REQUEST_TIMEOUT_SECONDS,
        )
        _voice_debug(
            "Voice pipeline processing completed",
            icon="✅",
            transcript=result.transcript_text,
            reply=result.reply_text,
            detected_language=result.language,
            confidence=result.confidence,
            emergency_detected=result.emergency_detected,
        )
    except VoiceAssistantConfigurationError as exc:
        _voice_debug(
            "Voice assistant became unavailable during processing",
            icon="❌",
            details=exc.details,
        )
        logger.warning("Voice assistant service became disabled during processing. details=%s", exc.details)
        return _voice_precondition_error(exc)
    except TimeoutError:
        _voice_debug(
            "Voice assistant processing timed out",
            icon="❌",
            timeout_seconds=VOICE_ASSISTANT_REQUEST_TIMEOUT_SECONDS,
            filename=file.filename,
            language=requested_language or "auto",
        )
        return _ai_error(
            "VOICE_ASSISTANT_TIMEOUT",
            "Voice assistant processing timed out.",
            504,
            details={
                "stage": "processing",
                "timeout_seconds": VOICE_ASSISTANT_REQUEST_TIMEOUT_SECONDS,
                "filename": file.filename,
                "content_type": input_content_type,
            },
        )
    except ValueError as exc:
        _voice_debug(
            "Voice assistant rejected invalid audio",
            icon="❌",
            reason=str(exc),
            filename=file.filename,
        )
        return _ai_error("INVALID_AUDIO", str(exc), 400)
    except VoiceAssistantServiceError as exc:
        _voice_debug(
            "Voice assistant service error",
            icon="❌",
            stage=exc.stage,
            reason=exc.public_message,
            details=exc.details,
        )
        return _ai_error(
            f"VOICE_{exc.stage.upper()}_FAILED",
            exc.public_message,
            exc.status_code,
            details=exc.details,
        )
    except Exception as exc:
        _voice_debug(
            "Unexpected voice assistant processing failure",
            icon="❌",
            exception_type=exc.__class__.__name__,
            reason=str(exc),
        )
        traceback.print_exc()
        logger.exception("Voice assistant processing failed unexpectedly.")
        return _ai_error(
            "VOICE_ASSISTANT_FAILED",
            "Voice assistant processing failed unexpectedly.",
            500,
            details={
                "stage": "processing",
                "exception_type": exc.__class__.__name__,
                "reason": str(exc),
            },
        )

    elapsed = int((time.monotonic() - t0) * 1000)
    audio_url = ""
    audio_base64 = None
    audio_mime_type = result.audio_content_type or ""

    if result.emergency_detected:
        emergency_status = await _trigger_voice_emergency_alert(
            db,
            user_id=user_id,
            transcript_text=result.transcript_text,
            language=result.reply_language or result.language,
        )
        result.reply_text = await voice_assistant_service.generate_emergency_reply(
            result.transcript_text,
            language=result.reply_language or result.language,
            already_open=emergency_status["already_open"],
            trigger_failed=emergency_status["trigger_failed"],
        )
        try:
            _voice_debug(
                "Emergency response text ready; starting TTS",
                icon="🚨",
                reply=result.reply_text,
            )
            result.audio_bytes, result.audio_content_type = await asyncio.wait_for(
                voice_assistant_service.synthesize_speech(
                    result.reply_text,
                    language=result.reply_language or result.language,
                ),
                timeout=VOICE_ASSISTANT_TTS_TIMEOUT_SECONDS,
            )
            audio_mime_type = result.audio_content_type or ""
            _voice_debug(
                "Emergency TTS completed",
                icon="✅",
                bytes_generated=len(result.audio_bytes),
                mime_type=audio_mime_type,
            )
        except TimeoutError:
            _voice_debug(
                "Emergency TTS timed out; returning text-only response",
                icon="❌",
                timeout_seconds=VOICE_ASSISTANT_TTS_TIMEOUT_SECONDS,
            )
            result.audio_bytes = b""
            result.audio_content_type = ""
            audio_mime_type = ""
        except VoiceAssistantServiceError as exc:
            if exc.stage != "tts":
                _voice_debug(
                    "Emergency pipeline failed outside of TTS",
                    icon="❌",
                    stage=exc.stage,
                    reason=exc.public_message,
                    details=exc.details,
                )
                return _ai_error(
                    f"VOICE_{exc.stage.upper()}_FAILED",
                    exc.public_message,
                    exc.status_code,
                    details=exc.details,
                )

            logger.warning(
                "Voice assistant emergency TTS failed; returning text-only response. details=%s",
                exc.details,
            )
            _voice_debug(
                "Emergency TTS failed; returning text-only response",
                icon="⚠️",
                reason=exc.public_message,
                details=exc.details,
            )
            result.audio_bytes = b""
            result.audio_content_type = ""
            audio_mime_type = ""

    if result.audio_bytes:
        try:
            output_audio_asset = await _save_media(
                db,
                user_id,
                result.audio_bytes,
                "audio",
                result.audio_content_type,
            )
            _voice_debug(
                "Synthesized reply audio persisted",
                icon="✅",
                storage_key=output_audio_asset.s3_key,
                bytes_generated=len(result.audio_bytes),
                mime_type=result.audio_content_type,
            )
        except MediaStorageError as exc:
            _voice_debug(
                "Failed to persist synthesized reply audio",
                icon="❌",
                exception_type=exc.__class__.__name__,
                reason=str(exc),
                mime_type=result.audio_content_type,
            )
            traceback.print_exc()
            logger.exception(
                "Voice assistant output storage failed. content_type=%s bytes=%s",
                result.audio_content_type,
                len(result.audio_bytes),
            )
            return _voice_storage_error(
                stage="output_storage",
                message="Failed to store synthesized audio response.",
                exc=exc,
                extra_details={
                    "content_type": result.audio_content_type,
                    "bytes_generated": len(result.audio_bytes),
                },
            )
        except Exception as exc:
            _voice_debug(
                "Unexpected failure while persisting synthesized reply audio",
                icon="❌",
                exception_type=exc.__class__.__name__,
                reason=str(exc),
                mime_type=result.audio_content_type,
            )
            traceback.print_exc()
            logger.exception(
                "Voice assistant output storage failed. content_type=%s bytes=%s",
                result.audio_content_type,
                len(result.audio_bytes),
            )
            return _voice_storage_error(
                stage="output_storage",
                message="Failed to store synthesized audio response.",
                exc=exc,
                extra_details={
                    "content_type": result.audio_content_type,
                    "bytes_generated": len(result.audio_bytes),
                },
            )

        try:
            await _commit_db_work(db, stage="voice_assistant_output_saved")
        except Exception as exc:
            return _voice_storage_error(
                stage="output_storage_commit",
                message="Failed to finalize synthesized audio response.",
                exc=exc,
                extra_details={
                    "content_type": result.audio_content_type,
                    "bytes_generated": len(result.audio_bytes),
                },
            )

        audio_access = get_media_access_details(output_audio_asset.s3_key)
        audio_url = _resolve_media_response_url(request, str(audio_access["url"]))
        audio_base64 = _build_inline_audio_base64(
            result.audio_bytes,
            max_bytes=settings.VOICE_ASSISTANT_INLINE_AUDIO_MAX_BYTES,
        )
    else:
        _voice_debug(
            "No audio bytes generated; returning text-only reply",
            icon="⚠️",
            reply=result.reply_text,
            language=result.language,
        )
        logger.warning(
            "Voice assistant synthesized no audio; returning text-only response. filename=%s language=%s",
            file.filename,
            language,
        )

    response_payload = VoiceAssistantResponse(
        ok=True,
        language=result.reply_language or result.language,
        confidence=result.confidence,
        result=VoiceAssistantResult(
            transcript_text=result.transcript_text,
            reply_text=result.reply_text,
            audio_url=audio_url,
            audio_base64=audio_base64,
            mime_type=audio_mime_type,
            detected_language=result.detected_language or result.language,
            reply_language=result.reply_language or result.language,
        ),
        meta=AIMeta(processing_ms=elapsed),
    )
    _voice_debug(
        "Sending final voice response to Expo",
        icon="📤",
        transcript=response_payload.result.transcript_text,
        reply=response_payload.result.reply_text,
        audio_url=response_payload.result.audio_url,
        inline_audio=bool(response_payload.result.audio_base64),
        mime_type=response_payload.result.mime_type,
        processing_ms=elapsed,
    )
    return response_payload


@router.post("/voice-assistant/upload", response_model=VoiceAssistantUploadResponse, include_in_schema=False)
@router.post("/ai/voice-assistant/upload", response_model=VoiceAssistantUploadResponse)
async def voice_assistant_upload_endpoint(
    file: UploadFile = File(...),
    language: str = Form(default="auto"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    storage_service: StorageService = Depends(get_storage_service_dependency),
):
    del language  # Reserved for future queued processing.

    file_bytes = await file.read()
    _voice_debug(
        "Upload-only voice request received from client",
        icon="📥",
        bytes_received=len(file_bytes),
        filename=file.filename,
        content_type=file.content_type,
        user_id=user_id,
    )
    if len(file_bytes) < MIN_TRANSCRIBABLE_AUDIO_BYTES:
        _voice_debug(
            "Upload-only voice request rejected because audio is too short",
            icon="❌",
            bytes_received=len(file_bytes),
            minimum_bytes=MIN_TRANSCRIBABLE_AUDIO_BYTES,
            filename=file.filename,
        )
        return _ai_error(
            "EMPTY_AUDIO",
            "File empty or too short to upload",
            400,
            details={
                "bytes_received": len(file_bytes),
                "minimum_bytes": MIN_TRANSCRIBABLE_AUDIO_BYTES,
                "filename": file.filename,
                "content_type": file.content_type,
            },
        )
    if len(file_bytes) > MAX_AUDIO_SIZE:
        _voice_debug(
            "Upload-only voice request rejected because audio is too large",
            icon="❌",
            bytes_received=len(file_bytes),
            max_bytes=MAX_AUDIO_SIZE,
            filename=file.filename,
        )
        return _ai_error("INVALID_AUDIO", "Audio too large (max 25MB)", 413)

    input_content_type = file.content_type or "audio/wav"
    t0 = time.monotonic()

    try:
        media = await _save_media(
            db,
            user_id,
            file_bytes,
            "audio",
            input_content_type,
            processing_status=MEDIA_PROCESSING_STATUS_PENDING_AI,
            storage_service=storage_service,
        )
        _voice_debug(
            "Upload-only voice file persisted",
            icon="✅",
            storage_key=media.s3_key,
            content_type=input_content_type,
            bytes_received=len(file_bytes),
        )
    except MediaStorageError as exc:
        _voice_debug(
            "Upload-only voice persistence failed",
            icon="❌",
            exception_type=exc.__class__.__name__,
            reason=str(exc),
            filename=file.filename,
        )
        traceback.print_exc()
        logger.exception(
            "Voice assistant upload-only storage failed. filename=%s content_type=%s bytes=%s",
            file.filename,
            input_content_type,
            len(file_bytes),
        )
        return _voice_storage_error(
            stage="input_storage",
            message="Failed to store uploaded audio.",
            exc=exc,
            extra_details={
                "filename": file.filename,
                "content_type": input_content_type,
                "bytes_received": len(file_bytes),
            },
        )
    except Exception as exc:
        _voice_debug(
            "Unexpected upload-only voice persistence failure",
            icon="❌",
            exception_type=exc.__class__.__name__,
            reason=str(exc),
            filename=file.filename,
        )
        traceback.print_exc()
        logger.exception(
            "Voice assistant upload-only storage failed unexpectedly. filename=%s content_type=%s bytes=%s",
            file.filename,
            input_content_type,
            len(file_bytes),
        )
        return _voice_storage_error(
            stage="input_storage",
            message="Failed to store uploaded audio.",
            exc=exc,
            extra_details={
                "filename": file.filename,
                "content_type": input_content_type,
                "bytes_received": len(file_bytes),
            },
        )

    media_access = storage_service.get_media_access_details(media.s3_key)
    elapsed = int((time.monotonic() - t0) * 1000)
    voice_status = get_voice_assistant_config_status()

    response_payload = _voice_upload_response(
        media=media,
        media_access=media_access,
        voice_enabled=bool(voice_status.get("enabled")),
        elapsed_ms=elapsed,
    )
    _voice_debug(
        "Sending upload-only voice response to Expo",
        icon="📤",
        media_url=response_payload.result.media_url,
        storage=response_payload.result.storage,
        processing_status=response_payload.result.processing_status,
        processing_ms=elapsed,
    )
    return response_payload


@router.post("/ai/intent", response_model=IntentResponse)
async def intent_endpoint(
    text: str = Form(...),
    language: str = Form(default="fr"),
    user_id: str = Depends(get_current_user_id),
):
    del user_id  # Intent still requires auth, but the user id is not needed by the classifier.

    t0 = time.monotonic()
    raw = await intent_service.classify_intent(text, language)
    elapsed = int((time.monotonic() - t0) * 1000)

    return IntentResponse(
        ok=True,
        language=language,
        confidence=raw.get("confidence", 0.0),
        result=IntentResult(
            intent=raw.get("intent", "unknown"),
            extracted_params=raw.get("extracted_params", {}),
        ),
        meta=AIMeta(processing_ms=elapsed),
    )
