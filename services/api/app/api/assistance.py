import uuid
import logging
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import get_current_user_id
from app.core.storage import StorageService, get_storage_service_dependency
from app.models.models import AssistantPairing, AssistanceSession, MediaAsset, SessionMessage, User
from app.schemas.schemas import (
    AssistantHistoryClearResponse,
    EmergencyCallClearResponse,
    SessionCreateRequest,
    SessionLocationUpdateRequest,
    SessionMessageResponse,
    SessionResponse,
    SessionUpdateRequest,
    WebRTCCallConfigResponse,
)
from app.services.assistant_history import clear_history_for_assistant
from app.services import webrtc_ice
from app.services.emergency_service import (
    accept_emergency_session,
    clear_emergency_call_for_assistant,
    sync_session_status,
    update_emergency_location,
)
from app.services.notifications import notify_assistant
from app.services.session_views import build_session_response, list_sessions_for_user, load_session_for_user

router = APIRouter(prefix="/assist", tags=["assistance"])
settings = get_settings()
logger = logging.getLogger(__name__)


def _has_turn_server(ice_servers: list[dict]) -> bool:
    for server in ice_servers:
        urls = server.get("urls")
        normalized = urls if isinstance(urls, list) else [urls] if isinstance(urls, str) else []
        if any(isinstance(url, str) and url.lower().startswith(("turn:", "turns:")) for url in normalized):
            return True
    return False


async def _load_user(db: AsyncSession, user_id: UUID) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return result.scalar_one_or_none()


async def _get_session_for_user(
    db: AsyncSession,
    *,
    session_id: UUID,
    user_id: UUID,
) -> AssistanceSession:
    session = await load_session_for_user(db, session_id, user_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return session


@router.get(
    "/call-config",
    response_model=WebRTCCallConfigResponse,
    response_model_by_alias=True,
)
async def get_call_config(
    _user_id: str = Depends(get_current_user_id),
):
    call_config = await webrtc_ice.get_webrtc_call_config(settings)
    ice_servers = call_config["ice_servers"]
    ice_transport_policy = call_config["ice_transport_policy"]
    logger.info(
        "Providing WebRTC call config: server_count=%s has_turn=%s transport_policy=%s",
        len(ice_servers),
        _has_turn_server(ice_servers),
        ice_transport_policy,
    )
    return WebRTCCallConfigResponse(
        ice_servers=ice_servers,
        ice_transport_policy=ice_transport_policy,
    )


@router.post("/sessions", response_model=SessionResponse, status_code=201)
async def create_session(
    body: SessionCreateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    user = await _load_user(db, uid)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    result = await db.execute(
        select(AssistantPairing).where(
            AssistantPairing.blind_user_id == uid,
            AssistantPairing.status == "active",
        )
        .order_by(AssistantPairing.accepted_at.desc(), AssistantPairing.created_at.desc())
        .limit(1)
    )
    pairing = result.scalar_one_or_none()
    assistant_id = pairing.assistant_user_id if pairing else None

    session = AssistanceSession(
        blind_user_id=uid,
        assistant_user_id=assistant_id,
        session_type=body.session_type,
        status="pending",
        latitude=body.latitude,
        longitude=body.longitude,
        location_accuracy=body.accuracy,
        last_location_at=(
            datetime.now(timezone.utc)
            if body.latitude is not None or body.longitude is not None or body.accuracy is not None
            else None
        ),
    )
    session.blind_user = user
    db.add(session)
    await db.flush()

    if assistant_id:
        await notify_assistant(db, assistant_id, session)

    return build_session_response(session)


@router.get("/sessions", response_model=list[SessionResponse])
async def list_sessions(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    sessions = await list_sessions_for_user(db, UUID(user_id))
    return [build_session_response(session) for session in sessions]


@router.get("/sessions/{session_id}", response_model=SessionResponse)
async def get_session(
    session_id: UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    session = await _get_session_for_user(db, session_id=session_id, user_id=UUID(user_id))
    return build_session_response(session)


@router.post("/sessions/{session_id}/accept", response_model=SessionResponse)
async def accept_session(
    session_id: UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    session = await _get_session_for_user(db, session_id=session_id, user_id=uid)
    if session.session_type == "emergency":
        await accept_emergency_session(db, session=session, assistant_user_id=uid)
    else:
        await sync_session_status(
            db,
            session=session,
            status="accepted",
            actor_user_id=uid,
        )
    return build_session_response(session)


@router.post("/sessions/{session_id}/end", response_model=SessionResponse)
async def end_session(
    session_id: UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    session = await _get_session_for_user(db, session_id=session_id, user_id=uid)
    await sync_session_status(
        db,
        session=session,
        status="ended",
        actor_user_id=uid,
    )
    return build_session_response(session)


@router.patch("/sessions/{session_id}/clear", response_model=EmergencyCallClearResponse)
async def clear_session(
    session_id: UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    session, alert_ids = await clear_emergency_call_for_assistant(
        db,
        session_id=session_id,
        assistant_user_id=UUID(user_id),
    )
    return EmergencyCallClearResponse(
        call_id=session.id,
        cleared_at=session.cleared_at or datetime.now(timezone.utc),
        alert_ids=alert_ids,
    )


@router.patch("/history/clear", response_model=AssistantHistoryClearResponse)
async def clear_assistant_history(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    result = await clear_history_for_assistant(
        db,
        assistant_user_id=UUID(user_id),
    )
    return AssistantHistoryClearResponse(
        cleared_at=result.cleared_at,
        cleared_session_ids=result.cleared_session_ids,
        dismissed_alert_ids=result.dismissed_alert_ids,
        preserved_alert_ids=result.preserved_alert_ids,
    )


@router.post("/sessions/{session_id}/location", response_model=SessionResponse)
async def update_session_location(
    session_id: UUID,
    body: SessionLocationUpdateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    session = await _get_session_for_user(db, session_id=session_id, user_id=uid)
    await update_emergency_location(db, session=session, user_id=uid, body=body)
    return build_session_response(session)


@router.patch("/sessions/{session_id}", response_model=SessionResponse)
async def update_session(
    session_id: UUID,
    body: SessionUpdateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    session = await _get_session_for_user(db, session_id=session_id, user_id=uid)
    await sync_session_status(
        db,
        session=session,
        status=body.status,
        latitude=body.latitude,
        longitude=body.longitude,
        accuracy=body.accuracy,
        actor_user_id=uid,
    )
    return build_session_response(session)


@router.post("/sessions/{session_id}/send-image", response_model=SessionMessageResponse)
async def send_image(
    session_id: UUID,
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    storage_service: StorageService = Depends(get_storage_service_dependency),
):
    uid = UUID(user_id)
    session = await _get_session_for_user(db, session_id=session_id, user_id=uid)

    file_bytes = await file.read()
    if len(file_bytes) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File too large")

    s3_key = f"sessions/{session_id}/images/{uuid.uuid4()}.jpg"
    storage_service.store_bytes(file_bytes, s3_key, content_type=file.content_type or "image/jpeg")

    media = MediaAsset(
        user_id=uid,
        s3_key=s3_key,
        media_type="image",
        content_type=file.content_type or "image/jpeg",
        file_size=len(file_bytes),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=settings.MEDIA_TTL_HOURS),
    )
    db.add(media)
    await db.flush()

    msg = SessionMessage(
        session_id=session.id,
        sender_id=uid,
        message_type="image",
        media_asset_id=media.id,
    )
    db.add(msg)
    await db.flush()

    return SessionMessageResponse(
        id=msg.id,
        sender_id=msg.sender_id,
        message_type=msg.message_type,
        content=None,
        media_url=storage_service.get_presigned_url(s3_key),
        created_at=msg.created_at,
    )


@router.post("/sessions/{session_id}/push-to-talk", response_model=SessionMessageResponse)
async def push_to_talk(
    session_id: UUID,
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    storage_service: StorageService = Depends(get_storage_service_dependency),
):
    uid = UUID(user_id)
    session = await _get_session_for_user(db, session_id=session_id, user_id=uid)

    file_bytes = await file.read()
    if len(file_bytes) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="File too large")

    s3_key = f"sessions/{session_id}/audio/{uuid.uuid4()}.wav"
    storage_service.store_bytes(file_bytes, s3_key, content_type="audio/wav")

    media = MediaAsset(
        user_id=uid,
        s3_key=s3_key,
        media_type="audio",
        content_type="audio/wav",
        file_size=len(file_bytes),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=settings.MEDIA_TTL_HOURS),
    )
    db.add(media)
    await db.flush()

    msg = SessionMessage(
        session_id=session.id,
        sender_id=uid,
        message_type="audio",
        media_asset_id=media.id,
    )
    db.add(msg)
    await db.flush()

    return SessionMessageResponse(
        id=msg.id,
        sender_id=msg.sender_id,
        message_type=msg.message_type,
        content=None,
        media_url=storage_service.get_presigned_url(s3_key),
        created_at=msg.created_at,
    )
