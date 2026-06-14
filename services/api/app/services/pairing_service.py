from __future__ import annotations

import logging
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.models import (
    BLIND_ROLES,
    CONNECTION_STATUS_ACTIVE,
    CONNECTION_STATUS_REVOKED,
    PAIRING_STATUS_ACTIVE,
    PAIRING_STATUS_UNLINKED,
    ROLE_ASSISTANT,
    AssistantPairing,
    Connection,
    User,
)
from app.services.pairing_identity import (
    ensure_user_pairing_code,
    get_blind_user_by_pairing_code,
    pairing_record_expires_at,
    pairing_code_has_expired,
)

logger = logging.getLogger(__name__)


class PairingServiceError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


async def load_pairing(db: AsyncSession, pairing_id: UUID) -> AssistantPairing | None:
    result = await db.execute(
        select(AssistantPairing)
        .options(
            selectinload(AssistantPairing.blind_user),
            selectinload(AssistantPairing.assistant_user),
        )
        .where(AssistantPairing.id == pairing_id)
    )
    return result.scalar_one_or_none()


async def get_active_pairing_between(
    db: AsyncSession,
    blind_user_id: UUID,
    assistant_user_id: UUID,
) -> AssistantPairing | None:
    result = await db.execute(
        select(AssistantPairing)
        .options(
            selectinload(AssistantPairing.blind_user),
            selectinload(AssistantPairing.assistant_user),
        )
        .where(
            AssistantPairing.blind_user_id == blind_user_id,
            AssistantPairing.assistant_user_id == assistant_user_id,
            AssistantPairing.status == PAIRING_STATUS_ACTIVE,
        )
        .order_by(AssistantPairing.accepted_at.desc())
    )
    return result.scalars().first()


def released_invite_code(pairing: AssistantPairing) -> str:
    return f"UNLINKED{pairing.id.hex[:12]}"


async def create_pairing_connection(
    db: AsyncSession,
    assistant_user: User,
    pairing_code: str,
) -> AssistantPairing:
    if assistant_user.role != ROLE_ASSISTANT:
        raise PairingServiceError(
            status_code=403,
            detail="Only assistant users can accept pairing codes",
        )

    await ensure_user_pairing_code(db, assistant_user)

    blind_user = await get_blind_user_by_pairing_code(db, pairing_code)
    if not blind_user or not blind_user.is_active:
        raise PairingServiceError(status_code=404, detail="Invalid pairing code")
    if pairing_code_has_expired(blind_user):
        raise PairingServiceError(status_code=410, detail="Pairing code has expired")
    if blind_user.id == assistant_user.id:
        raise PairingServiceError(status_code=400, detail="Cannot pair with yourself")

    existing_pair = await get_active_pairing_between(
        db,
        blind_user.id,
        assistant_user.id,
    )
    if existing_pair:
        return existing_pair

    now = datetime.now(timezone.utc)
    pairing = AssistantPairing(
        blind_user_id=blind_user.id,
        assistant_user_id=assistant_user.id,
        invite_code=pairing_code,
        status=PAIRING_STATUS_ACTIVE,
        accepted_at=now,
        expires_at=pairing_record_expires_at(),
    )
    db.add(pairing)

    connection = Connection(
        blind_user_id=blind_user.id,
        assistant_user_id=assistant_user.id,
        source_pairing=pairing,
        status=CONNECTION_STATUS_ACTIVE,
    )
    db.add(connection)

    try:
        await db.flush()
    except IntegrityError as exc:
        message = str(getattr(exc, "orig", exc)).lower()
        logger.exception(
            "Pairing creation failed for blind_user_id=%s assistant_user_id=%s pairing_code=%s",
            blind_user.id,
            assistant_user.id,
            pairing_code,
        )
        if "unique constraint failed" in message or "duplicate key value violates unique constraint" in message:
            raise PairingServiceError(
                status_code=409,
                detail="This assistant is already paired with this user.",
            ) from exc
        raise PairingServiceError(
            status_code=500,
            detail="Pairing could not be completed because of a server configuration issue.",
        ) from exc

    loaded_pairing = await load_pairing(db, pairing.id)
    if not loaded_pairing:
        raise PairingServiceError(status_code=500, detail="Pairing could not be loaded")
    return loaded_pairing


async def unlink_user_pairings(
    db: AsyncSession,
    user: User,
) -> tuple[list[AssistantPairing], dict[UUID, UUID | None]]:
    if user.role == ROLE_ASSISTANT:
        pairing_filter = AssistantPairing.assistant_user_id == user.id
    elif user.role in BLIND_ROLES:
        pairing_filter = AssistantPairing.blind_user_id == user.id
    else:
        raise PairingServiceError(
            status_code=403,
            detail="Only paired users can unlink pairings",
        )

    result = await db.execute(
        select(AssistantPairing)
        .options(
            selectinload(AssistantPairing.blind_user),
            selectinload(AssistantPairing.assistant_user),
        )
        .where(
            pairing_filter,
            AssistantPairing.status == PAIRING_STATUS_ACTIVE,
        )
        .order_by(AssistantPairing.accepted_at.desc())
    )
    pairings = result.scalars().all()
    if not pairings:
        return [], {}

    return await _unlink_loaded_pairings(db, pairings)


async def unlink_specific_pairing(
    db: AsyncSession,
    user: User,
    pairing_id: UUID,
) -> tuple[list[AssistantPairing], dict[UUID, UUID | None]]:
    if user.role == ROLE_ASSISTANT:
        pairing_filter = AssistantPairing.assistant_user_id == user.id
    elif user.role in BLIND_ROLES:
        pairing_filter = AssistantPairing.blind_user_id == user.id
    else:
        raise PairingServiceError(
            status_code=403,
            detail="Only paired users can unlink pairings",
        )

    result = await db.execute(
        select(AssistantPairing)
        .options(
            selectinload(AssistantPairing.blind_user),
            selectinload(AssistantPairing.assistant_user),
        )
        .where(
            AssistantPairing.id == pairing_id,
            pairing_filter,
            AssistantPairing.status == PAIRING_STATUS_ACTIVE,
        )
    )
    pairing = result.scalar_one_or_none()
    if pairing is None:
        raise PairingServiceError(status_code=404, detail="Pairing not found")

    return await _unlink_loaded_pairings(db, [pairing])


async def _unlink_loaded_pairings(
    db: AsyncSession,
    pairings: list[AssistantPairing],
) -> tuple[list[AssistantPairing], dict[UUID, UUID | None]]:
    if not pairings:
        return [], {}

    now = datetime.now(timezone.utc)
    assistant_user_ids = {
        pairing.id: pairing.assistant_user_id for pairing in pairings
    }
    pairing_ids = [pairing.id for pairing in pairings]

    for pairing in pairings:
        pairing.status = PAIRING_STATUS_UNLINKED
        pairing.invite_code = released_invite_code(pairing)
        pairing.assistant_user_id = None
        pairing.assistant_user = None
        pairing.expires_at = now

    connection_matchers = []
    if pairing_ids:
        connection_matchers.append(Connection.source_pairing_id.in_(pairing_ids))

    pair_filters = []
    for pairing in pairings:
        assistant_user_id = assistant_user_ids.get(pairing.id)
        if not assistant_user_id:
            continue
        pair_filters.append(
            and_(
                Connection.blind_user_id == pairing.blind_user_id,
                Connection.assistant_user_id == assistant_user_id,
            )
        )
    if pair_filters:
        connection_matchers.append(or_(*pair_filters))

    if connection_matchers:
        connection_result = await db.execute(
            select(Connection).where(
                Connection.status == CONNECTION_STATUS_ACTIVE,
                or_(*connection_matchers),
            )
        )
        for connection in connection_result.scalars().all():
            connection.status = CONNECTION_STATUS_REVOKED
            connection.revoked_at = now

    await db.flush()
    return pairings, assistant_user_ids
