import json
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.models import AssistanceSession, EmergencyAlert
from app.schemas.schemas import AlertResponse, SessionResponse


SESSION_LOAD_OPTIONS = (
    selectinload(AssistanceSession.blind_user),
    selectinload(AssistanceSession.assistant_user),
    selectinload(AssistanceSession.alerts).selectinload(EmergencyAlert.blind_user),
    selectinload(AssistanceSession.alerts).selectinload(EmergencyAlert.assistant_user),
)

ALERT_LOAD_OPTIONS = (
    selectinload(EmergencyAlert.blind_user),
    selectinload(EmergencyAlert.assistant_user),
    selectinload(EmergencyAlert.session),
)


def get_delivery_dict(alert: EmergencyAlert) -> dict:
    if not alert.delivery_status:
        return {}
    try:
        return json.loads(alert.delivery_status)
    except json.JSONDecodeError:
        return {}


def visible_session_filter():
    return AssistanceSession.cleared_at.is_(None)


def visible_alert_filter():
    return and_(
        EmergencyAlert.dismissed_at.is_(None),
        or_(
            EmergencyAlert.session_id.is_(None),
            EmergencyAlert.session.has(AssistanceSession.cleared_at.is_(None)),
        ),
    )


def build_session_response(session: AssistanceSession) -> SessionResponse:
    blind_user = session.__dict__.get("blind_user")
    assistant_user = session.__dict__.get("assistant_user")
    alerts = [
        alert
        for alert in (session.__dict__.get("alerts") or [])
        if alert.dismissed_at is None
    ]
    latest_alert = None
    if alerts:
        latest_alert = max(alerts, key=lambda alert: alert.created_at)

    return SessionResponse(
        id=session.id,
        blind_user_id=session.blind_user_id,
        assistant_user_id=session.assistant_user_id,
        blind_user_name=blind_user.full_name if blind_user else None,
        assistant_user_name=assistant_user.full_name if assistant_user else None,
        alert_id=latest_alert.id if latest_alert else None,
        status=session.status,
        session_type=session.session_type,
        latitude=session.latitude,
        longitude=session.longitude,
        location_accuracy=session.location_accuracy,
        created_at=session.created_at,
        accepted_at=session.accepted_at,
        connected_at=session.connected_at,
        last_location_at=session.last_location_at,
        ended_at=session.ended_at,
    )


def build_alert_response(alert: EmergencyAlert) -> AlertResponse:
    blind_user = alert.__dict__.get("blind_user")
    assistant_user = alert.__dict__.get("assistant_user")
    return AlertResponse(
        id=alert.id,
        blind_user_id=alert.blind_user_id,
        assistant_user_id=alert.assistant_user_id,
        session_id=alert.session_id,
        blind_user_name=blind_user.full_name if blind_user else None,
        assistant_user_name=assistant_user.full_name if assistant_user else None,
        alert_type=alert.alert_type,
        risk_level=alert.risk_level,
        status=alert.status,
        latitude=alert.latitude,
        longitude=alert.longitude,
        accuracy=alert.accuracy,
        message=alert.message,
        trigger_source=alert.trigger_source,
        delivery_status=get_delivery_dict(alert),
        contacts_notified=alert.contacts_notified,
        contacts_failed=alert.contacts_failed,
        assistant_notified=alert.assistant_notified,
        created_at=alert.created_at,
        acknowledged_at=alert.acknowledged_at,
    )


async def load_session_for_user(
    db: AsyncSession,
    session_id: UUID,
    user_id: UUID,
) -> AssistanceSession | None:
    result = await db.execute(
        select(AssistanceSession)
        .options(*SESSION_LOAD_OPTIONS)
        .where(
            AssistanceSession.id == session_id,
            visible_session_filter(),
            or_(
                AssistanceSession.blind_user_id == user_id,
                AssistanceSession.assistant_user_id == user_id,
            ),
        )
    )
    return result.scalar_one_or_none()


async def list_sessions_for_user(
    db: AsyncSession,
    user_id: UUID,
    *,
    limit: int = 50,
) -> list[AssistanceSession]:
    result = await db.execute(
        select(AssistanceSession)
        .options(*SESSION_LOAD_OPTIONS)
        .where(
            visible_session_filter(),
            or_(
                AssistanceSession.blind_user_id == user_id,
                AssistanceSession.assistant_user_id == user_id,
            )
        )
        .order_by(AssistanceSession.created_at.desc())
        .limit(limit)
    )
    return result.scalars().all()


async def load_alert_for_user(
    db: AsyncSession,
    alert_id: UUID,
    user_id: UUID,
) -> EmergencyAlert | None:
    result = await db.execute(
        select(EmergencyAlert)
        .options(*ALERT_LOAD_OPTIONS)
        .where(
            EmergencyAlert.id == alert_id,
            visible_alert_filter(),
            or_(
                EmergencyAlert.blind_user_id == user_id,
                EmergencyAlert.assistant_user_id == user_id,
            ),
        )
    )
    return result.scalar_one_or_none()


async def load_alert_by_session(
    db: AsyncSession,
    session_id: UUID,
) -> EmergencyAlert | None:
    result = await db.execute(
        select(EmergencyAlert)
        .options(*ALERT_LOAD_OPTIONS)
        .where(
            EmergencyAlert.session_id == session_id,
            visible_alert_filter(),
        )
        .order_by(EmergencyAlert.created_at.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()
