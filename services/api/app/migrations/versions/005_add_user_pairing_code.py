"""Add user pairing code

Revision ID: 005_add_user_pairing_code
Revises: 004_enforce_auth_language_role
Create Date: 2026-05-06
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "005_add_user_pairing_code"
down_revision: Union[str, None] = "004_enforce_auth_language_role"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("pairing_code", sa.String(length=20), nullable=True))
    op.create_index("ix_users_pairing_code", "users", ["pairing_code"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_users_pairing_code", table_name="users")
    op.drop_column("users", "pairing_code")
