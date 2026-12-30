import uuid
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.broker.smartapi_client import smartapi_client
from app.core.config import get_settings
from app.db.models import AuditLog, Order, Position, Trade, User, UserCapitalConfig
from app.db.session import get_db
from app.strategies.autotrader import (
    IntradayCandle,
    auto_square_off_315pm,
    modify_dynamic_vwap_sl_target,
    run_autotrade_engine,
)
from app.workers.autotrade_scheduler import get_or_create_scheduler_config, run_trading_day_tick

router = APIRouter(prefix="/autotrade", tags=["Autotrading Engine"])


class CapitalUpdateRequest(BaseModel):
    saved_capital_inr: float = Field(gt=0, description="User trading capital in INR")


class CandlePayload(BaseModel):
    timestamp: str
    open: float = Field(gt=0)
    high: float = Field(gt=0)
    low: float = Field(gt=0)
    close: float = Field(gt=0)
    volume: float = Field(ge=0)


class AutotradeRunRequest(BaseModel):
    symbol: str = "NIFTY 50"
    symbol_token: str = "99926000"
    exchange: str = "NSE"
    candles: List[CandlePayload]
    daily_turnover_inr: float = Field(default=1_000_000_000.0, ge=0)
    major_news_event: bool = False
    prev_day_close: Optional[float] = None
    execution_mode: Literal["PAPER", "LIVE"] = "PAPER"


class ModifySlTargetRequest(BaseModel):
    broker_order_id: str
    symbol: str
    symbol_token: str = "2885"
    quantity: int = Field(gt=0)
    new_sl: float = Field(gt=0)
    new_target: float = Field(gt=0)
    execution_mode: Literal["PAPER", "LIVE"] = "PAPER"


class SquareOffRequest(BaseModel):
    execution_mode: Literal["PAPER", "LIVE"] = "PAPER"
    current_hhmm: str = "15:15"


async def _get_or_create_capital(db: AsyncSession, email: str) -> UserCapitalConfig:
    res = await db.execute(select(UserCapitalConfig).where(UserCapitalConfig.user_email == email))
    cfg = res.scalar_one_or_none()
    if cfg is None:
        cfg = UserCapitalConfig(user_email=email, saved_capital_inr=100000.0)
        db.add(cfg)
        await db.commit()
        await db.refresh(cfg)
    return cfg


@router.get("/capital")
async def get_saved_capital(db: AsyncSession = Depends(get_db)) -> dict:
    email = get_settings().DEFAULT_OPERATOR_EMAIL
    cfg = await _get_or_create_capital(db, email)
    return {
        "user_email": cfg.user_email,
        "saved_capital_inr": cfg.saved_capital_inr,
        "risk_per_trade_1pct_inr": round(cfg.saved_capital_inr * 0.01, 2),
        "updated_at": cfg.updated_at.isoformat(),
    }


@router.put("/capital")
async def update_saved_capital(
    body: CapitalUpdateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    cfg = await _get_or_create_capital(db, user.email)
    old_val = cfg.saved_capital_inr
    cfg.saved_capital_inr = round(body.saved_capital_inr, 2)
    db.add(
        AuditLog(
            actor="USER",
            action="SAVED_CAPITAL_UPDATED",
            detail=f"{user.email} updated saved capital: ₹{old_val:,.2f} -> ₹{cfg.saved_capital_inr:,.2f}",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(cfg)
    return {
        "user_email": cfg.user_email,
        "saved_capital_inr": cfg.saved_capital_inr,
        "risk_per_trade_1pct_inr": round(cfg.saved_capital_inr * 0.01, 2),
        "updated_at": cfg.updated_at.isoformat(),
    }


@router.post("/run")
async def run_autotrade(
    body: AutotradeRunRequest,
    db: AsyncSession = Depends(get_db),
) -> dict:
    if not body.candles:
        raise HTTPException(status_code=422, detail="At least 1 candle is required.")

    email = get_settings().DEFAULT_OPERATOR_EMAIL
    cfg = await _get_or_create_capital(db, email)
    candles = [IntradayCandle(**c.model_dump()) for c in body.candles]

    result = run_autotrade_engine(
        symbol=body.symbol,
        symbol_token=body.symbol_token,
        exchange=body.exchange,
        saved_capital=cfg.saved_capital_inr,
        candles=candles,
        daily_turnover_inr=body.daily_turnover_inr,
        major_news_event=body.major_news_event,
        prev_day_close=body.prev_day_close,
        execution_mode=body.execution_mode,
        broker_client=smartapi_client,
    )

    if result["trade_valid"]:
        strat_id = "strat-vwap-pullback" if result["strategy_used"] == "VWAP Pullback" else "strat-1h-breakout"
        db.add(
            Order(
                id=f"ord-{uuid.uuid4().hex[:10]}",
                execution_env=body.execution_mode,
                broker_order_id=f"AO-{uuid.uuid4().hex[:6].upper()}",
                strategy_id=strat_id,
                strategy_name=result["strategy_used"],
                symbol=body.symbol,
                side=result["direction"],
                order_type="LIMIT",
                quantity=result["quantity"],
                filled_qty=result["quantity"] if body.execution_mode == "PAPER" else 0,
                price=result["entry_price"],
                trigger_price=result["stop_loss"],
                stage="FILLED_SL_ARMED" if body.execution_mode == "PAPER" else "SUBMITTED_TO_BROKER",
                trade_quality_score=85,
                duplicate_guard_hash=f"auto:{uuid.uuid4().hex[:10]}",
            )
        )
        db.add(
            AuditLog(
                actor="EXECUTION_ENGINE",
                action="AUTOTRADE_SIGNAL_EXECUTED",
                detail=f"{result['strategy_used']} {result['direction']} {result['quantity']} {body.symbol} @ ₹{result['entry_price']}",
                severity="INFO",
            )
        )
        await db.commit()

    return result


@router.post("/modify-sl-target")
async def modify_vwap_sl_target(body: ModifySlTargetRequest) -> dict:
    return modify_dynamic_vwap_sl_target(
        broker_order_id=body.broker_order_id,
        symbol=body.symbol,
        symbol_token=body.symbol_token,
        quantity=body.quantity,
        new_sl=body.new_sl,
        new_target=body.new_target,
        execution_mode=body.execution_mode,
    )


@router.post("/square-off")
async def square_off_positions(body: SquareOffRequest, db: AsyncSession = Depends(get_db)) -> dict:
    res = await db.execute(select(Position).where(Position.execution_env == body.execution_mode))
    positions = [{"id": p.id, "symbol": p.symbol, "side": p.side, "quantity": p.quantity} for p in res.scalars().all()]
    outcome = auto_square_off_315pm(positions, current_hhmm=body.current_hhmm)
    if outcome["triggered"] and positions:
        for p_obj in (await db.execute(select(Position).where(Position.execution_env == body.execution_mode))).scalars().all():
            await db.delete(p_obj)
        db.add(
            AuditLog(
                actor="EXECUTION_ENGINE",
                action="AUTO_SQUARE_OFF_315PM",
                detail=f"Squared off {outcome['closedCount']} {body.execution_mode} position(s) at {body.current_hhmm}.",
                severity="INFO",
            )
        )
        await db.commit()
    return outcome


class SchedulerModeUpdateRequest(BaseModel):
    active_mode: Literal["DEMO", "PAPER", "LIVE"]
    auto_trading_enabled: bool = True


@router.get("/scheduler/status")
async def get_scheduler_status(db: AsyncSession = Depends(get_db)) -> dict:
    cfg = await get_or_create_scheduler_config(db)
    pos_res = await db.execute(select(Position).where(Position.execution_env == cfg.active_mode))
    trd_res = await db.execute(
        select(Trade).where(Trade.execution_env == cfg.active_mode).order_by(Trade.closed_at.desc()).limit(20)
    )
    open_positions = pos_res.scalars().all()
    recent_trades = trd_res.scalars().all()
    return {
        "activeMode": cfg.active_mode,
        "autoTradingEnabled": cfg.auto_trading_enabled,
        "lastTickAt": cfg.last_tick_at.isoformat() if cfg.last_tick_at else None,
        "lastTickSummary": cfg.last_tick_summary,
        "smartApiConnected": smartapi_client.session.connected,
        "openPositions": [
            {
                "id": p.id,
                "env": p.execution_env,
                "symbol": p.symbol,
                "underlying": p.underlying,
                "strategyName": p.strategy_name,
                "side": p.side,
                "quantity": p.quantity,
                "entryPremium": p.entry_premium,
                "currentPremium": p.current_premium,
                "stopLossPrice": p.stop_loss_price,
                "targetPrice": p.target_price,
                "unrealizedPnlInr": p.unrealized_pnl_inr,
                "trailingSlActive": p.trailing_sl_active,
                "openedAt": p.opened_at.isoformat(),
            }
            for p in open_positions
        ],
        "recentTrades": [
            {
                "id": t.id,
                "env": t.execution_env,
                "symbol": t.symbol,
                "strategyName": t.strategy_name,
                "entryPrice": t.entry_price,
                "exitPrice": t.exit_price,
                "quantity": t.quantity,
                "netPnlInr": t.net_pnl_inr,
                "exitReason": t.exit_reason,
                "closedAt": t.closed_at.isoformat(),
            }
            for t in recent_trades
        ],
    }


@router.put("/scheduler/mode")
async def update_scheduler_mode(
    body: SchedulerModeUpdateRequest,
    db: AsyncSession = Depends(get_db),
) -> dict:
    cfg = await get_or_create_scheduler_config(db)
    cfg.active_mode = body.active_mode
    cfg.auto_trading_enabled = body.auto_trading_enabled
    db.add(
        AuditLog(
            actor="USER",
            action="SCHEDULER_MODE_UPDATED",
            detail=f"Trading-day scheduler set to mode={body.active_mode}, auto_trading={body.auto_trading_enabled}.",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(cfg)
    return {
        "activeMode": cfg.active_mode,
        "autoTradingEnabled": cfg.auto_trading_enabled,
        "lastTickSummary": cfg.last_tick_summary,
    }


@router.post("/scheduler/tick")
async def trigger_scheduler_tick(
    mode: Optional[Literal["DEMO", "PAPER", "LIVE"]] = None,
    db: AsyncSession = Depends(get_db),
) -> dict:
    return await run_trading_day_tick(db, override_mode=mode)
