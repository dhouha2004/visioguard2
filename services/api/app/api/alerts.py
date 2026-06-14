from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.security import get_current_user_id
from app.models.models import ALERT_STATUS_ACKNOWLEDGED, EmergencyAlert
from app.schemas.schemas import (
    AlertAcknowledgeResponse,
    AlertDismissResponse,
    AlertResponse,
    EmergencyAlertRequest,
    EmergencyAlertResponse,
)
from app.services.emergency_service import (
    accept_emergency_session,
    dismiss_alert_for_assistant,
    get_emergency_user,
    trigger_emergency,
)
from app.services.session_views import (
    build_alert_response,
    build_session_response,
    load_session_for_user,
    visible_alert_filter,
)

router = APIRouter(prefix="/alerts", tags=["alerts"])


@router.post("/emergency", response_model=EmergencyAlertResponse)
async def send_emergency_alert(
    body: EmergencyAlertRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    user = await get_emergency_user(db, uid)
    alert, session, dispatch, already_open = await trigger_emergency(db, user=user, body=body)

    if already_open:
        status = "active"
    elif dispatch.sent_to or dispatch.assistant_notified:
        status = "sent"
    elif dispatch.paired_assistant_count > 0:
        status = "queued"
    else:
        status = "recorded"

    return EmergencyAlertResponse(
        alert_id=alert.id,
        session_id=session.id,
        sent_to=dispatch.sent_to,
        failed_to=dispatch.failed_to,
        assistant_notified=dispatch.assistant_notified,
        push_notified=dispatch.push_notified,
        websocket_notified=dispatch.websocket_notified,
        assistant_delivery_state=dispatch.assistant_delivery_state,
        paired_assistant_count=dispatch.paired_assistant_count,
        already_open=already_open,
        delivery_status=dispatch.as_delivery_status(),
        status=status,
        alert=build_alert_response(alert),
        session=build_session_response(session),
    )


@router.get("", response_model=list[AlertResponse])
async def list_alerts(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    result = await db.execute(
        select(EmergencyAlert)
        .options(
            selectinload(EmergencyAlert.blind_user),
            selectinload(EmergencyAlert.assistant_user),
            selectinload(EmergencyAlert.session),
        )
        .where(
            visible_alert_filter(),
            or_(
                EmergencyAlert.blind_user_id == uid,
                EmergencyAlert.assistant_user_id == uid,
            )
        )
        .order_by(EmergencyAlert.created_at.desc())
        .limit(100)
    )
    return [build_alert_response(alert) for alert in result.scalars().all()]


@router.post("/{alert_id}/acknowledge", response_model=AlertAcknowledgeResponse)
async def acknowledge_alert(
    alert_id: UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    result = await db.execute(
        select(EmergencyAlert)
        .options(
            selectinload(EmergencyAlert.blind_user),
            selectinload(EmergencyAlert.assistant_user),
            selectinload(EmergencyAlert.session),
        )
        .where(EmergencyAlert.id == alert_id)
    )
    alert = result.scalar_one_or_none()
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found")
    if alert.assistant_user_id != uid:
        raise HTTPException(status_code=403, detail="Only the paired assistant can acknowledge this alert")

    session = None
    if alert.session_id:
        session = await load_session_for_user(db, alert.session_id, uid)

    if session:
        await accept_emergency_session(db, session=session, assistant_user_id=uid)
        refreshed = max(session.alerts, key=lambda item: item.created_at) if session.alerts else alert
        return build_alert_response(refreshed)

    alert.status = ALERT_STATUS_ACKNOWLEDGED
    alert.acknowledged_at = datetime.now(timezone.utc)

    try:
        from app.api.websocket import broadcast_to_user

        payload = build_alert_response(alert).model_dump(mode="json")
        await broadcast_to_user(str(alert.blind_user_id), {
            "type": "alert.acknowledged",
            "alert": payload,
        })
        await broadcast_to_user(user_id, {
            "type": "alert.acknowledged",
            "alert": payload,
        })
    except Exception:
        pass

    return build_alert_response(alert)


@router.patch("/{alert_id}/dismiss", response_model=AlertDismissResponse)
async def dismiss_alert(
    alert_id: UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    alert = await dismiss_alert_for_assistant(
        db,
        alert_id=alert_id,
        assistant_user_id=UUID(user_id),
    )
    return AlertDismissResponse(
        alert_id=alert.id,
        dismissed_at=alert.dismissed_at or datetime.now(timezone.utc),
    )
