import uuid
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_optional_user
from app.broker.smartapi_client import smartapi_client
from app.core.config import get_settings
from app.core.security import decrypt_secret
from app.db.models import AuditLog, BrokerCredential, Order, Position, Strategy, Trade, User, UserCapitalConfig
from app.db.session import get_db
from app.strategies.autotrader import (
    IntradayCandle,
    auto_square_off_315pm,
    modify_dynamic_vwap_sl_target,
    run_autotrade_engine,
)
from app.workers.autotrade_scheduler import get_or_create_scheduler_config, manual_close_position, run_trading_day_tick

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
        cfg = UserCapitalConfig(user_email=email, saved_capital_inr=10000.0)
        db.add(cfg)
        await db.commit()
        await db.refresh(cfg)
    return cfg


async def get_strategy_min_capitals(db: AsyncSession) -> tuple[float, float]:
    res = await db.execute(select(Strategy).where(Strategy.id.in_(["strat-vwap-pullback", "strat-1h-breakout"])))
    by_id = {s.id: float(s.required_capital_inr) for s in res.scalars().all()}
    return by_id.get("strat-vwap-pullback", 10000.0), by_id.get("strat-1h-breakout", 10000.0)


@router.get("/capital")
async def get_saved_capital(db: AsyncSession = Depends(get_db)) -> dict:
    email = get_settings().DEFAULT_OPERATOR_EMAIL
    cfg = await _get_or_create_capital(db, email)
    s1_min, s2_min = await get_strategy_min_capitals(db)
    min_req = min(s1_min, s2_min)
    risk_2pct = round(cfg.saved_capital_inr * 0.02, 2)
    return {
        "user_email": cfg.user_email,
        "saved_capital_inr": cfg.saved_capital_inr,
        "risk_per_trade_inr": risk_2pct,
        "risk_per_trade_1pct_inr": risk_2pct,
        "required_capital_inr": min_req,
        "meets_strategy_requirement": cfg.saved_capital_inr >= min_req,
        "updated_at": cfg.updated_at.isoformat(),
    }


@router.put("/capital")
async def update_saved_capital(
    body: CapitalUpdateRequest,
    user: Optional[User] = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    email = user.email if user else get_settings().DEFAULT_OPERATOR_EMAIL
    cfg = await _get_or_create_capital(db, email)
    old_val = cfg.saved_capital_inr
    cfg.saved_capital_inr = round(body.saved_capital_inr, 2)
    s1_min, s2_min = await get_strategy_min_capitals(db)
    min_req = min(s1_min, s2_min)
    db.add(
        AuditLog(
            actor="USER",
            action="SAVED_CAPITAL_UPDATED",
            detail=f"{email} updated saved capital: ₹{old_val:,.2f} -> ₹{cfg.saved_capital_inr:,.2f}",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(cfg)
    risk_2pct = round(cfg.saved_capital_inr * 0.02, 2)
    return {
        "user_email": cfg.user_email,
        "saved_capital_inr": cfg.saved_capital_inr,
        "risk_per_trade_inr": risk_2pct,
        "risk_per_trade_1pct_inr": risk_2pct,
        "required_capital_inr": min_req,
        "meets_strategy_requirement": cfg.saved_capital_inr >= min_req,
        "updated_at": cfg.updated_at.isoformat(),
    }


@router.post("/fetch-broker-balance")
async def fetch_broker_balance(
    user: Optional[User] = Depends(get_optional_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Fetches available cash balance from Angel One SmartAPI getRMS and updates saved trading capital."""
    email = user.email if user else get_settings().DEFAULT_OPERATOR_EMAIL
    cred_res = await db.execute(select(BrokerCredential).limit(1))
    cred = cred_res.scalar_one_or_none()
    if cred is None or not cred.api_key_enc:
        raise HTTPException(
            status_code=400,
            detail="Angel One SmartAPI is not configured yet. Go to Settings to save and connect your broker API credentials.",
        )

    try:
        api_key = decrypt_secret(cred.api_key_enc)
        if not smartapi_client.session.connected or not smartapi_client.session.jwt_token:
            await smartapi_client.authenticate_with_totp(
                client_code=decrypt_secret(cred.client_code_enc),
                api_key=api_key,
                pin=decrypt_secret(cred.pin_enc),
                totp_secret=decrypt_secret(cred.totp_secret_enc),
                static_ipv4=cred.static_ipv4,
            )
        funds = await smartapi_client.fetch_funds(api_key=api_key)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Unable to fetch balance from Angel One SmartAPI: {exc}") from exc

    raw_cash = funds.get("availablecash") or funds.get("net") or funds.get("availableintradaypayin") or 0
    try:
        fetched_balance = round(float(str(raw_cash).replace(",", "")), 2)
    except ValueError as exc:
        raise HTTPException(status_code=502, detail=f"Unexpected SmartAPI balance payload: {funds}") from exc

    cfg = await _get_or_create_capital(db, email)
    cfg.saved_capital_inr = fetched_balance
    s1_min, s2_min = await get_strategy_min_capitals(db)
    min_req = min(s1_min, s2_min)
    db.add(
        AuditLog(
            actor="BROKER_RMS",
            action="BROKER_BALANCE_FETCHED",
            detail=f"Synced Angel One available cash balance: ₹{fetched_balance:,.2f}",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(cfg)
    risk_2pct = round(cfg.saved_capital_inr * 0.02, 2)
    return {
        "connected": True,
        "fetchedBalanceInr": fetched_balance,
        "saved_capital_inr": cfg.saved_capital_inr,
        "risk_per_trade_inr": risk_2pct,
        "risk_per_trade_1pct_inr": risk_2pct,
        "required_capital_inr": min_req,
        "meets_strategy_requirement": cfg.saved_capital_inr >= min_req,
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
    s1_min, s2_min = await get_strategy_min_capitals(db)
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
        s1_min_capital=s1_min,
        s2_min_capital=s2_min,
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

    live_api_key: Optional[str] = None
    if cfg.active_mode == "LIVE" and open_positions and smartapi_client.session.connected:
        cred_res = await db.execute(select(BrokerCredential).limit(1))
        cred = cred_res.scalar_one_or_none()
        if cred and cred.api_key_enc:
            try:
                live_api_key = decrypt_secret(cred.api_key_enc)
            except Exception:
                live_api_key = None

    serialized_positions = []
    for p in open_positions:
        cur_px = p.current_premium
        cur_pnl = p.unrealized_pnl_inr
        if live_api_key and p.option_type in ("CE", "PE"):
            opt_token = str((p.greeks_json or {}).get("symboltoken") or "")
            opt_exch = str((p.greeks_json or {}).get("exchange") or ("BFO" if p.underlying == "SENSEX" else "NFO"))
            if opt_token:
                try:
                    cur_px = await smartapi_client.fetch_ltp(
                        api_key=live_api_key,
                        exchange=opt_exch,
                        tradingsymbol=p.symbol,
                        symboltoken=opt_token,
                    )
                    is_long = p.side in ("BUY", "LONG")
                    cur_pnl = round(((cur_px - p.entry_premium) if is_long else (p.entry_premium - cur_px)) * p.quantity, 2)
                except Exception:
                    pass
        serialized_positions.append(
            {
                "id": p.id,
                "env": p.execution_env,
                "symbol": p.symbol,
                "underlying": p.underlying,
                "strategyName": p.strategy_name,
                "side": p.side,
                "quantity": p.quantity,
                "entryPremium": p.entry_premium,
                "currentPremium": cur_px,
                "stopLossPrice": p.stop_loss_price,
                "targetPrice": p.target_price,
                "unrealizedPnlInr": cur_pnl,
                "trailingSlActive": p.trailing_sl_active,
                "openedAt": p.opened_at.isoformat(),
            }
        )

    return {
        "activeMode": cfg.active_mode,
        "autoTradingEnabled": cfg.auto_trading_enabled,
        "lastTickAt": cfg.last_tick_at.isoformat() if cfg.last_tick_at else None,
        "lastTickSummary": cfg.last_tick_summary,
        "smartApiConnected": smartapi_client.session.connected,
        "openPositions": serialized_positions,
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


@router.post("/scheduler/positions/{position_id}/close")
async def close_scheduler_position(
    position_id: str,
    db: AsyncSession = Depends(get_db),
) -> dict:
    try:
        return await manual_close_position(db, position_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
