"""Foundation auth, permissions, and connections

Revision ID: 003_foundation_auth_permissions_connections
Revises: 002_core_alerts
Create Date: 2026-04-30
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision: str = "003_foundation_auth_permissions_connections"
down_revision: Union[str, None] = "002_core_alerts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("language", sa.String(5), nullable=False, server_default="fr"),
    )

    op.create_table(
        "permission_statuses",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
            unique=True,
        ),
        sa.Column("camera_status", sa.String(20), nullable=False, server_default="undetermined"),
        sa.Column("microphone_status", sa.String(20), nullable=False, server_default="undetermined"),
        sa.Column("location_status", sa.String(20), nullable=False, server_default="undetermined"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_permission_statuses_user_id", "permission_statuses", ["user_id"])

    op.create_table(
        "connections",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "blind_user_id",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "assistant_user_id",
            UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "source_pairing_id",
            UUID(as_uuid=True),
            sa.ForeignKey("assistant_pairings.id", ondelete="SET NULL"),
            nullable=True,
            unique=True,
        ),
        sa.Column("status", sa.String(20), nullable=False, server_default="active"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_connections_blind_user_id", "connections", ["blind_user_id"])
    op.create_index("ix_connections_assistant_user_id", "connections", ["assistant_user_id"])
    op.create_index("ix_connections_status", "connections", ["status"])


def downgrade() -> None:
    op.drop_index("ix_connections_status", table_name="connections")
    op.drop_index("ix_connections_assistant_user_id", table_name="connections")
    op.drop_index("ix_connections_blind_user_id", table_name="connections")
    op.drop_table("connections")

    op.drop_index("ix_permission_statuses_user_id", table_name="permission_statuses")
    op.drop_table("permission_statuses")

    op.drop_column("users", "language")
