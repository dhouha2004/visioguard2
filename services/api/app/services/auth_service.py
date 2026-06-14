from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    get_token_subject_uuid,
    hash_password,
    verify_password,
)
from app.models.models import (
    ROLE_ASSISTANT,
    ROLE_CLIENT_BLIND,
    ROLE_CLIENT_LOW_VISION,
    OAuthIdentity,
    PasswordResetChallenge,
    User,
)
from app.repositories.user_repository import UserRepository
from app.schemas.schemas import (
    ForgotPasswordRequest,
    ForgotPasswordResponse,
    GoogleNativeAuthRequest,
    LoginRequest,
    PermissionStatusResponse,
    PermissionStatusUpdate,
    ProfileUpdateRequest,
    RefreshRequest,
    RegisterRequest,
    ResetPasswordRequest,
    ResetPasswordResponse,
    TokenResponse,
    UserResponse,
    UserSettingsResponse,
    UserSettingsUpdate,
    VerifyPasswordResetCodeRequest,
    VerifyPasswordResetCodeResponse,
)
from app.services.email_service import send_password_reset_email
from app.services.pairing_identity import (
    ensure_pairing_identity,
    ensure_user_pairing_code,
    pairing_identity_fields,
)
from app.services.social_auth import OAuthProfile, SocialAuthService

MODE_TO_ROLE = {
    "blind": ROLE_CLIENT_BLIND,
    "low_vision": ROLE_CLIENT_LOW_VISION,
    "assistant": ROLE_ASSISTANT,
}

ROLE_TO_MODE = {
    ROLE_CLIENT_BLIND: "blind",
    ROLE_CLIENT_LOW_VISION: "low_vision",
    ROLE_ASSISTANT: "assistant",
}

PASSWORD_RESET_TOKEN_TYPE = "password_reset"


class AuthService:
    def __init__(
        self,
        *,
        db: AsyncSession,
        user_repository: UserRepository | None = None,
        social_auth_service: SocialAuthService | None = None,
    ) -> None:
        self.db = db
        self.user_repository = user_repository or UserRepository(db)
        self.social_auth_service = social_auth_service or SocialAuthService()
        self.settings = get_settings()

    def _mode_for_user(self, user: User, fallback_mode: str | None = None) -> str:
        if fallback_mode:
            return fallback_mode
        return ROLE_TO_MODE.get(user.role, "blind")

    def _build_token_response(self, user: User, fallback_mode: str | None = None) -> TokenResponse:
        mode = self._mode_for_user(user, fallback_mode)
        access = create_access_token(
            user.id,
            {
                "role": user.role,
                "language": user.language,
                "mode": mode,
            },
        )
        refresh = create_refresh_token(user.id)
        if not access or not refresh:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Unable to create authentication tokens",
            )
        return TokenResponse(
            access_token=access,
            refresh_token=refresh,
            role=user.role,
            language=user.language,
            mode=mode,
        )

    @staticmethod
    def _normalize_email(email: str) -> str:
        return str(email).strip().lower()

    @staticmethod
    def _utcnow() -> datetime:
        return datetime.now(timezone.utc)

    async def _get_required_user(self, user_id: UUID) -> User:
        user = await self.user_repository.get_by_id(
            user_id,
            include_settings=True,
            include_permission_status=True,
            include_emergency_contacts=True,
        )
        if not user:
            raise HTTPException(status_code=404, detail="User not found")
        return user

    async def _hydrate_user_profile(self, user: User) -> User:
        expected_mode = ROLE_TO_MODE.get(user.role, "blind")
        await self.user_repository.ensure_settings(
            user,
            language=user.language,
            mode=expected_mode,
        )
        await self.user_repository.ensure_permission_status(user)
        pairings = await ensure_pairing_identity(self.db, user)
        for key, value in pairing_identity_fields(user, pairings).items():
            setattr(user, key, value)
        return user

    def _password_reset_detail(self) -> str:
        return "If the account exists, a verification code will be sent."

    def _generate_password_reset_code(self) -> str:
        return f"{secrets.randbelow(1_000_000):06d}"

    def _create_password_reset_token(self, challenge: PasswordResetChallenge) -> str:
        expire_at = min(
            challenge.expires_at,
            self._utcnow() + timedelta(minutes=self.settings.PASSWORD_RESET_CODE_TTL_MINUTES),
        )
        return create_access_token(
            challenge.user_id,
            {
                "type": PASSWORD_RESET_TOKEN_TYPE,
                "challenge_id": str(challenge.id),
                "email": challenge.email,
                "exp": expire_at,
            },
        )

    def _decode_password_reset_token(self, reset_token: str) -> tuple[UUID, UUID]:
        payload = decode_token(reset_token)
        if payload.get("type") != PASSWORD_RESET_TOKEN_TYPE:
            raise HTTPException(status_code=401, detail="Invalid reset token")

        challenge_id_raw = payload.get("challenge_id")
        if challenge_id_raw is None:
            raise HTTPException(status_code=401, detail="Invalid reset token")

        try:
            challenge_id = UUID(str(challenge_id_raw))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=401, detail="Invalid reset token") from exc

        return get_token_subject_uuid(payload), challenge_id

    async def register(self, body: RegisterRequest) -> TokenResponse:
        email = self._normalize_email(str(body.email))
        if await self.user_repository.email_exists(email):
            raise HTTPException(status_code=409, detail="Email already registered")

        full_name = body.full_name.strip()
        if not full_name:
            raise HTTPException(status_code=422, detail="Full name is required")

        user = User(
            email=email,
            hashed_password=hash_password(body.password),
            full_name=full_name,
            role=MODE_TO_ROLE[body.mode],
            language=body.language,
        )
        await self.user_repository.add(user)
        await ensure_user_pairing_code(self.db, user)
        await self.user_repository.ensure_settings(
            user,
            language=body.language,
            mode=body.mode,
        )
        await self.user_repository.ensure_permission_status(user)
        return self._build_token_response(user, body.mode)

    async def login(self, body: LoginRequest) -> TokenResponse:
        email = self._normalize_email(str(body.email))
        user = await self.user_repository.get_by_email(email)

        if not user or not verify_password(body.password, user.hashed_password):
            raise HTTPException(status_code=401, detail="Invalid email or password")

        if not user.is_active:
            raise HTTPException(status_code=403, detail="Account is disabled")

        return self._build_token_response(user)

    async def forgot_password(
        self,
        body: ForgotPasswordRequest,
        *,
        requested_from_ip: str | None = None,
    ) -> ForgotPasswordResponse:
        email = self._normalize_email(str(body.email))
        now = self._utcnow()
        window_start = now - timedelta(minutes=self.settings.PASSWORD_RESET_RATE_LIMIT_WINDOW_MINUTES)

        email_request_count = await self.user_repository.count_recent_password_reset_requests(
            email=email,
            created_after=window_start,
        )
        ip_request_count = 0
        if requested_from_ip:
            ip_request_count = await self.user_repository.count_recent_password_reset_requests(
                requested_from_ip=requested_from_ip,
                created_after=window_start,
            )

        if (
            email_request_count >= self.settings.PASSWORD_RESET_MAX_REQUESTS_PER_WINDOW
            or ip_request_count >= (self.settings.PASSWORD_RESET_MAX_REQUESTS_PER_WINDOW * 2)
        ):
            raise HTTPException(
                status_code=429,
                detail="Too many reset attempts. Please wait before trying again.",
            )

        latest_challenge = await self.user_repository.get_latest_password_reset_challenge(email)
        if latest_challenge and latest_challenge.resend_available_at > now:
            retry_after = int((latest_challenge.resend_available_at - now).total_seconds())
            return ForgotPasswordResponse(
                accepted=True,
                detail=self._password_reset_detail(),
                retry_after_seconds=max(retry_after, 1),
            )

        user = await self.user_repository.get_by_email(email)
        code: str | None = None
        code_hash: str | None = None

        if user and user.is_active:
            code = self._generate_password_reset_code()
            code_hash = hash_password(code)

        challenge = PasswordResetChallenge(
            user_id=user.id if user else None,
            email=email,
            code_hash=code_hash,
            requested_from_ip=requested_from_ip,
            expires_at=now + timedelta(minutes=self.settings.PASSWORD_RESET_CODE_TTL_MINUTES),
            resend_available_at=now
            + timedelta(seconds=self.settings.PASSWORD_RESET_RESEND_COOLDOWN_SECONDS),
        )
        await self.user_repository.add_password_reset_challenge(challenge)

        if user and code:
            sent = await send_password_reset_email(
                to_email=email,
                code=code,
                expires_in_minutes=self.settings.PASSWORD_RESET_CODE_TTL_MINUTES,
            )
            if sent is False:
                raise HTTPException(
                    status_code=503,
                    detail="Password reset email is unavailable right now.",
                )

        return ForgotPasswordResponse(detail=self._password_reset_detail())

    async def verify_password_reset_code(
        self,
        body: VerifyPasswordResetCodeRequest,
    ) -> VerifyPasswordResetCodeResponse:
        email = self._normalize_email(str(body.email))
        challenge = await self.user_repository.get_latest_password_reset_challenge(email)
        now = self._utcnow()

        if not challenge or not challenge.code_hash or not challenge.user_id:
            raise HTTPException(status_code=400, detail="Invalid verification code")

        if challenge.consumed_at:
            raise HTTPException(status_code=400, detail="Verification code already used")

        if challenge.expires_at <= now:
            raise HTTPException(status_code=410, detail="Verification code expired")

        if challenge.invalid_attempts >= self.settings.PASSWORD_RESET_MAX_VERIFY_ATTEMPTS:
            raise HTTPException(status_code=429, detail="Too many invalid verification attempts")

        normalized_code = body.code.strip()
        if not verify_password(normalized_code, challenge.code_hash):
            challenge.invalid_attempts += 1
            if challenge.invalid_attempts >= self.settings.PASSWORD_RESET_MAX_VERIFY_ATTEMPTS:
                challenge.consumed_at = now
            await self.user_repository.flush()
            raise HTTPException(status_code=400, detail="Invalid verification code")

        challenge.verified_at = now
        await self.user_repository.flush()

        return VerifyPasswordResetCodeResponse(
            detail="Verification code accepted.",
            reset_token=self._create_password_reset_token(challenge),
        )

    async def reset_password(self, body: ResetPasswordRequest) -> ResetPasswordResponse:
        user_id, challenge_id = self._decode_password_reset_token(body.reset_token)
        challenge = await self.user_repository.get_password_reset_challenge(challenge_id)
        now = self._utcnow()

        if not challenge or challenge.user_id != user_id:
            raise HTTPException(status_code=401, detail="Invalid reset token")

        if challenge.consumed_at:
            raise HTTPException(status_code=400, detail="Password reset already completed")

        if challenge.expires_at <= now:
            raise HTTPException(status_code=410, detail="Verification code expired")

        if not challenge.verified_at:
            raise HTTPException(status_code=400, detail="Verification code has not been validated")

        user = await self.user_repository.get_by_id(user_id)
        if not user or not user.is_active:
            raise HTTPException(status_code=404, detail="User not found")

        user.hashed_password = hash_password(body.password)
        challenge.consumed_at = now
        await self.user_repository.flush()
        return ResetPasswordResponse(detail="Password updated successfully.")

    async def get_social_authorization_url(
        self,
        *,
        provider: str,
        callback_url: str,
        app_redirect_url: str,
        language: str,
        mode: str,
    ) -> str:
        return self.social_auth_service.build_authorization_url(
            provider=provider,
            callback_url=callback_url,
            app_redirect_url=app_redirect_url,
            language=language,
            mode=mode,
        )

    async def complete_social_auth(
        self,
        *,
        provider: str,
        code: str,
        state_token: str,
        callback_url: str,
    ) -> tuple[TokenResponse, str]:
        state_payload = self.social_auth_service.decode_state(provider, state_token)
        profile = await self.social_auth_service.exchange_code_for_profile(
            provider=provider,
            code=code,
            callback_url=callback_url,
        )
        user, fallback_mode = await self._resolve_user_from_oauth_profile(
            profile=profile,
            requested_language=str(state_payload.get("language") or "en"),
            requested_mode=str(state_payload.get("mode") or "blind"),
        )
        return self._build_token_response(user, fallback_mode), state_payload["app_redirect_url"]

    async def complete_google_native_auth(self, body: GoogleNativeAuthRequest) -> TokenResponse:
        profile = await self.social_auth_service.verify_google_id_token(
            id_token=body.id_token,
            full_name_hint=body.full_name,
            picture_hint=body.photo_url,
        )
        user, fallback_mode = await self._resolve_user_from_oauth_profile(
            profile=profile,
            requested_language=body.language,
            requested_mode=body.mode,
        )
        return self._build_token_response(user, fallback_mode)

    def _should_update_user_name_from_oauth(self, user: User, profile: OAuthProfile) -> bool:
        if not profile.full_name:
            return False

        normalized_current = user.full_name.strip()
        fallback_names = {
            "",
            "VisioGuard User",
            user.email.split("@", 1)[0].strip(),
        }
        return normalized_current in fallback_names

    def _apply_oauth_profile_to_user(self, user: User, profile: OAuthProfile) -> None:
        if self._should_update_user_name_from_oauth(user, profile):
            user.full_name = profile.full_name.strip() or user.full_name

        if profile.picture:
            user.avatar_url = profile.picture

    async def _resolve_user_from_oauth_profile(
        self,
        *,
        profile: OAuthProfile,
        requested_language: str,
        requested_mode: str,
    ) -> tuple[User, str | None]:
        if not profile.subject:
            raise HTTPException(status_code=401, detail="Social account is missing a subject")

        identity = await self.user_repository.get_oauth_identity(profile.provider, profile.subject)
        if identity:
            user = await self.user_repository.get_by_id(identity.user_id)
            if not user:
                raise HTTPException(status_code=404, detail="Linked social account is unavailable")
            if not user.is_active:
                raise HTTPException(status_code=403, detail="Account is disabled")

            self._apply_oauth_profile_to_user(user, profile)
            identity.provider_email = profile.email
            identity.email_verified = profile.email_verified
            await self.user_repository.flush()
            return user, None

        user: User | None = None
        if profile.email and profile.email_verified:
            user = await self.user_repository.get_by_email(profile.email)

        fallback_mode: str | None = None
        if not user:
            if not profile.email:
                raise HTTPException(
                    status_code=400,
                    detail="This social account does not provide an email address.",
                )

            display_name = (profile.full_name or profile.email.split("@", 1)[0]).strip()
            user = User(
                email=profile.email,
                hashed_password=hash_password(secrets.token_urlsafe(32)),
                full_name=display_name or "VisioGuard User",
                avatar_url=profile.picture,
                role=MODE_TO_ROLE.get(requested_mode, ROLE_CLIENT_BLIND),
                language=requested_language if requested_language in {"fr", "en", "ar"} else "en",
            )
            await self.user_repository.add(user)
            await ensure_user_pairing_code(self.db, user)
            await self.user_repository.ensure_settings(
                user,
                language=user.language,
                mode=self._mode_for_user(user, requested_mode),
            )
            await self.user_repository.ensure_permission_status(user)
            fallback_mode = requested_mode
        elif not user.is_active:
            raise HTTPException(status_code=403, detail="Account is disabled")
        else:
            self._apply_oauth_profile_to_user(user, profile)

        identity = OAuthIdentity(
            user_id=user.id,
            provider=profile.provider,
            provider_subject=profile.subject,
            provider_email=profile.email,
            email_verified=profile.email_verified,
        )
        await self.user_repository.add_oauth_identity(identity)
        return user, fallback_mode

    async def refresh_token(self, body: RefreshRequest) -> TokenResponse:
        payload = decode_token(body.refresh_token)
        if payload.get("type") != "refresh":
            raise HTTPException(status_code=401, detail="Invalid token type")

        user_id = get_token_subject_uuid(payload)
        user = await self.user_repository.get_by_id(user_id)
        if not user or not user.is_active:
            raise HTTPException(status_code=401, detail="Account is unavailable")

        return self._build_token_response(user)

    async def get_profile(self, user_id: UUID) -> UserResponse:
        user = await self._get_required_user(user_id)
        return await self._hydrate_user_profile(user)

    async def update_profile(self, user_id: UUID, body: ProfileUpdateRequest) -> UserResponse:
        user = await self._get_required_user(user_id)
        settings = await self.user_repository.ensure_settings(
            user,
            language=user.language,
            mode=ROLE_TO_MODE.get(user.role, "blind"),
        )
        await self.user_repository.ensure_permission_status(user)

        if body.full_name is not None:
            user.full_name = body.full_name
        if body.language is not None:
            user.language = body.language
            settings.language = body.language

        await self.user_repository.flush()
        refreshed_user = await self._get_required_user(user_id)
        return await self._hydrate_user_profile(refreshed_user)

    async def get_permissions(self, user_id: UUID) -> PermissionStatusResponse:
        user = await self._get_required_user(user_id)
        return await self.user_repository.ensure_permission_status(user)

    async def update_permissions(
        self,
        user_id: UUID,
        body: PermissionStatusUpdate,
    ) -> PermissionStatusResponse:
        user = await self._get_required_user(user_id)
        permission_status = await self.user_repository.ensure_permission_status(user)

        for key, value in body.model_dump(exclude_unset=True).items():
            setattr(permission_status, key, value)

        await self.user_repository.flush()
        return permission_status

    async def update_preferences(
        self,
        user_id: UUID,
        body: UserSettingsUpdate,
    ) -> UserSettingsResponse:
        user = await self._get_required_user(user_id)
        settings = await self.user_repository.ensure_settings(
            user,
            language=user.language,
            mode=ROLE_TO_MODE.get(user.role, "blind"),
        )

        update_data = body.model_dump(exclude_unset=True)
        for key, value in update_data.items():
            setattr(settings, key, value)
        settings.mode = ROLE_TO_MODE.get(user.role, settings.mode)

        if "language" in update_data:
            user.language = settings.language

        await self.user_repository.flush()
        return settings

    async def delete_account(self, user_id: UUID) -> None:
        user = await self.user_repository.get_by_id(user_id)
        if not user:
            raise HTTPException(status_code=404, detail="User not found")
        await self.user_repository.delete(user)


def get_auth_service_dependency(db: AsyncSession = Depends(get_db)) -> AuthService:
    return AuthService(db=db)
