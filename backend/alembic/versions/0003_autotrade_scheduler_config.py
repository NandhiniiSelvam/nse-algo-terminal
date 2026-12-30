"""Add autotrade_scheduler_configs table for 24/7 trading-day scheduler.

Revision ID: 0003_autotrade_scheduler_config
Revises: 0002_user_capital_config
Create Date: 2026-12-30
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0003_autotrade_scheduler_config"
down_revision: Union[str, None] = "0002_user_capital_config"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "autotrade_scheduler_configs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_email", sa.String(length=255), nullable=False),
        sa.Column("active_mode", sa.String(length=16), nullable=False),
        sa.Column("auto_trading_enabled", sa.Boolean(), nullable=False),
        sa.Column("last_tick_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_tick_summary", sa.Text(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_email"),
    )
    op.create_index(
        "ix_autotrade_scheduler_configs_user_email",
        "autotrade_scheduler_configs",
        ["user_email"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ix_autotrade_scheduler_configs_user_email", table_name="autotrade_scheduler_configs")
    op.drop_table("autotrade_scheduler_configs")
