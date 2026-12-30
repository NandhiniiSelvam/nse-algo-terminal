"""Set minimum required strategy capital to ₹10,000.

Revision ID: 0005_min_required_capital_10k
Revises: 0004_default_capital_10k
Create Date: 2026-12-30
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0005_min_required_capital_10k"
down_revision: Union[str, None] = "0004_default_capital_10k"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "UPDATE strategies SET required_capital_inr = 10000.0, margin_required_inr = 5000.0, risk_per_trade_inr = 100.0 "
        "WHERE id IN ('strat-vwap-pullback', 'strat-1h-breakout')"
    )


def downgrade() -> None:
    op.execute(
        "UPDATE strategies SET required_capital_inr = 50000.0, margin_required_inr = 15000.0, risk_per_trade_inr = 1000.0 "
        "WHERE id IN ('strat-vwap-pullback', 'strat-1h-breakout')"
    )
