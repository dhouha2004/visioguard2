from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Sequence
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.models import (
    BLIND_ROLES,
    PAIRING_STATUS_ACTIVE,
    ROLE_ASSISTANT,
    AssistantPairing,
    User,
)

PAIRING_CODE_LENGTH = 6
PAIRING_CODE_MAX_ATTEMPTS = 50
PAIRING_CODE_SPACE = 10**PAIRING_CODE_LENGTH
PAIRING_RECORD_TTL_DAYS = 3650


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def pairing_record_expires_at() -> datetime:
    return utcnow() + timedelta(days=PAIRING_RECORD_TTL_DAYS)


def normalize_pairing_code(value: str | None) -> str | None:
    if not value:
        return None

    candidate = "".join(ch for ch in value if ch.isdigit())
    if len(candidate) != PAIRING_CODE_LENGTH:
        return None

    return candidate


def is_pairing_code(value: str | None) -> bool:
    return normalize_pairing_code(value) is not None


def pairing_code_has_expired(user: User) -> bool:
    expires_at = user.pairing_code_expires_at
    return expires_at is not None and expires_at <= utcnow()


def generate_pairing_code_candidate() -> str:
    return f"{secrets.randbelow(PAIRING_CODE_SPACE):0{PAIRING_CODE_LENGTH}d}"


async def generate_unique_pairing_code(db: AsyncSession) -> str:
    for _ in range(PAIRING_CODE_MAX_ATTEMPTS):
        code = generate_pairing_code_candidate()
        existing_user = await db.execute(select(User.id).where(User.pairing_code == code))
        existing_pairing = await db.execute(
            select(AssistantPairing.id).where(AssistantPairing.invite_code == code).limit(1)
        )
        if not existing_user.scalar_one_or_none() and not existing_pairing.scalars().first():
            return code

    raise RuntimeError("Could not generate pairing code")


async def _clear_pairing_code(db: AsyncSession, user: User) -> None:
    if user.pairing_code is None and user.pairing_code_expires_at is None:
        return

    user.pairing_code = None
    user.pairing_code_expires_at = None
    await db.flush()


async def ensure_user_pairing_code(
    db: AsyncSession,
    user: User,
) -> str | None:
    if user.role not in BLIND_ROLES:
        await _clear_pairing_code(db, user)
        return None

    existing_code = normalize_pairing_code(user.pairing_code)
    if existing_code and not pairing_code_has_expired(user):
        if user.pairing_code != existing_code:
            user.pairing_code = existing_code
            await db.flush()
        return existing_code

    user.pairing_code = None
    user.pairing_code_expires_at = None

    for _ in range(PAIRING_CODE_MAX_ATTEMPTS):
        code = await generate_unique_pairing_code(db)
        try:
            async with db.begin_nested():
                user.pairing_code = code
                user.pairing_code_expires_at = None
                await db.flush()
            return code
        except IntegrityError:
            user.pairing_code = None
            user.pairing_code_expires_at = None

    raise RuntimeError("Could not assign a unique pairing code")


async def get_blind_user_by_pairing_code(
    db: AsyncSession,
    pairing_code: str,
) -> User | None:
    result = await db.execute(
        select(User).where(
            User.pairing_code == pairing_code,
            User.role.in_(list(BLIND_ROLES)),
        )
    )
    return result.scalar_one_or_none()


async def get_active_blind_pairing(
    db: AsyncSession,
    blind_user_id: UUID,
) -> AssistantPairing | None:
    pairings = await list_active_blind_pairings(db, blind_user_id)
    return pairings[0] if pairings else None


async def list_active_blind_pairings(
    db: AsyncSession,
    blind_user_id: UUID,
) -> list[AssistantPairing]:
    result = await db.execute(
        select(AssistantPairing)
        .options(
            selectinload(AssistantPairing.blind_user),
            selectinload(AssistantPairing.assistant_user),
        )
        .where(
            AssistantPairing.blind_user_id == blind_user_id,
            AssistantPairing.status == PAIRING_STATUS_ACTIVE,
        )
        .order_by(AssistantPairing.accepted_at.desc(), AssistantPairing.created_at.desc())
    )
    return result.scalars().all()


async def get_active_assistant_pairing(
    db: AsyncSession,
    assistant_user_id: UUID,
) -> AssistantPairing | None:
    pairings = await list_active_assistant_pairings(db, assistant_user_id)
    return pairings[0] if pairings else None


async def list_active_assistant_pairings(
    db: AsyncSession,
    assistant_user_id: UUID,
) -> list[AssistantPairing]:
    result = await db.execute(
        select(AssistantPairing)
        .options(
            selectinload(AssistantPairing.blind_user),
            selectinload(AssistantPairing.assistant_user),
        )
        .where(
            AssistantPairing.assistant_user_id == assistant_user_id,
            AssistantPairing.status == PAIRING_STATUS_ACTIVE,
        )
        .order_by(AssistantPairing.accepted_at.desc(), AssistantPairing.created_at.desc())
    )
    return result.scalars().all()


async def list_active_pairings_for_user(
    db: AsyncSession,
    user: User,
) -> list[AssistantPairing]:
    if user.role in BLIND_ROLES:
        return await list_active_blind_pairings(db, user.id)
    if user.role == ROLE_ASSISTANT:
        return await list_active_assistant_pairings(db, user.id)
    return []


async def ensure_pairing_identity(
    db: AsyncSession,
    user: User,
) -> list[AssistantPairing]:
    await ensure_user_pairing_code(db, user)
    return await list_active_pairings_for_user(db, user)


def pairing_identity_fields(
    user: User,
    pairings: Sequence[AssistantPairing],
) -> dict[str, Any]:
    pairing_code = (
        normalize_pairing_code(user.pairing_code)
        if user.role in BLIND_ROLES and not pairing_code_has_expired(user)
        else None
    )

    if not pairings:
        return {
            "pairing_code": pairing_code,
            "connection_status": None,
            "assistant_id": None,
            "assistant_name": None,
            "paired_users": [],
        }

    primary_pairing = pairings[0]
    paired_users = []
    for pairing in pairings:
        counterpart = pairing.assistant_user if user.role in BLIND_ROLES else pairing.blind_user
        if not counterpart:
            continue
        paired_users.append(
            {
                "id": counterpart.id,
                "full_name": counterpart.full_name,
                "role": counterpart.role,
                "pairing_id": pairing.id,
                "pairing_status": pairing.status,
                "accepted_at": pairing.accepted_at,
            }
        )

    return {
        "pairing_code": pairing_code,
        "connection_status": "active",
        "assistant_id": (
            str(primary_pairing.assistant_user_id)
            if user.role in BLIND_ROLES and primary_pairing.assistant_user_id
            else None
        ),
        "assistant_name": (
            primary_pairing.assistant_user.full_name
            if user.role in BLIND_ROLES and primary_pairing.assistant_user
            else None
        ),
        "paired_users": paired_users,
    }
