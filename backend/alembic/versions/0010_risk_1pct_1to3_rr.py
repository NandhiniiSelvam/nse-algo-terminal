"""Update risk per trade to 1% (₹100 on ₹10k) and Risk-Reward Ratio to 1:3 (3% target).

Revision ID: 0010_risk_1pct_1to3_rr
Revises: 0009_persist_smartapi_session
Create Date: 2026-12-31
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0010_risk_1pct_1to3_rr"
down_revision: Union[str, None] = "0009_persist_smartapi_session"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE strategies SET risk_per_trade_inr = 100.0, "
            "stop_loss_config = 'Just beyond VWAP (SL distance <= 1% saved capital)', "
            "target_config = 'SL distance × 3.0 (1:3 RR Dynamic Target)' "
            "WHERE id = 'strat-vwap-pullback'"
        )
    )
    op.execute(
        sa.text(
            "UPDATE strategies SET risk_per_trade_inr = 100.0, "
            "stop_loss_config = 'Fixed SL = 15 points (1% risk cap)', "
            "target_config = 'Fixed Target = 45 points (1:3 Risk-Reward)' "
            "WHERE id = 'strat-1h-breakout'"
        )
    )
    op.execute(
        sa.text(
            "UPDATE daily_risk_states SET initial_risk_per_trade_inr = 100.0"
        )
    )


def downgrade() -> None:
    op.execute(sa.text("UPDATE strategies SET risk_per_trade_inr = 200.0 WHERE id IN ('strat-vwap-pullback', 'strat-1h-breakout')"))
    op.execute(sa.text("UPDATE daily_risk_states SET initial_risk_per_trade_inr = 200.0"))
