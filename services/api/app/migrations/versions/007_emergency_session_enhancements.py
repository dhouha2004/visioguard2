"""Add emergency session enhancements and WebRTC support fields

Revision ID: 007_emergency_session_enhancements
Revises: 006_normalize_numeric_pairing_codes
Create Date: 2026-05-07
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "007_emergency_session_enhancements"
down_revision: Union[str, None] = "006_normalize_numeric_pairing_codes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "assistance_sessions",
        sa.Column("location_accuracy", sa.Float(), nullable=True),
    )
    op.add_column(
        "assistance_sessions",
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "assistance_sessions",
        sa.Column("last_location_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "emergency_alerts",
        sa.Column(
            "trigger_source",
            sa.String(length=20),
            nullable=False,
            server_default="button",
        ),
    )
    op.create_index(
        "ix_assistance_sessions_status",
        "assistance_sessions",
        ["status"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_assistance_sessions_status", table_name="assistance_sessions")
    op.drop_column("emergency_alerts", "trigger_source")
    op.drop_column("assistance_sessions", "last_location_at")
    op.drop_column("assistance_sessions", "accepted_at")
    op.drop_column("assistance_sessions", "location_accuracy")
