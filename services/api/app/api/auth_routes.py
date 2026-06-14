from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, status
from fastapi.responses import RedirectResponse

from app.core.security import get_current_user_uuid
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
from app.services.auth_service import AuthService, get_auth_service_dependency
from app.services.social_auth import get_social_auth_config_status

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
@router.post("/signup", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
async def register(
    body: RegisterRequest,
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.register(body)


@router.post("/login", response_model=TokenResponse, status_code=status.HTTP_200_OK)
async def login(
    body: LoginRequest,
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.login(body)


@router.post(
    "/forgot-password",
    response_model=ForgotPasswordResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def forgot_password(
    body: ForgotPasswordRequest,
    request: Request,
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    client_host = request.client.host if request.client else None
    return await auth_service.forgot_password(body, requested_from_ip=client_host)


@router.post(
    "/forgot-password/verify",
    response_model=VerifyPasswordResetCodeResponse,
    status_code=status.HTTP_200_OK,
)
async def verify_forgot_password_code(
    body: VerifyPasswordResetCodeRequest,
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.verify_password_reset_code(body)


@router.post(
    "/forgot-password/reset",
    response_model=ResetPasswordResponse,
    status_code=status.HTTP_200_OK,
)
async def reset_password(
    body: ResetPasswordRequest,
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.reset_password(body)


@router.get("/oauth/providers", status_code=status.HTTP_200_OK)
async def oauth_provider_status():
    return get_social_auth_config_status()


@router.post("/oauth/google/native", response_model=TokenResponse, status_code=status.HTTP_200_OK)
async def google_native_sign_in(
    body: GoogleNativeAuthRequest,
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.complete_google_native_auth(body)


@router.get("/oauth/{provider}/start", status_code=status.HTTP_302_FOUND)
async def oauth_start(
    provider: str,
    request: Request,
    app_redirect: str = Query(default="visioguard://auth/callback"),
    language: str = Query(default="en"),
    mode: str = Query(default="blind"),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    callback_url = str(request.base_url).rstrip("/") + f"/auth/oauth/{provider}/callback"
    try:
        authorization_url = await auth_service.get_social_authorization_url(
            provider=provider,
            callback_url=callback_url,
            app_redirect_url=app_redirect,
            language=language,
            mode=mode,
        )
    except Exception as exc:
        message = getattr(exc, "detail", None) or str(exc) or "Authentication failed"
        safe_redirect = app_redirect if app_redirect.startswith("visioguard://") else "visioguard://auth/callback"
        redirect_url = auth_service.social_auth_service.build_error_redirect(safe_redirect, message)
        return RedirectResponse(url=redirect_url, status_code=status.HTTP_302_FOUND)

    return RedirectResponse(url=authorization_url, status_code=status.HTTP_302_FOUND)


@router.get("/oauth/{provider}/callback", status_code=status.HTTP_302_FOUND)
async def oauth_callback(
    provider: str,
    request: Request,
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    callback_url = str(request.base_url).rstrip("/") + f"/auth/oauth/{provider}/callback"
    default_app_redirect = "visioguard://auth/callback"

    if not state:
        return RedirectResponse(
            url=f"{default_app_redirect}?error=Missing%20authentication%20state",
            status_code=status.HTTP_302_FOUND,
        )

    try:
        state_payload = auth_service.social_auth_service.decode_state(provider, state)
        app_redirect_url = state_payload["app_redirect_url"]
    except Exception as exc:
        message = getattr(exc, "detail", None) or str(exc) or "Authentication failed"
        return RedirectResponse(
            url=f"{default_app_redirect}?error={message.replace(' ', '%20')}",
            status_code=status.HTTP_302_FOUND,
        )

    if error:
        return RedirectResponse(
            url=auth_service.social_auth_service.build_error_redirect(app_redirect_url, error),
            status_code=status.HTTP_302_FOUND,
        )

    if not code:
        return RedirectResponse(
            url=auth_service.social_auth_service.build_error_redirect(
                app_redirect_url,
                "Authentication was cancelled before completion.",
            ),
            status_code=status.HTTP_302_FOUND,
        )

    try:
        token_response, app_redirect_url = await auth_service.complete_social_auth(
            provider=provider,
            code=code,
            state_token=state,
            callback_url=callback_url,
        )
        redirect_url = auth_service.social_auth_service.build_success_redirect(
            app_redirect_url,
            token_response.model_dump(),
        )
    except Exception as exc:
        message = getattr(exc, "detail", None) or str(exc) or "Authentication failed"
        redirect_url = auth_service.social_auth_service.build_error_redirect(app_redirect_url, message)

    return RedirectResponse(url=redirect_url, status_code=status.HTTP_302_FOUND)


@router.post("/refresh", response_model=TokenResponse)
async def refresh_token(
    body: RefreshRequest,
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.refresh_token(body)


@router.get("/profile", response_model=UserResponse)
async def get_profile(
    user_id: UUID = Depends(get_current_user_uuid),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.get_profile(user_id)


@router.patch("/profile", response_model=UserResponse)
async def update_profile(
    body: ProfileUpdateRequest,
    user_id: UUID = Depends(get_current_user_uuid),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.update_profile(user_id, body)


@router.get("/permissions", response_model=PermissionStatusResponse)
async def get_permissions(
    user_id: UUID = Depends(get_current_user_uuid),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.get_permissions(user_id)


@router.patch("/permissions", response_model=PermissionStatusResponse)
async def update_permissions(
    body: PermissionStatusUpdate,
    user_id: UUID = Depends(get_current_user_uuid),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.update_permissions(user_id, body)


@router.patch("/preferences", response_model=UserSettingsResponse)
async def update_preferences(
    body: UserSettingsUpdate,
    user_id: UUID = Depends(get_current_user_uuid),
    auth_service: AuthService = Depends(get_auth_service_dependency),
):
    return await auth_service.update_preferences(user_id, body)
