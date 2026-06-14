import json
import logging
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import and_, or_, select

from app.core.database import AsyncSessionLocal
from app.core.security import decode_token
from app.models.models import AssistantPairing, AssistanceSession

logger = logging.getLogger(__name__)
router = APIRouter(tags=["websocket"])

AUTH_CLOSE_CODE = 4001
QUEUED_EVENT_TTL = timedelta(minutes=2)
MAX_QUEUED_EVENTS_PER_USER = 100

# In-memory connections map: user_id -> set of websockets
active_connections: dict[str, set[WebSocket]] = {}
connection_users: dict[WebSocket, str] = {}
connection_expires_at: dict[WebSocket, datetime] = {}
queued_realtime_events: dict[str, list[dict]] = {}

# Track which users an assistant is subscribed to for location updates
location_subscriptions: dict[str, set[str]] = {}  # assistant_id -> set of blind_user_ids

FORWARDABLE_EVENT_TYPES = {
    "call.request",
    "call.accepted",
    "call.ended",
    "call.status",
    "session.status",
    "risk.alert",
    "webrtc.ready",
    "webrtc.offer",
    "webrtc.answer",
    "webrtc.candidate",
    "webrtc.ice-candidate",
    "webrtc.restart",
    "webrtc.hangup",
}

SESSION_SCOPED_EVENT_TYPES = {
    "call.request",
    "call.accepted",
    "call.ended",
    "call.status",
    "session.status",
    "webrtc.ready",
    "webrtc.offer",
    "webrtc.answer",
    "webrtc.candidate",
    "webrtc.ice-candidate",
    "webrtc.restart",
    "webrtc.hangup",
}

QUEUEABLE_EVENT_TYPES = {
    "alert.created",
    "alert.acknowledged",
    "alert.dismissed",
    "call.request",
    "call.accepted",
    "call.ended",
    "call.status",
    "emergency.cleared",
    "emergency.created",
    "emergency.accepted",
    "session.status",
}


def _candidate_type(candidate_value: str | None) -> str | None:
    if not candidate_value:
        return None

    marker = " typ "
    if marker not in candidate_value:
        return None

    fragment = candidate_value.split(marker, 1)[1]
    return fragment.split(" ", 1)[0] or None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_expiration(payload: dict) -> datetime | None:
    exp = payload.get("exp")
    if isinstance(exp, (int, float)):
        return datetime.fromtimestamp(exp, tz=timezone.utc)
    return None


def _queueable_event(data: dict) -> bool:
    event_type = data.get("type")
    return isinstance(event_type, str) and (
        event_type.startswith("webrtc.") or event_type in QUEUEABLE_EVENT_TYPES
    )


def _prune_queued_events(user_id: str) -> None:
    items = queued_realtime_events.get(user_id)
    if not items:
        queued_realtime_events.pop(user_id, None)
        return

    cutoff = _utc_now() - QUEUED_EVENT_TTL
    valid_items: list[dict] = []

    for item in items:
        queued_at_raw = item.get("queued_at")
        payload = item.get("payload")
        if not isinstance(queued_at_raw, str) or not isinstance(payload, dict):
            continue

        try:
            queued_at = datetime.fromisoformat(queued_at_raw)
        except ValueError:
            continue

        if queued_at.tzinfo is None:
            queued_at = queued_at.replace(tzinfo=timezone.utc)

        if queued_at >= cutoff:
            valid_items.append(item)

    if not valid_items:
        queued_realtime_events.pop(user_id, None)
        return

    queued_realtime_events[user_id] = valid_items[-MAX_QUEUED_EVENTS_PER_USER:]


def _queue_realtime_event(user_id: str, data: dict) -> None:
    if not _queueable_event(data):
        return

    _prune_queued_events(user_id)
    items = queued_realtime_events.setdefault(user_id, [])
    items.append({
        "queued_at": _utc_now().isoformat(),
        "payload": data,
    })
    queued_realtime_events[user_id] = items[-MAX_QUEUED_EVENTS_PER_USER:]


def _pop_queued_events(user_id: str) -> list[dict]:
    _prune_queued_events(user_id)
    items = queued_realtime_events.pop(user_id, [])
    payloads: list[dict] = []
    for item in items:
        payload = item.get("payload")
        if isinstance(payload, dict):
            payloads.append(payload)
    return payloads


def _connection_is_authenticated(websocket: WebSocket) -> bool:
    expires_at = connection_expires_at.get(websocket)
    return expires_at is None or expires_at > _utc_now()


def _discard_connection(user_id: str, websocket: WebSocket) -> None:
    active_connections.get(user_id, set()).discard(websocket)
    connection_users.pop(websocket, None)
    connection_expires_at.pop(websocket, None)
    if user_id in active_connections and not active_connections[user_id]:
        del active_connections[user_id]


async def _close_for_expired_auth(websocket: WebSocket, user_id: str) -> None:
    logger.info("Closing websocket for user %s because the access token expired", user_id)
    try:
        await websocket.send_json({
            "type": "auth.expired",
            "message": "Access token expired",
        })
    except Exception:
        logger.warning("Failed to send auth.expired notice to user %s", user_id)

    try:
        await websocket.close(code=AUTH_CLOSE_CODE, reason="Unauthorized")
    except Exception:
        logger.warning("Failed to close expired websocket for user %s", user_id)


def _summarize_message(msg: dict) -> dict:
    description = _normalize_webrtc_description(msg)
    candidate = _normalize_webrtc_candidate(msg)
    return {
        "type": msg.get("type"),
        "session_id": msg.get("session_id"),
        "target_user_id": msg.get("target_user_id"),
        "description_type": description.get("type") if description else None,
        "sdp_length": len(description.get("sdp", "")) if description else None,
        "candidate_type": _candidate_type(candidate.get("candidate")) if candidate else None,
        "reason": msg.get("reason"),
    }


def _description_type_from_event_type(event_type: str | None) -> str | None:
    if event_type == "webrtc.offer":
        return "offer"
    if event_type == "webrtc.answer":
        return "answer"
    return None


def _normalize_webrtc_description(msg: dict) -> dict | None:
    description = msg.get("description") if isinstance(msg.get("description"), dict) else None
    description_type = None
    sdp = None

    if description:
        description_type = (
            description.get("type")
            or description.get("description_type")
            or description.get("descriptionType")
            or description.get("sdp_type")
            or description.get("sdpType")
        )
        sdp = description.get("sdp")

    if not isinstance(sdp, str) or not sdp.strip():
        top_level_sdp = msg.get("sdp")
        sdp = top_level_sdp if isinstance(top_level_sdp, str) and top_level_sdp.strip() else None

    if not isinstance(description_type, str) or not description_type:
        description_type = (
            msg.get("description_type")
            or msg.get("descriptionType")
            or msg.get("sdp_type")
            or msg.get("sdpType")
            or _description_type_from_event_type(msg.get("type"))
        )

    if description_type not in {"offer", "answer", "pranswer", "rollback"} or not sdp:
        return None

    return {
        "type": description_type,
        "sdp": sdp,
    }


def _normalize_webrtc_candidate(msg: dict) -> dict | None:
    candidate = msg.get("candidate")
    candidate_dict = candidate if isinstance(candidate, dict) else None
    candidate_value = None

    if candidate_dict:
        candidate_value = candidate_dict.get("candidate")
    elif isinstance(candidate, str) and candidate.strip():
        candidate_value = candidate

    if not isinstance(candidate_value, str) or not candidate_value.strip():
        top_level_candidate = msg.get("candidate_value")
        candidate_value = (
            top_level_candidate
            if isinstance(top_level_candidate, str) and top_level_candidate.strip()
            else None
        )

    if not candidate_value:
        return None

    sdp_mid = None
    sdp_m_line_index = None
    username_fragment = None

    if candidate_dict:
        sdp_mid = candidate_dict.get("sdpMid")
        if sdp_mid is None:
            sdp_mid = candidate_dict.get("sdp_mid")

        sdp_m_line_index = candidate_dict.get("sdpMLineIndex")
        if sdp_m_line_index is None:
            sdp_m_line_index = candidate_dict.get("sdp_m_line_index")

        username_fragment = candidate_dict.get("usernameFragment")
        if username_fragment is None:
            username_fragment = candidate_dict.get("username_fragment")

    if sdp_mid is None:
        sdp_mid = msg.get("sdpMid")
    if sdp_mid is None:
        sdp_mid = msg.get("sdp_mid")
    if sdp_m_line_index is None:
        sdp_m_line_index = msg.get("sdpMLineIndex")
    if sdp_m_line_index is None:
        sdp_m_line_index = msg.get("sdp_m_line_index")
    if username_fragment is None:
        username_fragment = msg.get("usernameFragment")
    if username_fragment is None:
        username_fragment = msg.get("username_fragment")

    return {
        "candidate": candidate_value,
        **({"sdpMid": sdp_mid} if isinstance(sdp_mid, str) else {}),
        **({"sdpMLineIndex": sdp_m_line_index} if isinstance(sdp_m_line_index, int) else {}),
        **({"usernameFragment": username_fragment} if isinstance(username_fragment, str) else {}),
    }


def _normalize_webrtc_message(msg: dict) -> dict:
    normalized = dict(msg)
    event_type = normalized.get("type")
    if event_type == "webrtc.candidate":
        normalized["type"] = "webrtc.ice-candidate"

    if not isinstance(normalized.get("type"), str) or not normalized["type"].startswith("webrtc."):
        return normalized

    description = _normalize_webrtc_description(normalized)
    candidate = _normalize_webrtc_candidate(normalized)
    if description is not None:
        normalized["description"] = description
    if candidate is not None:
        normalized["candidate"] = candidate

    return normalized


async def broadcast_to_user(user_id: str, data: dict, *, allow_queue: bool = True) -> int:
    """Send a message to all WebSocket connections for a user."""
    connections = active_connections.get(user_id, set())
    dead = set()
    sent_count = 0
    for ws in connections:
        if not _connection_is_authenticated(ws):
            dead.add(ws)
            continue

        try:
            await ws.send_json(data)
            sent_count += 1
        except Exception:
            dead.add(ws)
            logger.warning("WebSocket send failed for user %s", user_id)
    # Clean up dead connections
    for ws in dead:
        _discard_connection(user_id, ws)

    if sent_count == 0 and allow_queue and _queueable_event(data):
        _queue_realtime_event(user_id, data)
        logger.info(
            "Queued realtime event for %s because no authenticated websocket was available: summary=%s",
            user_id,
            _summarize_message(data),
        )

    if isinstance(data.get("type"), str) and data["type"].startswith("webrtc."):
        logger.info(
            "Broadcasted WebRTC signal to %s: connections=%s sent=%s summary=%s",
            user_id,
            len(connections),
            sent_count,
            _summarize_message(data),
        )
    return sent_count


async def _flush_queued_events(user_id: str) -> None:
    payloads = _pop_queued_events(user_id)
    if not payloads:
        return

    logger.info("Flushing %s queued realtime event(s) for user %s", len(payloads), user_id)

    remaining_payloads: list[dict] = []
    for payload in payloads:
        sent = await broadcast_to_user(user_id, payload, allow_queue=False)
        if sent == 0:
            remaining_payloads.append(payload)

    for payload in remaining_payloads:
        _queue_realtime_event(user_id, payload)


def is_user_connected(user_id: str) -> bool:
    """Check if a user has any active WebSocket connections."""
    return bool(active_connections.get(user_id))


async def _users_are_paired(user_id: str, target_id: str) -> bool:
    try:
        uid = UUID(user_id)
        tid = UUID(target_id)
    except ValueError:
        return False

    async with AsyncSessionLocal() as db:
        result = await db.execute(
            select(AssistantPairing.id).where(
                AssistantPairing.status == "active",
                or_(
                    and_(AssistantPairing.blind_user_id == uid, AssistantPairing.assistant_user_id == tid),
                    and_(AssistantPairing.blind_user_id == tid, AssistantPairing.assistant_user_id == uid),
                ),
            )
        )
        return result.scalar_one_or_none() is not None


async def _users_share_session(user_id: str, target_id: str, session_id: str) -> bool:
    try:
        uid = UUID(user_id)
        tid = UUID(target_id)
        sid = UUID(session_id)
    except ValueError:
        return False

    async with AsyncSessionLocal() as db:
        result = await db.execute(
            select(AssistanceSession.id).where(
                AssistanceSession.id == sid,
                or_(
                    and_(
                        AssistanceSession.blind_user_id == uid,
                        AssistanceSession.assistant_user_id == tid,
                    ),
                    and_(
                        AssistanceSession.blind_user_id == tid,
                        AssistanceSession.assistant_user_id == uid,
                    ),
                ),
            )
        )
        return result.scalar_one_or_none() is not None


@router.websocket("/ws/events")
async def websocket_events(websocket: WebSocket):
    await websocket.accept()

    # Authenticate via first message
    try:
        auth_msg = await websocket.receive_text()
        auth_data = json.loads(auth_msg)
        token = auth_data.get("token", "")
        payload = decode_token(token)
        user_id = payload.get("sub")
        if not user_id or payload.get("type") != "access":
            logger.warning("Rejected WebSocket auth due to invalid token payload")
            await websocket.close(code=4001, reason="Unauthorized")
            return
    except Exception:
        logger.warning("Rejected WebSocket auth due to malformed payload")
        await websocket.close(code=4001, reason="Invalid auth")
        return

    # Register connection
    if user_id not in active_connections:
        active_connections[user_id] = set()
    active_connections[user_id].add(websocket)
    connection_users[websocket] = user_id
    expires_at = _parse_expiration(payload)
    if expires_at:
        connection_expires_at[websocket] = expires_at
    logger.info("WebSocket connected for user %s", user_id)

    try:
        await websocket.send_json({"type": "connected", "message": "WebSocket connected"})
        await _flush_queued_events(user_id)

        while True:
            data = await websocket.receive_text()

            if not _connection_is_authenticated(websocket):
                await _close_for_expired_auth(websocket, user_id)
                break

            # Handle ping/pong for keepalive
            if data == "ping":
                await websocket.send_text("pong")
                continue

            # Handle structured messages
            try:
                raw_msg = json.loads(data)
                msg = _normalize_webrtc_message(raw_msg)
                raw_msg_type = raw_msg.get("type", "")
                msg_type = msg.get("type", "")

                if raw_msg_type != msg_type and isinstance(msg_type, str) and msg_type.startswith("webrtc."):
                    logger.info(
                        "Normalized incoming WebRTC signal from %s to %s: summary=%s",
                        raw_msg_type,
                        msg_type,
                        _summarize_message(msg),
                    )

                if msg_type == "subscribe_location":
                    # Assistant subscribes to a blind user's location
                    target_id = msg.get("user_id")
                    if target_id and await _users_are_paired(user_id, target_id):
                        if user_id not in location_subscriptions:
                            location_subscriptions[user_id] = set()
                        location_subscriptions[user_id].add(target_id)
                        await websocket.send_json({
                            "type": "subscribed",
                            "user_id": target_id,
                        })
                    else:
                        await websocket.send_json({
                            "type": "error",
                            "message": "Target user is not paired",
                        })

                elif msg_type == "unsubscribe_location":
                    target_id = msg.get("user_id")
                    if target_id and user_id in location_subscriptions:
                        location_subscriptions[user_id].discard(target_id)

                elif msg_type in FORWARDABLE_EVENT_TYPES:
                    if msg_type in {"webrtc.offer", "webrtc.answer"} and not _normalize_webrtc_description(msg):
                        logger.warning(
                            "Rejected malformed WebRTC description from %s: %s",
                            user_id,
                            _summarize_message(msg),
                        )
                        await websocket.send_json({
                            "type": "error",
                            "message": "Malformed WebRTC description payload",
                        })
                        continue

                    if msg_type == "webrtc.ice-candidate" and not _normalize_webrtc_candidate(msg):
                        logger.warning(
                            "Rejected malformed WebRTC candidate from %s: %s",
                            user_id,
                            _summarize_message(msg),
                        )
                        await websocket.send_json({
                            "type": "error",
                            "message": "Malformed WebRTC ICE candidate payload",
                        })
                        continue

                    target_id = msg.get("target_user_id")
                    session_id = msg.get("session_id")
                    paired = bool(target_id) and await _users_are_paired(user_id, target_id)
                    session_allowed = True
                    if msg_type in SESSION_SCOPED_EVENT_TYPES:
                        session_allowed = (
                            bool(target_id)
                            and bool(session_id)
                            and await _users_share_session(user_id, target_id, session_id)
                        )

                    if paired and session_allowed:
                        logger.info(
                            "Forwarding realtime signal from %s to %s: %s",
                            user_id,
                            target_id,
                            _summarize_message(msg),
                        )
                        await broadcast_to_user(target_id, {
                            **msg,
                            "from_user_id": user_id,
                        })
                    else:
                        logger.warning(
                            "Rejected realtime signal from %s to %s: paired=%s session_allowed=%s summary=%s",
                            user_id,
                            target_id,
                            paired,
                            session_allowed,
                            _summarize_message(msg),
                        )
                        await websocket.send_json({
                            "type": "error",
                            "message": (
                                "Target user is not paired or the requested session is invalid"
                            ),
                        })

            except json.JSONDecodeError:
                pass

    except WebSocketDisconnect:
        logger.info("WebSocket disconnected for user %s", user_id)
    finally:
        _discard_connection(user_id, websocket)
        # Clean up location subscriptions
        if user_id not in active_connections:
            location_subscriptions.pop(user_id, None)
