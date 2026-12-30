"""Upgrade risk per trade to 2% (₹200 on ₹10k) and cap daily_trade_limit at 2.

Revision ID: 0007_2pct_risk_max2_trades
Revises: 0006_single_live_mode
Create Date: 2026-12-31
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0007_2pct_risk_max2_trades"
down_revision: Union[str, None] = "0006_single_live_mode"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("UPDATE daily_risk_states SET daily_trade_limit = 2 WHERE daily_trade_limit > 2")
    op.execute("UPDATE daily_risk_states SET initial_risk_per_trade_inr = 200.0")
    op.execute(
        "UPDATE strategies SET risk_per_trade_inr = 200.0, "
        "stop_loss_config = 'Just beyond VWAP (SL distance <= 2% saved capital)' "
        "WHERE id = 'strat-vwap-pullback'"
    )
    op.execute(
        "UPDATE strategies SET risk_per_trade_inr = 200.0 WHERE id = 'strat-1h-breakout'"
    )


def downgrade() -> None:
    op.execute("UPDATE daily_risk_states SET daily_trade_limit = 6 WHERE daily_trade_limit = 2")
    op.execute("UPDATE strategies SET risk_per_trade_inr = 100.0 WHERE id IN ('strat-vwap-pullback', 'strat-1h-breakout')")
