"""Add password reset challenges and OAuth identities

Revision ID: 009_add_password_reset_and_oauth_identities
Revises: 008_media_asset_processing_status
Create Date: 2026-05-30
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "009_add_password_reset_and_oauth_identities"
down_revision: Union[str, None] = "008_media_asset_processing_status"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "password_reset_challenges",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("code_hash", sa.String(length=255), nullable=True),
        sa.Column("requested_from_ip", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resend_available_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("invalid_attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_password_reset_challenges_user_id",
        "password_reset_challenges",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "ix_password_reset_challenges_email",
        "password_reset_challenges",
        ["email"],
        unique=False,
    )
    op.create_index(
        "ix_password_reset_challenges_created_at",
        "password_reset_challenges",
        ["created_at"],
        unique=False,
    )
    op.create_index(
        "ix_password_reset_challenges_expires_at",
        "password_reset_challenges",
        ["expires_at"],
        unique=False,
    )
    op.create_index(
        "ix_password_reset_challenges_email_created_at",
        "password_reset_challenges",
        ["email", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_password_reset_challenges_ip_created_at",
        "password_reset_challenges",
        ["requested_from_ip", "created_at"],
        unique=False,
    )

    op.create_table(
        "oauth_identities",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("provider_subject", sa.String(length=255), nullable=False),
        sa.Column("provider_email", sa.String(length=255), nullable=True),
        sa.Column("email_verified", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "provider IN ('google', 'apple')",
            name="ck_oauth_identities_provider_valid",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_oauth_identities_user_id", "oauth_identities", ["user_id"], unique=False)
    op.create_index("ix_oauth_identities_provider", "oauth_identities", ["provider"], unique=False)
    op.create_index(
        "ux_oauth_identities_provider_subject",
        "oauth_identities",
        ["provider", "provider_subject"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ux_oauth_identities_provider_subject", table_name="oauth_identities")
    op.drop_index("ix_oauth_identities_provider", table_name="oauth_identities")
    op.drop_index("ix_oauth_identities_user_id", table_name="oauth_identities")
    op.drop_table("oauth_identities")

    op.drop_index("ix_password_reset_challenges_ip_created_at", table_name="password_reset_challenges")
    op.drop_index(
        "ix_password_reset_challenges_email_created_at",
        table_name="password_reset_challenges",
    )
    op.drop_index("ix_password_reset_challenges_expires_at", table_name="password_reset_challenges")
    op.drop_index("ix_password_reset_challenges_created_at", table_name="password_reset_challenges")
    op.drop_index("ix_password_reset_challenges_email", table_name="password_reset_challenges")
    op.drop_index("ix_password_reset_challenges_user_id", table_name="password_reset_challenges")
    op.drop_table("password_reset_challenges")
