import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api import assistance
from app.core.config import Settings
from app.core.database import get_db
from app.main import app
from app.models.base import Base
from app.services import webrtc_ice

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"


@pytest_asyncio.fixture
async def db_session():
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with session_factory() as session:
        yield session

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest_asyncio.fixture
async def client(db_session):
    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_webrtc_call_config_uses_twilio_ice_servers(monkeypatch):
    twilio_ice_servers = [
        {"urls": ["stun:global.stun.twilio.com:3478"]},
        {
            "urls": [
                "turn:global.turn.twilio.com:3478?transport=udp",
                "turns:global.turn.twilio.com:443?transport=tcp",
            ],
            "username": "twilio-user",
            "credential": "twilio-pass",
        },
    ]

    monkeypatch.setattr(
        webrtc_ice,
        "_fetch_twilio_ice_servers",
        lambda settings: twilio_ice_servers,
    )

    config = await webrtc_ice.get_webrtc_call_config(Settings(_env_file=None))

    assert config == {
        "ice_servers": twilio_ice_servers,
        "ice_transport_policy": "all",
    }


@pytest.mark.asyncio
async def test_webrtc_call_config_normalizes_legacy_twilio_ice_server_keys(monkeypatch):
    monkeypatch.setattr(
        webrtc_ice,
        "_fetch_twilio_ice_servers",
        lambda settings: [
            {
                "url": "turn:global.turn.twilio.com:3478?transport=udp",
                "user_name": "legacy-user",
                "password": "legacy-pass",
                "credential_type": "password",
            }
        ],
    )

    config = await webrtc_ice.get_webrtc_call_config(Settings(_env_file=None))

    assert config == {
        "ice_servers": [
            {
                "urls": ["turn:global.turn.twilio.com:3478?transport=udp"],
                "username": "legacy-user",
                "credential": "legacy-pass",
                "credentialType": "password",
            }
        ],
        "ice_transport_policy": "all",
    }


@pytest.mark.asyncio
async def test_webrtc_call_config_falls_back_to_google_stun(monkeypatch):
    def raise_twilio_error(settings):
        raise RuntimeError("twilio-down")

    monkeypatch.setattr(webrtc_ice, "_fetch_twilio_ice_servers", raise_twilio_error)

    config = await webrtc_ice.get_webrtc_call_config(Settings(_env_file=None))

    assert config == {
        "ice_servers": [{"urls": ["stun:stun.l.google.com:19302"]}],
        "ice_transport_policy": "all",
    }


@pytest.mark.asyncio
async def test_call_config_endpoint_returns_camel_case_keys(client, monkeypatch):
    registration = await client.post(
        "/auth/register",
        json={
            "email": "call-config@example.com",
            "password": "Test123456",
            "full_name": "Call Config User",
            "mode": "blind",
        },
    )
    token = registration.json()["access_token"]

    async def fake_get_webrtc_call_config(settings):
        return {
            "ice_servers": [
                {
                    "urls": [
                        "turn:global.turn.twilio.com:3478?transport=udp",
                        "turns:global.turn.twilio.com:443?transport=tcp",
                    ],
                    "username": "twilio-user",
                    "credential": "twilio-pass",
                }
            ],
            "ice_transport_policy": "all",
        }

    monkeypatch.setattr(assistance.webrtc_ice, "get_webrtc_call_config", fake_get_webrtc_call_config)

    response = await client.get(
        "/assist/call-config",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "iceServers": [
            {
                "urls": [
                    "turn:global.turn.twilio.com:3478?transport=udp",
                    "turns:global.turn.twilio.com:443?transport=tcp",
                ],
                "username": "twilio-user",
                "credential": "twilio-pass",
            }
        ],
        "iceTransportPolicy": "all",
    }
