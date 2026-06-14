from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.sql import Select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.models import OAuthIdentity, PasswordResetChallenge, PermissionStatus, User, UserSettings


class UserRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    def _load_options(
        self,
        *,
        include_settings: bool = False,
        include_permission_status: bool = False,
        include_emergency_contacts: bool = False,
    ) -> list:
        options: list = []
        if include_settings:
            options.append(selectinload(User.settings))
        if include_permission_status:
            options.append(selectinload(User.permission_status))
        if include_emergency_contacts:
            options.append(selectinload(User.emergency_contacts))
        return options

    async def get_by_id(
        self,
        user_id: UUID,
        *,
        include_settings: bool = False,
        include_permission_status: bool = False,
        include_emergency_contacts: bool = False,
    ) -> User | None:
        stmt = select(User).where(User.id == user_id)
        options = self._load_options(
            include_settings=include_settings,
            include_permission_status=include_permission_status,
            include_emergency_contacts=include_emergency_contacts,
        )
        if options:
            stmt = stmt.options(*options)

        result = await self.db.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_email(
        self,
        email: str,
        *,
        include_settings: bool = False,
        include_permission_status: bool = False,
        include_emergency_contacts: bool = False,
    ) -> User | None:
        stmt = select(User).where(User.email == email)
        options = self._load_options(
            include_settings=include_settings,
            include_permission_status=include_permission_status,
            include_emergency_contacts=include_emergency_contacts,
        )
        if options:
            stmt = stmt.options(*options)

        result = await self.db.execute(stmt)
        return result.scalar_one_or_none()

    async def email_exists(self, email: str) -> bool:
        result = await self.db.execute(select(User.id).where(User.email == email))
        return result.scalar_one_or_none() is not None

    async def add(self, user: User) -> User:
        self.db.add(user)
        await self.db.flush()
        return user

    async def add_password_reset_challenge(
        self,
        challenge: PasswordResetChallenge,
    ) -> PasswordResetChallenge:
        self.db.add(challenge)
        await self.db.flush()
        return challenge

    async def add_oauth_identity(self, identity: OAuthIdentity) -> OAuthIdentity:
        self.db.add(identity)
        await self.db.flush()
        return identity

    async def flush(self) -> None:
        await self.db.flush()

    async def delete(self, user: User) -> None:
        await self.db.delete(user)

    async def get_password_reset_challenge(
        self,
        challenge_id: UUID,
    ) -> PasswordResetChallenge | None:
        result = await self.db.execute(
            select(PasswordResetChallenge).where(PasswordResetChallenge.id == challenge_id)
        )
        return result.scalar_one_or_none()

    async def get_latest_password_reset_challenge(
        self,
        email: str,
    ) -> PasswordResetChallenge | None:
        stmt = (
            select(PasswordResetChallenge)
            .where(PasswordResetChallenge.email == email)
            .order_by(PasswordResetChallenge.created_at.desc())
            .limit(1)
        )
        result = await self.db.execute(stmt)
        return result.scalar_one_or_none()

    async def count_recent_password_reset_requests(
        self,
        *,
        email: str | None = None,
        requested_from_ip: str | None = None,
        created_after,
    ) -> int:
        stmt: Select = select(PasswordResetChallenge.id).where(
            PasswordResetChallenge.created_at >= created_after
        )
        if email:
            stmt = stmt.where(PasswordResetChallenge.email == email)
        if requested_from_ip:
            stmt = stmt.where(PasswordResetChallenge.requested_from_ip == requested_from_ip)

        result = await self.db.execute(stmt)
        return len(result.scalars().all())

    async def get_oauth_identity(
        self,
        provider: str,
        provider_subject: str,
    ) -> OAuthIdentity | None:
        result = await self.db.execute(
            select(OAuthIdentity).where(
                OAuthIdentity.provider == provider,
                OAuthIdentity.provider_subject == provider_subject,
            )
        )
        return result.scalar_one_or_none()

    async def ensure_settings(
        self,
        user: User,
        *,
        language: str | None = None,
        mode: str | None = None,
    ) -> UserSettings:
        expected_language = language or user.language
        expected_mode = mode or "blind"
        current_settings = user.__dict__.get("settings")

        if current_settings is not None:
            updated = False
            if current_settings.language != expected_language:
                current_settings.language = expected_language
                updated = True
            if current_settings.mode != expected_mode:
                current_settings.mode = expected_mode
                updated = True
            if updated:
                await self.flush()
            return current_settings

        settings = UserSettings(
            user_id=user.id,
            language=expected_language,
            mode=expected_mode,
        )
        self.db.add(settings)
        await self.db.flush()
        user.settings = settings
        return settings

    async def ensure_permission_status(self, user: User) -> PermissionStatus:
        current_permission_status = user.__dict__.get("permission_status")
        if current_permission_status is not None:
            return current_permission_status

        permission_status = PermissionStatus(user_id=user.id)
        self.db.add(permission_status)
        await self.db.flush()
        user.permission_status = permission_status
        return permission_status
