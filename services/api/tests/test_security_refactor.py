import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

from app.core.config import Settings
from app.core.security import create_access_token, get_current_user_id


@pytest.mark.asyncio
async def test_get_current_user_id_rejects_non_uuid_subject() -> None:
    credentials = HTTPAuthorizationCredentials(
        scheme="Bearer",
        credentials=create_access_token("not-a-valid-uuid"),
    )

    with pytest.raises(HTTPException) as exc_info:
        await get_current_user_id(credentials)

    assert exc_info.value.status_code == 401
    assert exc_info.value.detail == "Invalid token subject"


def test_settings_fail_fast_for_placeholder_production_secrets() -> None:
    with pytest.raises(ValueError) as exc_info:
        Settings(
            ENVIRONMENT="production",
            DEBUG=False,
            JWT_SECRET_KEY="change-me-to-a-random-secret-key-at-least-32-chars",
            S3_ACCESS_KEY="minioadmin",
            S3_SECRET_KEY="minioadmin",
        )

    message = str(exc_info.value)
    assert "Invalid production configuration" in message
    assert "JWT_SECRET_KEY" in message
    assert "S3_ACCESS_KEY" in message
    assert "S3_SECRET_KEY" in message


def test_settings_allow_non_placeholder_production_secrets() -> None:
    settings = Settings(
        ENVIRONMENT="production",
        DEBUG=False,
        JWT_SECRET_KEY="x" * 48,
        S3_ACCESS_KEY="prod-access-key",
        S3_SECRET_KEY="prod-secret-key",
    )

    assert settings.ENVIRONMENT == "production"
