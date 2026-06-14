from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode

import httpx
from fastapi import HTTPException, status
from jose import JWTError, jwt

from app.core.config import get_settings

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
APPLE_AUTH_URL = "https://appleid.apple.com/auth/authorize"
APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token"
APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys"
SOCIAL_STATE_TYPE = "oauth_state"


def _missing_social_env_vars(required_values: dict[str, str]) -> list[str]:
    return [key for key, value in required_values.items() if not str(value).strip()]


def get_social_auth_config_status() -> dict[str, Any]:
    settings = get_settings()
    google_missing = _missing_social_env_vars(
        {
            "GOOGLE_OAUTH_CLIENT_ID": settings.GOOGLE_OAUTH_CLIENT_ID,
        }
    )
    google_browser_missing = _missing_social_env_vars(
        {
            "GOOGLE_OAUTH_CLIENT_SECRET": settings.GOOGLE_OAUTH_CLIENT_SECRET,
        }
    )
    apple_missing = _missing_social_env_vars(
        {
            "APPLE_OAUTH_CLIENT_ID": settings.APPLE_OAUTH_CLIENT_ID,
            "APPLE_OAUTH_TEAM_ID": settings.APPLE_OAUTH_TEAM_ID,
            "APPLE_OAUTH_KEY_ID": settings.APPLE_OAUTH_KEY_ID,
            "APPLE_OAUTH_PRIVATE_KEY": settings.APPLE_OAUTH_PRIVATE_KEY,
        }
    )

    providers = {
        "google": {
            "enabled": not google_missing,
            "missing": google_missing,
            "browser_missing": google_browser_missing,
        },
        "apple": {
            "enabled": not apple_missing,
            "missing": apple_missing,
        },
    }

    return {
        "enabled": any(provider["enabled"] for provider in providers.values()),
        "providers": providers,
    }


@dataclass
class OAuthProfile:
    provider: str
    subject: str
    email: str | None
    email_verified: bool
    full_name: str | None
    picture: str | None = None


class SocialAuthService:
    def __init__(self) -> None:
        self.settings = get_settings()

    def _get_google_client_id(self) -> str:
        client_id = self.settings.GOOGLE_OAUTH_CLIENT_ID.strip()
        if not client_id:
            raise HTTPException(status_code=503, detail="Google sign-in is not configured")
        return client_id

    def _get_google_client_secret(self) -> str:
        client_secret = self.settings.GOOGLE_OAUTH_CLIENT_SECRET.strip()
        if not client_secret:
            raise HTTPException(status_code=503, detail="Google sign-in is not configured")
        return client_secret

    def _get_apple_client_id(self) -> str:
        client_id = self.settings.APPLE_OAUTH_CLIENT_ID.strip()
        if not client_id:
            raise HTTPException(status_code=503, detail="iCloud sign-in is not configured")
        return client_id

    def _get_apple_private_key(self) -> str:
        private_key = self.settings.APPLE_OAUTH_PRIVATE_KEY.strip().replace("\\n", "\n")
        if not private_key:
            raise HTTPException(status_code=503, detail="iCloud sign-in is not configured")
        return private_key

    def _ensure_allowed_app_redirect(self, app_redirect_url: str) -> str:
        normalized = app_redirect_url.strip()
        if not normalized.startswith("visioguard://"):
            raise HTTPException(status_code=400, detail="Unsupported redirect target")
        return normalized

    def build_authorization_url(
        self,
        *,
        provider: str,
        callback_url: str,
        app_redirect_url: str,
        language: str,
        mode: str,
    ) -> str:
        redirect_target = self._ensure_allowed_app_redirect(app_redirect_url)
        state = jwt.encode(
            {
                "type": SOCIAL_STATE_TYPE,
                "provider": provider,
                "app_redirect_url": redirect_target,
                "language": language,
                "mode": mode,
                "nonce": secrets.token_urlsafe(16),
                "exp": datetime.now(timezone.utc) + timedelta(minutes=10),
            },
            self.settings.JWT_SECRET_KEY,
            algorithm=self.settings.JWT_ALGORITHM,
        )

        if provider == "google":
            query = urlencode(
                {
                    "client_id": self._get_google_client_id(),
                    "redirect_uri": callback_url,
                    "response_type": "code",
                    "scope": "openid email profile",
                    "state": state,
                    "prompt": "select_account",
                    "access_type": "offline",
                    "include_granted_scopes": "true",
                }
            )
            return f"{GOOGLE_AUTH_URL}?{query}"

        if provider == "apple":
            query = urlencode(
                {
                    "client_id": self._get_apple_client_id(),
                    "redirect_uri": callback_url,
                    "response_type": "code",
                    "response_mode": "query",
                    "scope": "name email",
                    "state": state,
                }
            )
            return f"{APPLE_AUTH_URL}?{query}"

        raise HTTPException(status_code=404, detail="Unsupported social provider")

    def decode_state(self, provider: str, state_token: str) -> dict[str, Any]:
        try:
            payload = jwt.decode(
                state_token,
                self.settings.JWT_SECRET_KEY,
                algorithms=[self.settings.JWT_ALGORITHM],
            )
        except JWTError as exc:
            raise HTTPException(status_code=400, detail="Invalid social auth state") from exc

        if payload.get("type") != SOCIAL_STATE_TYPE or payload.get("provider") != provider:
            raise HTTPException(status_code=400, detail="Invalid social auth state")

        app_redirect_url = self._ensure_allowed_app_redirect(str(payload.get("app_redirect_url", "")))
        payload["app_redirect_url"] = app_redirect_url
        return payload

    def build_success_redirect(self, app_redirect_url: str, auth_payload: dict[str, Any]) -> str:
        app_redirect_url = self._ensure_allowed_app_redirect(app_redirect_url)
        query = urlencode({key: str(value) for key, value in auth_payload.items() if value is not None})
        return f"{app_redirect_url}?{query}"

    def build_error_redirect(self, app_redirect_url: str, message: str) -> str:
        app_redirect_url = self._ensure_allowed_app_redirect(app_redirect_url)
        return f"{app_redirect_url}?{urlencode({'error': message})}"

    async def exchange_code_for_profile(
        self,
        *,
        provider: str,
        code: str,
        callback_url: str,
    ) -> OAuthProfile:
        if provider == "google":
            return await self._exchange_google_code(code=code, callback_url=callback_url)
        if provider == "apple":
            return await self._exchange_apple_code(code=code, callback_url=callback_url)
        raise HTTPException(status_code=404, detail="Unsupported social provider")

    async def verify_google_id_token(
        self,
        *,
        id_token: str,
        full_name_hint: str | None = None,
        picture_hint: str | None = None,
    ) -> OAuthProfile:
        claims = await self._verify_id_token(
            id_token=id_token,
            jwks_url=GOOGLE_JWKS_URL,
            audience=self._get_google_client_id(),
            issuer_options=("https://accounts.google.com", "accounts.google.com"),
        )

        full_name = str(claims.get("name") or "").strip() or None
        picture = str(claims.get("picture") or "").strip() or None

        if not full_name and full_name_hint:
            full_name = full_name_hint.strip() or None
        if not picture and picture_hint:
            picture = picture_hint.strip() or None

        return OAuthProfile(
            provider="google",
            subject=str(claims.get("sub") or ""),
            email=(str(claims.get("email")).strip().lower() if claims.get("email") else None),
            email_verified=self._coerce_bool(claims.get("email_verified")),
            full_name=full_name,
            picture=picture,
        )

    async def _exchange_google_code(self, *, code: str, callback_url: str) -> OAuthProfile:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                GOOGLE_TOKEN_URL,
                data={
                    "client_id": self._get_google_client_id(),
                    "client_secret": self._get_google_client_secret(),
                    "code": code,
                    "grant_type": "authorization_code",
                    "redirect_uri": callback_url,
                },
            )
            if response.status_code >= 400:
                raise HTTPException(status_code=401, detail="Google authentication failed")

            payload = response.json()
            claims = await self._verify_id_token(
                id_token=str(payload.get("id_token") or ""),
                jwks_url=GOOGLE_JWKS_URL,
                audience=self._get_google_client_id(),
                issuer_options=("https://accounts.google.com", "accounts.google.com"),
            )

            full_name = str(claims.get("name") or "").strip() or None
            picture = str(claims.get("picture") or "").strip() or None
            access_token = str(payload.get("access_token") or "").strip()
            if access_token and (not full_name or not picture):
                userinfo = await client.get(
                    GOOGLE_USERINFO_URL,
                    headers={"Authorization": f"Bearer {access_token}"},
                )
                if userinfo.status_code < 400:
                    userinfo_payload = userinfo.json()
                    if not full_name:
                        full_name = str(userinfo_payload.get("name") or "").strip() or None
                    if not picture:
                        picture = str(userinfo_payload.get("picture") or "").strip() or None

        return OAuthProfile(
            provider="google",
            subject=str(claims.get("sub") or ""),
            email=(str(claims.get("email")).strip().lower() if claims.get("email") else None),
            email_verified=self._coerce_bool(claims.get("email_verified")),
            full_name=full_name,
            picture=picture,
        )

    async def _exchange_apple_code(self, *, code: str, callback_url: str) -> OAuthProfile:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                APPLE_TOKEN_URL,
                data={
                    "client_id": self._get_apple_client_id(),
                    "client_secret": self._build_apple_client_secret(),
                    "code": code,
                    "grant_type": "authorization_code",
                    "redirect_uri": callback_url,
                },
            )
            if response.status_code >= 400:
                raise HTTPException(status_code=401, detail="iCloud authentication failed")

            payload = response.json()
            claims = await self._verify_id_token(
                id_token=str(payload.get("id_token") or ""),
                jwks_url=APPLE_JWKS_URL,
                audience=self._get_apple_client_id(),
                issuer_options=("https://appleid.apple.com",),
            )

        return OAuthProfile(
            provider="apple",
            subject=str(claims.get("sub") or ""),
            email=(str(claims.get("email")).strip().lower() if claims.get("email") else None),
            email_verified=self._coerce_bool(claims.get("email_verified"), default=True),
            full_name=None,
            picture=None,
        )

    async def _verify_id_token(
        self,
        *,
        id_token: str,
        jwks_url: str,
        audience: str,
        issuer_options: tuple[str, ...],
    ) -> dict[str, Any]:
        if not id_token:
            raise HTTPException(status_code=401, detail="Missing identity token")

        try:
            header = jwt.get_unverified_header(id_token)
        except JWTError as exc:
            raise HTTPException(status_code=401, detail="Invalid identity token") from exc

        jwks = await self._fetch_jwks(jwks_url)
        matching_key = next(
            (
                key
                for key in jwks.get("keys", [])
                if key.get("kid") == header.get("kid")
                and (not key.get("alg") or key.get("alg") == header.get("alg"))
            ),
            None,
        )
        if not matching_key:
            raise HTTPException(status_code=401, detail="Unable to verify identity token")

        for issuer in issuer_options:
            try:
                claims = jwt.decode(
                    id_token,
                    matching_key,
                    algorithms=[header.get("alg", "RS256")],
                    audience=audience,
                    issuer=issuer,
                )
                if not claims.get("sub"):
                    raise HTTPException(status_code=401, detail="Identity token missing subject")
                return claims
            except JWTError:
                continue

        raise HTTPException(status_code=401, detail="Identity token validation failed")

    async def _fetch_jwks(self, url: str) -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get(url)
            if response.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="Unable to validate social identity",
                )
            return response.json()

    def _build_apple_client_secret(self) -> str:
        issued_at = datetime.now(timezone.utc)
        return jwt.encode(
            {
                "iss": self.settings.APPLE_OAUTH_TEAM_ID.strip(),
                "iat": int(issued_at.timestamp()),
                "exp": int((issued_at + timedelta(days=180)).timestamp()),
                "aud": "https://appleid.apple.com",
                "sub": self._get_apple_client_id(),
            },
            self._get_apple_private_key(),
            algorithm="ES256",
            headers={"kid": self.settings.APPLE_OAUTH_KEY_ID.strip()},
        )

    @staticmethod
    def _coerce_bool(value: Any, *, default: bool = False) -> bool:
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            return value.strip().lower() in {"1", "true", "yes"}
        if isinstance(value, (int, float)):
            return bool(value)
        return default
