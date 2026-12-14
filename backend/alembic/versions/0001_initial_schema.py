"""Initial Phase 2 schema: users, broker_credentials, strategies, risk, orders, positions, trades, audits, notifications.

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-09
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0001_initial_schema"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("password_hash", sa.String(length=512), nullable=False),
        sa.Column("role", sa.String(length=32), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("email"),
    )
    op.create_index("ix_users_email", "users", ["email"], unique=True)

    op.create_table(
        "broker_credentials",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("broker_name", sa.String(length=64), nullable=False),
        sa.Column("client_code_enc", sa.Text(), nullable=False),
        sa.Column("api_key_enc", sa.Text(), nullable=False),
        sa.Column("pin_enc", sa.Text(), nullable=False),
        sa.Column("totp_secret_enc", sa.Text(), nullable=False),
        sa.Column("static_ipv4", sa.String(length=64), nullable=False),
        sa.Column("max_ops", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id"),
    )

    op.create_table(
        "strategies",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("code", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("is_core_slot", sa.Boolean(), nullable=False),
        sa.Column("rules_configured", sa.Boolean(), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("segment", sa.String(length=48), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("execution_mode", sa.String(length=24), nullable=False),
        sa.Column("required_capital_inr", sa.Float(), nullable=False),
        sa.Column("margin_required_inr", sa.Float(), nullable=False),
        sa.Column("risk_per_trade_inr", sa.Float(), nullable=False),
        sa.Column("stop_loss_config", sa.String(length=255), nullable=False),
        sa.Column("target_config", sa.String(length=255), nullable=False),
        sa.Column("max_open_positions", sa.Integer(), nullable=False),
        sa.Column("suitable_regimes", sa.JSON(), nullable=False),
        sa.Column("rules_json", sa.JSON(), nullable=False),
        sa.Column("metrics_json", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code"),
    )
    op.create_index("ix_strategies_code", "strategies", ["code"], unique=True)

    op.create_table(
        "daily_risk_states",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("trading_date", sa.Date(), nullable=False),
        sa.Column("execution_env", sa.String(length=16), nullable=False),
        sa.Column("daily_max_loss_inr", sa.Float(), nullable=False),
        sa.Column("initial_risk_per_trade_inr", sa.Float(), nullable=False),
        sa.Column("max_concurrent_planned_risk_inr", sa.Float(), nullable=False),
        sa.Column("remaining_risk_reserve_inr", sa.Float(), nullable=False),
        sa.Column("realized_pnl_inr", sa.Float(), nullable=False),
        sa.Column("unrealized_pnl_inr", sa.Float(), nullable=False),
        sa.Column("estimated_charges_inr", sa.Float(), nullable=False),
        sa.Column("pending_order_exposure_inr", sa.Float(), nullable=False),
        sa.Column("open_position_exposure_inr", sa.Float(), nullable=False),
        sa.Column("open_positions_count", sa.Integer(), nullable=False),
        sa.Column("max_open_positions", sa.Integer(), nullable=False),
        sa.Column("max_capital_utilization_pct", sa.Float(), nullable=False),
        sa.Column("consecutive_losses", sa.Integer(), nullable=False),
        sa.Column("max_consecutive_losses", sa.Integer(), nullable=False),
        sa.Column("daily_trades_count", sa.Integer(), nullable=False),
        sa.Column("daily_trade_limit", sa.Integer(), nullable=False),
        sa.Column("emergency_shutdown_active", sa.Boolean(), nullable=False),
        sa.Column("shutdown_reason", sa.String(length=512), nullable=True),
        sa.Column("naked_selling_blocked", sa.Boolean(), nullable=False),
        sa.Column("last_reconciled_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("trading_date", "execution_env", name="uq_risk_date_env"),
    )

    op.create_table(
        "orders",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("execution_env", sa.String(length=16), nullable=False),
        sa.Column("broker_order_id", sa.String(length=64), nullable=False),
        sa.Column("strategy_id", sa.String(length=64), nullable=True),
        sa.Column("strategy_name", sa.String(length=128), nullable=False),
        sa.Column("symbol", sa.String(length=64), nullable=False),
        sa.Column("side", sa.String(length=8), nullable=False),
        sa.Column("order_type", sa.String(length=16), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("filled_qty", sa.Integer(), nullable=False),
        sa.Column("price", sa.Float(), nullable=False),
        sa.Column("trigger_price", sa.Float(), nullable=True),
        sa.Column("stage", sa.String(length=32), nullable=False),
        sa.Column("trade_quality_score", sa.Integer(), nullable=False),
        sa.Column("duplicate_guard_hash", sa.String(length=128), nullable=False),
        sa.Column("rejection_reason", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["strategy_id"], ["strategies.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )

    op.create_table(
        "positions",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("execution_env", sa.String(length=16), nullable=False),
        sa.Column("strategy_id", sa.String(length=64), nullable=True),
        sa.Column("strategy_name", sa.String(length=128), nullable=False),
        sa.Column("symbol", sa.String(length=64), nullable=False),
        sa.Column("underlying", sa.String(length=24), nullable=False),
        sa.Column("option_type", sa.String(length=16), nullable=True),
        sa.Column("expiry", sa.String(length=32), nullable=False),
        sa.Column("side", sa.String(length=24), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("lots", sa.Integer(), nullable=False),
        sa.Column("entry_premium", sa.Float(), nullable=False),
        sa.Column("current_premium", sa.Float(), nullable=False),
        sa.Column("stop_loss_price", sa.Float(), nullable=False),
        sa.Column("target_price", sa.Float(), nullable=False),
        sa.Column("trailing_sl_active", sa.Boolean(), nullable=False),
        sa.Column("planned_risk_inr", sa.Float(), nullable=False),
        sa.Column("unrealized_pnl_inr", sa.Float(), nullable=False),
        sa.Column("exit_status", sa.String(length=32), nullable=False),
        sa.Column("greeks_json", sa.JSON(), nullable=False),
        sa.Column("broker_verified", sa.Boolean(), nullable=False),
        sa.Column("opened_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["strategy_id"], ["strategies.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )

    op.create_table(
        "trades",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("execution_env", sa.String(length=16), nullable=False),
        sa.Column("strategy_id", sa.String(length=64), nullable=True),
        sa.Column("strategy_name", sa.String(length=128), nullable=False),
        sa.Column("symbol", sa.String(length=64), nullable=False),
        sa.Column("regime_at_entry", sa.String(length=48), nullable=False),
        sa.Column("quality_score", sa.Integer(), nullable=False),
        sa.Column("entry_price", sa.Float(), nullable=False),
        sa.Column("exit_price", sa.Float(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("gross_pnl_inr", sa.Float(), nullable=False),
        sa.Column("charges_inr", sa.Float(), nullable=False),
        sa.Column("slippage_inr", sa.Float(), nullable=False),
        sa.Column("net_pnl_inr", sa.Float(), nullable=False),
        sa.Column("exit_reason", sa.String(length=32), nullable=False),
        sa.Column("entry_justification", sa.Text(), nullable=False),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["strategy_id"], ["strategies.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )

    op.create_table(
        "audit_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("actor", sa.String(length=32), nullable=False),
        sa.Column("action", sa.String(length=64), nullable=False),
        sa.Column("detail", sa.Text(), nullable=False),
        sa.Column("severity", sa.String(length=16), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )

    op.create_table(
        "notifications",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("severity", sa.String(length=16), nullable=False),
        sa.Column("category", sa.String(length=32), nullable=False),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("read", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade() -> None:
    op.drop_table("notifications")
    op.drop_table("audit_logs")
    op.drop_table("trades")
    op.drop_table("positions")
    op.drop_table("orders")
    op.drop_table("daily_risk_states")
    op.drop_table("strategies")
    op.drop_table("broker_credentials")
    op.drop_table("users")
