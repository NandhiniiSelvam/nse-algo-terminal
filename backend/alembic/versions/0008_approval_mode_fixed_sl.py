"""Add user trade-approval mode, fixed SL flag, and pending_trade_setups table.

Revision ID: 0008_approval_mode_fixed_sl
Revises: 0007_2pct_risk_max2_trades
Create Date: 2026-12-31
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0008_approval_mode_fixed_sl"
down_revision: Union[str, None] = "0007_2pct_risk_max2_trades"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    sched_cols = {col["name"] for col in inspector.get_columns("autotrade_scheduler_configs")}
    if "require_trade_approval" not in sched_cols:
        op.add_column(
            "autotrade_scheduler_configs",
            sa.Column("require_trade_approval", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        )
    if "use_fixed_sl" not in sched_cols:
        op.add_column(
            "autotrade_scheduler_configs",
            sa.Column("use_fixed_sl", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        )

    if not inspector.has_table("pending_trade_setups"):
        op.create_table(
            "pending_trade_setups",
            sa.Column("id", sa.String(length=64), nullable=False),
            sa.Column("execution_env", sa.String(length=16), nullable=False),
            sa.Column("underlying", sa.String(length=16), nullable=False),
            sa.Column("market_symbol", sa.String(length=32), nullable=False),
            sa.Column("strategy_name", sa.String(length=128), nullable=False),
            sa.Column("direction", sa.String(length=8), nullable=False),
            sa.Column("contract_symbol", sa.String(length=64), nullable=False),
            sa.Column("symbol_token", sa.String(length=32), nullable=False),
            sa.Column("exchange", sa.String(length=16), nullable=False),
            sa.Column("option_type", sa.String(length=8), nullable=False),
            sa.Column("expiry", sa.String(length=24), nullable=False),
            sa.Column("strike", sa.Float(), nullable=False),
            sa.Column("quantity", sa.Integer(), nullable=False),
            sa.Column("lots", sa.Integer(), nullable=False),
            sa.Column("ltp_at_signal", sa.Float(), nullable=False),
            sa.Column("fixed_sl", sa.Float(), nullable=False),
            sa.Column("target_price", sa.Float(), nullable=False),
            sa.Column("planned_risk_inr", sa.Float(), nullable=False),
            sa.Column("bar_timestamp", sa.String(length=48), nullable=False),
            sa.Column("dup_hash", sa.String(length=64), nullable=False),
            sa.Column("status", sa.String(length=16), nullable=False),
            sa.Column("summary_text", sa.Text(), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_pending_trade_setups_status", "pending_trade_setups", ["status"])
        op.create_index("ix_pending_trade_setups_underlying", "pending_trade_setups", ["underlying"])
        op.create_index("ix_pending_trade_setups_dup_hash", "pending_trade_setups", ["dup_hash"])


def downgrade() -> None:
    op.drop_table("pending_trade_setups")
    op.drop_column("autotrade_scheduler_configs", "use_fixed_sl")
    op.drop_column("autotrade_scheduler_configs", "require_trade_approval")