import asyncio
from datetime import datetime, timedelta, timezone

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api import websocket as websocket_api
from app.models.base import Base
from app.models.models import (
    ROLE_ASSISTANT,
    ROLE_CLIENT_BLIND,
    AssistantPairing,
    AssistanceSession,
    User,
)


class FakeWebSocket:
    def __init__(self):
        self.messages: list[dict] = []

    async def send_json(self, data: dict):
        self.messages.append(data)


def test_webrtc_restart_is_forwardable_and_session_scoped():
    assert "webrtc.restart" in websocket_api.FORWARDABLE_EVENT_TYPES
    assert "webrtc.restart" in websocket_api.SESSION_SCOPED_EVENT_TYPES


def test_broadcast_to_user_forwards_webrtc_payloads():
    async def scenario():
        fake = FakeWebSocket()
        websocket_api.active_connections["assistant-1"] = {fake}
        websocket_api.connection_users[fake] = "assistant-1"
        websocket_api.connection_expires_at[fake] = datetime.now(timezone.utc) + timedelta(minutes=5)
        try:
            sent = await websocket_api.broadcast_to_user(
                "assistant-1",
                {
                    "type": "webrtc.offer",
                    "session_id": "session-123",
                    "description": {"type": "offer", "sdp": "v=0"},
                },
            )
            assert sent == 1
            assert fake.messages[0]["type"] == "webrtc.offer"
            assert fake.messages[0]["session_id"] == "session-123"
        finally:
            websocket_api.active_connections.clear()
            websocket_api.connection_users.clear()
            websocket_api.connection_expires_at.clear()
            websocket_api.queued_realtime_events.clear()

    asyncio.run(scenario())


def test_broadcast_to_user_queues_realtime_event_when_target_is_offline():
    async def scenario():
        try:
            sent = await websocket_api.broadcast_to_user(
                "assistant-1",
                {
                    "type": "webrtc.ready",
                    "session_id": "session-123",
                },
            )
            assert sent == 0
            queued = websocket_api._pop_queued_events("assistant-1")
            assert queued == [
                {
                    "type": "webrtc.ready",
                    "session_id": "session-123",
                }
            ]
        finally:
            websocket_api.active_connections.clear()
            websocket_api.connection_users.clear()
            websocket_api.connection_expires_at.clear()
            websocket_api.queued_realtime_events.clear()

    asyncio.run(scenario())


def test_flush_queued_events_delivers_after_reconnect():
    async def scenario():
        fake = FakeWebSocket()
        websocket_api.active_connections["assistant-1"] = {fake}
        websocket_api.connection_users[fake] = "assistant-1"
        websocket_api.connection_expires_at[fake] = datetime.now(timezone.utc) + timedelta(minutes=5)
        websocket_api._queue_realtime_event(
            "assistant-1",
            {
                "type": "webrtc.ready",
                "session_id": "session-123",
            },
        )

        try:
            await websocket_api._flush_queued_events("assistant-1")
            assert fake.messages == [
                {
                    "type": "webrtc.ready",
                    "session_id": "session-123",
                }
            ]
            assert websocket_api.queued_realtime_events == {}
        finally:
            websocket_api.active_connections.clear()
            websocket_api.connection_users.clear()
            websocket_api.connection_expires_at.clear()
            websocket_api.queued_realtime_events.clear()

    asyncio.run(scenario())


def test_normalize_webrtc_message_promotes_flattened_offer_fields():
    normalized = websocket_api._normalize_webrtc_message(
        {
            "type": "webrtc.offer",
            "session_id": "session-123",
            "target_user_id": "assistant-1",
            "descriptionType": "offer",
            "sdp": "v=0",
        }
    )

    assert normalized["type"] == "webrtc.offer"
    assert normalized["description"] == {
        "type": "offer",
        "sdp": "v=0",
    }


def test_normalize_webrtc_message_infers_description_type_from_event_name():
    normalized = websocket_api._normalize_webrtc_message(
        {
            "type": "webrtc.answer",
            "session_id": "session-123",
            "target_user_id": "blind-1",
            "sdp": "v=0",
        }
    )

    assert normalized["description"] == {
        "type": "answer",
        "sdp": "v=0",
    }


def test_normalize_webrtc_message_maps_candidate_alias_and_flattened_fields():
    normalized = websocket_api._normalize_webrtc_message(
        {
            "type": "webrtc.candidate",
            "session_id": "session-123",
            "target_user_id": "assistant-1",
            "candidate_value": "candidate:1 1 UDP 2122252543 192.0.2.1 3478 typ host",
            "sdp_mid": "0",
            "sdp_m_line_index": 0,
        }
    )

    assert normalized["type"] == "webrtc.ice-candidate"
    assert normalized["candidate"] == {
        "candidate": "candidate:1 1 UDP 2122252543 192.0.2.1 3478 typ host",
        "sdpMid": "0",
        "sdpMLineIndex": 0,
    }


def test_pairing_and_session_validation_helpers_allow_only_the_linked_users(tmp_path):
    db_path = tmp_path / "webrtc-helpers.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}", echo=False)
    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    original_session_local = websocket_api.AsyncSessionLocal

    async def init_db():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        async with session_factory() as session:
            blind_user = User(
                email="helper-blind@example.com",
                hashed_password="hashed",
                full_name="Helper Blind",
                role=ROLE_CLIENT_BLIND,
                language="en",
            )
            assistant_user = User(
                email="helper-assistant@example.com",
                hashed_password="hashed",
                full_name="Helper Assistant",
                role=ROLE_ASSISTANT,
                language="en",
            )
            stranger_user = User(
                email="helper-stranger@example.com",
                hashed_password="hashed",
                full_name="Helper Stranger",
                role=ROLE_ASSISTANT,
                language="en",
            )
            session.add_all([blind_user, assistant_user, stranger_user])
            await session.flush()

            session.add(
                AssistantPairing(
                    blind_user_id=blind_user.id,
                    assistant_user_id=assistant_user.id,
                    invite_code="123456",
                    status="active",
                    accepted_at=datetime.now(timezone.utc),
                    expires_at=datetime.now(timezone.utc) + timedelta(days=1),
                )
            )
            emergency_session = AssistanceSession(
                blind_user_id=blind_user.id,
                assistant_user_id=assistant_user.id,
                session_type="emergency",
                status="accepted",
            )
            session.add(emergency_session)
            await session.commit()

            return str(blind_user.id), str(assistant_user.id), str(stranger_user.id), str(emergency_session.id)

    async def drop_db():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
        await engine.dispose()

    async def scenario():
        websocket_api.AsyncSessionLocal = session_factory
        blind_user_id, assistant_user_id, stranger_user_id, session_id = await init_db()
        try:
            assert await websocket_api._users_are_paired(blind_user_id, assistant_user_id) is True
            assert await websocket_api._users_are_paired(blind_user_id, stranger_user_id) is False

            assert await websocket_api._users_share_session(blind_user_id, assistant_user_id, session_id) is True
            assert await websocket_api._users_share_session(blind_user_id, stranger_user_id, session_id) is False
        finally:
            websocket_api.AsyncSessionLocal = original_session_local
            await drop_db()

    asyncio.run(scenario())
