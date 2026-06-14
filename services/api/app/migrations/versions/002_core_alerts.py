"""Core alerts and emergency settings

Revision ID: 002_core_alerts
Revises: 001_initial
Create Date: 2026-04-29
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision: str = "002_core_alerts"
down_revision: Union[str, None] = "001_initial"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("role", sa.String(20), nullable=False, server_default="CLIENT_BLIND"),
    )

    op.add_column("user_settings", sa.Column("sos_enabled", sa.Boolean(), nullable=False, server_default=sa.true()))
    op.add_column("user_settings", sa.Column("sos_share_location", sa.Boolean(), nullable=False, server_default=sa.true()))
    op.add_column("user_settings", sa.Column("sos_notify_contacts", sa.Boolean(), nullable=False, server_default=sa.true()))
    op.add_column("user_settings", sa.Column("sos_notify_assistant", sa.Boolean(), nullable=False, server_default=sa.true()))
    op.add_column("user_settings", sa.Column("emergency_message", sa.Text(), nullable=True))

    op.add_column(
        "assistant_pairings",
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.create_table(
        "emergency_alerts",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("blind_user_id", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("assistant_user_id", UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("session_id", UUID(as_uuid=True), sa.ForeignKey("assistance_sessions.id", ondelete="SET NULL"), nullable=True),
        sa.Column("alert_type", sa.String(20), nullable=False, server_default="sos"),
        sa.Column("risk_level", sa.String(20), nullable=False, server_default="HIGH"),
        sa.Column("status", sa.String(20), nullable=False, server_default="created"),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("accuracy", sa.Float(), nullable=True),
        sa.Column("message", sa.Text(), nullable=True),
        sa.Column("delivery_status", sa.Text(), nullable=True),
        sa.Column("contacts_notified", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("contacts_failed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("assistant_notified", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_emergency_alerts_blind_user_id", "emergency_alerts", ["blind_user_id"])
    op.create_index("ix_emergency_alerts_assistant_user_id", "emergency_alerts", ["assistant_user_id"])
    op.create_index("ix_emergency_alerts_session_id", "emergency_alerts", ["session_id"])
    op.create_index("ix_emergency_alerts_alert_type", "emergency_alerts", ["alert_type"])
    op.create_index("ix_emergency_alerts_risk_level", "emergency_alerts", ["risk_level"])
    op.create_index("ix_emergency_alerts_status", "emergency_alerts", ["status"])
    op.create_index("ix_emergency_alerts_created_at", "emergency_alerts", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_emergency_alerts_created_at", table_name="emergency_alerts")
    op.drop_index("ix_emergency_alerts_status", table_name="emergency_alerts")
    op.drop_index("ix_emergency_alerts_risk_level", table_name="emergency_alerts")
    op.drop_index("ix_emergency_alerts_alert_type", table_name="emergency_alerts")
    op.drop_index("ix_emergency_alerts_session_id", table_name="emergency_alerts")
    op.drop_index("ix_emergency_alerts_assistant_user_id", table_name="emergency_alerts")
    op.drop_index("ix_emergency_alerts_blind_user_id", table_name="emergency_alerts")
    op.drop_table("emergency_alerts")

    op.drop_column("assistant_pairings", "expires_at")
    op.drop_column("user_settings", "emergency_message")
    op.drop_column("user_settings", "sos_notify_assistant")
    op.drop_column("user_settings", "sos_notify_contacts")
    op.drop_column("user_settings", "sos_share_location")
    op.drop_column("user_settings", "sos_enabled")
    op.drop_column("users", "role")
