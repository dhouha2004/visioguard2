"""Allow non-exclusive assistant pairings

Revision ID: 007_allow_non_exclusive_pairings
Revises: 006_normalize_numeric_pairing_codes
Create Date: 2026-05-17
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "007_allow_non_exclusive_pairings"
down_revision: Union[str, None] = "006_normalize_numeric_pairing_codes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _released_code_sql(dialect_name: str) -> str:
    if dialect_name == "postgresql":
        return "'UNLINKED' || substr(replace(id::text, '-', ''), 1, 12)"
    return "'UNLINKED' || substr(replace(id, '-', ''), 1, 12)"


def _cleanup_exact_pair_duplicates(dialect_name: str) -> None:
    released_code = _released_code_sql(dialect_name)
    current_timestamp = "CURRENT_TIMESTAMP"

    op.execute(
        sa.text(
            f"""
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY blind_user_id, assistant_user_id
                           ORDER BY COALESCE(accepted_at, created_at) DESC, created_at DESC, id DESC
                       ) AS rn
                FROM assistant_pairings
                WHERE status = 'active' AND assistant_user_id IS NOT NULL
            )
            UPDATE assistant_pairings
            SET status = 'unlinked',
                assistant_user_id = NULL,
                invite_code = {released_code},
                expires_at = COALESCE(expires_at, {current_timestamp})
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY blind_user_id, assistant_user_id
                           ORDER BY created_at DESC, id DESC
                       ) AS rn
                FROM connections
                WHERE status = 'active'
            )
            UPDATE connections
            SET status = 'revoked',
                revoked_at = {current_timestamp}
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
            """
        )
    )


def _cleanup_exclusive_duplicates(dialect_name: str) -> None:
    released_code = _released_code_sql(dialect_name)
    current_timestamp = "CURRENT_TIMESTAMP"

    op.execute(
        sa.text(
            f"""
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY blind_user_id
                           ORDER BY COALESCE(accepted_at, created_at) DESC, created_at DESC, id DESC
                       ) AS rn
                FROM assistant_pairings
                WHERE status = 'active'
            )
            UPDATE assistant_pairings
            SET status = 'unlinked',
                assistant_user_id = NULL,
                invite_code = {released_code},
                expires_at = COALESCE(expires_at, {current_timestamp})
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY assistant_user_id
                           ORDER BY COALESCE(accepted_at, created_at) DESC, created_at DESC, id DESC
                       ) AS rn
                FROM assistant_pairings
                WHERE status = 'active' AND assistant_user_id IS NOT NULL
            )
            UPDATE assistant_pairings
            SET status = 'unlinked',
                assistant_user_id = NULL,
                invite_code = {released_code},
                expires_at = COALESCE(expires_at, {current_timestamp})
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY blind_user_id
                           ORDER BY created_at DESC, id DESC
                       ) AS rn
                FROM connections
                WHERE status = 'active'
            )
            UPDATE connections
            SET status = 'revoked',
                revoked_at = {current_timestamp}
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            WITH ranked AS (
                SELECT id,
                       ROW_NUMBER() OVER (
                           PARTITION BY assistant_user_id
                           ORDER BY created_at DESC, id DESC
                       ) AS rn
                FROM connections
                WHERE status = 'active'
            )
            UPDATE connections
            SET status = 'revoked',
                revoked_at = {current_timestamp}
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
            """
        )
    )


def upgrade() -> None:
    bind = op.get_bind()
    dialect_name = bind.dialect.name

    _cleanup_exact_pair_duplicates(dialect_name)

    op.execute(sa.text("DROP INDEX IF EXISTS ux_connections_active_assistant_user"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_connections_active_blind_user"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_assistant_pairings_active_assistant_user"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_assistant_pairings_active_blind_user"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_connections_active_pair"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_assistant_pairings_active_pair"))
    op.execute(sa.text("DROP INDEX IF EXISTS ix_assistant_pairings_invite_code"))

    op.execute(
        sa.text(
            "CREATE INDEX IF NOT EXISTS ix_assistant_pairings_invite_code "
            "ON assistant_pairings (invite_code)"
        )
    )
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_assistant_pairings_active_pair "
            "ON assistant_pairings (blind_user_id, assistant_user_id) "
            "WHERE status = 'active' AND assistant_user_id IS NOT NULL"
        )
    )
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_connections_active_pair "
            "ON connections (blind_user_id, assistant_user_id) WHERE status = 'active'"
        )
    )


def downgrade() -> None:
    bind = op.get_bind()
    dialect_name = bind.dialect.name

    _cleanup_exclusive_duplicates(dialect_name)

    op.execute(sa.text("DROP INDEX IF EXISTS ux_connections_active_pair"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_assistant_pairings_active_pair"))
    op.execute(sa.text("DROP INDEX IF EXISTS ix_assistant_pairings_invite_code"))

    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ix_assistant_pairings_invite_code "
            "ON assistant_pairings (invite_code)"
        )
    )
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_assistant_pairings_active_blind_user "
            "ON assistant_pairings (blind_user_id) WHERE status = 'active'"
        )
    )
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_assistant_pairings_active_assistant_user "
            "ON assistant_pairings (assistant_user_id) WHERE status = 'active'"
        )
    )
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_connections_active_blind_user "
            "ON connections (blind_user_id) WHERE status = 'active'"
        )
    )
    op.execute(
        sa.text(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_connections_active_assistant_user "
            "ON connections (assistant_user_id) WHERE status = 'active'"
        )
    )
