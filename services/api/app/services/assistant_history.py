from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.models import EmergencyAlert, Event, SESSION_FINAL_STATUSES, AssistanceSession
from app.services.session_views import ALERT_LOAD_OPTIONS, SESSION_LOAD_OPTIONS, get_delivery_dict

EXPIRY_HISTORY_PROTECTION_DAYS = 10

_EXPIRY_DAYS_REMAINING_PATTERN = re.compile(r"expires in (?P<days>\d+) days?", re.IGNORECASE)
_EXPIRY_DAYS_AGO_PATTERN = re.compile(r"\((?P<days>\d+) days? ago\)", re.IGNORECASE)
_EXPIRY_DATE_PATTERN = re.compile(r"(?P<date>\d{4}-\d{2}-\d{2})")


@dataclass(slots=True)
class ExpiryAlertMetadata:
    status: str
    days_remaining: int | None
    expiry_date_iso: str | None
    protected: bool


@dataclass(slots=True)
class ClearAssistantHistoryResult:
    cleared_session_ids: list[UUID]
    dismissed_alert_ids: list[UUID]
    preserved_alert_ids: list[UUID]
    cleared_at: datetime


def normalize_token(value: str | None) -> str:
    return value.strip().lower() if isinstance(value, str) else ""


def _coerce_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def _coerce_bool(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"true", "1", "yes"}:
            return True
        if lowered in {"false", "0", "no"}:
            return False
    return None


def _parse_expiry_metadata_from_message(message: str | None) -> ExpiryAlertMetadata | None:
    if not isinstance(message, str):
        return None

    trimmed = message.strip()
    if not trimmed:
        return None

    status = "warning"
    days_remaining: int | None = None
    lowered = trimmed.lower()
    if "expired" in lowered:
        status = "expired"
        ago_match = _EXPIRY_DAYS_AGO_PATTERN.search(trimmed)
        if ago_match:
            days_ago = _coerce_int(ago_match.group("days"))
            if days_ago is not None:
                days_remaining = -days_ago
    elif "expires today" in lowered:
        status = "warning"
        days_remaining = 0
    else:
        days_match = _EXPIRY_DAYS_REMAINING_PATTERN.search(trimmed)
        if not days_match:
            return None
        status = "warning"
        days_remaining = _coerce_int(days_match.group("days"))

    date_match = _EXPIRY_DATE_PATTERN.search(trimmed)
    expiry_date_iso = date_match.group("date") if date_match else None
    protected = status == "expired" or (
        isinstance(days_remaining, int) and days_remaining < EXPIRY_HISTORY_PROTECTION_DAYS
    )
    return ExpiryAlertMetadata(
        status=status,
        days_remaining=days_remaining,
        expiry_date_iso=expiry_date_iso,
        protected=protected,
    )


def get_expiry_alert_metadata(alert: EmergencyAlert) -> ExpiryAlertMetadata | None:
    if normalize_token(alert.trigger_source) != "expiry":
        return None

    delivery_status = get_delivery_dict(alert)
    status = normalize_token(str(delivery_status.get("expiry_status") or ""))
    days_remaining = _coerce_int(delivery_status.get("days_remaining"))
    expiry_date_iso = (
        str(delivery_status.get("expiry_date_iso")).strip()
        if delivery_status.get("expiry_date_iso") is not None
        else None
    )
    protected_flag = _coerce_bool(delivery_status.get("history_protected"))

    if status in {"expired", "warning"}:
        protected = (
            protected_flag
            if protected_flag is not None
            else status == "expired"
            or (isinstance(days_remaining, int) and days_remaining < EXPIRY_HISTORY_PROTECTION_DAYS)
        )
        return ExpiryAlertMetadata(
            status=status,
            days_remaining=days_remaining,
            expiry_date_iso=expiry_date_iso,
            protected=protected,
        )

    return _parse_expiry_metadata_from_message(alert.message)


def is_protected_expiry_alert(alert: EmergencyAlert) -> bool:
    metadata = get_expiry_alert_metadata(alert)
    return metadata.protected if metadata else False


def can_manually_dismiss_alert(alert: EmergencyAlert) -> bool:
    session = alert.session
    if session is not None:
        return normalize_token(session.status) in SESSION_FINAL_STATUSES
    if is_protected_expiry_alert(alert):
        return True
    return normalize_token(alert.status) in {"acknowledged", "resolved"}


async def _log_event(
    db: AsyncSession,
    *,
    user_id: UUID | None,
    event_type: str,
    payload: dict[str, Any] | None = None,
) -> None:
    db.add(
        Event(
            user_id=user_id,
            event_type=event_type,
            payload=json.dumps(payload or {}, default=str),
        )
    )


async def clear_history_for_assistant(
    db: AsyncSession,
    *,
    assistant_user_id: UUID,
) -> ClearAssistantHistoryResult:
    now = datetime.now(timezone.utc)

    session_result = await db.execute(
        select(AssistanceSession)
        .options(*SESSION_LOAD_OPTIONS)
        .where(
            AssistanceSession.cleared_at.is_(None),
            AssistanceSession.assistant_user_id == assistant_user_id,
        )
    )
    sessions = session_result.scalars().all()

    cleared_session_ids: list[UUID] = []
    for session in sessions:
        if normalize_token(session.status) in SESSION_FINAL_STATUSES and session.cleared_at is None:
            session.cleared_at = now
            cleared_session_ids.append(session.id)

    alert_result = await db.execute(
        select(EmergencyAlert)
        .options(*ALERT_LOAD_OPTIONS)
        .where(
            EmergencyAlert.dismissed_at.is_(None),
            EmergencyAlert.assistant_user_id == assistant_user_id,
            or_(
                EmergencyAlert.session_id.is_(None),
                EmergencyAlert.session.has(AssistanceSession.cleared_at.is_(None)),
            ),
        )
    )
    alerts = alert_result.scalars().all()

    dismissed_alert_ids: list[UUID] = []
    preserved_alert_ids: list[UUID] = []

    for alert in alerts:
        session = alert.session
        if session is not None:
            if session.id in cleared_session_ids:
                continue
            preserved_alert_ids.append(alert.id)
            continue

        if is_protected_expiry_alert(alert):
            preserved_alert_ids.append(alert.id)
            continue

        alert.dismissed_at = now
        dismissed_alert_ids.append(alert.id)

    if cleared_session_ids or dismissed_alert_ids:
        await _log_event(
            db,
            user_id=assistant_user_id,
            event_type="assistant.history.cleared",
            payload={
                "cleared_session_ids": [str(session_id) for session_id in cleared_session_ids],
                "dismissed_alert_ids": [str(alert_id) for alert_id in dismissed_alert_ids],
                "preserved_alert_ids": [str(alert_id) for alert_id in preserved_alert_ids],
            },
        )

    return ClearAssistantHistoryResult(
        cleared_session_ids=cleared_session_ids,
        dismissed_alert_ids=dismissed_alert_ids,
        preserved_alert_ids=preserved_alert_ids,
        cleared_at=now,
    )
