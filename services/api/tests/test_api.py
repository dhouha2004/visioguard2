import re
import json
from datetime import datetime, timedelta, timezone
from io import BytesIO
from urllib.parse import parse_qs, urlparse
from uuid import UUID

import pytest
import pytest_asyncio
from httpx import AsyncClient, ASGITransport
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker

from app.main import app
from app.core.database import get_db
from app.core.security import decode_token
from app.models.base import Base
from app.models.models import (
    CONNECTION_STATUS_ACTIVE,
    OAuthIdentity,
    PAIRING_STATUS_ACTIVE,
    PasswordResetChallenge,
    AssistantPairing,
    Connection,
    EmergencyAlert,
    AssistanceSession,
    Notification,
    User,
)
from app.services.ai_stt import STTServiceError

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"
PAIRING_CODE_PATTERN = re.compile(r"^\d{6}$")


async def _register_paired_emergency_users(client: AsyncClient, suffix: str) -> tuple[dict, dict]:
    blind = await client.post("/auth/register", json={
        "email": f"{suffix}-blind@example.com",
        "password": "Test123456",
        "full_name": f"{suffix} Blind",
        "mode": "blind",
    })
    blind_headers = {"Authorization": f"Bearer {blind.json()['access_token']}"}

    assistant = await client.post("/auth/register", json={
        "email": f"{suffix}-assistant@example.com",
        "password": "Test123456",
        "full_name": f"{suffix} Assistant",
        "mode": "assistant",
    })
    assistant_headers = {"Authorization": f"Bearer {assistant.json()['access_token']}"}

    invite = await client.post("/pairing/invite", headers=blind_headers)
    await client.post(
        "/pairing/accept",
        json={"invite_code": invite.json()["invite_code"]},
        headers=assistant_headers,
    )

    return blind_headers, assistant_headers


def _build_test_png_bytes() -> bytes:
    image = Image.new("RGB", (32, 32), color=(245, 245, 245))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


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
async def test_health(client: AsyncClient, monkeypatch):
    monkeypatch.setattr(
        "app.main.check_storage_backend",
        lambda: {
            "mode": "hybrid",
            "s3_configured": True,
            "s3_available": True,
            "endpoint": "http://localhost:9000",
            "bucket": "visioguard-media",
            "local_dir": "C:/temp/media",
        },
    )
    monkeypatch.setattr(
        "app.main.get_voice_assistant_config_status",
        lambda: {
            "configured": True,
            "enabled": True,
            "status": "loaded",
            "missing": [],
            "disabled_reason": None,
            "env_files": ["C:/fake/.env"],
            "temp_dir": "C:/fake/temp",
            "instructions": "Ready",
        },
    )

    resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"
    assert resp.json()["storage"]["minio_status"] == "connected"
    assert resp.json()["voice_assistant"]["status"] == "loaded"
    assert resp.json()["voice_assistant"]["enabled"] is True


@pytest.mark.asyncio
async def test_register(client: AsyncClient):
    resp = await client.post("/auth/register", json={
        "email": "test@example.com",
        "password": "Test123456",
        "full_name": "Test User",
        "language": "fr",
        "mode": "blind",
    })
    assert resp.status_code == 201
    data = resp.json()
    assert "access_token" in data
    assert "refresh_token" in data
    assert data["role"] == "CLIENT_BLIND"
    assert data["language"] == "fr"
    assert data["mode"] == "blind"
    payload = decode_token(data["access_token"])
    assert payload["role"] == "CLIENT_BLIND"
    assert payload["language"] == "fr"
    assert payload["mode"] == "blind"


@pytest.mark.asyncio
async def test_register_duplicate(client: AsyncClient):
    body = {
        "email": "dup@example.com",
        "password": "Test123456",
        "full_name": "Dup User",
    }
    await client.post("/auth/register", json=body)
    resp = await client.post("/auth/register", json=body)
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_login(client: AsyncClient):
    await client.post("/auth/register", json={
        "email": "login@example.com",
        "password": "Test123456",
        "full_name": "Login User",
        "language": "en",
        "mode": "low_vision",
    })
    resp = await client.post("/auth/login", json={
        "email": "login@example.com",
        "password": "Test123456",
    })
    assert resp.status_code == 200
    data = resp.json()
    assert "access_token" in data
    assert data["role"] == "CLIENT_LOW_VISION"
    assert data["language"] == "en"
    assert data["mode"] == "low_vision"
    payload = decode_token(data["access_token"])
    assert payload["role"] == "CLIENT_LOW_VISION"
    assert payload["language"] == "en"
    assert payload["mode"] == "low_vision"


@pytest.mark.asyncio
async def test_login_wrong_password(client: AsyncClient):
    await client.post("/auth/register", json={
        "email": "wrong@example.com",
        "password": "Test123456",
        "full_name": "Wrong User",
    })
    resp = await client.post("/auth/login", json={
        "email": "wrong@example.com",
        "password": "WrongPassword",
    })
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_forgot_password_full_flow(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    sent_codes: list[str] = []

    async def fake_send_password_reset_email(**kwargs):
        sent_codes.append(kwargs["code"])
        return True

    monkeypatch.setattr(
        "app.services.auth_service.send_password_reset_email",
        fake_send_password_reset_email,
    )

    await client.post("/auth/register", json={
        "email": "recover@example.com",
        "password": "Test123456",
        "full_name": "Recover User",
    })

    request_response = await client.post(
        "/auth/forgot-password",
        json={"email": "recover@example.com"},
    )
    assert request_response.status_code == 202
    assert sent_codes

    verify_response = await client.post(
        "/auth/forgot-password/verify",
        json={"email": "recover@example.com", "code": sent_codes[-1]},
    )
    assert verify_response.status_code == 200
    reset_token = verify_response.json()["reset_token"]

    reset_response = await client.post(
        "/auth/forgot-password/reset",
        json={"reset_token": reset_token, "password": "NewPassword123"},
    )
    assert reset_response.status_code == 200

    old_login = await client.post("/auth/login", json={
        "email": "recover@example.com",
        "password": "Test123456",
    })
    new_login = await client.post("/auth/login", json={
        "email": "recover@example.com",
        "password": "NewPassword123",
    })
    assert old_login.status_code == 401
    assert new_login.status_code == 200

    result = await db_session.execute(
        select(PasswordResetChallenge).where(PasswordResetChallenge.email == "recover@example.com")
    )
    challenge = result.scalar_one()
    assert challenge.verified_at is not None
    assert challenge.consumed_at is not None


@pytest.mark.asyncio
async def test_forgot_password_handles_invalid_expired_and_cooldown(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    sent_codes: list[str] = []

    async def fake_send_password_reset_email(**kwargs):
        sent_codes.append(kwargs["code"])
        return True

    monkeypatch.setattr(
        "app.services.auth_service.send_password_reset_email",
        fake_send_password_reset_email,
    )

    await client.post("/auth/register", json={
        "email": "recover-cooldown@example.com",
        "password": "Test123456",
        "full_name": "Recover Cooldown User",
    })

    first_request = await client.post(
        "/auth/forgot-password",
        json={"email": "recover-cooldown@example.com"},
    )
    second_request = await client.post(
        "/auth/forgot-password",
        json={"email": "recover-cooldown@example.com"},
    )
    assert first_request.status_code == 202
    assert second_request.status_code == 202
    assert second_request.json()["retry_after_seconds"] > 0

    invalid_verify = await client.post(
        "/auth/forgot-password/verify",
        json={"email": "recover-cooldown@example.com", "code": "000000"},
    )
    assert invalid_verify.status_code == 400

    result = await db_session.execute(
        select(PasswordResetChallenge).where(
            PasswordResetChallenge.email == "recover-cooldown@example.com"
        )
    )
    challenge = result.scalar_one()
    challenge.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    await db_session.commit()

    expired_verify = await client.post(
        "/auth/forgot-password/verify",
        json={"email": "recover-cooldown@example.com", "code": sent_codes[-1]},
    )
    assert expired_verify.status_code == 410


@pytest.mark.asyncio
async def test_social_auth_callback_creates_user_and_redirects(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    from app.services.social_auth import OAuthProfile

    monkeypatch.setattr(
        "app.services.social_auth.SocialAuthService.decode_state",
        lambda self, provider, state: {
            "app_redirect_url": "visioguard://auth/callback",
            "language": "en",
            "mode": "assistant",
        },
    )

    async def fake_exchange_code_for_profile(self, **kwargs):
        return OAuthProfile(
            provider="google",
            subject="google-subject-1",
            email="social-new@example.com",
            email_verified=True,
            full_name="Social New",
        )

    monkeypatch.setattr(
        "app.services.social_auth.SocialAuthService.exchange_code_for_profile",
        fake_exchange_code_for_profile,
    )

    response = await client.get("/auth/oauth/google/callback?code=test-code&state=test-state")
    assert response.status_code == 302

    redirect_query = parse_qs(urlparse(response.headers["location"]).query)
    assert redirect_query["access_token"][0]
    assert redirect_query["refresh_token"][0]
    assert redirect_query["mode"][0] == "assistant"

    user_result = await db_session.execute(select(User).where(User.email == "social-new@example.com"))
    identity_result = await db_session.execute(
        select(OAuthIdentity).where(OAuthIdentity.provider_subject == "google-subject-1")
    )
    assert user_result.scalar_one().full_name == "Social New"
    assert identity_result.scalar_one().provider == "google"


@pytest.mark.asyncio
async def test_social_auth_callback_links_existing_user(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    from app.services.social_auth import OAuthProfile

    register_response = await client.post("/auth/register", json={
        "email": "social-link@example.com",
        "password": "Test123456",
        "full_name": "Social Link User",
        "mode": "blind",
    })
    existing_user_id = decode_token(register_response.json()["access_token"])["sub"]

    monkeypatch.setattr(
        "app.services.social_auth.SocialAuthService.decode_state",
        lambda self, provider, state: {
            "app_redirect_url": "visioguard://auth/callback",
            "language": "fr",
            "mode": "assistant",
        },
    )

    async def fake_exchange_code_for_profile(self, **kwargs):
        return OAuthProfile(
            provider="apple",
            subject="apple-subject-1",
            email="social-link@example.com",
            email_verified=True,
            full_name=None,
        )

    monkeypatch.setattr(
        "app.services.social_auth.SocialAuthService.exchange_code_for_profile",
        fake_exchange_code_for_profile,
    )

    response = await client.get("/auth/oauth/apple/callback?code=test-code&state=test-state")
    assert response.status_code == 302

    user_result = await db_session.execute(select(User).where(User.email == "social-link@example.com"))
    identity_result = await db_session.execute(
        select(OAuthIdentity).where(OAuthIdentity.provider_subject == "apple-subject-1")
    )
    assert str(user_result.scalar_one().id) == existing_user_id
    assert identity_result.scalar_one().provider == "apple"


@pytest.mark.asyncio
async def test_social_auth_provider_status_reports_configuration(client: AsyncClient, monkeypatch):
    monkeypatch.setenv("GOOGLE_OAUTH_CLIENT_ID", "google-client-id")
    monkeypatch.delenv("GOOGLE_OAUTH_CLIENT_SECRET", raising=False)
    monkeypatch.delenv("APPLE_OAUTH_CLIENT_ID", raising=False)
    monkeypatch.delenv("APPLE_OAUTH_TEAM_ID", raising=False)
    monkeypatch.delenv("APPLE_OAUTH_KEY_ID", raising=False)
    monkeypatch.delenv("APPLE_OAUTH_PRIVATE_KEY", raising=False)

    from app.core.config import reload_settings

    reload_settings()

    response = await client.get("/auth/oauth/providers")
    assert response.status_code == 200

    payload = response.json()
    assert payload["enabled"] is True
    assert payload["providers"]["google"]["enabled"] is True
    assert payload["providers"]["google"]["missing"] == []
    assert "GOOGLE_OAUTH_CLIENT_SECRET" in payload["providers"]["google"]["browser_missing"]
    assert payload["providers"]["apple"]["enabled"] is False
    assert "APPLE_OAUTH_CLIENT_ID" in payload["providers"]["apple"]["missing"]


@pytest.mark.asyncio
async def test_google_native_auth_creates_user_and_stores_avatar(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    from app.services.social_auth import OAuthProfile

    async def fake_verify_google_id_token(self, **kwargs):
        return OAuthProfile(
            provider="google",
            subject="google-native-subject-1",
            email="native-social@example.com",
            email_verified=True,
            full_name="Native Social User",
            picture="https://example.com/avatar.png",
        )

    monkeypatch.setattr(
        "app.services.social_auth.SocialAuthService.verify_google_id_token",
        fake_verify_google_id_token,
    )

    response = await client.post(
        "/auth/oauth/google/native",
        json={
            "id_token": "native-id-token",
            "language": "en",
            "mode": "assistant",
        },
    )
    assert response.status_code == 200

    payload = response.json()
    assert payload["access_token"]
    assert payload["refresh_token"]
    assert payload["mode"] == "assistant"

    user_result = await db_session.execute(select(User).where(User.email == "native-social@example.com"))
    identity_result = await db_session.execute(
        select(OAuthIdentity).where(OAuthIdentity.provider_subject == "google-native-subject-1")
    )
    user = user_result.scalar_one()
    assert user.full_name == "Native Social User"
    assert user.avatar_url == "https://example.com/avatar.png"
    assert identity_result.scalar_one().provider == "google"


@pytest.mark.asyncio
async def test_google_native_auth_links_existing_user_by_email(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    from app.services.social_auth import OAuthProfile

    register_response = await client.post("/auth/register", json={
        "email": "google-existing@example.com",
        "password": "Test123456",
        "full_name": "Existing Google User",
        "language": "fr",
        "mode": "blind",
    })
    assert register_response.status_code == 201

    existing_user_id = decode_token(register_response.json()["access_token"])["sub"]

    async def fake_verify_google_id_token(self, **kwargs):
        return OAuthProfile(
            provider="google",
            subject="google-native-subject-existing",
            email="google-existing@example.com",
            email_verified=True,
            full_name="Existing Google User",
            picture="https://example.com/existing-avatar.png",
        )

    monkeypatch.setattr(
        "app.services.social_auth.SocialAuthService.verify_google_id_token",
        fake_verify_google_id_token,
    )

    response = await client.post(
        "/auth/oauth/google/native",
        json={
            "id_token": "native-id-token-existing",
            "language": "en",
            "mode": "assistant",
        },
    )
    assert response.status_code == 200

    payload = response.json()
    assert payload["access_token"]
    assert payload["refresh_token"]
    assert payload["mode"] == "blind"

    user_result = await db_session.execute(
        select(User).where(User.email == "google-existing@example.com")
    )
    identity_result = await db_session.execute(
        select(OAuthIdentity).where(OAuthIdentity.provider_subject == "google-native-subject-existing")
    )
    user = user_result.scalar_one()
    assert str(user.id) == existing_user_id
    assert user.avatar_url == "https://example.com/existing-avatar.png"
    assert identity_result.scalar_one().provider == "google"


@pytest.mark.asyncio
async def test_get_me(client: AsyncClient):
    reg = await client.post("/auth/register", json={
        "email": "me@example.com",
        "password": "Test123456",
        "full_name": "Me User",
    })
    token = reg.json()["access_token"]
    resp = await client.get("/users/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    assert resp.json()["email"] == "me@example.com"
    assert resp.json()["role"] == "CLIENT_BLIND"
    assert PAIRING_CODE_PATTERN.fullmatch(resp.json()["pairing_code"])


@pytest.mark.asyncio
async def test_pairing_codes_are_only_assigned_to_blind_and_low_vision_users(client: AsyncClient):
    blind = await client.post("/auth/register", json={
        "email": "pairing-blind@example.com",
        "password": "Test123456",
        "full_name": "Pairing Blind",
        "mode": "blind",
    })
    low_vision = await client.post("/auth/register", json={
        "email": "pairing-lowvision@example.com",
        "password": "Test123456",
        "full_name": "Pairing Low Vision",
        "mode": "low_vision",
    })
    assistant = await client.post("/auth/register", json={
        "email": "pairing-assistant@example.com",
        "password": "Test123456",
        "full_name": "Pairing Assistant",
        "mode": "assistant",
    })

    blind_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind.json()['access_token']}"},
    )
    low_vision_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {low_vision.json()['access_token']}"},
    )
    assistant_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {assistant.json()['access_token']}"},
    )

    blind_code = blind_profile.json()["pairing_code"]
    low_vision_code = low_vision_profile.json()["pairing_code"]
    assistant_code = assistant_profile.json()["pairing_code"]

    assert blind_profile.status_code == 200
    assert low_vision_profile.status_code == 200
    assert assistant_profile.status_code == 200
    assert PAIRING_CODE_PATTERN.fullmatch(blind_code)
    assert PAIRING_CODE_PATTERN.fullmatch(low_vision_code)
    assert assistant_code is None
    assert blind_code != low_vision_code


@pytest.mark.asyncio
async def test_pairing_code_collision_retries(client: AsyncClient, monkeypatch):
    from app.services import pairing_identity

    generated_codes = iter(["123456", "123456", "654321"])
    monkeypatch.setattr(
        pairing_identity,
        "generate_pairing_code_candidate",
        lambda: next(generated_codes),
    )

    blind_one = await client.post("/auth/register", json={
        "email": "collision-one@example.com",
        "password": "Test123456",
        "full_name": "Collision One",
        "mode": "blind",
    })
    blind_two = await client.post("/auth/register", json={
        "email": "collision-two@example.com",
        "password": "Test123456",
        "full_name": "Collision Two",
        "mode": "low_vision",
    })

    blind_one_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_one.json()['access_token']}"},
    )
    blind_two_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_two.json()['access_token']}"},
    )

    assert blind_one_profile.json()["pairing_code"] == "123456"
    assert blind_two_profile.json()["pairing_code"] == "654321"


@pytest.mark.asyncio
async def test_update_settings(client: AsyncClient):
    reg = await client.post("/auth/register", json={
        "email": "settings@example.com",
        "password": "Test123456",
        "full_name": "Settings User",
    })
    token = reg.json()["access_token"]
    resp = await client.patch(
        "/users/me/settings",
        json={"language": "ar"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["language"] == "ar"
    assert resp.json()["mode"] == "blind"

    resp = await client.patch(
        "/users/me/settings",
        json={"mode": "low_vision"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 422

    resp = await client.patch(
        "/users/me/settings",
        json={
            "sos_enabled": False,
            "sos_share_location": False,
            "sos_notify_contacts": False,
            "sos_notify_assistant": False,
            "emergency_message": "Call my family first",
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["sos_enabled"] is False
    assert resp.json()["emergency_message"] == "Call my family first"

    resp = await client.get("/users/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    assert resp.json()["role"] == "CLIENT_BLIND"
    assert resp.json()["settings"]["mode"] == "blind"


@pytest.mark.asyncio
async def test_profile_update_rejects_role_mutation(client: AsyncClient):
    reg = await client.post("/auth/register", json={
        "email": "profile-lock@example.com",
        "password": "Test123456",
        "full_name": "Profile Lock",
        "mode": "low_vision",
    })
    token = reg.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    resp = await client.patch(
        "/auth/profile",
        json={"full_name": "Updated Profile", "language": "en"},
        headers=headers,
    )
    assert resp.status_code == 200
    assert resp.json()["full_name"] == "Updated Profile"
    assert resp.json()["language"] == "en"
    assert resp.json()["role"] == "CLIENT_LOW_VISION"
    assert resp.json()["settings"]["mode"] == "low_vision"

    resp = await client.patch(
        "/auth/profile",
        json={"mode": "assistant"},
        headers=headers,
    )
    assert resp.status_code == 422

    resp = await client.patch(
        "/auth/preferences",
        json={"role": "ASSISTANT"},
        headers=headers,
    )
    assert resp.status_code == 422

    resp = await client.get("/users/me", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["role"] == "CLIENT_LOW_VISION"
    assert resp.json()["settings"]["mode"] == "low_vision"


@pytest.mark.asyncio
async def test_contacts_crud(client: AsyncClient):
    reg = await client.post("/auth/register", json={
        "email": "contacts@example.com",
        "password": "Test123456",
        "full_name": "Contacts User",
    })
    token = reg.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    # Create
    resp = await client.post("/contacts", json={
        "name": "Mom",
        "email": "mom@example.com",
        "phone": "+1234567890",
        "is_primary": True,
    }, headers=headers)
    assert resp.status_code == 201
    contact_id = resp.json()["id"]

    # List
    resp = await client.get("/contacts", headers=headers)
    assert resp.status_code == 200
    assert len(resp.json()) == 1

    # Update
    resp = await client.patch(f"/contacts/{contact_id}", json={
        "name": "Mother",
    }, headers=headers)
    assert resp.status_code == 200
    assert resp.json()["name"] == "Mother"

    # Delete
    resp = await client.delete(f"/contacts/{contact_id}", headers=headers)
    assert resp.status_code == 204


@pytest.mark.asyncio
async def test_refresh_token(client: AsyncClient):
    reg = await client.post("/auth/register", json={
        "email": "refresh@example.com",
        "password": "Test123456",
        "full_name": "Refresh User",
    })
    refresh = reg.json()["refresh_token"]
    resp = await client.post("/auth/refresh", json={"refresh_token": refresh})
    assert resp.status_code == 200
    assert "access_token" in resp.json()


@pytest.mark.asyncio
async def test_unauthorized_access(client: AsyncClient):
    resp = await client.get("/users/me")
    assert resp.status_code == 403  # No token


@pytest.mark.asyncio
async def test_pairing_flow(client: AsyncClient, db_session: AsyncSession):
    # Register blind user
    blind = await client.post("/auth/register", json={
        "email": "blind@example.com",
        "password": "Test123456",
        "full_name": "Blind User",
        "mode": "blind",
    })
    blind_token = blind.json()["access_token"]

    # Register assistant
    assistant = await client.post("/auth/register", json={
        "email": "assistant@example.com",
        "password": "Test123456",
        "full_name": "Assistant User",
        "mode": "assistant",
    })
    assistant_token = assistant.json()["access_token"]

    blind_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    assistant_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {assistant_token}"},
    )
    blind_code = blind_profile.json()["pairing_code"]
    assistant_code = assistant_profile.json()["pairing_code"]
    assert PAIRING_CODE_PATTERN.fullmatch(blind_code)
    assert assistant_code is None

    # Create invite
    resp = await client.post(
        "/pairing/invite",
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    assert resp.status_code == 201
    invite_code = resp.json()["invite_code"]
    assert invite_code == blind_code

    # Accept invite
    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": invite_code},
        headers={"Authorization": f"Bearer {assistant_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "active"

    pairing_result = await db_session.execute(
        select(AssistantPairing).where(
            AssistantPairing.invite_code == invite_code,
            AssistantPairing.status == PAIRING_STATUS_ACTIVE,
        )
    )
    pairing_record = pairing_result.scalar_one()
    assert pairing_record.accepted_at is not None
    assert pairing_record.expires_at is not None
    assert str(pairing_record.blind_user_id) == blind_profile.json()["id"]
    assert str(pairing_record.assistant_user_id) == assistant_profile.json()["id"]

    connection_result = await db_session.execute(
        select(Connection).where(
            Connection.source_pairing_id == pairing_record.id,
            Connection.status == CONNECTION_STATUS_ACTIVE,
        )
    )
    connection_record = connection_result.scalar_one()
    assert str(connection_record.blind_user_id) == blind_profile.json()["id"]
    assert str(connection_record.assistant_user_id) == assistant_profile.json()["id"]

    # Blind users can still retrieve their code while actively paired.
    resp = await client.post(
        "/pairing/invite",
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    assert resp.status_code == 201
    assert resp.json()["invite_code"] == blind_code

    blind_login = await client.post("/auth/login", json={
        "email": "blind@example.com",
        "password": "Test123456",
    })
    assistant_login = await client.post("/auth/login", json={
        "email": "assistant@example.com",
        "password": "Test123456",
    })
    assert blind_login.status_code == 200
    assert assistant_login.status_code == 200

    blind_me_after_login = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_login.json()['access_token']}"},
    )
    assistant_me_after_login = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {assistant_login.json()['access_token']}"},
    )
    assert blind_me_after_login.status_code == 200
    assert assistant_me_after_login.status_code == 200
    assert blind_me_after_login.json()["connection_status"] == "active"
    assert blind_me_after_login.json()["assistant_id"] == assistant_profile.json()["id"]
    assert {item["id"] for item in blind_me_after_login.json()["paired_users"]} == {
        assistant_profile.json()["id"]
    }
    assert {item["id"] for item in assistant_me_after_login.json()["paired_users"]} == {
        blind_profile.json()["id"]
    }
    assert assistant_me_after_login.json()["pairing_code"] is None

    # Check status
    resp = await client.get(
        "/pairing/status",
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    assert resp.status_code == 200
    assert len(resp.json()) == 1
    assert resp.json()[0]["blind_user_name"] == "Blind User"
    assert resp.json()[0]["invite_code"] == invite_code

    resp = await client.get(
        "/pairing/status",
        headers={"Authorization": f"Bearer {assistant_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()[0]["invite_code"] is None

    # Assistant can unlink and the blind user can generate a fresh code.
    resp = await client.delete(
        "/pairing/unlink",
        headers={"Authorization": f"Bearer {assistant_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["unlinked"] is True
    assert resp.json()["count"] == 1
    assert resp.json()["pairings"][0]["status"] == "unlinked"

    resp = await client.get(
        "/pairing/status",
        headers={"Authorization": f"Bearer {assistant_token}"},
    )
    assert resp.status_code == 200
    assert all(item["status"] != "active" for item in resp.json())

    resp = await client.post(
        "/pairing/invite",
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    assert resp.status_code == 201
    assert resp.json()["invite_code"] == blind_code


@pytest.mark.asyncio
async def test_pairing_role_checks(client: AsyncClient):
    blind = await client.post("/auth/register", json={
        "email": "role-blind@example.com",
        "password": "Test123456",
        "full_name": "Role Blind",
        "mode": "blind",
    })
    blind_token = blind.json()["access_token"]

    assistant = await client.post("/auth/register", json={
        "email": "role-assistant@example.com",
        "password": "Test123456",
        "full_name": "Role Assistant",
        "mode": "assistant",
    })
    assistant_token = assistant.json()["access_token"]

    resp = await client.post(
        "/pairing/invite",
        headers={"Authorization": f"Bearer {assistant_token}"},
    )
    assert resp.status_code == 403

    invite = await client.post(
        "/pairing/invite",
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    resp = await client.post(
        "/pairing/accept",
        json={"pairing_code": invite.json()["invite_code"]},
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_pairing_allows_non_exclusive_links_and_deduplicates_exact_pair(
    client: AsyncClient,
):
    blind_one = await client.post("/auth/register", json={
        "email": "duplicate-blind-one@example.com",
        "password": "Test123456",
        "full_name": "Duplicate Blind One",
        "mode": "blind",
    })
    blind_one_token = blind_one.json()["access_token"]

    blind_two = await client.post("/auth/register", json={
        "email": "duplicate-blind-two@example.com",
        "password": "Test123456",
        "full_name": "Duplicate Blind Two",
        "mode": "low_vision",
    })
    blind_two_token = blind_two.json()["access_token"]

    assistant_one = await client.post("/auth/register", json={
        "email": "duplicate-assistant-one@example.com",
        "password": "Test123456",
        "full_name": "Duplicate Assistant One",
        "mode": "assistant",
    })
    assistant_one_token = assistant_one.json()["access_token"]

    assistant_two = await client.post("/auth/register", json={
        "email": "duplicate-assistant-two@example.com",
        "password": "Test123456",
        "full_name": "Duplicate Assistant Two",
        "mode": "assistant",
    })
    assistant_two_token = assistant_two.json()["access_token"]

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": "BAD"},
        headers={"Authorization": f"Bearer {assistant_one_token}"},
    )
    assert resp.status_code == 422

    blind_one_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_one_token}"},
    )
    blind_two_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_two_token}"},
    )
    blind_one_code = blind_one_profile.json()["pairing_code"]
    blind_two_code = blind_two_profile.json()["pairing_code"]

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_one_code},
        headers={"Authorization": f"Bearer {assistant_one_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "active"
    first_pairing_id = resp.json()["id"]

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_two_code},
        headers={"Authorization": f"Bearer {assistant_one_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "active"

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_one_code},
        headers={"Authorization": f"Bearer {assistant_two_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "active"

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_one_code},
        headers={"Authorization": f"Bearer {assistant_one_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["id"] == first_pairing_id

    blind_one_status = await client.get(
        "/pairing/status",
        headers={"Authorization": f"Bearer {blind_one_token}"},
    )
    assistant_one_status = await client.get(
        "/pairing/status",
        headers={"Authorization": f"Bearer {assistant_one_token}"},
    )
    assistant_two_status = await client.get(
        "/pairing/status",
        headers={"Authorization": f"Bearer {assistant_two_token}"},
    )

    assert blind_one_status.status_code == 200
    assert assistant_one_status.status_code == 200
    assert assistant_two_status.status_code == 200
    assert len([item for item in blind_one_status.json() if item["status"] == "active"]) == 2
    assert len([item for item in assistant_one_status.json() if item["status"] == "active"]) == 2
    assert len([item for item in assistant_two_status.json() if item["status"] == "active"]) == 1

    blind_one_me = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_one_token}"},
    )
    assistant_one_me = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {assistant_one_token}"},
    )
    assert blind_one_me.status_code == 200
    assert assistant_one_me.status_code == 200
    assert len(blind_one_me.json()["paired_users"]) == 2
    assert len(assistant_one_me.json()["paired_users"]) == 2


@pytest.mark.asyncio
async def test_assistant_unlink_preserves_other_active_connections(
    client: AsyncClient,
    db_session: AsyncSession,
):
    blind = await client.post("/auth/register", json={
        "email": "unlink-blind@example.com",
        "password": "Test123456",
        "full_name": "Unlink Blind",
        "mode": "blind",
    })
    blind_token = blind.json()["access_token"]
    blind_headers = {"Authorization": f"Bearer {blind_token}"}

    assistant_one = await client.post("/auth/register", json={
        "email": "unlink-assistant-one@example.com",
        "password": "Test123456",
        "full_name": "Unlink Assistant One",
        "mode": "assistant",
    })
    assistant_one_token = assistant_one.json()["access_token"]
    assistant_one_headers = {"Authorization": f"Bearer {assistant_one_token}"}

    assistant_two = await client.post("/auth/register", json={
        "email": "unlink-assistant-two@example.com",
        "password": "Test123456",
        "full_name": "Unlink Assistant Two",
        "mode": "assistant",
    })
    assistant_two_token = assistant_two.json()["access_token"]
    assistant_two_headers = {"Authorization": f"Bearer {assistant_two_token}"}

    blind_profile = await client.get("/users/me", headers=blind_headers)
    blind_code = blind_profile.json()["pairing_code"]

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers=assistant_one_headers,
    )
    assert resp.status_code == 200

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers=assistant_two_headers,
    )
    assert resp.status_code == 200
    assistant_two_pairing_id = resp.json()["id"]

    resp = await client.delete("/pairing/unlink", headers=assistant_one_headers)
    assert resp.status_code == 200
    assert resp.json()["count"] == 1

    blind_status = await client.get("/pairing/status", headers=blind_headers)
    assert blind_status.status_code == 200
    active_pairings = [item for item in blind_status.json() if item["status"] == "active"]
    assert len(active_pairings) == 1
    assert active_pairings[0]["id"] == assistant_two_pairing_id

    result = await db_session.execute(
        select(User).where(User.email == "unlink-blind@example.com")
    )
    blind_user = result.scalar_one()
    connection_result = await db_session.execute(
        select(Connection).where(
            Connection.blind_user_id == blind_user.id,
            Connection.status == CONNECTION_STATUS_ACTIVE,
        )
    )
    active_connections = connection_result.scalars().all()
    assert len(active_connections) == 1
    assert str(active_connections[0].assistant_user_id) == active_pairings[0]["assistant_user_id"]


@pytest.mark.asyncio
async def test_blind_user_can_unlink_one_specific_pairing_without_removing_others(
    client: AsyncClient,
    db_session: AsyncSession,
):
    blind = await client.post("/auth/register", json={
        "email": "specific-unlink-blind@example.com",
        "password": "Test123456",
        "full_name": "Specific Unlink Blind",
        "mode": "blind",
    })
    blind_headers = {"Authorization": f"Bearer {blind.json()['access_token']}"}

    assistant_one = await client.post("/auth/register", json={
        "email": "specific-unlink-assistant-one@example.com",
        "password": "Test123456",
        "full_name": "Specific Unlink Assistant One",
        "mode": "assistant",
    })
    assistant_one_headers = {"Authorization": f"Bearer {assistant_one.json()['access_token']}"}

    assistant_two = await client.post("/auth/register", json={
        "email": "specific-unlink-assistant-two@example.com",
        "password": "Test123456",
        "full_name": "Specific Unlink Assistant Two",
        "mode": "assistant",
    })
    assistant_two_headers = {"Authorization": f"Bearer {assistant_two.json()['access_token']}"}

    blind_profile = await client.get("/users/me", headers=blind_headers)
    blind_code = blind_profile.json()["pairing_code"]

    first_link = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers=assistant_one_headers,
    )
    assert first_link.status_code == 200

    second_link = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers=assistant_two_headers,
    )
    assert second_link.status_code == 200

    unlink_response = await client.delete(
        f"/pairing/{first_link.json()['id']}",
        headers=blind_headers,
    )
    assert unlink_response.status_code == 200
    assert unlink_response.json()["unlinked"] is True
    assert unlink_response.json()["count"] == 1
    assert unlink_response.json()["pairings"][0]["id"] == first_link.json()["id"]
    assert unlink_response.json()["pairings"][0]["status"] == "unlinked"

    blind_status = await client.get("/pairing/status", headers=blind_headers)
    assert blind_status.status_code == 200
    active_pairings = [item for item in blind_status.json() if item["status"] == "active"]
    assert len(active_pairings) == 1
    assert active_pairings[0]["id"] == second_link.json()["id"]

    result = await db_session.execute(
        select(User).where(User.email == "specific-unlink-blind@example.com")
    )
    blind_user = result.scalar_one()
    connection_result = await db_session.execute(
        select(Connection).where(
            Connection.blind_user_id == blind_user.id,
            Connection.status == CONNECTION_STATUS_ACTIVE,
        )
    )
    active_connections = connection_result.scalars().all()
    assert len(active_connections) == 1
    assert str(active_connections[0].assistant_user_id) == active_pairings[0]["assistant_user_id"]


@pytest.mark.asyncio
async def test_assistance_session_creation_supports_multiple_active_pairings(
    client: AsyncClient,
):
    blind = await client.post("/auth/register", json={
        "email": "session-multipair-blind@example.com",
        "password": "Test123456",
        "full_name": "Session Multi Blind",
        "mode": "blind",
    })
    blind_token = blind.json()["access_token"]
    blind_headers = {"Authorization": f"Bearer {blind_token}"}

    assistant_one = await client.post("/auth/register", json={
        "email": "session-multipair-assistant-one@example.com",
        "password": "Test123456",
        "full_name": "Session Multi Assistant One",
        "mode": "assistant",
    })
    assistant_two = await client.post("/auth/register", json={
        "email": "session-multipair-assistant-two@example.com",
        "password": "Test123456",
        "full_name": "Session Multi Assistant Two",
        "mode": "assistant",
    })

    blind_profile = await client.get("/users/me", headers=blind_headers)
    blind_code = blind_profile.json()["pairing_code"]

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers={"Authorization": f"Bearer {assistant_one.json()['access_token']}"},
    )
    assert resp.status_code == 200
    first_assistant_id = resp.json()["assistant_user_id"]

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers={"Authorization": f"Bearer {assistant_two.json()['access_token']}"},
    )
    assert resp.status_code == 200
    second_assistant_id = resp.json()["assistant_user_id"]

    resp = await client.post(
        "/assist/sessions",
        json={"session_type": "help"},
        headers=blind_headers,
    )
    assert resp.status_code == 201
    assert resp.json()["assistant_user_id"] in {first_assistant_id, second_assistant_id}


@pytest.mark.asyncio
async def test_help_session_notifications_include_call_metadata(client: AsyncClient, monkeypatch):
    sent_pushes = []
    broadcasts = []

    async def fake_push(push_token, title, body, data=None, *, channel_id=None, category_id=None):
        sent_pushes.append({
            "token": push_token,
            "title": title,
            "body": body,
            "data": data,
            "channel_id": channel_id,
            "category_id": category_id,
        })
        return True

    async def fake_broadcast(user_id, data):
        broadcasts.append({"user_id": user_id, "data": data})
        return 1

    monkeypatch.setattr("app.services.notifications.send_push_notification", fake_push)
    monkeypatch.setattr("app.api.websocket.broadcast_to_user", fake_broadcast)

    blind_headers, assistant_headers = await _register_paired_emergency_users(client, "help-call")

    await client.post(
        "/push/register-token",
        json={"token": "ExponentPushToken[help-call]"},
        headers=assistant_headers,
    )

    response = await client.post(
        "/assist/sessions",
        json={
            "session_type": "help",
            "latitude": 36.8,
            "longitude": 10.1,
            "accuracy": 12,
        },
        headers=blind_headers,
    )
    assert response.status_code == 201
    session = response.json()

    assert sent_pushes
    push_payload = sent_pushes[0]["data"]
    assert sent_pushes[0]["channel_id"] == "incoming-call"
    assert sent_pushes[0]["category_id"] == "incoming-call"
    assert push_payload["type"] == "session.created"
    assert push_payload["session_id"] == session["id"]
    assert push_payload["session_type"] == "help"
    assert push_payload["session_status"] == "pending"
    assert push_payload["latitude"] == 36.8
    assert push_payload["longitude"] == 10.1
    assert push_payload["accuracy"] == 12
    assert push_payload["created_at"]
    assert push_payload["caller_name"] == "help-call Blind"
    assert any(item["data"]["type"] == "assistance_request" for item in broadcasts)
    assert any(item["data"]["type"] == "session.created" for item in broadcasts)


@pytest.mark.asyncio
async def test_pairing_code_generation_handles_reused_invite_codes(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    from app.services import pairing_identity

    blind = await client.post("/auth/register", json={
        "email": "reuse-code-blind@example.com",
        "password": "Test123456",
        "full_name": "Reuse Code Blind",
        "mode": "blind",
    })
    blind_token = blind.json()["access_token"]

    assistant_one = await client.post("/auth/register", json={
        "email": "reuse-code-assistant-one@example.com",
        "password": "Test123456",
        "full_name": "Reuse Code Assistant One",
        "mode": "assistant",
    })
    assistant_two = await client.post("/auth/register", json={
        "email": "reuse-code-assistant-two@example.com",
        "password": "Test123456",
        "full_name": "Reuse Code Assistant Two",
        "mode": "assistant",
    })

    blind_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    blind_code = blind_profile.json()["pairing_code"]

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers={"Authorization": f"Bearer {assistant_one.json()['access_token']}"},
    )
    assert resp.status_code == 200

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers={"Authorization": f"Bearer {assistant_two.json()['access_token']}"},
    )
    assert resp.status_code == 200

    result = await db_session.execute(
        select(User).where(User.email == "reuse-code-blind@example.com")
    )
    blind_user = result.scalar_one()
    blind_user.pairing_code = None
    blind_user.pairing_code_expires_at = None
    await db_session.commit()

    generated_codes = iter([blind_code, blind_code, "654321"])
    monkeypatch.setattr(
        pairing_identity,
        "generate_pairing_code_candidate",
        lambda: next(generated_codes),
    )

    next_blind = await client.post("/auth/register", json={
        "email": "reuse-code-second-blind@example.com",
        "password": "Test123456",
        "full_name": "Reuse Code Second Blind",
        "mode": "blind",
    })
    assert next_blind.status_code == 201

    next_blind_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {next_blind.json()['access_token']}"},
    )
    assert next_blind_profile.status_code == 200
    assert next_blind_profile.json()["pairing_code"] == "654321"


@pytest.mark.asyncio
async def test_pairing_rejects_expired_code(
    client: AsyncClient,
    db_session: AsyncSession,
):
    blind = await client.post("/auth/register", json={
        "email": "expired-blind@example.com",
        "password": "Test123456",
        "full_name": "Expired Blind",
        "mode": "blind",
    })
    assistant = await client.post("/auth/register", json={
        "email": "expired-assistant@example.com",
        "password": "Test123456",
        "full_name": "Expired Assistant",
        "mode": "assistant",
    })

    blind_token = blind.json()["access_token"]
    assistant_token = assistant.json()["access_token"]
    blind_profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {blind_token}"},
    )
    blind_code = blind_profile.json()["pairing_code"]

    result = await db_session.execute(
        select(User).where(User.email == "expired-blind@example.com")
    )
    blind_user = result.scalar_one()
    blind_user.pairing_code_expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    await db_session.commit()

    resp = await client.post(
        "/pairing/link",
        json={"pairing_code": blind_code},
        headers={"Authorization": f"Bearer {assistant_token}"},
    )
    assert resp.status_code == 410


@pytest.mark.asyncio
async def test_profile_clears_legacy_assistant_pairing_code(
    client: AsyncClient,
    db_session: AsyncSession,
):
    assistant = await client.post("/auth/register", json={
        "email": "legacy-assistant@example.com",
        "password": "Test123456",
        "full_name": "Legacy Assistant",
        "mode": "assistant",
    })
    assistant_token = assistant.json()["access_token"]

    result = await db_session.execute(
        select(User).where(User.email == "legacy-assistant@example.com")
    )
    assistant_user = result.scalar_one()
    assistant_user.pairing_code = "654321"
    await db_session.commit()

    profile = await client.get(
        "/users/me",
        headers={"Authorization": f"Bearer {assistant_token}"},
    )
    assert profile.status_code == 200
    assert profile.json()["pairing_code"] is None


@pytest.mark.asyncio
async def test_sos_records_without_contacts_or_assistant(client: AsyncClient):
    reg = await client.post("/auth/register", json={
        "email": "sos-empty@example.com",
        "password": "Test123456",
        "full_name": "SOS Empty",
        "mode": "blind",
    })
    token = reg.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    resp = await client.post(
        "/alerts/emergency",
        json={"latitude": 36.8, "longitude": 10.1, "risk_level": "HIGH"},
        headers=headers,
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "recorded"
    assert data["sent_to"] == []
    assert data["alert_id"]
    assert data["session_id"]

    resp = await client.get("/alerts", headers=headers)
    assert resp.status_code == 200
    alerts = resp.json()
    assert len(alerts) == 1
    assert alerts[0]["risk_level"] == "HIGH"


@pytest.mark.asyncio
async def test_sos_notifies_contacts_and_assistant(client: AsyncClient, monkeypatch):
    sent_emails = []
    sent_pushes = []
    broadcasts = []

    async def fake_email(**kwargs):
        sent_emails.append(kwargs["to_email"])

    async def fake_push(push_token, title, body, data=None, *, channel_id=None, category_id=None):
        sent_pushes.append({"token": push_token, "title": title, "data": data})
        return True

    async def fake_broadcast(user_id, data):
        broadcasts.append({"user_id": user_id, "data": data})
        return 1

    monkeypatch.setattr("app.services.emergency_service.send_emergency_email", fake_email)
    monkeypatch.setattr("app.services.emergency_service.send_push_notification", fake_push)
    monkeypatch.setattr("app.api.websocket.broadcast_to_user", fake_broadcast)

    blind = await client.post("/auth/register", json={
        "email": "sos-blind@example.com",
        "password": "Test123456",
        "full_name": "SOS Blind",
        "mode": "blind",
    })
    blind_token = blind.json()["access_token"]
    blind_headers = {"Authorization": f"Bearer {blind_token}"}

    assistant = await client.post("/auth/register", json={
        "email": "sos-assistant@example.com",
        "password": "Test123456",
        "full_name": "SOS Assistant",
        "mode": "assistant",
    })
    assistant_token = assistant.json()["access_token"]
    assistant_headers = {"Authorization": f"Bearer {assistant_token}"}

    await client.post(
        "/push/register-token",
        json={"token": "ExponentPushToken[test]"},
        headers=assistant_headers,
    )
    await client.post(
        "/contacts",
        json={"name": "Trusted", "email": "trusted@example.com", "is_primary": True},
        headers=blind_headers,
    )
    invite = await client.post("/pairing/invite", headers=blind_headers)
    await client.post(
        "/pairing/accept",
        json={"invite_code": invite.json()["invite_code"]},
        headers=assistant_headers,
    )

    resp = await client.post(
        "/alerts/emergency",
        json={"latitude": 36.8, "longitude": 10.1, "accuracy": 8, "risk_level": "HIGH"},
        headers=blind_headers,
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "sent"
    assert data["sent_to"] == ["trusted@example.com"]
    assert data["assistant_notified"] is True
    assert data["push_notified"] is True
    assert data["websocket_notified"] is True
    assert sent_emails == ["trusted@example.com"]
    assert sent_pushes
    push_payload = sent_pushes[0]["data"]
    assert push_payload["type"] == "emergency.created"
    assert push_payload["session_status"] == "pending"
    assert push_payload["alert_status"] == "created"
    assert push_payload["latitude"] == 36.8
    assert push_payload["longitude"] == 10.1
    assert push_payload["accuracy"] == 8
    assert push_payload["risk_level"] == "HIGH"
    assert push_payload["created_at"]
    assert push_payload["caller_name"] == "SOS Blind"
    assert any(item["data"]["type"] == "alert.created" for item in broadcasts)

    assistant_alerts = await client.get("/alerts", headers=assistant_headers)
    assert assistant_alerts.status_code == 200
    alert_id = assistant_alerts.json()[0]["id"]

    ack = await client.post(f"/alerts/{alert_id}/acknowledge", headers=assistant_headers)
    assert ack.status_code == 200
    assert ack.json()["status"] == "acknowledged"


@pytest.mark.asyncio
async def test_ai_expiry_expired_creates_emergency_priority_assistant_alert(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    broadcasts = []

    async def fake_broadcast(user_id, data):
        broadcasts.append({"user_id": user_id, "data": data})
        return 1

    async def fake_detect_expiry(image, language="en", mode="balanced"):
        del image
        assert mode == "balanced"
        return {
            "dates": ["2026-05-20"],
            "best_guess": "2026-05-20",
            "is_expired": True,
            "days_remaining": -2,
            "confidence": 0.97,
            "retry_hint": None,
            "language": language,
            "source": "hybrid",
            "spoken_message": "This product is expired. Do not use it.",
            "status": "expired",
            "risk_level": "EXPIRED",
            "vibration_mode": "continuous",
            "assistant_alert_required": True,
        }

    monkeypatch.setattr("app.api.websocket.broadcast_to_user", fake_broadcast)
    monkeypatch.setattr("app.services.ai_expiry.expiry_service.detect_expiry", fake_detect_expiry)

    blind_headers, assistant_headers = await _register_paired_emergency_users(client, "expiry-alert")

    response = await client.post(
        "/ai/expiry",
        files={"file": ("expiry.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en"},
        headers=blind_headers,
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["status"] == "expired"
    assert payload["result"]["risk_level"] == "EXPIRED"
    assert payload["result"]["vibration_mode"] == "continuous"
    assert payload["result"]["assistant_alert_required"] is True
    assert payload["result"]["assistant_alert_sent"] is True
    assert payload["result"]["assistant_alert_status"] == "realtime"
    assert payload["result"]["paired_assistant_count"] == 1
    assert payload["result"]["assistant_alert_message"]
    assert "Emergency alert" in payload["result"]["assistant_alert_message"]

    sessions = await client.get("/assist/sessions", headers=assistant_headers)
    assert sessions.status_code == 200
    assert sessions.json() == []

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    assistant_alerts = alerts.json()
    assert len(assistant_alerts) == 1
    assert assistant_alerts[0]["session_id"] is None
    assert assistant_alerts[0]["trigger_source"] == "expiry"
    assert assistant_alerts[0]["alert_type"] == "risk"
    assert assistant_alerts[0]["risk_level"] == "HIGH"

    result = await db_session.execute(
        select(EmergencyAlert).where(EmergencyAlert.id == UUID(assistant_alerts[0]["id"]))
    )
    alert = result.scalar_one()
    assert alert.session_id is None
    assert alert.trigger_source == "expiry"
    delivery_status = json.loads(alert.delivery_status or "{}")
    assert delivery_status["history_category"] == "expiry"
    assert delivery_status["history_protected"] is True
    assert delivery_status["expiry_status"] == "expired"
    assert delivery_status["days_remaining"] == -2
    notification_result = await db_session.execute(
        select(Notification).where(
            Notification.user_id == alert.assistant_user_id,
            Notification.notification_type == "emergency",
        )
    )
    notification = notification_result.scalar_one()
    assert notification.notification_type == "emergency"
    assert "Emergency food safety alert" in notification.title
    assert any(item["data"]["type"] == "alert.created" for item in broadcasts)


@pytest.mark.asyncio
async def test_ai_expiry_warning_creates_standard_assistant_alert(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch,
):
    broadcasts = []

    async def fake_broadcast(user_id, data):
        broadcasts.append({"user_id": user_id, "data": data})
        return 1

    async def fake_detect_expiry(image, language="en", mode="balanced"):
        del image
        assert mode == "balanced"
        return {
            "dates": ["2026-05-28"],
            "best_guess": "2026-05-28",
            "is_expired": False,
            "days_remaining": 3,
            "confidence": 0.94,
            "retry_hint": None,
            "language": language,
            "source": "hybrid",
            "spoken_message": "Warning. Only 3 days remaining before expiration.",
            "status": "warning",
            "risk_level": "WARNING",
            "vibration_mode": "warning_pulse",
            "assistant_alert_required": True,
        }

    monkeypatch.setattr("app.api.websocket.broadcast_to_user", fake_broadcast)
    monkeypatch.setattr("app.services.ai_expiry.expiry_service.detect_expiry", fake_detect_expiry)

    blind_headers, assistant_headers = await _register_paired_emergency_users(client, "expiry-warning")

    response = await client.post(
        "/ai/expiry",
        files={"file": ("expiry.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en"},
        headers=blind_headers,
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["status"] == "warning"
    assert payload["result"]["risk_level"] == "WARNING"
    assert payload["result"]["vibration_mode"] == "warning_pulse"
    assert payload["result"]["assistant_alert_required"] is True
    assert payload["result"]["assistant_alert_sent"] is True
    assert payload["result"]["assistant_alert_status"] == "realtime"
    assert "Emergency alert" not in (payload["result"]["assistant_alert_message"] or "")

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    assistant_alerts = alerts.json()
    assert len(assistant_alerts) == 1
    assert assistant_alerts[0]["session_id"] is None
    assert assistant_alerts[0]["trigger_source"] == "expiry"
    assert assistant_alerts[0]["alert_type"] == "risk"
    assert assistant_alerts[0]["risk_level"] == "MEDIUM"

    result = await db_session.execute(
        select(EmergencyAlert).where(EmergencyAlert.id == UUID(assistant_alerts[0]["id"]))
    )
    alert = result.scalar_one()
    delivery_status = json.loads(alert.delivery_status or "{}")
    assert delivery_status["history_category"] == "expiry"
    assert delivery_status["history_protected"] is True
    assert delivery_status["expiry_status"] == "warning"
    assert delivery_status["days_remaining"] == 3
    notification_result = await db_session.execute(
        select(Notification).where(
            Notification.user_id == alert.assistant_user_id,
            Notification.notification_type == "expiry_alert",
        )
    )
    notification = notification_result.scalar_one()
    assert notification.notification_type == "expiry_alert"
    assert "Food safety alert" in notification.title
    assert any(item["data"]["type"] == "alert.created" for item in broadcasts)


@pytest.mark.asyncio
async def test_ai_expiry_suppresses_duplicate_assistant_alerts(
    client: AsyncClient,
    monkeypatch,
):
    broadcasts = []

    async def fake_broadcast(user_id, data):
        broadcasts.append({"user_id": user_id, "data": data})
        return 1

    async def fake_detect_expiry(image, language="en", mode="balanced"):
        del image
        assert mode == "balanced"
        return {
            "dates": ["2026-05-20"],
            "best_guess": "2026-05-20",
            "is_expired": True,
            "days_remaining": -2,
            "confidence": 0.97,
            "retry_hint": None,
            "language": language,
            "source": "hybrid",
            "spoken_message": "This product is expired. Do not use it.",
            "status": "expired",
            "risk_level": "EXPIRED",
            "vibration_mode": "continuous",
            "assistant_alert_required": True,
        }

    monkeypatch.setattr("app.api.websocket.broadcast_to_user", fake_broadcast)
    monkeypatch.setattr("app.services.ai_expiry.expiry_service.detect_expiry", fake_detect_expiry)

    blind_headers, assistant_headers = await _register_paired_emergency_users(client, "expiry-dedupe")

    first_response = await client.post(
        "/ai/expiry",
        files={"file": ("expiry.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en"},
        headers=blind_headers,
    )
    assert first_response.status_code == 200
    assert first_response.json()["result"]["assistant_alert_status"] == "realtime"

    second_response = await client.post(
        "/ai/expiry",
        files={"file": ("expiry.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en"},
        headers=blind_headers,
    )
    assert second_response.status_code == 200
    assert second_response.json()["result"]["assistant_alert_sent"] is True
    assert second_response.json()["result"]["assistant_alert_status"] == "suppressed"

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    assert len(alerts.json()) == 1
    assert len([item for item in broadcasts if item["data"]["type"] == "alert.created"]) == 1


@pytest.mark.asyncio
async def test_ai_ocr_realtime_retries_balanced_when_fast_pass_finds_no_text(
    client: AsyncClient,
    monkeypatch,
):
    read_modes: list[dict[str, str]] = []

    async def fake_read_text(image, language="en", mode="balanced"):
        del image
        read_modes.append({"language": language, "mode": mode})
        if mode == "realtime":
            return {
                "text": "",
                "confidence": 0.0,
                "blocks": [],
                "language": language,
            }

        return {
            "text": "Read Text Restored",
            "confidence": 0.91,
            "blocks": [
                {
                    "text": "Read Text Restored",
                    "confidence": 0.91,
                    "x": 0,
                    "y": 0,
                    "width": 32,
                    "height": 12,
                }
            ],
            "language": language,
        }

    monkeypatch.setattr("app.services.ai_ocr.ocr_service.read_text", fake_read_text)

    register_response = await client.post(
        "/auth/register",
        json={
            "email": "ocr-fallback@example.com",
            "password": "Test123456",
            "full_name": "OCR Fallback",
            "language": "en",
            "mode": "blind",
        },
    )
    headers = {"Authorization": f"Bearer {register_response.json()['access_token']}"}

    response = await client.post(
        "/ai/ocr",
        files={"file": ("ocr.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en", "speed": "realtime"},
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["full_text"] == "Read Text Restored"
    assert payload["confidence"] == 0.91
    assert read_modes == [
        {"language": "en", "mode": "realtime"},
        {"language": "en", "mode": "balanced"},
    ]


@pytest.mark.asyncio
async def test_ai_ocr_realtime_keeps_fast_result_without_balanced_retry(
    client: AsyncClient,
    monkeypatch,
):
    read_modes: list[dict[str, str]] = []

    async def fake_read_text(image, language="en", mode="balanced"):
        del image
        read_modes.append({"language": language, "mode": mode})
        return {
            "text": "Fast OCR Result",
            "confidence": 0.87,
            "blocks": [
                {
                    "text": "Fast OCR Result",
                    "confidence": 0.87,
                    "x": 0,
                    "y": 0,
                    "width": 28,
                    "height": 12,
                }
            ],
            "language": language,
        }

    monkeypatch.setattr("app.services.ai_ocr.ocr_service.read_text", fake_read_text)

    register_response = await client.post(
        "/auth/register",
        json={
            "email": "ocr-fast@example.com",
            "password": "Test123456",
            "full_name": "OCR Fast",
            "language": "en",
            "mode": "blind",
        },
    )
    headers = {"Authorization": f"Bearer {register_response.json()['access_token']}"}

    response = await client.post(
        "/ai/ocr",
        files={"file": ("ocr.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en", "speed": "realtime"},
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["full_text"] == "Fast OCR Result"
    assert payload["confidence"] == 0.87
    assert read_modes == [{"language": "en", "mode": "realtime"}]


@pytest.mark.asyncio
async def test_ai_ocr_realtime_retries_balanced_when_fast_pass_is_only_noise(
    client: AsyncClient,
    monkeypatch,
):
    read_modes: list[dict[str, str]] = []

    async def fake_read_text(image, language="en", mode="balanced"):
        del image
        read_modes.append({"language": language, "mode": mode})
        if mode == "realtime":
            return {
                "text": "A1254-XZ 5489 ####\nREF-45879\n000000123456",
                "confidence": 0.82,
                "blocks": [
                    {
                        "text": "A1254-XZ 5489 ####",
                        "confidence": 0.82,
                        "x": 0,
                        "y": 0,
                        "width": 42,
                        "height": 12,
                    }
                ],
                "language": language,
            }

        return {
            "text": "Emergency exit.",
            "confidence": 0.91,
            "blocks": [
                {
                    "text": "Emergency exit.",
                    "confidence": 0.91,
                    "x": 0,
                    "y": 0,
                    "width": 32,
                    "height": 12,
                }
            ],
            "language": language,
        }

    monkeypatch.setattr("app.services.ai_ocr.ocr_service.read_text", fake_read_text)

    register_response = await client.post(
        "/auth/register",
        json={
            "email": "ocr-noise-fallback@example.com",
            "password": "Test123456",
            "full_name": "OCR Noise Fallback",
            "language": "en",
            "mode": "blind",
        },
    )
    headers = {"Authorization": f"Bearer {register_response.json()['access_token']}"}

    response = await client.post(
        "/ai/ocr",
        files={"file": ("ocr.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en", "speed": "realtime"},
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["full_text"] == "Emergency exit."
    assert payload["confidence"] == 0.91
    assert read_modes == [
        {"language": "en", "mode": "realtime"},
        {"language": "en", "mode": "balanced"},
    ]


@pytest.mark.asyncio
async def test_ai_ocr_filters_noise_without_balanced_retry_when_useful_text_remains(
    client: AsyncClient,
    monkeypatch,
):
    read_modes: list[dict[str, str]] = []

    async def fake_read_text(image, language="en", mode="balanced"):
        del image
        read_modes.append({"language": language, "mode": mode})
        return {
            "text": (
                "REF-45879\n"
                "Keep refrigerated after opening.\n"
                "Keep refrigerated after opening.\n"
                "Milk, sugar, cocoa powder."
            ),
            "confidence": 0.87,
            "blocks": [
                {
                    "text": "Keep refrigerated after opening.",
                    "confidence": 0.87,
                    "x": 0,
                    "y": 0,
                    "width": 40,
                    "height": 12,
                }
            ],
            "language": language,
        }

    monkeypatch.setattr("app.services.ai_ocr.ocr_service.read_text", fake_read_text)

    register_response = await client.post(
        "/auth/register",
        json={
            "email": "ocr-filtered-fast@example.com",
            "password": "Test123456",
            "full_name": "OCR Filtered Fast",
            "language": "en",
            "mode": "blind",
        },
    )
    headers = {"Authorization": f"Bearer {register_response.json()['access_token']}"}

    response = await client.post(
        "/ai/ocr",
        files={"file": ("ocr.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en", "speed": "realtime"},
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert (
        payload["result"]["full_text"]
        == "Keep refrigerated after opening.\nMilk, sugar, cocoa powder."
    )
    assert payload["confidence"] == 0.87
    assert read_modes == [{"language": "en", "mode": "realtime"}]


@pytest.mark.asyncio
async def test_ai_ocr_balanced_keeps_useful_local_text_without_gemini_fallback(
    client: AsyncClient,
    monkeypatch,
):
    async def fake_read_text(image, language="en", mode="balanced"):
        del image
        return {
            "text": "Emergency exit.",
            "confidence": 0.21,
            "blocks": [
                {
                    "text": "Emergency exit.",
                    "confidence": 0.21,
                    "x": 0,
                    "y": 0,
                    "width": 32,
                    "height": 12,
                }
            ],
            "language": language,
            "provider": "easyocr",
            "ocr_profile": "latin:en",
        }

    async def fail_gemini(image):
        del image
        pytest.fail("Gemini OCR fallback should not run when local OCR already returned useful text.")

    monkeypatch.setattr("app.services.ai_ocr.ocr_service.read_text", fake_read_text)
    monkeypatch.setattr("app.api.ai.extract_text_with_gemini", fail_gemini)

    register_response = await client.post(
        "/auth/register",
        json={
            "email": "ocr-no-gemini@example.com",
            "password": "Test123456",
            "full_name": "OCR No Gemini",
            "language": "en",
            "mode": "blind",
        },
    )
    headers = {"Authorization": f"Bearer {register_response.json()['access_token']}"}

    response = await client.post(
        "/ai/ocr",
        files={"file": ("ocr.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en", "speed": "balanced"},
        headers=headers,
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["full_text"] == "Emergency exit."
    assert payload["confidence"] == 0.21


@pytest.mark.asyncio
async def test_stt_transcribe_endpoint_returns_no_speech_error(client: AsyncClient, monkeypatch):
    async def fake_save_media(*args, **kwargs):
        del args, kwargs
        return None

    async def fake_transcribe_audio(*args, **kwargs):
        del args, kwargs
        return {
            "text": "   ",
            "confidence": 0.04,
            "language": "fr",
            "provider": "local_whisper",
        }

    monkeypatch.setattr("app.api.ai._save_media", fake_save_media)
    monkeypatch.setattr("app.services.ai_stt.stt_service.transcribe_audio", fake_transcribe_audio)

    register_response = await client.post(
        "/auth/register",
        json={
            "email": "stt-empty@example.com",
            "password": "Test123456",
            "full_name": "STT Empty",
            "language": "fr",
            "mode": "blind",
        },
    )
    headers = {"Authorization": f"Bearer {register_response.json()['access_token']}"}

    response = await client.post(
        "/stt/transcribe",
        files={"file": ("speech.m4a", b"valid-audio-bytes" * 10, "audio/mp4")},
        data={"language": "fr"},
        headers=headers,
    )

    assert response.status_code == 422
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error_code"] == "NO_SPEECH_DETECTED"
    assert payload["message"] == "Uploaded audio did not contain usable speech."
    assert payload["details"]["validation_reason"] == "empty_transcript"
    assert payload["details"]["provider"] == "local_whisper"


@pytest.mark.asyncio
async def test_stt_transcribe_endpoint_returns_provider_failure(client: AsyncClient, monkeypatch):
    async def fake_save_media(*args, **kwargs):
        del args, kwargs
        return None

    async def fake_transcribe_audio(*args, **kwargs):
        del args, kwargs
        raise STTServiceError(
            public_message="Audio transcription failed.",
            status_code=503,
            error_code="TRANSCRIPTION_UNAVAILABLE",
            details={
                "stage": "transcription",
                "provider": "local_whisper",
            },
        )

    monkeypatch.setattr("app.api.ai._save_media", fake_save_media)
    monkeypatch.setattr("app.services.ai_stt.stt_service.transcribe_audio", fake_transcribe_audio)

    register_response = await client.post(
        "/auth/register",
        json={
            "email": "stt-failure@example.com",
            "password": "Test123456",
            "full_name": "STT Failure",
            "language": "en",
            "mode": "blind",
        },
    )
    headers = {"Authorization": f"Bearer {register_response.json()['access_token']}"}

    response = await client.post(
        "/stt/transcribe",
        files={"file": ("speech.m4a", b"valid-audio-bytes" * 10, "audio/mp4")},
        data={"language": "en"},
        headers=headers,
    )

    assert response.status_code == 503
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error_code"] == "TRANSCRIPTION_UNAVAILABLE"
    assert payload["message"] == "Audio transcription failed."
    assert payload["details"]["provider"] == "local_whisper"


@pytest.mark.asyncio
async def test_ai_expiry_realtime_skips_media_persistence(
    client: AsyncClient,
    monkeypatch,
):
    saved_media_calls = []
    detect_modes = []

    async def fake_save_media(*args, **kwargs):
        saved_media_calls.append({"args": args, "kwargs": kwargs})
        return None

    async def fake_detect_expiry(image, language="en", mode="balanced"):
        del image
        detect_modes.append({"language": language, "mode": mode})
        return {
            "dates": ["2026-06-05"],
            "best_guess": "2026-06-05",
            "is_expired": False,
            "days_remaining": 14,
            "confidence": 0.9,
            "retry_hint": None,
            "language": language,
            "source": "ocr",
            "spoken_message": "This product is safe. 14 days remaining before expiration.",
            "status": "safe",
            "risk_level": "SAFE",
            "vibration_mode": "none",
            "assistant_alert_required": False,
        }

    monkeypatch.setattr("app.api.ai._save_media", fake_save_media)
    monkeypatch.setattr("app.services.ai_expiry.expiry_service.detect_expiry", fake_detect_expiry)

    blind_headers, assistant_headers = await _register_paired_emergency_users(client, "expiry-realtime")

    response = await client.post(
        "/ai/expiry",
        files={"file": ("expiry.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en", "speed": "realtime"},
        headers=blind_headers,
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["status"] == "safe"
    assert payload["result"]["risk_level"] == "SAFE"
    assert payload["result"]["vibration_mode"] == "none"
    assert payload["result"]["assistant_alert_required"] is False
    assert payload["result"]["assistant_alert_sent"] is False
    assert saved_media_calls == []
    assert detect_modes == [{"language": "en", "mode": "realtime"}]

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    assert alerts.json() == []


@pytest.mark.asyncio
async def test_ai_expiry_realtime_retries_balanced_when_fast_pass_is_inconclusive(
    client: AsyncClient,
    monkeypatch,
):
    saved_media_calls = []
    detect_modes = []

    async def fake_save_media(*args, **kwargs):
        saved_media_calls.append({"args": args, "kwargs": kwargs})
        return None

    async def fake_detect_expiry(image, language="en", mode="balanced"):
        del image
        detect_modes.append({"language": language, "mode": mode})
        if mode == "realtime":
            return {
                "dates": [],
                "best_guess": None,
                "is_expired": None,
                "days_remaining": None,
                "confidence": 0.0,
                "retry_hint": None,
                "language": language,
                "source": "none",
                "spoken_message": "Sorry, I can't find a clear expiry date on this product.",
                "status": "unknown",
                "risk_level": "UNKNOWN",
                "vibration_mode": "none",
                "assistant_alert_required": False,
            }

        return {
            "dates": ["2026-06-05"],
            "best_guess": "2026-06-05",
            "is_expired": False,
            "days_remaining": 14,
            "confidence": 0.9,
            "retry_hint": None,
            "language": language,
            "source": "hybrid",
            "spoken_message": "This product is safe. 14 days remaining before expiration.",
            "status": "safe",
            "risk_level": "SAFE",
            "vibration_mode": "none",
            "assistant_alert_required": False,
        }

    monkeypatch.setattr("app.api.ai._save_media", fake_save_media)
    monkeypatch.setattr("app.services.ai_expiry.expiry_service.detect_expiry", fake_detect_expiry)

    blind_headers, assistant_headers = await _register_paired_emergency_users(
        client, "expiry-realtime-fallback"
    )

    response = await client.post(
        "/ai/expiry",
        files={"file": ("expiry.png", _build_test_png_bytes(), "image/png")},
        data={"language": "en", "speed": "realtime"},
        headers=blind_headers,
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["result"]["status"] == "safe"
    assert payload["result"]["risk_level"] == "SAFE"
    assert payload["result"]["vibration_mode"] == "none"
    assert payload["result"]["assistant_alert_required"] is False
    assert payload["result"]["assistant_alert_sent"] is False
    assert saved_media_calls == []
    assert detect_modes == [
        {"language": "en", "mode": "realtime"},
        {"language": "en", "mode": "balanced"},
    ]

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    assert alerts.json() == []


@pytest.mark.asyncio
async def test_assistant_can_dismiss_resolved_alert(client: AsyncClient, db_session: AsyncSession, monkeypatch):
    broadcasts = []

    async def fake_broadcast(user_id, data, *, allow_queue=True):
        broadcasts.append({"user_id": user_id, "data": data, "allow_queue": allow_queue})
        return 1

    monkeypatch.setattr("app.api.websocket.broadcast_to_user", fake_broadcast)

    blind_headers, assistant_headers = await _register_paired_emergency_users(client, "dismiss")

    emergency = await client.post(
        "/alerts/emergency",
        json={"latitude": 36.8, "longitude": 10.1, "risk_level": "HIGH"},
        headers=blind_headers,
    )
    assert emergency.status_code == 200
    payload = emergency.json()
    session_id = payload["session_id"]
    alert_id = payload["alert_id"]

    accept = await client.post(f"/assist/sessions/{session_id}/accept", headers=assistant_headers)
    assert accept.status_code == 200
    end = await client.post(f"/assist/sessions/{session_id}/end", headers=assistant_headers)
    assert end.status_code == 200

    dismiss = await client.patch(f"/alerts/{alert_id}/dismiss", headers=assistant_headers)
    assert dismiss.status_code == 200
    dismiss_body = dismiss.json()
    assert dismiss_body["alert_id"] == alert_id
    assert dismiss_body["status"] == "dismissed"
    assert dismiss_body["dismissed_at"]

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    assert alerts.json() == []

    result = await db_session.execute(select(EmergencyAlert).where(EmergencyAlert.id == UUID(alert_id)))
    alert = result.scalar_one()
    assert alert.dismissed_at is not None
    assert any(
        item["data"]["type"] == "alert.dismissed" and item["data"]["alert_id"] == alert_id
        for item in broadcasts
    )


@pytest.mark.asyncio
async def test_assistant_can_clear_historical_emergency_call(client: AsyncClient, db_session: AsyncSession, monkeypatch):
    broadcasts = []

    async def fake_broadcast(user_id, data, *, allow_queue=True):
        broadcasts.append({"user_id": user_id, "data": data, "allow_queue": allow_queue})
        return 1

    monkeypatch.setattr("app.api.websocket.broadcast_to_user", fake_broadcast)

    blind_headers, assistant_headers = await _register_paired_emergency_users(client, "clear")

    emergency = await client.post(
        "/alerts/emergency",
        json={"latitude": 36.8, "longitude": 10.1, "risk_level": "HIGH"},
        headers=blind_headers,
    )
    assert emergency.status_code == 200
    payload = emergency.json()
    session_id = payload["session_id"]
    alert_id = payload["alert_id"]

    accept = await client.post(f"/assist/sessions/{session_id}/accept", headers=assistant_headers)
    assert accept.status_code == 200
    end = await client.post(f"/assist/sessions/{session_id}/end", headers=assistant_headers)
    assert end.status_code == 200

    clear = await client.patch(f"/assist/sessions/{session_id}/clear", headers=assistant_headers)
    assert clear.status_code == 200
    clear_body = clear.json()
    assert clear_body["call_id"] == session_id
    assert clear_body["status"] == "cleared"
    assert alert_id in clear_body["alert_ids"]

    sessions = await client.get("/assist/sessions", headers=assistant_headers)
    assert sessions.status_code == 200
    assert sessions.json() == []

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    assert alerts.json() == []

    result = await db_session.execute(select(AssistanceSession).where(AssistanceSession.id == UUID(session_id)))
    session = result.scalar_one()
    assert session.cleared_at is not None
    assert any(
        item["data"]["type"] == "emergency.cleared" and item["data"]["call_id"] == session_id
        for item in broadcasts
    )


@pytest.mark.asyncio
async def test_assistant_cannot_clear_live_emergency_or_dismiss_live_alert(client: AsyncClient):
    blind_headers, assistant_headers = await _register_paired_emergency_users(client, "live-guard")

    emergency = await client.post(
        "/alerts/emergency",
        json={"latitude": 36.8, "longitude": 10.1, "risk_level": "HIGH"},
        headers=blind_headers,
    )
    assert emergency.status_code == 200
    payload = emergency.json()
    session_id = payload["session_id"]
    alert_id = payload["alert_id"]

    clear = await client.patch(f"/assist/sessions/{session_id}/clear", headers=assistant_headers)
    assert clear.status_code == 409

    dismiss = await client.patch(f"/alerts/{alert_id}/dismiss", headers=assistant_headers)
    assert dismiss.status_code == 409


@pytest.mark.asyncio
async def test_assistant_clear_all_history_preserves_protected_expiry_and_live_emergency(
    client: AsyncClient,
    db_session: AsyncSession,
):
    suffix = "clear-all-history"
    blind_headers, assistant_headers = await _register_paired_emergency_users(client, suffix)

    resolved_emergency = await client.post(
        "/alerts/emergency",
        json={"latitude": 36.8, "longitude": 10.1, "risk_level": "HIGH"},
        headers=blind_headers,
    )
    assert resolved_emergency.status_code == 200
    resolved_payload = resolved_emergency.json()

    accept = await client.post(
        f"/assist/sessions/{resolved_payload['session_id']}/accept",
        headers=assistant_headers,
    )
    assert accept.status_code == 200
    end = await client.post(
        f"/assist/sessions/{resolved_payload['session_id']}/end",
        headers=assistant_headers,
    )
    assert end.status_code == 200

    live_emergency = await client.post(
        "/alerts/emergency",
        json={"latitude": 36.9, "longitude": 10.2, "risk_level": "HIGH"},
        headers=blind_headers,
    )
    assert live_emergency.status_code == 200
    live_payload = live_emergency.json()

    blind_user = (
        await db_session.execute(
            select(User).where(User.email == f"{suffix}-blind@example.com")
        )
    ).scalar_one()
    assistant_user = (
        await db_session.execute(
            select(User).where(User.email == f"{suffix}-assistant@example.com")
        )
    ).scalar_one()

    protected_expiry_alert = EmergencyAlert(
        blind_user_id=blind_user.id,
        assistant_user_id=assistant_user.id,
        alert_type="risk",
        risk_level="MEDIUM",
        status="created",
        message="Food safety alert: product expires in 7 days (2026-06-20).",
        trigger_source="expiry",
        delivery_status=json.dumps(
            {
                "history_category": "expiry",
                "history_protected": True,
                "expiry_status": "warning",
                "days_remaining": 7,
                "expiry_date_iso": "2026-06-20",
            }
        ),
    )
    non_protected_expiry_alert = EmergencyAlert(
        blind_user_id=blind_user.id,
        assistant_user_id=assistant_user.id,
        alert_type="risk",
        risk_level="LOW",
        status="created",
        message="Food safety alert: product expires in 12 days (2026-06-25).",
        trigger_source="expiry",
        delivery_status=json.dumps(
            {
                "history_category": "expiry",
                "history_protected": False,
                "expiry_status": "warning",
                "days_remaining": 12,
                "expiry_date_iso": "2026-06-25",
            }
        ),
    )
    navigation_alert = EmergencyAlert(
        blind_user_id=blind_user.id,
        assistant_user_id=assistant_user.id,
        alert_type="risk",
        risk_level="LOW",
        status="created",
        message="Navigation alert: obstacle nearby.",
        trigger_source="navigation_ai",
    )
    db_session.add_all([protected_expiry_alert, non_protected_expiry_alert, navigation_alert])
    await db_session.commit()

    clear_history = await client.patch("/assist/history/clear", headers=assistant_headers)
    assert clear_history.status_code == 200
    clear_payload = clear_history.json()
    assert clear_payload["status"] == "cleared"
    assert resolved_payload["session_id"] in clear_payload["cleared_session_ids"]
    assert len(clear_payload["dismissed_alert_ids"]) == 2
    assert len(clear_payload["preserved_alert_ids"]) == 2

    sessions = await client.get("/assist/sessions", headers=assistant_headers)
    assert sessions.status_code == 200
    session_ids = {item["id"] for item in sessions.json()}
    assert resolved_payload["session_id"] not in session_ids
    assert live_payload["session_id"] in session_ids

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    visible_alert_ids = {item["id"] for item in alerts.json()}
    assert str(protected_expiry_alert.id) in visible_alert_ids
    assert live_payload["alert_id"] in visible_alert_ids
    assert str(non_protected_expiry_alert.id) not in visible_alert_ids
    assert str(navigation_alert.id) not in visible_alert_ids
    assert resolved_payload["alert_id"] not in visible_alert_ids


@pytest.mark.asyncio
async def test_assistant_can_manually_dismiss_protected_expiry_alert(
    client: AsyncClient,
    db_session: AsyncSession,
):
    suffix = "dismiss-protected-expiry"
    _, assistant_headers = await _register_paired_emergency_users(client, suffix)

    blind_user = (
        await db_session.execute(
            select(User).where(User.email == f"{suffix}-blind@example.com")
        )
    ).scalar_one()
    assistant_user = (
        await db_session.execute(
            select(User).where(User.email == f"{suffix}-assistant@example.com")
        )
    ).scalar_one()

    protected_expiry_alert = EmergencyAlert(
        blind_user_id=blind_user.id,
        assistant_user_id=assistant_user.id,
        alert_type="risk",
        risk_level="HIGH",
        status="created",
        message="Emergency food safety alert: product expired on 2026-06-10 (3 days ago). Do not use it.",
        trigger_source="expiry",
        delivery_status=json.dumps(
            {
                "history_category": "expiry",
                "history_protected": True,
                "expiry_status": "expired",
                "days_remaining": -3,
                "expiry_date_iso": "2026-06-10",
            }
        ),
    )
    db_session.add(protected_expiry_alert)
    await db_session.commit()

    dismiss = await client.patch(
        f"/alerts/{protected_expiry_alert.id}/dismiss",
        headers=assistant_headers,
    )
    assert dismiss.status_code == 200
    assert dismiss.json()["status"] == "dismissed"

    alerts = await client.get("/alerts", headers=assistant_headers)
    assert alerts.status_code == 200
    assert str(protected_expiry_alert.id) not in {item["id"] for item in alerts.json()}
