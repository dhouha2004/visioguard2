from uuid import UUID

from fastapi import APIRouter, Depends

from app.core.security import get_current_user_uuid
from app.schemas.schemas import UserResponse, UserSettingsResponse, UserSettingsUpdate
from app.services.auth_service import AuthService, get_auth_service_dependency

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/me", response_model=UserResponse)
async def get_me(
    user_id: UUID = Depends(get_current_user_uuid),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.get_profile(user_id)


@router.patch("/me/settings", response_model=UserSettingsResponse)
async def update_settings(
    body: UserSettingsUpdate,
    user_id: UUID = Depends(get_current_user_uuid),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.update_preferences(user_id, body)


@router.delete("/me", status_code=204)
async def delete_account(
    user_id: UUID = Depends(get_current_user_uuid),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    await auth_service.delete_account(user_id)
