"""Normalize numeric pairing codes and enforce active pairing uniqueness

Revision ID: 006_normalize_numeric_pairing_codes
Revises: 005_add_user_pairing_code
Create Date: 2026-05-07
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "006_normalize_numeric_pairing_codes"
down_revision: Union[str, None] = "005_add_user_pairing_code"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _released_code_sql(dialect_name: str) -> str:
    if dialect_name == "postgresql":
        return "'UNLINKED' || substr(replace(id::text, '-', ''), 1, 12)"
    return "'UNLINKED' || substr(replace(id, '-', ''), 1, 12)"


def _cleanup_active_duplicates(dialect_name: str) -> None:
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
    current_timestamp = "CURRENT_TIMESTAMP"

    op.add_column(
        "users",
        sa.Column("pairing_code_expires_at", sa.DateTime(timezone=True), nullable=True),
    )

    op.execute(
        sa.text(
            "UPDATE users SET pairing_code = NULL, pairing_code_expires_at = NULL "
            "WHERE role = 'ASSISTANT'"
        )
    )
    if dialect_name == "postgresql":
        op.execute(
            sa.text(
                "UPDATE users SET pairing_code = NULL, pairing_code_expires_at = NULL "
                "WHERE pairing_code IS NOT NULL AND pairing_code !~ '^[0-9]{6}$'"
            )
        )
        op.alter_column(
            "users",
            "pairing_code",
            existing_type=sa.String(length=20),
            type_=sa.String(length=6),
            existing_nullable=True,
        )
        op.create_check_constraint(
            "ck_users_pairing_code_length",
            "users",
            "pairing_code IS NULL OR length(pairing_code) = 6",
        )
    else:
        op.execute(
            sa.text(
                "UPDATE users SET pairing_code = NULL, pairing_code_expires_at = NULL "
                "WHERE pairing_code IS NOT NULL "
                "AND pairing_code NOT GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]'"
            )
        )

    op.execute(
        sa.text(
            "UPDATE users SET pairing_code_expires_at = NULL WHERE pairing_code IS NULL"
        )
    )
    op.execute(
        sa.text(
            f"""
            UPDATE assistant_pairings
            SET invite_code = {_released_code_sql(dialect_name)},
                expires_at = COALESCE(expires_at, {current_timestamp})
            WHERE status != 'active'
              AND invite_code IN (
                  SELECT pairing_code
                  FROM users
                  WHERE pairing_code IS NOT NULL
              )
            """
        )
    )
    _cleanup_active_duplicates(dialect_name)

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


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.drop_constraint("ck_users_pairing_code_length", "users", type_="check")
        op.alter_column(
            "users",
            "pairing_code",
            existing_type=sa.String(length=6),
            type_=sa.String(length=20),
            existing_nullable=True,
        )

    op.execute(sa.text("DROP INDEX IF EXISTS ux_connections_active_assistant_user"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_connections_active_blind_user"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_assistant_pairings_active_assistant_user"))
    op.execute(sa.text("DROP INDEX IF EXISTS ux_assistant_pairings_active_blind_user"))
    op.drop_column("users", "pairing_code_expires_at")
