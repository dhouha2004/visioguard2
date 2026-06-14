import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base

ROLE_CLIENT_BLIND = "CLIENT_BLIND"
ROLE_CLIENT_LOW_VISION = "CLIENT_LOW_VISION"
ROLE_ASSISTANT = "ASSISTANT"
BLIND_ROLES = {ROLE_CLIENT_BLIND, ROLE_CLIENT_LOW_VISION}

PAIRING_STATUS_PENDING = "pending"
PAIRING_STATUS_ACTIVE = "active"
PAIRING_STATUS_EXPIRED = "expired"
PAIRING_STATUS_UNLINKED = "unlinked"

CONNECTION_STATUS_ACTIVE = "active"
CONNECTION_STATUS_REVOKED = "revoked"

SESSION_STATUS_PENDING = "pending"
SESSION_STATUS_ACCEPTED = "accepted"
SESSION_STATUS_CONNECTING = "connecting"
SESSION_STATUS_CONNECTED = "connected"
SESSION_STATUS_ENDED = "ended"
SESSION_STATUS_FAILED = "failed"
SESSION_STATUS_CANCELLED = "cancelled"

SESSION_FINAL_STATUSES = {
    SESSION_STATUS_ENDED,
    SESSION_STATUS_FAILED,
    SESSION_STATUS_CANCELLED,
}
SESSION_LIVE_STATUSES = {
    SESSION_STATUS_PENDING,
    SESSION_STATUS_ACCEPTED,
    SESSION_STATUS_CONNECTING,
    SESSION_STATUS_CONNECTED,
}

PERMISSION_STATUS_GRANTED = "granted"
PERMISSION_STATUS_DENIED = "denied"
PERMISSION_STATUS_UNDETERMINED = "undetermined"

ALERT_STATUS_CREATED = "created"
ALERT_STATUS_ACKNOWLEDGED = "acknowledged"
ALERT_STATUS_RESOLVED = "resolved"

MEDIA_PROCESSING_STATUS_PENDING_AI = "pending_ai"
MEDIA_PROCESSING_STATUS_SKIPPED = "skipped"


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def new_uuid() -> uuid.UUID:
    return uuid.uuid4()


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(
            "role IN ('CLIENT_BLIND', 'CLIENT_LOW_VISION', 'ASSISTANT')",
            name="ck_users_role_valid",
        ),
        CheckConstraint("language IN ('fr', 'en', 'ar')", name="ck_users_language_valid"),
        CheckConstraint(
            "pairing_code IS NULL OR length(pairing_code) = 6",
            name="ck_users_pairing_code_length",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[str] = mapped_column(String(255), nullable=False)
    avatar_url: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    role: Mapped[str] = mapped_column(String(20), default=ROLE_CLIENT_BLIND, nullable=False)
    language: Mapped[str] = mapped_column(String(5), default="fr", nullable=False)
    pairing_code: Mapped[str | None] = mapped_column(
        String(6),
        unique=True,
        index=True,
        nullable=True,
    )
    pairing_code_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        onupdate=utcnow,
    )
    push_token: Mapped[str | None] = mapped_column(String(255), nullable=True)

    settings: Mapped["UserSettings"] = relationship(
        back_populates="user",
        uselist=False,
        cascade="all, delete-orphan",
    )
    permission_status: Mapped["PermissionStatus"] = relationship(
        back_populates="user",
        uselist=False,
        cascade="all, delete-orphan",
    )
    emergency_contacts: Mapped[list["EmergencyContact"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    blind_connections: Mapped[list["Connection"]] = relationship(
        back_populates="blind_user",
        foreign_keys="Connection.blind_user_id",
        cascade="all, delete-orphan",
    )
    assistant_connections: Mapped[list["Connection"]] = relationship(
        back_populates="assistant_user",
        foreign_keys="Connection.assistant_user_id",
    )
    blind_pairings: Mapped[list["AssistantPairing"]] = relationship(
        back_populates="blind_user",
        foreign_keys="AssistantPairing.blind_user_id",
        cascade="all, delete-orphan",
    )
    assistant_pairings: Mapped[list["AssistantPairing"]] = relationship(
        back_populates="assistant_user",
        foreign_keys="AssistantPairing.assistant_user_id",
    )
    blind_sessions: Mapped[list["AssistanceSession"]] = relationship(
        back_populates="blind_user",
        foreign_keys="AssistanceSession.blind_user_id",
    )
    assistant_sessions: Mapped[list["AssistanceSession"]] = relationship(
        back_populates="assistant_user",
        foreign_keys="AssistanceSession.assistant_user_id",
    )
    emergency_alerts: Mapped[list["EmergencyAlert"]] = relationship(
        back_populates="blind_user",
        foreign_keys="EmergencyAlert.blind_user_id",
        cascade="all, delete-orphan",
    )
    notifications: Mapped[list["Notification"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    media_assets: Mapped[list["MediaAsset"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    locations: Mapped[list["Location"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    password_reset_challenges: Mapped[list["PasswordResetChallenge"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    oauth_identities: Mapped[list["OAuthIdentity"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )


class PasswordResetChallenge(Base):
    __tablename__ = "password_reset_challenges"
    __table_args__ = (
        Index("ix_password_reset_challenges_email_created_at", "email", "created_at"),
        Index("ix_password_reset_challenges_ip_created_at", "requested_from_ip", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    email: Mapped[str] = mapped_column(String(255), index=True, nullable=False)
    code_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    requested_from_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    resend_available_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    invalid_attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    user: Mapped["User | None"] = relationship(back_populates="password_reset_challenges")


class OAuthIdentity(Base):
    __tablename__ = "oauth_identities"
    __table_args__ = (
        CheckConstraint(
            "provider IN ('google', 'apple')",
            name="ck_oauth_identities_provider_valid",
        ),
        Index("ux_oauth_identities_provider_subject", "provider", "provider_subject", unique=True),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    provider: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    provider_subject: Mapped[str] = mapped_column(String(255), nullable=False)
    provider_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        onupdate=utcnow,
    )

    user: Mapped["User"] = relationship(back_populates="oauth_identities")


class UserSettings(Base):
    __tablename__ = "user_settings"
    __table_args__ = (
        CheckConstraint("language IN ('fr', 'en', 'ar')", name="ck_user_settings_language_valid"),
        CheckConstraint(
            "mode IN ('blind', 'low_vision', 'assistant')",
            name="ck_user_settings_mode_valid",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
    )
    language: Mapped[str] = mapped_column(String(5), default="fr", nullable=False)
    mode: Mapped[str] = mapped_column(String(20), default="blind", nullable=False)
    private_mode: Mapped[bool] = mapped_column(Boolean, default=False)
    tts_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    haptics_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    high_contrast: Mapped[bool] = mapped_column(Boolean, default=False)
    font_scale: Mapped[float] = mapped_column(Float, default=1.0)
    sos_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sos_share_location: Mapped[bool] = mapped_column(Boolean, default=True)
    sos_notify_contacts: Mapped[bool] = mapped_column(Boolean, default=True)
    sos_notify_assistant: Mapped[bool] = mapped_column(Boolean, default=True)
    emergency_message: Mapped[str | None] = mapped_column(Text, nullable=True)

    user: Mapped["User"] = relationship(back_populates="settings")


class EmergencyContact(Base):
    __tablename__ = "emergency_contacts"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    email: Mapped[str] = mapped_column(String(255), nullable=False)
    phone: Mapped[str | None] = mapped_column(String(50), nullable=True)
    relationship_label: Mapped[str | None] = mapped_column(String(100), nullable=True)
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    user: Mapped["User"] = relationship(back_populates="emergency_contacts")


class PermissionStatus(Base):
    __tablename__ = "permission_statuses"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        unique=True,
        index=True,
    )
    camera_status: Mapped[str] = mapped_column(
        String(20),
        default=PERMISSION_STATUS_UNDETERMINED,
        nullable=False,
    )
    microphone_status: Mapped[str] = mapped_column(
        String(20),
        default=PERMISSION_STATUS_UNDETERMINED,
        nullable=False,
    )
    location_status: Mapped[str] = mapped_column(
        String(20),
        default=PERMISSION_STATUS_UNDETERMINED,
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=utcnow,
        onupdate=utcnow,
    )

    user: Mapped["User"] = relationship(back_populates="permission_status")


class AssistantPairing(Base):
    __tablename__ = "assistant_pairings"
    __table_args__ = (
        Index(
            "ux_assistant_pairings_active_pair",
            "blind_user_id",
            "assistant_user_id",
            unique=True,
            sqlite_where=text("status = 'active' AND assistant_user_id IS NOT NULL"),
            postgresql_where=text("status = 'active' AND assistant_user_id IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    blind_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    assistant_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    invite_code: Mapped[str] = mapped_column(String(20), index=True)
    status: Mapped[str] = mapped_column(String(20), default=PAIRING_STATUS_PENDING)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    blind_user: Mapped["User"] = relationship(
        back_populates="blind_pairings",
        foreign_keys=[blind_user_id],
    )
    assistant_user: Mapped["User"] = relationship(
        back_populates="assistant_pairings",
        foreign_keys=[assistant_user_id],
    )
    connection: Mapped["Connection | None"] = relationship(
        back_populates="source_pairing",
        uselist=False,
    )


class Connection(Base):
    __tablename__ = "connections"
    __table_args__ = (
        Index(
            "ux_connections_active_pair",
            "blind_user_id",
            "assistant_user_id",
            unique=True,
            sqlite_where=text("status = 'active'"),
            postgresql_where=text("status = 'active'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    blind_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    assistant_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    source_pairing_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("assistant_pairings.id", ondelete="SET NULL"),
        nullable=True,
        unique=True,
    )
    status: Mapped[str] = mapped_column(String(20), default=CONNECTION_STATUS_ACTIVE, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    blind_user: Mapped["User"] = relationship(
        back_populates="blind_connections",
        foreign_keys=[blind_user_id],
    )
    assistant_user: Mapped["User"] = relationship(
        back_populates="assistant_connections",
        foreign_keys=[assistant_user_id],
    )
    source_pairing: Mapped["AssistantPairing | None"] = relationship(
        back_populates="connection",
        foreign_keys=[source_pairing_id],
    )


class AssistanceSession(Base):
    __tablename__ = "assistance_sessions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    blind_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    assistant_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    status: Mapped[str] = mapped_column(String(20), default=SESSION_STATUS_PENDING, index=True)
    session_type: Mapped[str] = mapped_column(String(20), default="help")
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    location_accuracy: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    connected_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_location_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cleared_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)

    messages: Mapped[list["SessionMessage"]] = relationship(
        back_populates="session",
        cascade="all, delete-orphan",
    )
    alerts: Mapped[list["EmergencyAlert"]] = relationship(
        back_populates="session",
        cascade="all, delete-orphan",
    )
    blind_user: Mapped["User"] = relationship(
        back_populates="blind_sessions",
        foreign_keys=[blind_user_id],
    )
    assistant_user: Mapped["User"] = relationship(
        back_populates="assistant_sessions",
        foreign_keys=[assistant_user_id],
    )


class SessionMessage(Base):
    __tablename__ = "session_messages"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    session_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("assistance_sessions.id", ondelete="CASCADE"),
        index=True,
    )
    sender_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id", ondelete="CASCADE"))
    message_type: Mapped[str] = mapped_column(String(20))
    content: Mapped[str | None] = mapped_column(Text, nullable=True)
    media_asset_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("media_assets.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    session: Mapped["AssistanceSession"] = relationship(back_populates="messages")


class EmergencyAlert(Base):
    __tablename__ = "emergency_alerts"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    blind_user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    assistant_user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    session_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("assistance_sessions.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    alert_type: Mapped[str] = mapped_column(String(20), default="sos", nullable=False, index=True)
    risk_level: Mapped[str] = mapped_column(String(20), default="HIGH", nullable=False, index=True)
    status: Mapped[str] = mapped_column(
        String(20),
        default=ALERT_STATUS_CREATED,
        nullable=False,
        index=True,
    )
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    accuracy: Mapped[float | None] = mapped_column(Float, nullable=True)
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    trigger_source: Mapped[str] = mapped_column(String(20), default="button", nullable=False)
    delivery_status: Mapped[str | None] = mapped_column(Text, nullable=True)
    contacts_notified: Mapped[int] = mapped_column(Integer, default=0)
    contacts_failed: Mapped[int] = mapped_column(Integer, default=0)
    assistant_notified: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)

    blind_user: Mapped["User"] = relationship(
        back_populates="emergency_alerts",
        foreign_keys=[blind_user_id],
    )
    assistant_user: Mapped["User"] = relationship(foreign_keys=[assistant_user_id])
    session: Mapped["AssistanceSession"] = relationship(
        back_populates="alerts",
        foreign_keys=[session_id],
    )


class MediaAsset(Base):
    __tablename__ = "media_assets"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    s3_key: Mapped[str] = mapped_column(String(500), nullable=False)
    media_type: Mapped[str] = mapped_column(String(20))
    content_type: Mapped[str] = mapped_column(String(100))
    file_size: Mapped[int | None] = mapped_column(Integer, nullable=True)
    processing_status: Mapped[str] = mapped_column(
        String(20),
        default=MEDIA_PROCESSING_STATUS_SKIPPED,
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)

    user: Mapped["User"] = relationship(back_populates="media_assets")


class Location(Base):
    __tablename__ = "locations"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    accuracy: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)

    user: Mapped["User"] = relationship(back_populates="locations")


class Event(Base):
    __tablename__ = "events"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    event_type: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    payload: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("users.id", ondelete="CASCADE"),
        index=True,
    )
    notification_type: Mapped[str] = mapped_column(String(20))
    title: Mapped[str] = mapped_column(String(255))
    body: Mapped[str] = mapped_column(Text)
    sent: Mapped[bool] = mapped_column(Boolean, default=False)
    read: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    user: Mapped["User"] = relationship(back_populates="notifications")
