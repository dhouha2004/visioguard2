"""Enforce auth language, role, and mode values

Revision ID: 004_enforce_auth_language_role
Revises: 003_foundation_auth_permissions_connections
Create Date: 2026-04-30
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "004_enforce_auth_language_role"
down_revision: Union[str, None] = "003_foundation_auth_permissions_connections"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("UPDATE users SET role = 'CLIENT_BLIND' WHERE role IS NULL")
    op.execute("UPDATE users SET language = 'fr' WHERE language IS NULL")
    op.execute("UPDATE user_settings SET language = 'fr' WHERE language IS NULL")
    op.execute("UPDATE user_settings SET mode = 'blind' WHERE mode IS NULL")

    op.alter_column(
        "user_settings",
        "language",
        existing_type=sa.String(length=5),
        nullable=False,
        server_default="fr",
    )
    op.alter_column(
        "user_settings",
        "mode",
        existing_type=sa.String(length=20),
        nullable=False,
        server_default="blind",
    )

    op.create_check_constraint(
        "ck_users_role_valid",
        "users",
        "role IN ('CLIENT_BLIND', 'CLIENT_LOW_VISION', 'ASSISTANT')",
    )
    op.create_check_constraint(
        "ck_users_language_valid",
        "users",
        "language IN ('fr', 'en', 'ar')",
    )
    op.create_check_constraint(
        "ck_user_settings_language_valid",
        "user_settings",
        "language IN ('fr', 'en', 'ar')",
    )
    op.create_check_constraint(
        "ck_user_settings_mode_valid",
        "user_settings",
        "mode IN ('blind', 'low_vision', 'assistant')",
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.drop_constraint("ck_user_settings_mode_valid", "user_settings", type_="check")
    op.drop_constraint("ck_user_settings_language_valid", "user_settings", type_="check")
    op.drop_constraint("ck_users_language_valid", "users", type_="check")
    op.drop_constraint("ck_users_role_valid", "users", type_="check")

    op.alter_column(
        "user_settings",
        "mode",
        existing_type=sa.String(length=20),
        nullable=True,
        server_default=None,
    )
    op.alter_column(
        "user_settings",
        "language",
        existing_type=sa.String(length=5),
        nullable=True,
        server_default=None,
    )
