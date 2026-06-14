"""Add media asset processing status

Revision ID: 008_media_asset_processing_status
Revises: 007_emergency_session_enhancements
Create Date: 2026-05-13
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "008_media_asset_processing_status"
down_revision: Union[str, None] = "007_emergency_session_enhancements"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "media_assets",
        sa.Column(
            "processing_status",
            sa.String(length=20),
            nullable=False,
            server_default="skipped",
        ),
    )


def downgrade() -> None:
    op.drop_column("media_assets", "processing_status")
