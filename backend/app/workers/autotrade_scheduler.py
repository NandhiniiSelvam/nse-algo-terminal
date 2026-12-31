"""
Autonomous Trading-Day Scheduler Worker:
- Runs automatically on NSE/BSE trading days (Mon–Fri, 09:45–15:25 IST) across the active mode (DEMO / PAPER / LIVE).
- Manages open positions: live MTM, dynamic VWAP SL trailing, Target/SL exit, ₹800 Daily Loss Guard, and 3:15 PM square-off.
- Evaluates NIFTY 50 & SENSEX via Strategy 1 (VWAP Pullback) -> Strategy 2 (1-Hour Breakout Failover).
- In LIVE mode, authenticates Angel One SmartAPI using encrypted vault credentials and routes real orders only when connected.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.risk import get_or_create_today_risk
from app.broker.market_feed import SYMBOL_REGISTRY, fetch_real_nse_candles
from app.broker.scrip_master import scrip_master
from app.broker.smartapi_client import smartapi_client
from app.core.config import get_settings
from app.core.security import decrypt_secret
from app.db.models import (
    AuditLog,
    AutotradeSchedulerConfig,
    BrokerCredential,
    Notification,
    Order,
    Position,
    Strategy,
    Trade,
    UserCapitalConfig,
)
from app.db.session import get_session_factory
from app.strategies.autotrader import (
    IntradayCandle,
    compute_vwap_series,
    modify_dynamic_vwap_sl_target,
    run_autotrade_engine,
)

logger = logging.getLogger("apex.autotrade_scheduler")

IST = timezone(timedelta(hours=5, minutes=30))
_scheduler_task: Optional[asyncio.Task] = None
_tick_lock = asyncio.Lock()


def _round_tick(price: float, tick: float = 0.05) -> float:
    """Rounds an NSE/BSE option price to the nearest valid ₹0.05 exchange tick."""
    return round(max(tick, round(price / tick) * tick), 2)


def _sl_limit_price(trigger_price: float) -> float:
    """Computes a conservative SELL STOPLOSS_LIMIT limit price slightly below trigger so fast drops fill cleanly."""
    trig = _round_tick(trigger_price)
    buffer = max(1.0, round(trig * 0.03, 2))
    return _round_tick(max(0.05, trig - buffer))


async def get_or_create_scheduler_config(db: AsyncSession, email: Optional[str] = None) -> AutotradeSchedulerConfig:
    op_email = email or get_settings().DEFAULT_OPERATOR_EMAIL
    res = await db.execute(select(AutotradeSchedulerConfig).where(AutotradeSchedulerConfig.user_email == op_email))
    cfg = res.scalar_one_or_none()
    if cfg is None:
        default_mode = get_settings().DEFAULT_EXECUTION_MODE
        if default_mode not in ("DEMO", "PAPER", "LIVE"):
            default_mode = "LIVE"
        cfg = AutotradeSchedulerConfig(
            user_email=op_email,
            active_mode=default_mode,
            auto_trading_enabled=True,
            last_tick_summary="Scheduler ready for NSE/BSE trading days.",
        )
        db.add(cfg)
        await db.commit()
        await db.refresh(cfg)
    return cfg


async def _ensure_live_smartapi_session(db: AsyncSession) -> Optional[str]:
    """Returns decrypted Angel One API key if session connected (auto-logging in via vault TOTP if needed)."""
    res = await db.execute(select(BrokerCredential).limit(1))
    cred = res.scalar_one_or_none()
    if cred is None or not cred.api_key_enc:
        return None
    try:
        api_key = decrypt_secret(cred.api_key_enc)
        if smartapi_client.session.connected and smartapi_client.session.jwt_token:
            return api_key
        client_code = decrypt_secret(cred.client_code_enc)
        pin = decrypt_secret(cred.pin_enc)
        totp_secret = decrypt_secret(cred.totp_secret_enc)
        if client_code and api_key and pin and totp_secret:
            await smartapi_client.authenticate_with_totp(
                client_code=client_code,
                api_key=api_key,
                pin=pin,
                totp_secret=totp_secret,
                static_ipv4=cred.static_ipv4,
            )
            return api_key
    except Exception as exc:
        logger.warning("SmartAPI auto-login skipped in LIVE scheduler tick: %s", exc)
    return None


def _is_trading_window(now_ist: datetime) -> bool:
    if now_ist.weekday() >= 5:  # Saturday=5, Sunday=6
        return False
    hhmm = now_ist.strftime("%H:%M")
    return "09:45" <= hhmm <= "15:25"


async def _execute_position_exit(
    db: AsyncSession,
    *,
    open_pos: Position,
    risk: Any,
    mode: str,
    live_api_key: Optional[str],
    display_symbol: str,
    default_token: str,
    default_exchange: str,
    exit_reason: str,
    exit_price: float,
    broker_already_flat: bool = False,
    raise_on_broker_error: bool = False,
) -> float:
    """Cancels pending SL order, places MARKET exit on Angel One (if not flat), records Trade, and deletes Position."""
    is_long = open_pos.side in ("BUY", "LONG")
    realized_pnl = round(
        ((exit_price - open_pos.entry_premium) if is_long else (open_pos.entry_premium - exit_price))
        * open_pos.quantity,
        2,
    )
    if mode == "LIVE" and live_api_key and smartapi_client.session.connected:
        opt_token = str((open_pos.greeks_json or {}).get("symboltoken") or default_token)
        opt_exch = str((open_pos.greeks_json or {}).get("exchange") or default_exchange)
        sl_order_id = str((open_pos.greeks_json or {}).get("slOrderId") or "")
        exit_side = "SELL" if is_long else "BUY"
        should_place_exit = not broker_already_flat

        if should_place_exit and sl_order_id:
            try:
                await smartapi_client.cancel_order(
                    api_key=live_api_key,
                    order_id=sl_order_id,
                    variety="STOPLOSS",
                )
            except Exception as exc:
                logger.warning("SL cancel before MARKET exit (%s): %s", sl_order_id, exc)

        if should_place_exit:
            try:
                broker_positions = await smartapi_client.fetch_positions(api_key=live_api_key)
                matching = [
                    bp for bp in broker_positions
                    if str(bp.get("tradingsymbol", "")).upper() == open_pos.symbol.upper()
                ]
                if matching and int(float(matching[0].get("netqty", 0))) == 0:
                    should_place_exit = False
            except Exception:
                pass

        if should_place_exit:
            try:
                exit_resp = await smartapi_client.place_order(
                    api_key=live_api_key,
                    payload={
                        "variety": "NORMAL",
                        "tradingsymbol": open_pos.symbol,
                        "symboltoken": opt_token,
                        "transactiontype": exit_side,
                        "exchange": opt_exch,
                        "ordertype": "MARKET",
                        "producttype": "INTRADAY",
                        "duration": "DAY",
                        "price": "0",
                        "quantity": str(open_pos.quantity),
                    },
                )
                if not exit_resp.get("status"):
                    msg = str(exit_resp.get("message") or exit_resp)
                    logger.error("Angel One rejected exit order for %s: %s", open_pos.symbol, msg)
                    if raise_on_broker_error:
                        raise RuntimeError(f"Angel One rejected exit order: {msg}")
            except Exception as exc:
                logger.error("LIVE exit order dispatch error for %s: %s", open_pos.symbol, exc)
                if raise_on_broker_error:
                    raise RuntimeError(str(exc)) from exc

    db.add(
        Trade(
            id=f"trd-{uuid.uuid4().hex[:10]}",
            execution_env=mode,
            strategy_id=open_pos.strategy_id,
            strategy_name=open_pos.strategy_name,
            symbol=display_symbol,
            regime_at_entry="AUTOTRADE_SCHEDULER",
            quality_score=85,
            entry_price=open_pos.entry_premium,
            exit_price=exit_price,
            quantity=open_pos.quantity,
            gross_pnl_inr=realized_pnl,
            charges_inr=0.0,
            slippage_inr=0.0,
            net_pnl_inr=realized_pnl,
            exit_reason=exit_reason,
            entry_justification=f"Scheduler/User exit ({exit_reason}).",
        )
    )
    risk.realized_pnl_inr = round(risk.realized_pnl_inr + realized_pnl, 2)
    risk.open_positions_count = max(0, risk.open_positions_count - 1)
    risk.open_position_exposure_inr = max(0.0, round(risk.open_position_exposure_inr - open_pos.planned_risk_inr, 2))
    risk.unrealized_pnl_inr = 0.0
    db.add(
        AuditLog(
            actor="AUTOTRADE_SCHEDULER",
            action="AUTO_POSITION_CLOSED",
            detail=f"[{mode}] Closed {display_symbol} ({open_pos.strategy_name}) @ ₹{exit_price} [{exit_reason}] P&L=₹{realized_pnl}",
            severity="INFO" if realized_pnl >= 0 else "WARN",
        )
    )
    db.add(
        Notification(
            severity="SUCCESS" if realized_pnl >= 0 else "WARNING",
            category="TRADE_EXIT",
            title=f"[{mode}] Closed {display_symbol} ({exit_reason})",
            message=f"{open_pos.strategy_name} exited @ ₹{exit_price} · Net P&L: ₹{realized_pnl}",
        )
    )
    await db.delete(open_pos)
    return realized_pnl


async def manual_close_position(db: AsyncSession, position_id: str) -> Dict[str, Any]:
    """Closes an active autonomous position immediately on Angel One (cancels SL + places MARKET exit)."""
    async with _tick_lock:
        res = await db.execute(select(Position).where(Position.id == position_id))
        open_pos = res.scalar_one_or_none()
        if open_pos is None:
            raise LookupError("Open position not found (already closed).")

        mode = open_pos.execution_env
        display_symbol = "NIFTY 50" if open_pos.underlying == "NIFTY" else "SENSEX"
        meta = SYMBOL_REGISTRY[display_symbol]
        risk = await get_or_create_today_risk(db, mode)  # type: ignore[arg-type]

        live_api_key: Optional[str] = None
        if mode == "LIVE":
            live_api_key = await _ensure_live_smartapi_session(db)
            if not (live_api_key and smartapi_client.session.connected):
                raise RuntimeError("Angel One SmartAPI is not connected. Reconnect in Settings or exit directly in Angel One app.")

        exit_price = open_pos.current_premium
        broker_already_flat = False
        if mode == "LIVE" and live_api_key:
            opt_token = str((open_pos.greeks_json or {}).get("symboltoken") or meta["token"])
            opt_exch = str((open_pos.greeks_json or {}).get("exchange") or meta["exchange"])
            try:
                exit_price = await smartapi_client.fetch_ltp(
                    api_key=live_api_key,
                    exchange=opt_exch,
                    tradingsymbol=open_pos.symbol,
                    symboltoken=opt_token,
                )
            except Exception:
                pass
            try:
                broker_positions = await smartapi_client.fetch_positions(api_key=live_api_key)
                matching = [
                    bp for bp in broker_positions
                    if str(bp.get("tradingsymbol", "")).upper() == open_pos.symbol.upper()
                ]
                if matching and int(float(matching[0].get("netqty", 0))) == 0:
                    broker_already_flat = True
            except Exception:
                pass

        realized_pnl = await _execute_position_exit(
            db,
            open_pos=open_pos,
            risk=risk,
            mode=mode,
            live_api_key=live_api_key,
            display_symbol=display_symbol,
            default_token=meta["token"],
            default_exchange=meta["exchange"],
            exit_reason="MANUAL_CLOSE_BY_USER",
            exit_price=exit_price,
            broker_already_flat=broker_already_flat,
            raise_on_broker_error=True,
        )
        await db.commit()
        return {
            "closed": True,
            "id": position_id,
            "symbol": open_pos.symbol,
            "exitPrice": exit_price,
            "netPnlInr": realized_pnl,
            "exitReason": "MANUAL_CLOSE_BY_USER",
        }


async def run_trading_day_tick(
    db: AsyncSession,
    *,
    override_mode: Optional[Literal["DEMO", "PAPER", "LIVE"]] = None,
    now_ist: Optional[datetime] = None,
    candles_by_symbol: Optional[Dict[str, List[Dict[str, Any]]]] = None,
    ignore_market_hours: bool = False,
) -> Dict[str, Any]:
    """
    Executes one full autonomous cycle across NIFTY 50 & SENSEX for the active execution mode.
    - Monitors & auto-closes existing open positions (Target, SL, ₹800 Guard, 3:15 PM square-off).
    - Scans for new Strategy 1 (VWAP Pullback) -> Strategy 2 (1-Hour Breakout) entries.
    """
    async with _tick_lock:
        current_ist = now_ist or datetime.now(IST)
        hhmm_ist = current_ist.strftime("%H:%M")
        settings = get_settings()

        sched_cfg = await get_or_create_scheduler_config(db, settings.DEFAULT_OPERATOR_EMAIL)
        mode: Literal["DEMO", "PAPER", "LIVE"] = override_mode or (
            sched_cfg.active_mode if sched_cfg.active_mode in ("DEMO", "PAPER", "LIVE") else "PAPER"
        )  # type: ignore[assignment]

        if not ignore_market_hours and not _is_trading_window(current_ist):
            msg = f"Outside trading hours ({current_ist.strftime('%a %H:%M IST')}). Scans Mon–Fri 09:45–15:25 IST."
            sched_cfg.last_tick_at = datetime.now(timezone.utc)
            sched_cfg.last_tick_summary = msg
            await db.commit()
            return {
                "executed": False,
                "mode": mode,
                "autoTradingEnabled": sched_cfg.auto_trading_enabled,
                "timestampIst": current_ist.strftime("%Y-%m-%d %H:%M IST"),
                "reason": msg,
                "markets": {},
            }

        cap_res = await db.execute(
            select(UserCapitalConfig).where(UserCapitalConfig.user_email == settings.DEFAULT_OPERATOR_EMAIL)
        )
        cap_cfg = cap_res.scalar_one_or_none()
        saved_capital = cap_cfg.saved_capital_inr if cap_cfg else 10000.0

        strat_res = await db.execute(
            select(Strategy).where(Strategy.id.in_(["strat-vwap-pullback", "strat-1h-breakout"]))
        )
        strat_reqs = {s.id: float(s.required_capital_inr) for s in strat_res.scalars().all()}
        s1_min_cap = strat_reqs.get("strat-vwap-pullback", 10000.0)
        s2_min_cap = strat_reqs.get("strat-1h-breakout", 10000.0)

        risk = await get_or_create_today_risk(db, mode)
        live_api_key: Optional[str] = None
        if mode == "LIVE":
            live_api_key = await _ensure_live_smartapi_session(db)

        market_outcomes: Dict[str, Any] = {}
        opened_count = 0
        closed_count = 0

        for symbol in ("NIFTY 50", "SENSEX"):
            meta = SYMBOL_REGISTRY[symbol]
            raw_candles: List[Dict[str, Any]] = []
            feed_source = "INJECTED_TEST"
            if candles_by_symbol and symbol in candles_by_symbol:
                raw_candles = candles_by_symbol[symbol]
            else:
                try:
                    feed = await fetch_real_nse_candles(
                        symbol=symbol,
                        interval="5m",
                        range_window="5d",
                        angel_api_key=live_api_key,
                    )
                    raw_candles = feed["candles"]
                    feed_source = feed["source"]
                except Exception as exc:
                    market_outcomes[symbol] = {"status": "FEED_ERROR", "detail": str(exc)}
                    continue

            if not raw_candles:
                market_outcomes[symbol] = {"status": "NO_CANDLES"}
                continue

            latest_bar = raw_candles[-1]
            latest_date = str(latest_bar["timestamp"]).split(" ")[0]
            today_raw = [c for c in raw_candles if str(c["timestamp"]).startswith(latest_date)]
            if not today_raw:
                today_raw = raw_candles[-20:]

            intraday_objs = [
                IntradayCandle(
                    timestamp=str(c["timestamp"]),
                    open=float(c["open"]),
                    high=float(c["high"]),
                    low=float(c["low"]),
                    close=float(c["close"]),
                    volume=max(float(c.get("volume", 0)), 1.0),
                )
                for c in today_raw
            ]
            latest_close = intraday_objs[-1].close
            vwap_series = compute_vwap_series(intraday_objs)
            latest_vwap = vwap_series[-1] if vwap_series else latest_close

            # 1. Monitor & Auto-Close Open Position for (mode, underlying)
            underlying_key = "NIFTY" if symbol == "NIFTY 50" else "SENSEX"
            pos_res = await db.execute(
                select(Position).where(Position.execution_env == mode, Position.underlying == underlying_key)
            )
            open_pos = pos_res.scalar_one_or_none()

            if open_pos is not None:
                is_long = open_pos.side in ("BUY", "LONG")
                is_option_pos = open_pos.option_type in ("CE", "PE")
                mark_price = latest_close
                broker_already_flat = False
                if is_option_pos and mode == "LIVE" and live_api_key and smartapi_client.session.connected:
                    opt_token = str((open_pos.greeks_json or {}).get("symboltoken") or "")
                    opt_exch = str((open_pos.greeks_json or {}).get("exchange") or ("BFO" if underlying_key == "SENSEX" else "NFO"))
                    if opt_token:
                        try:
                            mark_price = await smartapi_client.fetch_ltp(
                                api_key=live_api_key,
                                exchange=opt_exch,
                                tradingsymbol=open_pos.symbol,
                                symboltoken=opt_token,
                            )
                        except Exception as exc:
                            logger.warning("Option LTP fetch failed for %s: %s", open_pos.symbol, exc)
                            mark_price = open_pos.current_premium
                    try:
                        broker_positions = await smartapi_client.fetch_positions(api_key=live_api_key)
                        matching = [
                            bp for bp in broker_positions
                            if str(bp.get("tradingsymbol", "")).upper() == open_pos.symbol.upper()
                        ]
                        if matching and int(float(matching[0].get("netqty", 0))) == 0:
                            broker_already_flat = True
                    except Exception:
                        pass

                if not is_option_pos and open_pos.strategy_name == "VWAP Pullback" and latest_vwap > 0:
                    if is_long:
                        cand_sl = round(latest_vwap * 0.9995, 2)
                        if open_pos.stop_loss_price < cand_sl < mark_price:
                            open_pos.stop_loss_price = cand_sl
                            modify_dynamic_vwap_sl_target(
                                broker_order_id=open_pos.id,
                                symbol=open_pos.symbol,
                                symbol_token=meta["token"],
                                quantity=open_pos.quantity,
                                new_sl=cand_sl,
                                new_target=open_pos.target_price,
                                execution_mode="LIVE" if mode == "LIVE" else "PAPER",
                            )
                    else:
                        cand_sl = round(latest_vwap * 1.0005, 2)
                        if mark_price < cand_sl < open_pos.stop_loss_price:
                            open_pos.stop_loss_price = cand_sl
                elif is_option_pos and open_pos.strategy_name == "VWAP Pullback" and mark_price > open_pos.entry_premium:
                    # Trail option SL smoothly to lock gains as premium rises
                    trailed_sl = _round_tick(mark_price - max(2.0, open_pos.entry_premium - open_pos.stop_loss_price))
                    if trailed_sl > open_pos.stop_loss_price:
                        open_pos.stop_loss_price = trailed_sl
                        sl_order_id = str((open_pos.greeks_json or {}).get("slOrderId") or "")
                        opt_token = str((open_pos.greeks_json or {}).get("symboltoken") or "")
                        opt_exch = str((open_pos.greeks_json or {}).get("exchange") or "NFO")
                        if mode == "LIVE" and live_api_key and smartapi_client.session.connected and sl_order_id and opt_token:
                            try:
                                trailed_limit = _sl_limit_price(trailed_sl)
                                await smartapi_client.modify_order(
                                    api_key=live_api_key,
                                    payload={
                                        "variety": "STOPLOSS",
                                        "orderid": sl_order_id,
                                        "ordertype": "STOPLOSS_LIMIT",
                                        "producttype": "INTRADAY",
                                        "duration": "DAY",
                                        "price": f"{trailed_limit:.2f}",
                                        "triggerprice": f"{trailed_sl:.2f}",
                                        "quantity": str(open_pos.quantity),
                                        "tradingsymbol": open_pos.symbol,
                                        "symboltoken": opt_token,
                                        "exchange": opt_exch,
                                    },
                                )
                            except Exception as exc:
                                logger.warning("Option SL modify failed for %s: %s", open_pos.symbol, exc)

                pnl = round(
                    ((mark_price - open_pos.entry_premium) if is_long else (open_pos.entry_premium - mark_price))
                    * open_pos.quantity,
                    2,
                )
                open_pos.current_premium = mark_price
                open_pos.unrealized_pnl_inr = pnl

                exit_reason: Optional[str] = None
                exit_price = mark_price
                if broker_already_flat:
                    exit_reason = "SL_HIT" if mark_price <= open_pos.stop_loss_price else "BROKER_CLOSED_SYNC"
                    exit_price = mark_price
                elif (is_long and mark_price >= open_pos.target_price) or (
                    not is_long and mark_price <= open_pos.target_price
                ):
                    exit_reason = "TARGET_HIT"
                    exit_price = open_pos.target_price
                elif (is_long and mark_price <= open_pos.stop_loss_price) or (
                    not is_long and mark_price >= open_pos.stop_loss_price
                ):
                    exit_reason = "SL_HIT"
                    exit_price = open_pos.stop_loss_price
                elif hhmm_ist >= "15:15":
                    exit_reason = "AUTO_SQUARE_OFF_315PM"
                    exit_price = mark_price
                elif (risk.realized_pnl_inr + pnl) <= -risk.daily_max_loss_inr:
                    exit_reason = "DAILY_MAX_LOSS_GUARD"
                    exit_price = mark_price
                    risk.emergency_shutdown_active = True
                    risk.shutdown_reason = f"Scheduler closed {open_pos.symbol}: ₹{risk.daily_max_loss_inr} daily loss limit reached."

                if exit_reason:
                    realized_pnl = await _execute_position_exit(
                        db,
                        open_pos=open_pos,
                        risk=risk,
                        mode=mode,
                        live_api_key=live_api_key,
                        display_symbol=symbol,
                        default_token=meta["token"],
                        default_exchange=meta["exchange"],
                        exit_reason=exit_reason,
                        exit_price=exit_price,
                        broker_already_flat=broker_already_flat,
                        raise_on_broker_error=False,
                    )
                    closed_count += 1
                    market_outcomes[symbol] = {"status": "CLOSED", "exitReason": exit_reason, "netPnlInr": realized_pnl}
                    continue

                risk.unrealized_pnl_inr = pnl
                market_outcomes[symbol] = {"status": "MONITORING_OPEN", "unrealizedPnlInr": pnl, "sl": open_pos.stop_loss_price}
                continue

            # 2. Evaluate New Entry when Enabled & Before 15:15 IST
            if not sched_cfg.auto_trading_enabled:
                market_outcomes[symbol] = {"status": "PAUSED_BY_USER"}
                continue
            if risk.emergency_shutdown_active:
                market_outcomes[symbol] = {"status": "BLOCKED_BY_800_RISK_GUARD"}
                continue
            if hhmm_ist >= "15:15":
                market_outcomes[symbol] = {"status": "PAST_315PM_CUTOFF"}
                continue
            if risk.daily_trades_count >= risk.daily_trade_limit:
                market_outcomes[symbol] = {"status": "DAILY_TRADE_LIMIT_REACHED"}
                continue

            turnover_est = sum(c.close * max(c.volume, 100000.0) for c in intraday_objs)
            result = run_autotrade_engine(
                symbol=symbol,
                symbol_token=meta["token"],
                exchange=meta["exchange"],
                saved_capital=saved_capital,
                candles=intraday_objs,
                daily_turnover_inr=turnover_est,
                execution_mode="LIVE" if mode == "LIVE" else "PAPER",
                broker_client=smartapi_client,
                s1_min_capital=s1_min_cap,
                s2_min_capital=s2_min_cap,
            )

            if not result["trade_valid"]:
                market_outcomes[symbol] = {"status": "NO_VALID_TRADE", "message": result["message"], "feedSource": feed_source}
                continue

            bar_ts = intraday_objs[-1].timestamp
            dup_hash = hashlib.sha256(
                f"sched:{mode}:{symbol}:{bar_ts}:{result['strategy_used']}:{result['direction']}".encode("utf-8")
            ).hexdigest()[:24]
            existing_ord = await db.execute(select(Order).where(Order.duplicate_guard_hash == dup_hash))
            if existing_ord.scalar_one_or_none() is not None:
                market_outcomes[symbol] = {"status": "ALREADY_EXECUTED_THIS_BAR", "bar": bar_ts}
                continue

            # LIVE mode requires real Angel One SmartAPI connection + NFO/BFO Option contract mapping + getOrderBook verify
            broker_verified = False
            broker_order_id = f"{mode}-{uuid.uuid4().hex[:6].upper()}"
            order_symbol = symbol
            order_side = result["direction"]
            order_qty = result["quantity"]
            order_entry = result["entry_price"]
            order_sl = result["stop_loss"]
            order_target = result["target"]
            order_option_type = "SPOT"
            order_expiry = "INTRADAY"
            order_lots = 1
            order_planned_risk = result["risk_per_trade"]
            order_meta_json: Dict[str, Any] = {}

            if mode == "LIVE":
                if not (live_api_key and smartapi_client.session.connected):
                    db.add(
                        AuditLog(
                            actor="AUTOTRADE_SCHEDULER",
                            action="LIVE_ENTRY_AWAITING_BROKER",
                            detail=f"Signal ready for {symbol} ({result['strategy_used']}) in LIVE mode, awaiting connected Angel One SmartAPI credentials.",
                            severity="WARN",
                        )
                    )
                    market_outcomes[symbol] = {"status": "AWAITING_SMARTAPI_AUTH", "signal": result["strategy_used"]}
                    continue

                if scrip_master.load_from_cache_if_empty() == 0:
                    try:
                        await scrip_master.refresh_from_angelone()
                    except Exception as exc:
                        db.add(
                            AuditLog(
                                actor="AUTOTRADE_SCHEDULER",
                                action="SCRIP_MASTER_LOAD_FAILED",
                                detail=f"Cannot resolve LIVE option contract for {symbol}: {exc}",
                                severity="ERROR",
                            )
                        )
                        market_outcomes[symbol] = {"status": "SCRIP_MASTER_UNAVAILABLE", "detail": str(exc)}
                        continue

                opt_type: Literal["CE", "PE"] = "CE" if result["direction"] == "BUY" else "PE"
                contract = scrip_master.resolve_atm_option_contract(
                    underlying=symbol,
                    spot_price=latest_close,
                    option_type=opt_type,
                    today_date=current_ist.date(),
                )
                if contract is None:
                    db.add(
                        AuditLog(
                            actor="AUTOTRADE_SCHEDULER",
                            action="LIVE_OPTION_CONTRACT_NOT_FOUND",
                            detail=f"No upcoming {opt_type} option contract found in OpenAPIScripMaster for {symbol} near ₹{latest_close}.",
                            severity="WARN",
                        )
                    )
                    market_outcomes[symbol] = {"status": "OPTION_CONTRACT_NOT_FOUND", "optionType": opt_type}
                    continue

                try:
                    opt_ltp = await smartapi_client.fetch_ltp(
                        api_key=live_api_key,
                        exchange=contract["exchange"],
                        tradingsymbol=contract["symbol"],
                        symboltoken=contract["token"],
                    )
                except Exception as exc:
                    db.add(
                        AuditLog(
                            actor="AUTOTRADE_SCHEDULER",
                            action="LIVE_OPTION_LTP_FAILED",
                            detail=f"Failed to fetch live LTP for {contract['symbol']}: {exc}",
                            severity="ERROR",
                        )
                    )
                    market_outcomes[symbol] = {"status": "LIVE_OPTION_LTP_ERROR", "detail": str(exc)}
                    continue

                lotsize = int(contract["lotsize"])
                cost_one_lot = round(opt_ltp * lotsize, 2)
                if opt_ltp <= 0 or cost_one_lot > saved_capital:
                    msg = f"1 lot of {contract['symbol']} costs ₹{cost_one_lot:,.2f} (> saved capital ₹{saved_capital:,.2f})."
                    db.add(AuditLog(actor="AUTOTRADE_SCHEDULER", action="LIVE_INSUFFICIENT_CAPITAL_FOR_LOT", detail=msg, severity="WARN"))
                    market_outcomes[symbol] = {"status": "INSUFFICIENT_CAPITAL_FOR_1_LOT", "detail": msg}
                    continue

                rem_daily_budget = max(0.0, risk.daily_max_loss_inr + min(0.0, risk.realized_pnl_inr))
                effective_risk_budget = min(result["risk_per_trade"], rem_daily_budget)
                max_affordable_sl_pts = round(effective_risk_budget / lotsize, 2)
                if max_affordable_sl_pts < 2.0:
                    msg = (
                        f"Risk budget ₹{effective_risk_budget:,.2f} on 1 lot ({lotsize} qty) of {contract['symbol']} "
                        f"allows only ₹{max_affordable_sl_pts:.2f} SL (< ₹2.00 minimum realistic option SL)."
                    )
                    db.add(AuditLog(actor="AUTOTRADE_SCHEDULER", action="LIVE_RISK_TOO_SMALL_FOR_LOT", detail=msg, severity="WARN"))
                    market_outcomes[symbol] = {"status": "RISK_TOO_SMALL_FOR_1_LOT", "detail": msg}
                    continue

                sl_pts = round(min(max_affordable_sl_pts, max(2.0, opt_ltp * 0.15)), 2)
                rr = 2.5 if result["strategy_used"] == "VWAP Pullback" else 2.0
                lots = min(max(1, int(saved_capital // cost_one_lot)), max(1, int(effective_risk_budget // (sl_pts * lotsize))))
                opt_qty = lots * lotsize
                opt_sl = _round_tick(max(0.05, opt_ltp - sl_pts))
                opt_target = _round_tick(opt_ltp + sl_pts * rr)

                try:
                    entry_payload = {
                        "variety": "NORMAL",
                        "tradingsymbol": contract["symbol"],
                        "symboltoken": contract["token"],
                        "transactiontype": "BUY",  # Options buying only (no naked selling)
                        "exchange": contract["exchange"],
                        "ordertype": "MARKET",
                        "producttype": "INTRADAY",
                        "duration": "DAY",
                        "price": "0",
                        "quantity": str(opt_qty),
                    }
                    entry_resp = await smartapi_client.place_order(api_key=live_api_key, payload=entry_payload)
                    if not entry_resp.get("status"):
                        raise RuntimeError(entry_resp.get("message") or "Angel One rejected entry order")
                    broker_order_id = str((entry_resp.get("data") or {}).get("orderid") or broker_order_id)

                    # Verify actual broker order execution via getOrderBook before arming SL
                    order_book = await smartapi_client.fetch_order_book(api_key=live_api_key)
                    matched_order = next(
                        (o for o in order_book if str(o.get("orderid")) == broker_order_id),
                        None,
                    )
                    if matched_order is not None:
                        b_status = str(matched_order.get("status", "")).lower()
                        if b_status in ("rejected", "cancelled"):
                            reason = str(matched_order.get("text") or f"Order {b_status} by broker")
                            db.add(
                                AuditLog(
                                    actor="AUTOTRADE_SCHEDULER",
                                    action="LIVE_ORDER_REJECTED",
                                    detail=f"Angel One {b_status} {contract['symbol']} (#{broker_order_id}): {reason}",
                                    severity="ERROR",
                                )
                            )
                            market_outcomes[symbol] = {"status": "LIVE_ORDER_REJECTED", "detail": reason}
                            continue
                        avg_px = float(matched_order.get("averageprice") or 0)
                        if avg_px > 0:
                            opt_ltp = round(avg_px, 2)
                            opt_sl = _round_tick(max(0.05, opt_ltp - sl_pts))
                            opt_target = _round_tick(opt_ltp + sl_pts * rr)

                    sl_limit_px = _sl_limit_price(opt_sl)
                    sl_payload = {
                        "variety": "STOPLOSS",
                        "tradingsymbol": contract["symbol"],
                        "symboltoken": contract["token"],
                        "transactiontype": "SELL",
                        "exchange": contract["exchange"],
                        "ordertype": "STOPLOSS_LIMIT",
                        "producttype": "INTRADAY",
                        "duration": "DAY",
                        "price": f"{sl_limit_px:.2f}",
                        "triggerprice": f"{opt_sl:.2f}",
                        "quantity": str(opt_qty),
                    }
                    sl_resp = await smartapi_client.place_order(api_key=live_api_key, payload=sl_payload)
                    sl_order_id = str((sl_resp.get("data") or {}).get("orderid") or "") if sl_resp.get("status") else ""
                    if not sl_order_id:
                        db.add(
                            AuditLog(
                                actor="AUTOTRADE_SCHEDULER",
                                action="LIVE_SL_ARM_FAILED",
                                detail=f"Angel One SL order warning for {contract['symbol']}: {sl_resp}",
                                severity="WARN",
                            )
                        )

                    broker_verified = True
                    order_symbol = contract["symbol"]
                    order_side = "BUY"
                    order_qty = opt_qty
                    order_entry = opt_ltp
                    order_sl = opt_sl
                    order_target = opt_target
                    order_option_type = opt_type
                    order_expiry = contract["expiry"]
                    order_lots = lots
                    order_planned_risk = round(sl_pts * opt_qty, 2)
                    order_meta_json = {
                        "symboltoken": contract["token"],
                        "exchange": contract["exchange"],
                        "strike": contract["strike"],
                        "slOrderId": sl_order_id,
                    }
                except Exception as exc:
                    db.add(
                        AuditLog(
                            actor="AUTOTRADE_SCHEDULER",
                            action="LIVE_ORDER_FAILED",
                            detail=f"Angel One LIVE order error for {contract['symbol']}: {exc}",
                            severity="ERROR",
                        )
                    )
                    market_outcomes[symbol] = {"status": "LIVE_BROKER_ERROR", "detail": str(exc)}
                    continue

            strat_id = "strat-vwap-pullback" if result["strategy_used"] == "VWAP Pullback" else "strat-1h-breakout"
            db.add(
                Order(
                    id=f"ord-{uuid.uuid4().hex[:10]}",
                    execution_env=mode,
                    broker_order_id=broker_order_id,
                    strategy_id=strat_id,
                    strategy_name=result["strategy_used"],
                    symbol=order_symbol,
                    side=order_side,
                    order_type="MARKET" if mode == "LIVE" else "LIMIT",
                    quantity=order_qty,
                    filled_qty=order_qty,
                    price=order_entry,
                    trigger_price=order_sl,
                    stage="FILLED_SL_ARMED",
                    trade_quality_score=85,
                    duplicate_guard_hash=dup_hash,
                )
            )
            db.add(
                Position(
                    id=f"pos-{uuid.uuid4().hex[:10]}",
                    execution_env=mode,
                    strategy_id=strat_id,
                    strategy_name=result["strategy_used"],
                    symbol=order_symbol,
                    underlying=underlying_key,
                    option_type=order_option_type,
                    expiry=order_expiry,
                    side=order_side,
                    quantity=order_qty,
                    lots=order_lots,
                    entry_premium=order_entry,
                    current_premium=order_entry,
                    stop_loss_price=order_sl,
                    target_price=order_target,
                    trailing_sl_active=(result["strategy_used"] == "VWAP Pullback"),
                    planned_risk_inr=order_planned_risk,
                    unrealized_pnl_inr=0.0,
                    exit_status="OPEN",
                    greeks_json=order_meta_json,
                    broker_verified=broker_verified,
                )
            )
            risk.open_positions_count += 1
            risk.daily_trades_count += 1
            risk.open_position_exposure_inr = round(risk.open_position_exposure_inr + order_planned_risk, 2)
            db.add(
                AuditLog(
                    actor="AUTOTRADE_SCHEDULER",
                    action="AUTO_TRADE_OPENED",
                    detail=f"[{mode}] Opened {order_side} {order_qty} {order_symbol} @ ₹{order_entry} via {result['strategy_used']}",
                    severity="INFO",
                )
            )
            db.add(
                Notification(
                    severity="SUCCESS",
                    category="TRADE_ENTRY",
                    title=f"[{mode}] Auto-Opened {order_symbol} ({result['strategy_used']})",
                    message=f"{order_side} {order_qty} @ ₹{order_entry} | SL ₹{order_sl} · Target ₹{order_target}",
                )
            )
            opened_count += 1
            market_outcomes[symbol] = {
                "status": "OPENED",
                "contract": order_symbol,
                "strategy": result["strategy_used"],
                "direction": order_side,
                "entryPrice": order_entry,
                "stopLoss": order_sl,
                "target": order_target,
                "quantity": order_qty,
            }

        summary = f"[{mode}] Tick @ {hhmm_ist} IST: opened={opened_count}, closed={closed_count}"
        sched_cfg.last_tick_at = datetime.now(timezone.utc)
        sched_cfg.last_tick_summary = summary
        await db.commit()

        return {
            "executed": True,
            "mode": mode,
            "autoTradingEnabled": sched_cfg.auto_trading_enabled,
            "timestampIst": current_ist.strftime("%Y-%m-%d %H:%M IST"),
            "openedCount": opened_count,
            "closedCount": closed_count,
            "markets": market_outcomes,
        }


async def _scheduler_loop(interval_seconds: int = 20) -> None:
    factory = get_session_factory()
    while True:
        try:
            async with factory() as session:
                await run_trading_day_tick(session)
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.exception("Autonomous trading-day scheduler tick failed: %s", exc)
        await asyncio.sleep(interval_seconds)


def start_background_scheduler(interval_seconds: int = 20) -> None:
    global _scheduler_task
    if _scheduler_task is None or _scheduler_task.done():
        _scheduler_task = asyncio.create_task(_scheduler_loop(interval_seconds))


async def stop_background_scheduler() -> None:
    global _scheduler_task
    if _scheduler_task is not None and not _scheduler_task.done():
        _scheduler_task.cancel()
        try:
            await _scheduler_task
        except asyncio.CancelledError:
            pass
    _scheduler_task = None
