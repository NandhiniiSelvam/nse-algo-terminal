"""Set default saved_capital_inr to ₹10,000.

Revision ID: 0004_default_capital_10k
Revises: 0003_autotrade_scheduler_config
Create Date: 2026-12-30
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0004_default_capital_10k"
down_revision: Union[str, None] = "0003_autotrade_scheduler_config"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("UPDATE user_capital_configs SET saved_capital_inr = 10000.0 WHERE saved_capital_inr = 100000.0")


def downgrade() -> None:
    op.execute("UPDATE user_capital_configs SET saved_capital_inr = 100000.0 WHERE saved_capital_inr = 10000.0")
