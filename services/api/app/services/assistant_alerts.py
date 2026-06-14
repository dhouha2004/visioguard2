from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.models import ALERT_STATUS_CREATED, BLIND_ROLES, EmergencyAlert, Notification, User
from app.services.emergency_service import get_active_assistant_pairings, log_event
from app.services.notifications import send_push_notification
from app.services.session_views import build_alert_response

logger = logging.getLogger(__name__)

RECENT_ASSISTANT_ALERT_WINDOW = timedelta(minutes=15)


@dataclass(slots=True)
class AssistantAlertDispatchResult:
    alert: EmergencyAlert | None
    assistant_alert_sent: bool
    assistant_delivery_state: str
    created: bool
    paired_assistant_count: int
    push_notified: bool
    websocket_notified: bool
    suppressed: bool = False


def _decode_delivery_status(raw_value: str | None) -> dict:
    if not raw_value:
        return {}
    try:
        return json.loads(raw_value)
    except json.JSONDecodeError:
        return {}


async def _load_blind_user(db: AsyncSession, blind_user_id: UUID) -> User | None:
    result = await db.execute(
        select(User)
        .options(selectinload(User.settings))
        .where(User.id == blind_user_id)
    )
    user = result.scalar_one_or_none()
    if not user or user.role not in BLIND_ROLES:
        return None
    return user


async def _find_recent_matching_alert(
    db: AsyncSession,
    *,
    blind_user_id: UUID,
    alert_type: str,
    message: str,
    trigger_source: str,
    window: timedelta,
) -> EmergencyAlert | None:
    since = datetime.now(timezone.utc) - window
    result = await db.execute(
        select(EmergencyAlert)
        .where(
            EmergencyAlert.blind_user_id == blind_user_id,
            EmergencyAlert.session_id.is_(None),
            EmergencyAlert.alert_type == alert_type,
            EmergencyAlert.trigger_source == trigger_source,
            EmergencyAlert.message == message,
            EmergencyAlert.created_at >= since,
            EmergencyAlert.dismissed_at.is_(None),
        )
        .order_by(EmergencyAlert.created_at.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


def _push_title_for_expiry(blind_user_name: str, *, emergency: bool = False) -> str:
    if emergency:
        return f"Emergency food safety alert from {blind_user_name}"
    return f"Food safety alert from {blind_user_name}"


def _push_title_for_navigation(blind_user_name: str) -> str:
    return f"Navigation danger for {blind_user_name}"


def _compact_push_body(message: str) -> str:
    compact = " ".join((message or "").split()).strip()
    if len(compact) <= 160:
        return compact
    return f"{compact[:157].rstrip()}..."


async def dispatch_assistant_alert(
    db: AsyncSession,
    *,
    blind_user_id: UUID,
    alert_type: str,
    risk_level: str,
    message: str,
    trigger_source: str,
    accuracy: float | None = None,
    dedupe_window: timedelta | None = None,
    latitude: float | None = None,
    longitude: float | None = None,
    notification_type: str = "expiry_alert",
    push_body: str | None = None,
    push_title: str | None = None,
    delivery_context: dict[str, Any] | None = None,
) -> AssistantAlertDispatchResult:
    blind_user = await _load_blind_user(db, blind_user_id)
    if not blind_user:
        return AssistantAlertDispatchResult(
            alert=None,
            assistant_alert_sent=False,
            assistant_delivery_state="skipped",
            created=False,
            paired_assistant_count=0,
            push_notified=False,
            websocket_notified=False,
        )

    pairings = await get_active_assistant_pairings(db, blind_user.id)
    assistant_targets = [
        pairing for pairing in pairings if pairing.assistant_user_id and pairing.assistant_user
    ]

    if not assistant_targets:
        return AssistantAlertDispatchResult(
            alert=None,
            assistant_alert_sent=False,
            assistant_delivery_state="not_paired",
            created=False,
            paired_assistant_count=0,
            push_notified=False,
            websocket_notified=False,
        )

    if blind_user.settings and not blind_user.settings.sos_notify_assistant:
        return AssistantAlertDispatchResult(
            alert=None,
            assistant_alert_sent=False,
            assistant_delivery_state="disabled",
            created=False,
            paired_assistant_count=len(assistant_targets),
            push_notified=False,
            websocket_notified=False,
        )

    recent_window = dedupe_window or RECENT_ASSISTANT_ALERT_WINDOW
    existing_alert = await _find_recent_matching_alert(
        db,
        blind_user_id=blind_user.id,
        alert_type=alert_type,
        message=message,
        trigger_source=trigger_source,
        window=recent_window,
    )
    if existing_alert:
        previous_delivery = _decode_delivery_status(existing_alert.delivery_status)
        return AssistantAlertDispatchResult(
            alert=existing_alert,
            assistant_alert_sent=True,
            assistant_delivery_state="suppressed",
            created=False,
            paired_assistant_count=len(assistant_targets),
            push_notified=bool(previous_delivery.get("push_notified")),
            websocket_notified=bool(previous_delivery.get("websocket_notified")),
            suppressed=True,
        )

    primary_pairing = assistant_targets[0]
    alert = EmergencyAlert(
        blind_user_id=blind_user.id,
        assistant_user_id=primary_pairing.assistant_user_id,
        alert_type=alert_type,
        risk_level=risk_level,
        status=ALERT_STATUS_CREATED,
        latitude=latitude,
        longitude=longitude,
        accuracy=accuracy,
        message=message,
        trigger_source=trigger_source,
    )
    alert.blind_user = blind_user
    alert.assistant_user = primary_pairing.assistant_user
    db.add(alert)
    await db.flush()

    alert_payload = build_alert_response(alert).model_dump(mode="json")
    push_notified = False
    websocket_notified = False
    notified_assistant_ids: list[str] = []
    targeted_assistant_ids = [
        str(pairing.assistant_user_id)
        for pairing in assistant_targets
        if pairing.assistant_user_id
    ]

    from app.api.websocket import broadcast_to_user

    for pairing in assistant_targets:
        assistant = pairing.assistant_user
        assistant_id = pairing.assistant_user_id
        if not assistant or not assistant_id:
            continue

        title = (
            push_title.strip()
            if push_title and push_title.strip()
            else _push_title_for_navigation(blind_user.full_name)
            if alert_type.startswith("navigation_")
            else _push_title_for_expiry(
                blind_user.full_name,
                emergency=notification_type == "emergency",
            )
        )
        body = _compact_push_body(push_body if push_body is not None else message)
        notification = Notification(
            user_id=assistant_id,
            notification_type=notification_type,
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
                    "type": "alert.created",
                    "alert_id": str(alert.id),
                    "risk_level": risk_level,
                    "trigger_source": trigger_source,
                },
            )
            if sent:
                notification.sent = True
            push_notified = push_notified or sent

        try:
            sent_count = await broadcast_to_user(
                str(assistant_id),
                {"type": "alert.created", "alert": alert_payload},
            )
            if sent_count > 0:
                notified_assistant_ids.append(str(assistant_id))
            websocket_notified = websocket_notified or sent_count > 0
        except Exception as exc:
            logger.warning("Assistant websocket alert broadcast failed: %s", exc)

    assistant_alert_sent = push_notified or websocket_notified
    if websocket_notified:
        assistant_delivery_state = "realtime"
    elif push_notified:
        assistant_delivery_state = "push"
    else:
        assistant_delivery_state = "offline"

    alert.assistant_notified = assistant_alert_sent
    alert.delivery_status = json.dumps(
        {
            "assistant_delivery_state": assistant_delivery_state,
            "assistant_target_ids": targeted_assistant_ids,
            "notified_assistant_ids": notified_assistant_ids,
            "paired_assistant_count": len(assistant_targets),
            "push_notified": push_notified,
            "websocket_notified": websocket_notified,
            **(delivery_context or {}),
        }
    )

    await log_event(
        db,
        user_id=blind_user.id,
        event_type="assistant_alert.created",
        payload={
            "alert_id": str(alert.id),
            "alert_type": alert_type,
            "risk_level": risk_level,
            "trigger_source": trigger_source,
            "assistant_delivery_state": assistant_delivery_state,
        },
    )

    return AssistantAlertDispatchResult(
        alert=alert,
        assistant_alert_sent=True,
        assistant_delivery_state=assistant_delivery_state,
        created=True,
        paired_assistant_count=len(assistant_targets),
        push_notified=push_notified,
        websocket_notified=websocket_notified,
    )
