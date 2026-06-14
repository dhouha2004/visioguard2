from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.security import get_current_user_id
from app.models.models import BLIND_ROLES, AssistantPairing, User
from app.schemas.schemas import (
    PairingAcceptRequest,
    PairingInviteResponse,
    PairingStatusResponse,
    PairingUnlinkResponse,
)
from app.services.pairing_identity import ensure_user_pairing_code
from app.services.pairing_service import (
    PairingServiceError,
    create_pairing_connection,
    unlink_specific_pairing,
    unlink_user_pairings,
)

router = APIRouter(prefix="/pairing", tags=["pairing"])


async def _get_user(db: AsyncSession, user_id: str) -> User:
    result = await db.execute(select(User).where(User.id == UUID(user_id)))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user


def _pairing_response(
    pairing: AssistantPairing,
    *,
    include_pairing_code: bool = False,
) -> PairingStatusResponse:
    shared_code = pairing.blind_user.pairing_code if pairing.blind_user else pairing.invite_code

    return PairingStatusResponse(
        id=pairing.id,
        blind_user_id=pairing.blind_user_id,
        assistant_user_id=pairing.assistant_user_id,
        status=pairing.status,
        created_at=pairing.created_at,
        accepted_at=pairing.accepted_at,
        expires_at=pairing.expires_at,
        blind_user_name=pairing.blind_user.full_name if pairing.blind_user else None,
        assistant_user_name=pairing.assistant_user.full_name if pairing.assistant_user else None,
        invite_code=shared_code if include_pairing_code else None,
        pairing_code=shared_code if include_pairing_code else None,
    )


@router.post("/invite", response_model=PairingInviteResponse, status_code=201)
async def create_invite(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    user = await _get_user(db, user_id)
    if user.role not in BLIND_ROLES:
        raise HTTPException(
            status_code=403,
            detail="Only blind or low-vision users can share a pairing code",
        )

    pairing_code = await ensure_user_pairing_code(db, user)
    if not pairing_code:
        raise HTTPException(status_code=500, detail="Pairing code unavailable")

    return PairingInviteResponse(
        pairing_code=pairing_code,
        invite_code=pairing_code,
        blind_user_id=user.id,
        expires_at=user.pairing_code_expires_at,
    )


@router.post("/accept", response_model=PairingStatusResponse)
async def accept_invite(
    body: PairingAcceptRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    user = await _get_user(db, user_id)
    try:
        pairing = await create_pairing_connection(db, user, body.pairing_code)
    except PairingServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    response = _pairing_response(pairing)
    try:
        from app.api.websocket import broadcast_to_user

        payload = response.model_dump(mode="json")
        await broadcast_to_user(str(pairing.blind_user_id), {
            "type": "pairing.activated",
            "pairing": payload,
        })
        await broadcast_to_user(user_id, {
            "type": "pairing.activated",
            "pairing": payload,
        })
    except Exception:
        pass

    return response


@router.post("/link", response_model=PairingStatusResponse)
async def link_pairing(
    body: PairingAcceptRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await accept_invite(body=body, user_id=user_id, db=db)


@router.get("/status", response_model=list[PairingStatusResponse])
async def get_pairings(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    uid = UUID(user_id)
    result = await db.execute(
        select(AssistantPairing)
        .options(
            selectinload(AssistantPairing.blind_user),
            selectinload(AssistantPairing.assistant_user),
        )
        .where(
            or_(
                AssistantPairing.blind_user_id == uid,
                AssistantPairing.assistant_user_id == uid,
            )
        )
        .order_by(AssistantPairing.created_at.desc())
    )
    pairings = result.scalars().all()
    return [
        _pairing_response(
            pairing,
            include_pairing_code=(
                pairing.blind_user_id == uid and pairing.status == "active"
            ),
        )
        for pairing in pairings
    ]


@router.delete("/unlink", response_model=PairingUnlinkResponse)
async def unlink_pairing(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    user = await _get_user(db, user_id)

    try:
        pairings, assistant_user_ids = await unlink_user_pairings(db, user)
    except PairingServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    if not pairings:
        return PairingUnlinkResponse(unlinked=True, count=0, pairings=[])

    responses = [_pairing_response(pairing) for pairing in pairings]
    try:
        from app.api.websocket import broadcast_to_user

        for pairing, response in zip(pairings, responses):
            payload = response.model_dump(mode="json")
            await broadcast_to_user(str(response.blind_user_id), {
                "type": "pairing.unlinked",
                "pairing": payload,
            })
            assistant_user_id = assistant_user_ids.get(pairing.id)
            if assistant_user_id:
                await broadcast_to_user(str(assistant_user_id), {
                    "type": "pairing.unlinked",
                    "pairing": payload,
                })
    except Exception:
        pass

    return PairingUnlinkResponse(
        unlinked=True,
        count=len(responses),
        pairings=responses,
    )


@router.delete("/{pairing_id}", response_model=PairingUnlinkResponse)
async def unlink_pairing_by_id(
    pairing_id: UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    user = await _get_user(db, user_id)

    try:
        pairings, assistant_user_ids = await unlink_specific_pairing(db, user, pairing_id)
    except PairingServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    responses = [_pairing_response(pairing) for pairing in pairings]
    try:
        from app.api.websocket import broadcast_to_user

        for pairing, response in zip(pairings, responses):
            payload = response.model_dump(mode="json")
            await broadcast_to_user(str(response.blind_user_id), {
                "type": "pairing.unlinked",
                "pairing": payload,
            })
            assistant_user_id = assistant_user_ids.get(pairing.id)
            if assistant_user_id:
                await broadcast_to_user(str(assistant_user_id), {
                    "type": "pairing.unlinked",
                    "pairing": payload,
                })
    except Exception:
        pass

    return PairingUnlinkResponse(
        unlinked=True,
        count=len(responses),
        pairings=responses,
    )
