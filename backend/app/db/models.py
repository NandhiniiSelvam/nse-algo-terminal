from datetime import date, datetime, timezone
from typing import Any, Dict, Optional

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    password_hash: Mapped[str] = mapped_column(String(512), nullable=False)
    role: Mapped[str] = mapped_column(String(32), default="operator", nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class BrokerCredential(Base):
    """Stores Angel One SmartAPI secrets encrypted via Fernet. Never returned in plaintext."""

    __tablename__ = "broker_credentials"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False)
    broker_name: Mapped[str] = mapped_column(String(64), default="Angel One SmartAPI", nullable=False)
    client_code_enc: Mapped[str] = mapped_column(Text, default="", nullable=False)
    api_key_enc: Mapped[str] = mapped_column(Text, default="", nullable=False)
    pin_enc: Mapped[str] = mapped_column(Text, default="", nullable=False)
    totp_secret_enc: Mapped[str] = mapped_column(Text, default="", nullable=False)
    static_ipv4: Mapped[str] = mapped_column(String(64), default="", nullable=False)
    max_ops: Mapped[int] = mapped_column(Integer, default=9, nullable=False)
    jwt_token_enc: Mapped[str] = mapped_column(Text, default="", nullable=False)
    refresh_token_enc: Mapped[str] = mapped_column(Text, default="", nullable=False)
    feed_token_enc: Mapped[str] = mapped_column(Text, default="", nullable=False)
    session_last_login_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class Strategy(Base):
    __tablename__ = "strategies"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    is_core_slot: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    rules_configured: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    segment: Mapped[str] = mapped_column(String(48), default="NIFTY_OPTIONS", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="DRAFT", nullable=False)
    execution_mode: Mapped[str] = mapped_column(String(24), default="UNASSIGNED", nullable=False)

    required_capital_inr: Mapped[float] = mapped_column(Float, default=25000.0, nullable=False)
    margin_required_inr: Mapped[float] = mapped_column(Float, default=15000.0, nullable=False)
    risk_per_trade_inr: Mapped[float] = mapped_column(Float, default=200.0, nullable=False)
    stop_loss_config: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    target_config: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    max_open_positions: Mapped[int] = mapped_column(Integer, default=1, nullable=False)

    suitable_regimes: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    rules_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    metrics_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class DailyRiskState(Base):
    """Centralized daily risk guard state isolated per (trading_date, execution_env)."""

    __tablename__ = "daily_risk_states"
    __table_args__ = (UniqueConstraint("trading_date", "execution_env", name="uq_risk_date_env"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    trading_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    execution_env: Mapped[str] = mapped_column(String(16), nullable=False, index=True)  # DEMO | PAPER | LIVE

    daily_max_loss_inr: Mapped[float] = mapped_column(Float, default=800.0, nullable=False)
    initial_risk_per_trade_inr: Mapped[float] = mapped_column(Float, default=100.0, nullable=False)
    max_concurrent_planned_risk_inr: Mapped[float] = mapped_column(Float, default=200.0, nullable=False)
    remaining_risk_reserve_inr: Mapped[float] = mapped_column(Float, default=600.0, nullable=False)

    realized_pnl_inr: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    unrealized_pnl_inr: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    estimated_charges_inr: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    pending_order_exposure_inr: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    open_position_exposure_inr: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)

    open_positions_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    max_open_positions: Mapped[int] = mapped_column(Integer, default=2, nullable=False)
    max_capital_utilization_pct: Mapped[float] = mapped_column(Float, default=50.0, nullable=False)
    consecutive_losses: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    max_consecutive_losses: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    daily_trades_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    daily_trade_limit: Mapped[int] = mapped_column(Integer, default=2, nullable=False)

    emergency_shutdown_active: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    shutdown_reason: Mapped[Optional[str]] = mapped_column(String(512), nullable=True)
    naked_selling_blocked: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    last_reconciled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class Order(Base):
    __tablename__ = "orders"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    execution_env: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    broker_order_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    strategy_id: Mapped[Optional[str]] = mapped_column(ForeignKey("strategies.id", ondelete="SET NULL"), nullable=True)
    strategy_name: Mapped[str] = mapped_column(String(128), nullable=False)
    symbol: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    side: Mapped[str] = mapped_column(String(8), nullable=False)  # BUY | SELL
    order_type: Mapped[str] = mapped_column(String(16), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    filled_qty: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    price: Mapped[float] = mapped_column(Float, nullable=False)
    trigger_price: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    stage: Mapped[str] = mapped_column(String(32), nullable=False)
    trade_quality_score: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    duplicate_guard_hash: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    rejection_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class Position(Base):
    __tablename__ = "positions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    execution_env: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    strategy_id: Mapped[Optional[str]] = mapped_column(ForeignKey("strategies.id", ondelete="SET NULL"), nullable=True)
    strategy_name: Mapped[str] = mapped_column(String(128), nullable=False)
    symbol: Mapped[str] = mapped_column(String(64), nullable=False)
    underlying: Mapped[str] = mapped_column(String(24), nullable=False)
    option_type: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    expiry: Mapped[str] = mapped_column(String(32), nullable=False)
    side: Mapped[str] = mapped_column(String(24), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    lots: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    entry_premium: Mapped[float] = mapped_column(Float, nullable=False)
    current_premium: Mapped[float] = mapped_column(Float, nullable=False)
    stop_loss_price: Mapped[float] = mapped_column(Float, nullable=False)
    target_price: Mapped[float] = mapped_column(Float, nullable=False)
    trailing_sl_active: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    planned_risk_inr: Mapped[float] = mapped_column(Float, nullable=False)
    unrealized_pnl_inr: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    exit_status: Mapped[str] = mapped_column(String(32), default="OPEN", nullable=False)
    greeks_json: Mapped[Dict[str, float]] = mapped_column(JSON, default=dict, nullable=False)
    broker_verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    opened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class Trade(Base):
    """Completed trade ledger strictly partitioned by execution_env (DEMO / PAPER / LIVE)."""

    __tablename__ = "trades"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    execution_env: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    strategy_id: Mapped[Optional[str]] = mapped_column(ForeignKey("strategies.id", ondelete="SET NULL"), nullable=True)
    strategy_name: Mapped[str] = mapped_column(String(128), nullable=False)
    symbol: Mapped[str] = mapped_column(String(64), nullable=False)
    regime_at_entry: Mapped[str] = mapped_column(String(48), nullable=False)
    quality_score: Mapped[int] = mapped_column(Integer, nullable=False)
    entry_price: Mapped[float] = mapped_column(Float, nullable=False)
    exit_price: Mapped[float] = mapped_column(Float, nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    gross_pnl_inr: Mapped[float] = mapped_column(Float, nullable=False)
    charges_inr: Mapped[float] = mapped_column(Float, nullable=False)
    slippage_inr: Mapped[float] = mapped_column(Float, nullable=False)
    net_pnl_inr: Mapped[float] = mapped_column(Float, nullable=False)
    exit_reason: Mapped[str] = mapped_column(String(32), nullable=False)
    entry_justification: Mapped[str] = mapped_column(Text, default="", nullable=False)
    closed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False, index=True)
    actor: Mapped[str] = mapped_column(String(32), nullable=False)
    action: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    detail: Mapped[str] = mapped_column(Text, nullable=False)
    severity: Mapped[str] = mapped_column(String(16), default="INFO", nullable=False)


class Notification(Base):
    __tablename__ = "notifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    severity: Mapped[str] = mapped_column(String(16), default="INFO", nullable=False)
    category: Mapped[str] = mapped_column(String(32), nullable=False)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    read: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class UserCapitalConfig(Base):
    """Persists the user's editable trading capital used by the Autotrader Engine."""

    __tablename__ = "user_capital_configs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    saved_capital_inr: Mapped[float] = mapped_column(Float, default=10000.0, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class AutotradeSchedulerConfig(Base):
    """Persists autonomous trading-day scheduler mode (DEMO / PAPER / LIVE), approval & SL policy."""

    __tablename__ = "autotrade_scheduler_configs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    active_mode: Mapped[str] = mapped_column(String(16), default="LIVE", nullable=False)
    auto_trading_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    require_trade_approval: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    use_fixed_sl: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    last_tick_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_tick_summary: Mapped[str] = mapped_column(Text, default="Scheduler initialized", nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)


class PendingTradeSetup(Base):
    """Trade setup detected by Strategy 1/2 awaiting user confirmation before placing LIVE Angel One order."""

    __tablename__ = "pending_trade_setups"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    execution_env: Mapped[str] = mapped_column(String(16), default="LIVE", nullable=False, index=True)
    underlying: Mapped[str] = mapped_column(String(16), nullable=False, index=True)  # NIFTY | SENSEX
    market_symbol: Mapped[str] = mapped_column(String(32), nullable=False)  # NIFTY 50 | SENSEX
    strategy_name: Mapped[str] = mapped_column(String(128), nullable=False)
    direction: Mapped[str] = mapped_column(String(8), nullable=False)  # BUY | SELL
    contract_symbol: Mapped[str] = mapped_column(String(64), nullable=False)
    symbol_token: Mapped[str] = mapped_column(String(32), nullable=False)
    exchange: Mapped[str] = mapped_column(String(16), nullable=False)  # NFO | BFO | NSE | BSE
    option_type: Mapped[str] = mapped_column(String(8), nullable=False)  # CE | PE | SPOT
    expiry: Mapped[str] = mapped_column(String(24), nullable=False)
    strike: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    lots: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    ltp_at_signal: Mapped[float] = mapped_column(Float, nullable=False)
    fixed_sl: Mapped[float] = mapped_column(Float, nullable=False)
    target_price: Mapped[float] = mapped_column(Float, nullable=False)
    planned_risk_inr: Mapped[float] = mapped_column(Float, nullable=False)
    bar_timestamp: Mapped[str] = mapped_column(String(48), nullable=False)
    dup_hash: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(16), default="PENDING", nullable=False, index=True)  # PENDING | EXECUTED | SKIPPED | EXPIRED
    summary_text: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
