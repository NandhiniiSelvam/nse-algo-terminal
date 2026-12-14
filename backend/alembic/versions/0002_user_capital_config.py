"""Add user_capital_configs table for saved autotrading capital.

Revision ID: 0002_user_capital_config
Revises: 0001_initial_schema
Create Date: 2026-12-14
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0002_user_capital_config"
down_revision: Union[str, None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_capital_configs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_email", sa.String(length=255), nullable=False),
        sa.Column("saved_capital_inr", sa.Float(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_email"),
    )
    op.create_index("ix_user_capital_configs_user_email", "user_capital_configs", ["user_email"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_user_capital_configs_user_email", table_name="user_capital_configs")
    op.drop_table("user_capital_configs")
