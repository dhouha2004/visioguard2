from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.models import (
    ALERT_STATUS_ACKNOWLEDGED,
    ALERT_STATUS_CREATED,
    ALERT_STATUS_RESOLVED,
    BLIND_ROLES,
    EmergencyAlert,
    EmergencyContact,
    Event,
    Location,
    Notification,
    SESSION_FINAL_STATUSES,
    SESSION_LIVE_STATUSES,
    SESSION_STATUS_ACCEPTED,
    SESSION_STATUS_CONNECTED,
    SESSION_STATUS_ENDED,
    AssistantPairing,
    AssistanceSession,
    User,
)
from app.schemas.schemas import EmergencyAlertRequest, SessionLocationUpdateRequest
from app.services.assistant_history import can_manually_dismiss_alert
from app.services.email_service import send_emergency_email
from app.services.notifications import send_push_notification
from app.services.session_views import (
    ALERT_LOAD_OPTIONS,
    SESSION_LOAD_OPTIONS,
    build_alert_response,
    build_session_response,
)

logger = logging.getLogger(__name__)

RECENT_EMERGENCY_WINDOW = timedelta(minutes=5)
RECENT_EMERGENCY_LIMIT = 3
LOCATION_TTL = timedelta(hours=1)


@dataclass
class EmergencyDispatchResult:
    sent_to: list[str]
    failed_to: list[str]
    assistant_notified: bool
    push_notified: bool
    websocket_notified: bool
    assistant_delivery_state: str
    paired_assistant_count: int

    def as_delivery_status(self) -> dict:
        return {
            "sent_to": self.sent_to,
            "failed_to": self.failed_to,
            "contacts_configured": len(self.sent_to) + len(self.failed_to),
            "assistant_delivery_state": self.assistant_delivery_state,
            "paired_assistant_count": self.paired_assistant_count,
            "push_notified": self.push_notified,
            "websocket_notified": self.websocket_notified,
        }


async def get_emergency_user(db: AsyncSession, user_id: UUID) -> User:
    result = await db.execute(
        select(User)
        .options(selectinload(User.settings))
        .where(User.id == user_id)
    )
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user.role not in BLIND_ROLES:
        raise HTTPException(
            status_code=403,
            detail="Only blind or low-vision users can trigger emergency requests",
        )
    if user.settings and not user.settings.sos_enabled:
        raise HTTPException(status_code=403, detail="Emergency assistance is disabled for this user")
    return user


async def get_active_assistant_pairings(
    db: AsyncSession,
    blind_user_id: UUID,
) -> list[AssistantPairing]:
    result = await db.execute(
        select(AssistantPairing)
        .options(
            selectinload(AssistantPairing.assistant_user),
            selectinload(AssistantPairing.blind_user),
        )
        .where(
            AssistantPairing.blind_user_id == blind_user_id,
            AssistantPairing.status == "active",
        )
        .order_by(AssistantPairing.accepted_at.desc(), AssistantPairing.created_at.desc())
    )
    return result.scalars().all()


async def get_open_emergency_session(
    db: AsyncSession,
    blind_user_id: UUID,
) -> AssistanceSession | None:
    result = await db.execute(
        select(AssistanceSession)
        .options(
            selectinload(AssistanceSession.blind_user),
            selectinload(AssistanceSession.assistant_user),
            selectinload(AssistanceSession.alerts),
        )
        .where(
            AssistanceSession.blind_user_id == blind_user_id,
            AssistanceSession.session_type == "emergency",
            AssistanceSession.status.in_(SESSION_LIVE_STATUSES),
        )
        .order_by(AssistanceSession.created_at.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


async def get_recent_alert_count(
    db: AsyncSession,
    blind_user_id: UUID,
) -> int:
    since = datetime.now(timezone.utc) - RECENT_EMERGENCY_WINDOW
    result = await db.execute(
        select(EmergencyAlert.id).where(
            EmergencyAlert.blind_user_id == blind_user_id,
            EmergencyAlert.created_at >= since,
        )
    )
    return len(result.scalars().all())


async def log_event(
    db: AsyncSession,
    *,
    user_id: UUID | None,
    event_type: str,
    payload: dict | None = None,
) -> None:
    db.add(
        Event(
            user_id=user_id,
            event_type=event_type,
            payload=json.dumps(payload or {}, default=str),
        )
    )


def normalize_alert_type(alert_type: str) -> str:
    return "sos" if alert_type == "emergency" else alert_type


def apply_session_location(
    session: AssistanceSession,
    *,
    latitude: float | None,
    longitude: float | None,
    accuracy: float | None,
) -> None:
    if latitude is not None:
        session.latitude = latitude
    if longitude is not None:
        session.longitude = longitude
    if accuracy is not None:
        session.location_accuracy = accuracy
    if latitude is not None or longitude is not None or accuracy is not None:
        session.last_location_at = datetime.now(timezone.utc)


def apply_alert_location(
    alert: EmergencyAlert,
    *,
    latitude: float | None,
    longitude: float | None,
    accuracy: float | None,
) -> None:
    if latitude is not None:
        alert.latitude = latitude
    if longitude is not None:
        alert.longitude = longitude
    if accuracy is not None:
        alert.accuracy = accuracy


def _maps_url(latitude: float | None, longitude: float | None) -> str | None:
    if latitude is None or longitude is None:
        return None
    return (
        "https://www.openstreetmap.org/"
        f"?mlat={latitude}&mlon={longitude}#map=17/{latitude}/{longitude}"
    )


async def _broadcast_session_update(
    session: AssistanceSession,
    *,
    extra_payload: dict | None = None,
) -> None:
    from app.api.websocket import broadcast_to_user

    payload = {
        "type": "session.updated",
        "session": build_session_response(session).model_dump(mode="json"),
    }
    if extra_payload:
        payload.update(extra_payload)

    await broadcast_to_user(str(session.blind_user_id), payload)
    if session.assistant_user_id:
        await broadcast_to_user(str(session.assistant_user_id), payload)


async def _broadcast_alert_event(
    alert: EmergencyAlert,
    *,
    event_type: str,
    target_user_ids: list[UUID],
) -> None:
    from app.api.websocket import broadcast_to_user

    payload = {
        "type": event_type,
        "alert": build_alert_response(alert).model_dump(mode="json"),
    }
    for target_user_id in target_user_ids:
        await broadcast_to_user(str(target_user_id), payload)


async def _notify_assistants(
    db: AsyncSession,
    *,
    blind_user: User,
    session: AssistanceSession,
    alert: EmergencyAlert,
    pairings: list[AssistantPairing],
) -> EmergencyDispatchResult:
    sent_to: list[str] = []
    failed_to: list[str] = []
    push_notified = False
    websocket_notified = False

    settings = blind_user.settings
    maps_url = _maps_url(alert.latitude, alert.longitude)
    contacts_result = await db.execute(
        select(EmergencyContact).where(EmergencyContact.user_id == blind_user.id)
    )
    contacts = contacts_result.scalars().all()

    if not settings or settings.sos_notify_contacts:
        for contact in contacts:
            try:
                email_sent = await send_emergency_email(
                    to_email=contact.email,
                    user_name=blind_user.full_name,
                    alert_type="emergency",
                    latitude=alert.latitude,
                    longitude=alert.longitude,
                    maps_url=maps_url,
                    message=alert.message,
                )
                if email_sent is False:
                    failed_to.append(contact.email)
                else:
                    sent_to.append(contact.email)
            except Exception as exc:
                logger.warning("Emergency email failed for %s: %s", contact.email, exc)
                failed_to.append(contact.email)

    assistant_targets = [
        pairing for pairing in pairings if pairing.assistant_user_id and pairing.assistant_user
    ]
    if assistant_targets and (not settings or settings.sos_notify_assistant):
        from app.api.websocket import broadcast_to_user

        alert_payload = build_alert_response(alert).model_dump(mode="json")
        session_payload = build_session_response(session).model_dump(mode="json")

        for pairing in assistant_targets:
            assistant = pairing.assistant_user
            assistant_id = pairing.assistant_user_id
            if not assistant or not assistant_id:
                continue

            title = f"Emergency alert from {blind_user.full_name}"
            body = "Immediate assistance is requested in VisioGuard."
            notification = Notification(
                user_id=assistant_id,
                notification_type="emergency",
                title=title,
                body=body,
                sent=False,
            )
            db.add(notification)

            if assistant.push_token:
                sent = await send_push_notification(
                    assistant.push_token,
                    title,
                    body,
                    data={
                        "type": "emergency.created",
                        "alert_id": str(alert.id),
                        "session_id": str(session.id),
                        "session_type": session.session_type,
                        "caller_name": blind_user.full_name,
                        "risk_level": alert.risk_level,
                        "trigger_source": alert.trigger_source,
                        "latitude": alert.latitude,
                        "longitude": alert.longitude,
                        "accuracy": alert.accuracy,
                        "session_status": session.status,
                        "alert_status": alert.status,
                        "created_at": session.created_at.isoformat(),
                    },
                    channel_id="incoming-call",
                    category_id="incoming-call",
                )
                if sent:
                    notification.sent = True
                push_notified = sent or push_notified

            try:
                alert_sent = await broadcast_to_user(
                    str(assistant_id),
                    {"type": "alert.created", "alert": alert_payload},
                )
                session_sent = await broadcast_to_user(
                    str(assistant_id),
                    {"type": "emergency.created", "alert": alert_payload, "session": session_payload},
                )
                websocket_notified = websocket_notified or (alert_sent + session_sent) > 0
            except Exception as exc:
                logger.warning("Emergency websocket broadcast failed: %s", exc)

    assistant_notified = push_notified or websocket_notified
    if not assistant_targets:
        assistant_delivery_state = "not_paired"
    elif websocket_notified:
        assistant_delivery_state = "realtime"
    elif push_notified:
        assistant_delivery_state = "push"
    else:
        assistant_delivery_state = "offline"

    return EmergencyDispatchResult(
        sent_to=sent_to,
        failed_to=failed_to,
        assistant_notified=assistant_notified,
        push_notified=push_notified,
        websocket_notified=websocket_notified,
        assistant_delivery_state=assistant_delivery_state,
        paired_assistant_count=len(assistant_targets),
    )


async def trigger_emergency(
    db: AsyncSession,
    *,
    user: User,
    body: EmergencyAlertRequest,
) -> tuple[EmergencyAlert, AssistanceSession, EmergencyDispatchResult, bool]:
    latitude = body.latitude if (not user.settings or user.settings.sos_share_location) else None
    longitude = body.longitude if (not user.settings or user.settings.sos_share_location) else None
    accuracy = body.accuracy if (not user.settings or user.settings.sos_share_location) else None
    message = body.message or (user.settings.emergency_message if user.settings else None)
    trigger_source = body.trigger_source or "button"

    open_session = await get_open_emergency_session(db, user.id)
    if open_session:
        if open_session.alerts:
            latest_alert = max(open_session.alerts, key=lambda alert: alert.created_at)
        else:
            latest_alert = EmergencyAlert(
                blind_user_id=user.id,
                assistant_user_id=open_session.assistant_user_id,
                session=open_session,
                alert_type=normalize_alert_type(body.alert_type),
                risk_level=body.risk_level,
                status=ALERT_STATUS_CREATED,
                message=message,
                trigger_source=trigger_source,
            )
            latest_alert.blind_user = user
            db.add(latest_alert)

        apply_session_location(
            open_session,
            latitude=latitude,
            longitude=longitude,
            accuracy=accuracy,
        )
        apply_alert_location(
            latest_alert,
            latitude=latitude,
            longitude=longitude,
            accuracy=accuracy,
        )
        latest_alert.message = message
        latest_alert.trigger_source = trigger_source
        await log_event(
            db,
            user_id=user.id,
            event_type="emergency.retriggered",
            payload={"session_id": str(open_session.id), "trigger_source": trigger_source},
        )
        await _broadcast_session_update(open_session, extra_payload={"type": "emergency.active"})
        dispatch = EmergencyDispatchResult(
            sent_to=[],
            failed_to=[],
            assistant_notified=bool(open_session.assistant_user_id),
            push_notified=False,
            websocket_notified=False,
            assistant_delivery_state="active",
            paired_assistant_count=1 if open_session.assistant_user_id else 0,
        )
        return latest_alert, open_session, dispatch, True

    if await get_recent_alert_count(db, user.id) >= RECENT_EMERGENCY_LIMIT:
        raise HTTPException(
            status_code=429,
            detail="Too many emergency requests were sent recently. An active request may already be in progress.",
        )

    pairings = await get_active_assistant_pairings(db, user.id)
    primary_assistant_id = pairings[0].assistant_user_id if pairings else None
    primary_assistant_user = pairings[0].assistant_user if pairings else None

    session = AssistanceSession(
        blind_user_id=user.id,
        assistant_user_id=primary_assistant_id,
        session_type="emergency",
        status="pending",
    )
    session.blind_user = user
    session.assistant_user = primary_assistant_user
    apply_session_location(
        session,
        latitude=latitude,
        longitude=longitude,
        accuracy=accuracy,
    )
    db.add(session)
    await db.flush()

    alert = EmergencyAlert(
        blind_user_id=user.id,
        assistant_user_id=primary_assistant_id,
        session=session,
        alert_type=normalize_alert_type(body.alert_type),
        risk_level=body.risk_level,
        status=ALERT_STATUS_CREATED,
        latitude=latitude,
        longitude=longitude,
        accuracy=accuracy,
        message=message,
        trigger_source=trigger_source,
    )
    alert.blind_user = user
    if primary_assistant_user:
        alert.assistant_user = primary_assistant_user
    db.add(alert)
    await db.flush()

    dispatch = await _notify_assistants(
        db,
        blind_user=user,
        session=session,
        alert=alert,
        pairings=pairings,
    )
    alert.contacts_notified = len(dispatch.sent_to)
    alert.contacts_failed = len(dispatch.failed_to)
    alert.assistant_notified = dispatch.assistant_notified
    alert.delivery_status = json.dumps(dispatch.as_delivery_status())
    await log_event(
        db,
        user_id=user.id,
        event_type="emergency.created",
        payload={
            "session_id": str(session.id),
            "alert_id": str(alert.id),
            "trigger_source": trigger_source,
            "assistant_delivery_state": dispatch.assistant_delivery_state,
        },
    )
    return alert, session, dispatch, False


async def accept_emergency_session(
    db: AsyncSession,
    *,
    session: AssistanceSession,
    assistant_user_id: UUID,
) -> EmergencyAlert | None:
    if session.session_type != "emergency":
        raise HTTPException(status_code=400, detail="Only emergency sessions can be accepted here")
    if session.assistant_user_id != assistant_user_id:
        raise HTTPException(status_code=403, detail="Only the paired assistant can accept this request")
    if session.status in SESSION_FINAL_STATUSES:
        raise HTTPException(status_code=409, detail="This emergency session has already ended")

    alert = max(session.alerts, key=lambda item: item.created_at) if session.alerts else None
    accepted_at = datetime.now(timezone.utc)
    if session.accepted_at is None:
        session.accepted_at = accepted_at
    session.status = SESSION_STATUS_ACCEPTED

    if alert and alert.status == ALERT_STATUS_CREATED:
        alert.status = ALERT_STATUS_ACKNOWLEDGED
        alert.acknowledged_at = accepted_at

    await log_event(
        db,
        user_id=assistant_user_id,
        event_type="emergency.accepted",
        payload={"session_id": str(session.id), "alert_id": str(alert.id) if alert else None},
    )

    if alert:
        await _broadcast_alert_event(
            alert,
            event_type="alert.acknowledged",
            target_user_ids=[session.blind_user_id, assistant_user_id],
        )
    await _broadcast_session_update(session, extra_payload={"type": "emergency.accepted"})
    return alert


async def dismiss_alert_for_assistant(
    db: AsyncSession,
    *,
    alert_id: UUID,
    assistant_user_id: UUID,
) -> EmergencyAlert:
    result = await db.execute(
        select(EmergencyAlert)
        .options(*ALERT_LOAD_OPTIONS)
        .where(EmergencyAlert.id == alert_id)
    )
    alert = result.scalar_one_or_none()
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found")
    if alert.assistant_user_id != assistant_user_id:
        raise HTTPException(status_code=403, detail="Only the paired assistant can dismiss this alert")

    session = alert.session
    if session and session.status not in SESSION_FINAL_STATUSES:
        raise HTTPException(
            status_code=409,
            detail="Only alerts from completed emergency calls can be dismissed",
        )
    if session is None and not can_manually_dismiss_alert(alert):
        raise HTTPException(
            status_code=409,
            detail="Only acknowledged, resolved, or protected expiry alerts can be dismissed",
        )

    if alert.dismissed_at is None:
        alert.dismissed_at = datetime.now(timezone.utc)
        await log_event(
            db,
            user_id=assistant_user_id,
            event_type="alert.dismissed",
            payload={
                "alert_id": str(alert.id),
                "session_id": str(alert.session_id) if alert.session_id else None,
            },
        )

        from app.api.websocket import broadcast_to_user

        payload = {
            "type": "alert.dismissed",
            "event": "alert_dismissed",
            "alert_id": str(alert.id),
        }
        if alert.session_id:
            payload["session_id"] = str(alert.session_id)
        await broadcast_to_user(str(assistant_user_id), payload)

    return alert


async def clear_emergency_call_for_assistant(
    db: AsyncSession,
    *,
    session_id: UUID,
    assistant_user_id: UUID,
) -> tuple[AssistanceSession, list[UUID]]:
    result = await db.execute(
        select(AssistanceSession)
        .options(*SESSION_LOAD_OPTIONS)
        .where(AssistanceSession.id == session_id)
    )
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Emergency call not found")
    if session.session_type != "emergency":
        raise HTTPException(status_code=400, detail="Only emergency call history can be cleared")
    if session.assistant_user_id != assistant_user_id:
        raise HTTPException(status_code=403, detail="Only the paired assistant can clear this emergency call")
    if session.status not in SESSION_FINAL_STATUSES:
        raise HTTPException(
            status_code=409,
            detail="Only completed emergency calls can be cleared",
        )

    alert_ids = [alert.id for alert in session.alerts]
    if session.cleared_at is None:
        session.cleared_at = datetime.now(timezone.utc)
        await log_event(
            db,
            user_id=assistant_user_id,
            event_type="emergency.cleared",
            payload={
                "session_id": str(session.id),
                "alert_ids": [str(alert_id) for alert_id in alert_ids],
            },
        )

        from app.api.websocket import broadcast_to_user

        await broadcast_to_user(
            str(assistant_user_id),
            {
                "type": "emergency.cleared",
                "event": "emergency_call_cleared",
                "call_id": str(session.id),
                "session_id": str(session.id),
                "alert_ids": [str(alert_id) for alert_id in alert_ids],
            },
        )

    return session, alert_ids


async def sync_session_status(
    db: AsyncSession,
    *,
    session: AssistanceSession,
    status: str | None,
    latitude: float | None = None,
    longitude: float | None = None,
    accuracy: float | None = None,
    actor_user_id: UUID | None = None,
) -> EmergencyAlert | None:
    now = datetime.now(timezone.utc)
    apply_session_location(session, latitude=latitude, longitude=longitude, accuracy=accuracy)
    alert = max(session.alerts, key=lambda item: item.created_at) if session.alerts else None
    if alert:
        apply_alert_location(alert, latitude=latitude, longitude=longitude, accuracy=accuracy)

    if status:
        session.status = status
        if status == SESSION_STATUS_ACCEPTED and session.accepted_at is None:
            session.accepted_at = now
        if status == SESSION_STATUS_CONNECTED:
            if session.accepted_at is None:
                session.accepted_at = now
            if session.connected_at is None:
                session.connected_at = now
        if status == SESSION_STATUS_ENDED and session.ended_at is None:
            session.ended_at = now
        if status in SESSION_FINAL_STATUSES and session.ended_at is None:
            session.ended_at = now

        if alert:
            if status in {SESSION_STATUS_ACCEPTED, SESSION_STATUS_CONNECTED}:
                if alert.status == ALERT_STATUS_CREATED:
                    alert.status = ALERT_STATUS_ACKNOWLEDGED
                    alert.acknowledged_at = now
            elif status in SESSION_FINAL_STATUSES:
                alert.status = ALERT_STATUS_RESOLVED
                if alert.acknowledged_at is None:
                    alert.acknowledged_at = now

    await log_event(
        db,
        user_id=actor_user_id,
        event_type="session.updated",
        payload={
            "session_id": str(session.id),
            "status": session.status,
            "latitude": session.latitude,
            "longitude": session.longitude,
        },
    )
    await _broadcast_session_update(session)
    return alert


async def update_emergency_location(
    db: AsyncSession,
    *,
    session: AssistanceSession,
    user_id: UUID,
    body: SessionLocationUpdateRequest,
) -> EmergencyAlert | None:
    if session.blind_user_id != user_id:
        raise HTTPException(status_code=403, detail="Only the assisted user can update live emergency location")

    alert = await sync_session_status(
        db,
        session=session,
        status=None,
        latitude=body.latitude,
        longitude=body.longitude,
        accuracy=body.accuracy,
        actor_user_id=user_id,
    )
    db.add(
        Location(
            user_id=user_id,
            latitude=body.latitude,
            longitude=body.longitude,
            accuracy=body.accuracy,
            expires_at=datetime.now(timezone.utc) + LOCATION_TTL,
        )
    )

    from app.api.websocket import broadcast_to_user

    payload = {
        "type": "location.update",
        "session_id": str(session.id),
        "user_id": str(user_id),
        "latitude": body.latitude,
        "longitude": body.longitude,
        "accuracy": body.accuracy,
        "source": body.source,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    if session.assistant_user_id:
        await broadcast_to_user(str(session.assistant_user_id), payload)
    await broadcast_to_user(str(session.blind_user_id), payload)
    return alert
