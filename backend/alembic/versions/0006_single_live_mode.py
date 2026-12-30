"""Switch autonomous scheduler default to single LIVE Angel One mode.

Revision ID: 0006_single_live_mode
Revises: 0005_min_required_capital_10k
Create Date: 2026-12-30
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0006_single_live_mode"
down_revision: Union[str, None] = "0005_min_required_capital_10k"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("UPDATE autotrade_scheduler_configs SET active_mode = 'LIVE'")


def downgrade() -> None:
    op.execute("UPDATE autotrade_scheduler_configs SET active_mode = 'PAPER'")
