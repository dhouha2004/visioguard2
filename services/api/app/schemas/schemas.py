from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, Optional
from uuid import UUID

from pydantic import AliasChoices, BaseModel, ConfigDict, EmailStr, Field, model_validator

from app.services.pairing_identity import normalize_pairing_code

LanguageCode = Literal["fr", "en", "ar"]
ModeCode = Literal["blind", "low_vision", "assistant"]
UserRole = Literal["CLIENT_BLIND", "CLIENT_LOW_VISION", "ASSISTANT"]
OAuthProvider = Literal["google", "apple"]


# ─── Auth ────────────────────────────────────────────────────────────────────

class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=6, max_length=128)
    full_name: str = Field(min_length=1, max_length=255)
    language: LanguageCode = "fr"
    mode: ModeCode = "blind"

    model_config = {"extra": "forbid"}


class LoginRequest(BaseModel):
    email: EmailStr
    password: str

    model_config = {"extra": "forbid"}


class ForgotPasswordRequest(BaseModel):
    email: EmailStr

    model_config = {"extra": "forbid"}


class VerifyPasswordResetCodeRequest(BaseModel):
    email: EmailStr
    code: str = Field(min_length=4, max_length=12)

    model_config = {"extra": "forbid"}


class ResetPasswordRequest(BaseModel):
    reset_token: str = Field(min_length=1)
    password: str = Field(min_length=6, max_length=128)

    model_config = {"extra": "forbid"}


class SocialAuthStartResponse(BaseModel):
    authorization_url: str
    provider: OAuthProvider


class SocialAuthCallbackResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    role: Optional[UserRole] = None
    language: Optional[LanguageCode] = None
    mode: Optional[ModeCode] = None


class GoogleNativeAuthRequest(BaseModel):
    id_token: str = Field(
        min_length=1,
        validation_alias=AliasChoices("id_token", "idToken"),
        serialization_alias="id_token",
    )
    full_name: Optional[str] = Field(
        default=None,
        max_length=255,
        validation_alias=AliasChoices("full_name", "fullName"),
        serialization_alias="full_name",
    )
    photo_url: Optional[str] = Field(
        default=None,
        max_length=2048,
        validation_alias=AliasChoices("photo_url", "photoUrl", "photo"),
        serialization_alias="photo_url",
    )
    language: LanguageCode = "fr"
    mode: ModeCode = "blind"

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    role: Optional[UserRole] = None
    language: Optional[LanguageCode] = None
    mode: Optional[ModeCode] = None


class RefreshRequest(BaseModel):
    refresh_token: str

    model_config = {"extra": "forbid"}


class ForgotPasswordResponse(BaseModel):
    accepted: bool = True
    detail: str = "If the account exists, a verification code will be sent."
    retry_after_seconds: int = 0


class VerifyPasswordResetCodeResponse(BaseModel):
    valid: bool = True
    detail: str = "Verification code accepted."
    reset_token: str


class ResetPasswordResponse(BaseModel):
    reset: bool = True
    detail: str = "Password updated."


# ─── User ────────────────────────────────────────────────────────────────────

class ProfileUpdateRequest(BaseModel):
    full_name: Optional[str] = Field(None, min_length=1, max_length=255)
    language: Optional[LanguageCode] = None

    model_config = {"extra": "forbid"}


class PermissionStatusUpdate(BaseModel):
    camera_status: Optional[str] = Field(None, pattern="^(granted|denied|undetermined)$")
    microphone_status: Optional[str] = Field(None, pattern="^(granted|denied|undetermined)$")
    location_status: Optional[str] = Field(None, pattern="^(granted|denied|undetermined)$")

    model_config = {"extra": "forbid"}


class PermissionStatusResponse(BaseModel):
    camera_status: str
    microphone_status: str
    location_status: str
    updated_at: datetime

    model_config = {"from_attributes": True}


class PairedUserResponse(BaseModel):
    id: UUID
    full_name: str
    role: UserRole
    pairing_id: UUID
    pairing_status: str
    accepted_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class UserResponse(BaseModel):
    id: UUID
    email: str
    full_name: str
    avatar_url: Optional[str] = None
    role: UserRole
    language: LanguageCode
    is_active: bool
    created_at: datetime
    pairing_code: Optional[str] = None
    pairing_code_expires_at: Optional[datetime] = None
    connection_status: Optional[str] = None
    assistant_id: Optional[UUID] = None
    assistant_name: Optional[str] = None
    paired_users: list[PairedUserResponse] = Field(default_factory=list)
    settings: Optional["UserSettingsResponse"] = None
    permission_status: Optional[PermissionStatusResponse] = None
    emergency_contacts: list["ContactResponse"] = Field(default_factory=list)

    model_config = {"from_attributes": True}


class UserSettingsResponse(BaseModel):
    language: LanguageCode
    mode: ModeCode
    private_mode: bool
    tts_enabled: bool
    haptics_enabled: bool
    high_contrast: bool
    font_scale: float
    sos_enabled: bool = True
    sos_share_location: bool = True
    sos_notify_contacts: bool = True
    sos_notify_assistant: bool = True
    emergency_message: Optional[str] = None

    model_config = {"from_attributes": True}


class UserSettingsUpdate(BaseModel):
    language: Optional[LanguageCode] = None
    private_mode: Optional[bool] = None
    tts_enabled: Optional[bool] = None
    haptics_enabled: Optional[bool] = None
    high_contrast: Optional[bool] = None
    font_scale: Optional[float] = Field(None, ge=0.5, le=3.0)
    sos_enabled: Optional[bool] = None
    sos_share_location: Optional[bool] = None
    sos_notify_contacts: Optional[bool] = None
    sos_notify_assistant: Optional[bool] = None
    emergency_message: Optional[str] = Field(None, max_length=500)

    model_config = {"extra": "forbid"}


# ─── Emergency Contact ──────────────────────────────────────────────────────

class ContactCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    email: EmailStr
    phone: Optional[str] = Field(None, max_length=50)
    relationship_label: Optional[str] = Field(None, max_length=100)
    is_primary: bool = False

    model_config = {"extra": "forbid"}


class ContactUpdate(BaseModel):
    name: Optional[str] = Field(None, max_length=255)
    email: Optional[EmailStr] = None
    phone: Optional[str] = Field(None, max_length=50)
    relationship_label: Optional[str] = Field(None, max_length=100)
    is_primary: Optional[bool] = None

    model_config = {"extra": "forbid"}


class ContactResponse(BaseModel):
    id: UUID
    name: str
    email: str
    phone: Optional[str]
    relationship_label: Optional[str]
    is_primary: bool
    created_at: datetime

    model_config = {"from_attributes": True}


# ─── Pairing ────────────────────────────────────────────────────────────────

UserResponse.model_rebuild()


class PairingInviteResponse(BaseModel):
    pairing_code: str
    invite_code: str
    blind_user_id: UUID
    expires_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


class PairingAcceptRequest(BaseModel):
    pairing_code: Optional[str] = None
    invite_code: Optional[str] = None

    model_config = {"extra": "forbid"}

    @model_validator(mode="after")
    def validate_pairing_code(self) -> "PairingAcceptRequest":
        normalized = normalize_pairing_code(self.pairing_code or self.invite_code)
        if not normalized:
            raise ValueError(
                "Pairing code must contain 6 digits."
            )

        self.pairing_code = normalized
        self.invite_code = normalized
        return self


class PairingStatusResponse(BaseModel):
    id: UUID
    blind_user_id: UUID
    assistant_user_id: Optional[UUID]
    status: str
    created_at: datetime
    accepted_at: Optional[datetime]
    expires_at: Optional[datetime] = None
    blind_user_name: Optional[str] = None
    assistant_user_name: Optional[str] = None
    invite_code: Optional[str] = None
    pairing_code: Optional[str] = None

    model_config = {"from_attributes": True}


class PairingUnlinkResponse(BaseModel):
    unlinked: bool = True
    count: int
    pairings: list[PairingStatusResponse] = Field(default_factory=list)


# ─── Assistance Session ─────────────────────────────────────────────────────

class ConnectionResponse(BaseModel):
    id: UUID
    blind_user_id: UUID
    assistant_user_id: UUID
    status: str
    created_at: datetime
    revoked_at: Optional[datetime] = None
    blind_user_name: Optional[str] = None
    assistant_user_name: Optional[str] = None

    model_config = {"from_attributes": True}


class SessionCreateRequest(BaseModel):
    session_type: str = Field(default="help", pattern="^(help|emergency|call)$")
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = Field(None, ge=0)

    model_config = {"extra": "forbid"}


class SessionResponse(BaseModel):
    id: UUID
    blind_user_id: UUID
    assistant_user_id: Optional[UUID]
    blind_user_name: Optional[str] = None
    assistant_user_name: Optional[str] = None
    alert_id: Optional[UUID] = None
    status: str
    session_type: str
    latitude: Optional[float]
    longitude: Optional[float]
    location_accuracy: Optional[float] = None
    created_at: datetime
    accepted_at: Optional[datetime] = None
    connected_at: Optional[datetime]
    last_location_at: Optional[datetime] = None
    ended_at: Optional[datetime]

    model_config = {"from_attributes": True}


class SessionUpdateRequest(BaseModel):
    status: Optional[str] = Field(
        None,
        pattern="^(pending|accepted|connecting|connected|ended|cancelled|failed)$",
    )
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    accuracy: Optional[float] = Field(None, ge=0)

    model_config = {"extra": "forbid"}


class SessionLocationUpdateRequest(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy: Optional[float] = Field(None, ge=0)
    source: str = Field(default="foreground", pattern="^(foreground|background|manual)$")

    model_config = {"extra": "forbid"}


class SessionMessageResponse(BaseModel):
    id: UUID
    sender_id: UUID
    message_type: str
    content: Optional[str]
    media_url: Optional[str] = None
    created_at: datetime

    model_config = {"from_attributes": True}


# ─── AI Responses (unified contract) ─────────────────────────────────────────

class AIMeta(BaseModel):
    processing_ms: int = 0


class AIErrorResponse(BaseModel):
    ok: bool = False
    error_code: str
    message: str
    details: Optional[dict] = None
    trace_id: Optional[str] = None


class OCRResult(BaseModel):
    full_text: str
    blocks: list[dict] = []


class OCRResponse(BaseModel):
    ok: bool = True
    language: str
    confidence: float
    ocr_profile: str = ""
    ocr_provider: str = ""
    filter_provider: str = ""
    ocr_model: Optional[str] = None
    result: OCRResult
    meta: AIMeta = AIMeta()


class SceneResult(BaseModel):
    objects: list[dict] = []
    colors: list[dict] = []
    summary_text: str = ""


class SceneResponse(BaseModel):
    ok: bool = True
    language: str
    confidence: float
    result: SceneResult
    meta: AIMeta = AIMeta()


class EnvironmentEntity(BaseModel):
    name: str = ""
    position: str = ""
    distance: str = ""


class EnvironmentHazard(BaseModel):
    type: str = ""
    severity: Literal["none", "low", "medium", "high", "critical"] = "none"
    position: str = ""
    reason: str = ""


class EnvironmentAnalysisResult(BaseModel):
    summary: str = ""
    spoken_alert: str = ""
    risk_level: Literal["none", "low", "medium", "high", "critical"] = "none"
    recommended_action: str = ""
    objects: list[EnvironmentEntity] = Field(default_factory=list)
    obstacles: list[EnvironmentEntity] = Field(default_factory=list)
    hazards: list[EnvironmentHazard] = Field(default_factory=list)


class EnvironmentAnalysisResponse(BaseModel):
    ok: bool = True
    language: str
    confidence: float
    result: EnvironmentAnalysisResult
    meta: AIMeta = AIMeta()


class ExpiryResult(BaseModel):
    expiry_date_iso: Optional[str] = None
    current_date_iso: Optional[str] = None
    is_expired: Optional[bool] = None
    days_remaining: Optional[int] = None
    remaining_time_text: Optional[str] = None
    all_dates: list[str] = []
    retry_hint: Optional[str] = None
    status: str = "unknown"
    risk_level: str = "UNKNOWN"
    spoken_message: Optional[str] = None
    detection_source: str = "none"
    vibration_mode: str = "none"
    assistant_alert_required: bool = False
    assistant_alert_sent: bool = False
    assistant_alert_status: str = "not_requested"
    assistant_alert_message: Optional[str] = None
    paired_assistant_count: int = 0


class ExpiryResponse(BaseModel):
    ok: bool = True
    language: str
    confidence: float
    result: ExpiryResult
    meta: AIMeta = AIMeta()


class HazardItem(BaseModel):
    type: str
    confidence: float


class HazardResult(BaseModel):
    hazards: list[HazardItem] = []
    severity: str = "LOW"  # LOW, MEDIUM, HIGH
    advice_text: str = ""


class HazardResponse(BaseModel):
    ok: bool = True
    language: str
    confidence: float
    result: HazardResult
    meta: AIMeta = AIMeta()


class TranscribeResult(BaseModel):
    text: str


class TranscribeResponse(BaseModel):
    ok: bool = True
    language: str
    confidence: float
    result: TranscribeResult
    meta: AIMeta = AIMeta()


class VoiceAssistantResult(BaseModel):
    transcript_text: str
    reply_text: str
    audio_url: str
    audio_base64: str | None = None
    mime_type: str = "audio/mpeg"
    detected_language: str
    reply_language: str


class VoiceAssistantResponse(BaseModel):
    ok: bool = True
    language: str
    confidence: float
    result: VoiceAssistantResult
    meta: AIMeta = AIMeta()


class VoiceChatResult(BaseModel):
    transcript_text: str
    reply_text: str
    audio_url: str
    audio_base64: str | None = None
    mime_type: str = "audio/mpeg"
    detected_language: str
    reply_language: str


class VoiceChatResponse(BaseModel):
    ok: bool = True
    confidence: float
    result: VoiceChatResult
    meta: AIMeta = AIMeta()


class VoiceAssistantUploadResult(BaseModel):
    media_asset_id: UUID
    media_url: str
    storage: str
    file_key: str
    content_type: str
    file_size: int
    processing_status: str
    created_at: datetime


class VoiceAssistantUploadResponse(BaseModel):
    ok: bool = True
    status: Literal["saved", "saved_locally"]
    ai_processed: bool = False
    message: str
    result: VoiceAssistantUploadResult
    meta: AIMeta = AIMeta()


class IntentResult(BaseModel):
    intent: str  # ocr, scene, expiry, hazard, help, navigate, voice_assistant, unknown
    extracted_params: dict = {}


class IntentResponse(BaseModel):
    ok: bool = True
    language: str
    confidence: float
    result: IntentResult
    meta: AIMeta = AIMeta()


# ─── Alert ───────────────────────────────────────────────────────────────────

class EmergencyAlertRequest(BaseModel):
    latitude: Optional[float] = Field(None, ge=-90, le=90)
    longitude: Optional[float] = Field(None, ge=-180, le=180)
    accuracy: Optional[float] = Field(None, ge=0)
    alert_type: str = Field(default="sos", pattern="^(sos|risk|emergency|hazard|small_risk|large_risk)$")
    risk_level: str = Field(default="HIGH", pattern="^(LOW|MEDIUM|HIGH)$")
    message: Optional[str] = Field(None, max_length=500)
    trigger_source: Optional[str] = Field(
        default="button",
        pattern="^(button|triple_tap|voice|hazard|hardware|manual)$",
    )

    model_config = {"extra": "forbid"}


class EmergencyAlertResponse(BaseModel):
    alert_id: UUID
    session_id: Optional[UUID] = None
    sent_to: list[str]
    failed_to: list[str] = []
    assistant_notified: bool = False
    push_notified: bool = False
    websocket_notified: bool = False
    assistant_delivery_state: str = "not_paired"
    paired_assistant_count: int = 0
    already_open: bool = False
    delivery_status: dict = Field(default_factory=dict)
    status: str
    alert: Optional["AlertResponse"] = None
    session: Optional[SessionResponse] = None


class AlertResponse(BaseModel):
    id: UUID
    blind_user_id: UUID
    assistant_user_id: Optional[UUID]
    session_id: Optional[UUID]
    blind_user_name: Optional[str] = None
    assistant_user_name: Optional[str] = None
    alert_type: str
    risk_level: str
    status: str
    latitude: Optional[float]
    longitude: Optional[float]
    accuracy: Optional[float]
    message: Optional[str]
    trigger_source: str = "button"
    delivery_status: dict[str, Any] = Field(default_factory=dict)
    contacts_notified: int
    contacts_failed: int
    assistant_notified: bool
    created_at: datetime
    acknowledged_at: Optional[datetime]

    model_config = {"from_attributes": True}


class AlertAcknowledgeResponse(AlertResponse):
    pass


class AlertDismissResponse(BaseModel):
    alert_id: UUID
    status: Literal["dismissed"] = "dismissed"
    dismissed_at: datetime


class EmergencyCallClearResponse(BaseModel):
    call_id: UUID
    status: Literal["cleared"] = "cleared"
    cleared_at: datetime
    alert_ids: list[UUID] = Field(default_factory=list)


class AssistantHistoryClearResponse(BaseModel):
    status: Literal["cleared"] = "cleared"
    cleared_at: datetime
    cleared_session_ids: list[UUID] = Field(default_factory=list)
    dismissed_alert_ids: list[UUID] = Field(default_factory=list)
    preserved_alert_ids: list[UUID] = Field(default_factory=list)


class WebRTCCallConfigResponse(BaseModel):
    ice_servers: list[dict[str, Any]] = Field(
        default_factory=list,
        validation_alias=AliasChoices("iceServers", "ice_servers"),
        serialization_alias="iceServers",
    )
    ice_transport_policy: Literal["all", "relay", "nohost", "none"] = Field(
        default="all",
        validation_alias=AliasChoices("iceTransportPolicy", "ice_transport_policy"),
        serialization_alias="iceTransportPolicy",
    )

    model_config = ConfigDict(populate_by_name=True)


EmergencyAlertResponse.model_rebuild()


# ─── Push Token ──────────────────────────────────────────────────────────────

class PushTokenRequest(BaseModel):
    token: str = Field(min_length=1)

    model_config = {"extra": "forbid"}


# ─── Navigation ─────────────────────────────────────────────────────────────

class RouteCoordinate(BaseModel):
    lat: float
    lng: float


class RouteStep(BaseModel):
    instruction: str
    lat: float
    lng: float
    distance: float
    duration: float
    maneuver_type: str
    modifier: str
    bearing_after: float


class RouteRequest(BaseModel):
    origin_lat: float
    origin_lng: float
    destination: Optional[str] = None
    dest_lat: Optional[float] = None
    dest_lng: Optional[float] = None
    language: Optional[LanguageCode] = None
    travel_mode: Literal["driving", "walking"] = "walking"

    model_config = {"extra": "forbid"}


class RouteResponse(BaseModel):
    steps: list[RouteStep]
    total_distance: float
    total_duration: float
    dest_lat: float
    dest_lng: float
    provider: str = "osrm"
    geometry: list[RouteCoordinate] = Field(default_factory=list)
    destination_label: Optional[str] = None


class LocationUpdateRequest(BaseModel):
    latitude: float
    longitude: float
    heading: Optional[float] = None
    accuracy: Optional[float] = None
    step_lat: Optional[float] = None
    step_lng: Optional[float] = None
    language: Optional[LanguageCode] = None

    model_config = {"extra": "forbid"}


class LocationUpdateResponse(BaseModel):
    guidance: Optional[str] = None
    latitude: float
    longitude: float


class NavigationDangerAlertRequest(BaseModel):
    message: str = Field(min_length=1, max_length=500)
    risk_level: Literal["LOW", "MEDIUM", "HIGH"] = "HIGH"
    hazard_type: Optional[str] = Field(None, max_length=50)
    latitude: Optional[float] = Field(None, ge=-90, le=90)
    longitude: Optional[float] = Field(None, ge=-180, le=180)
    accuracy: Optional[float] = Field(None, ge=0)
    trigger_source: str = Field(
        default="navigation_ai",
        pattern="^(navigation_ai|hazard|manual|voice)$",
    )

    model_config = {"extra": "forbid"}


class NavigationDangerAlertResponse(BaseModel):
    alert_id: Optional[UUID] = None
    assistant_alert_sent: bool = False
    assistant_delivery_state: str = "not_paired"
    created: bool = False
    paired_assistant_count: int = 0
    push_notified: bool = False
    suppressed: bool = False
    websocket_notified: bool = False
