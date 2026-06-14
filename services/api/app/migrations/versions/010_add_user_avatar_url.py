"""Add user avatar URL

Revision ID: 010_add_user_avatar_url
Revises: 009_add_password_reset_and_oauth_identities
Create Date: 2026-06-12
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "010_add_user_avatar_url"
down_revision: Union[str, None] = "009_add_password_reset_and_oauth_identities"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("avatar_url", sa.String(length=2048), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "avatar_url")
