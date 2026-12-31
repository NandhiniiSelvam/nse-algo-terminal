"""Persist encrypted SmartAPI session tokens across restarts and enable offline auto-take mode.

Revision ID: 0009_persist_smartapi_session
Revises: 0008_approval_mode_fixed_sl
Create Date: 2026-12-31
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0009_persist_smartapi_session"
down_revision: Union[str, None] = "0008_approval_mode_fixed_sl"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    cred_cols = {col["name"] for col in inspector.get_columns("broker_credentials")}
    if "jwt_token_enc" not in cred_cols:
        op.add_column(
            "broker_credentials",
            sa.Column("jwt_token_enc", sa.Text(), nullable=False, server_default=""),
        )
    if "refresh_token_enc" not in cred_cols:
        op.add_column(
            "broker_credentials",
            sa.Column("refresh_token_enc", sa.Text(), nullable=False, server_default=""),
        )
    if "feed_token_enc" not in cred_cols:
        op.add_column(
            "broker_credentials",
            sa.Column("feed_token_enc", sa.Text(), nullable=False, server_default=""),
        )
    if "session_last_login_at" not in cred_cols:
        op.add_column(
            "broker_credentials",
            sa.Column("session_last_login_at", sa.DateTime(timezone=True), nullable=True),
        )

    op.execute(
        sa.text(
            "UPDATE autotrade_scheduler_configs "
            "SET auto_trading_enabled = true, require_trade_approval = false, use_fixed_sl = true"
        )
    )


def downgrade() -> None:
    op.drop_column("broker_credentials", "session_last_login_at")
    op.drop_column("broker_credentials", "feed_token_enc")
    op.drop_column("broker_credentials", "refresh_token_enc")
    op.drop_column("broker_credentials", "jwt_token_enc")
