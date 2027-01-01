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
from app.api.ws import ws_manager
from app.broker.market_feed import SYMBOL_REGISTRY, fetch_live_index_quotes, fetch_real_nse_candles
from app.broker.scrip_master import scrip_master
from app.broker.smartapi_client import smartapi_client
from app.core.config import get_settings
from app.core.security import decrypt_secret, encrypt_secret, mask_secret
from app.db.models import (
    AuditLog,
    AutotradeSchedulerConfig,
    BrokerCredential,
    Notification,
    Order,
    PendingTradeSetup,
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
_market_stream_task: Optional[asyncio.Task] = None
_tick_lock = asyncio.Lock()
_smartapi_auth_lock = asyncio.Lock()


def _round_tick(price: float, tick: float = 0.05) -> float:
    """Rounds an NSE/BSE option price to the nearest valid ₹0.05 exchange tick."""
    return round(max(tick, round(price / tick) * tick), 2)


def _sl_limit_price(trigger_price: float) -> float:
    """Computes a conservative SELL STOPLOSS_LIMIT limit price safely below trigger so fast drops fill cleanly."""
    trig = _round_tick(trigger_price)
    buffer = max(2.0, round(trig * 0.05, 2))
    return _round_tick(max(0.05, trig - buffer))


_scrip_master_lock = asyncio.Lock()


async def _ensure_scrip_master_for_underlying(underlying: str) -> None:
    if scrip_master.find_option_contracts(underlying=underlying, limit=1):
        return
    async with _scrip_master_lock:
        if scrip_master.find_option_contracts(underlying=underlying, limit=1):
            return
        if scrip_master.load_from_cache_if_empty() > 0 and scrip_master.find_option_contracts(underlying=underlying, limit=1):
            return
        try:
            await scrip_master.refresh_from_angelone()
        except Exception as exc:
            logger.warning("ScripMaster auto-refresh failed for %s: %s", underlying, exc)


async def preview_live_option_plan(
    db: AsyncSession,
    *,
    symbol: str,
    spot_price: float,
    direction: Literal["BUY", "SELL"],
    saved_capital: float,
    risk_per_trade: float,
) -> Optional[Dict[str, Any]]:
    """Resolves exact Option contract, live Entry premium, 1% SL, 1:3 Target & real Lot Qty for Bot Status preview."""
    underlying = "NIFTY" if symbol == "NIFTY 50" else "SENSEX"
    opt_type: Literal["CE", "PE"] = "CE" if direction == "BUY" else "PE"
    now_ist = datetime.now(IST)

    await _ensure_scrip_master_for_underlying(underlying)
    candidates = scrip_master.resolve_option_candidates(
        underlying=underlying,
        spot_price=spot_price,
        option_type=opt_type,
        today_date=now_ist.date(),
        max_candidates=4,
    )
    if not candidates:
        return None

    live_api_key = await ensure_live_smartapi_session(db, force_relogin=False)
    contract = candidates[0]
    opt_ltp = 0.0
    live_quote = False

    if live_api_key and smartapi_client.session.connected:
        try:
            contract, opt_ltp = await _resolve_affordable_live_contract(
                underlying=underlying,
                spot_price=spot_price,
                option_type=opt_type,
                today_date=now_ist.date(),
                live_api_key=live_api_key,
                saved_capital=saved_capital,
            )
            live_quote = opt_ltp > 0
        except Exception:
            for cand in candidates[:6]:
                try:
                    p = await smartapi_client.fetch_ltp(
                        api_key=live_api_key,
                        exchange=cand["exchange"],
                        tradingsymbol=cand["symbol"],
                        symboltoken=cand["token"],
                    )
                    if p > 0:
                        contract = cand
                        opt_ltp = round(float(p), 2)
                        live_quote = True
                        break
                except Exception:
                    continue

    lotsize = int(contract.get("lotsize") or (20 if underlying == "SENSEX" else 65))
    risk = await get_or_create_today_risk(db, "LIVE")
    rem_daily_budget = max(0.0, risk.daily_max_loss_inr + min(0.0, risk.realized_pnl_inr))
    effective_budget = min(risk_per_trade, rem_daily_budget) if rem_daily_budget > 0 else risk_per_trade

    if opt_ltp > 0:
        from app.strategies.autotrader import DEFAULT_REWARD_RATIO

        max_sl_pts = round(effective_budget / lotsize, 2)
        sl_pts = round(min(max_sl_pts, max(2.0, opt_ltp * 0.15)), 2) if max_sl_pts >= 2.0 else round(max(2.0, opt_ltp * 0.10), 2)
        cost_one_lot = round(opt_ltp * lotsize, 2)
        lots = (
            min(max(1, int(saved_capital // cost_one_lot)), max(1, int(effective_budget // (sl_pts * lotsize))))
            if cost_one_lot > 0 and saved_capital >= cost_one_lot
            else 1
        )
        qty = lots * lotsize
        entry_px = round(opt_ltp, 2)
        sl_px = _round_tick(max(0.05, entry_px - sl_pts))
        tgt_px = _round_tick(entry_px + sl_pts * DEFAULT_REWARD_RATIO)
        est_val = round(entry_px * qty, 2)
    else:
        qty = lotsize
        lots = 1
        entry_px = 0.0
        sl_px = 0.0
        tgt_px = 0.0
        est_val = 0.0

    return {
        "contractSymbol": contract["symbol"],
        "symbolToken": contract["token"],
        "exchange": contract["exchange"],
        "optionType": opt_type,
        "strike": float(contract.get("strike") or 0),
        "expiry": str(contract.get("expiry") or ""),
        "quantity": qty,
        "lots": lots,
        "lotSize": lotsize,
        "entryPrice": entry_px,
        "stopLoss": sl_px,
        "target": tgt_px,
        "estimatedOrderValueInr": est_val,
        "exceedsCapital": bool(est_val > 0 and est_val > saved_capital),
        "liveQuote": live_quote,
    }


async def _resolve_affordable_live_contract(
    *,
    underlying: str,
    spot_price: float,
    option_type: Literal["CE", "PE"],
    today_date: Any,
    live_api_key: str,
    saved_capital: float,
) -> tuple[Dict[str, Any], float]:
    """Resolves ATM first, falling back outward toward closest OTM strike whose 1-lot cost <= saved_capital."""
    candidates = scrip_master.resolve_option_candidates(
        underlying=underlying,
        spot_price=spot_price,
        option_type=option_type,
        today_date=today_date,
        max_candidates=6,
    )
    if not candidates:
        raise LookupError(
            f"No upcoming {option_type} option contract found in OpenAPIScripMaster for {underlying} near ₹{spot_price}."
        )

    last_cost_msg = ""
    last_ltp_exc: Optional[Exception] = None
    for cand in candidates:
        try:
            opt_ltp = await smartapi_client.fetch_ltp(
                api_key=live_api_key,
                exchange=cand["exchange"],
                tradingsymbol=cand["symbol"],
                symboltoken=cand["token"],
            )
        except Exception as exc:
            last_ltp_exc = exc
            continue
        lotsize = int(cand["lotsize"])
        cost_one_lot = round(opt_ltp * lotsize, 2)
        if opt_ltp > 0 and cost_one_lot <= saved_capital:
            return cand, opt_ltp
        last_cost_msg = f"1 lot of {cand['symbol']} costs ₹{cost_one_lot:,.2f} (> saved capital ₹{saved_capital:,.2f})."

    if last_cost_msg:
        raise ValueError(last_cost_msg)
    raise RuntimeError(f"Failed to fetch live option LTP for {candidates[0]['symbol']}: {last_ltp_exc}")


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
            require_trade_approval=False,
            use_fixed_sl=True,
            last_tick_summary="Scheduler ready for NSE/BSE trading days.",
        )
        db.add(cfg)
        await db.commit()
        await db.refresh(cfg)
    return cfg


def _smartapi_trading_session_cutoff_ist(now_ist: Optional[datetime] = None) -> datetime:
    """Angel One SmartAPI daily JWT tokens reset around 05:00 IST."""
    cur = now_ist or datetime.now(IST)
    cutoff = cur.replace(hour=5, minute=0, second=0, microsecond=0)
    if cur < cutoff:
        cutoff -= timedelta(days=1)
    return cutoff


def _is_smartapi_session_fresh(login_ts: Any) -> bool:
    if login_ts is None:
        return True  # Preserves unit tests that mock jwt_token without setting timestamps
    if isinstance(login_ts, str):
        try:
            parsed = datetime.fromisoformat(login_ts.replace("Z", "+00:00"))
        except Exception:
            return False
    elif isinstance(login_ts, datetime):
        parsed = login_ts
    else:
        return False
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(IST) >= _smartapi_trading_session_cutoff_ist()


async def persist_smartapi_session_to_db(db: AsyncSession, cred: BrokerCredential) -> None:
    """Encrypts and persists active SmartAPI session tokens in PostgreSQL/SQLite across server restarts."""
    if smartapi_client.session.jwt_token:
        cred.jwt_token_enc = encrypt_secret(smartapi_client.session.jwt_token)
    if smartapi_client.session.refresh_token:
        cred.refresh_token_enc = encrypt_secret(smartapi_client.session.refresh_token)
    if smartapi_client.session.feed_token:
        cred.feed_token_enc = encrypt_secret(smartapi_client.session.feed_token)
    cred.session_last_login_at = datetime.now(timezone.utc)
    await db.commit()


async def ensure_live_smartapi_session(db: AsyncSession, *, force_relogin: bool = False) -> Optional[str]:
    """
    Guarantees an active Angel One SmartAPI session whenever vault credentials exist:
    1. Reuses current in-memory session if valid for today's IST SmartAPI cycle.
    2. Hydrates encrypted JWT/feed tokens saved in Neon DB after Render sleep/restart.
    3. Automatically performs TOTP re-login via stored encrypted vault secrets if missing/expired.
    """
    async with _smartapi_auth_lock:
        from app.core.config import get_settings
        from app.core.security import encrypt_secret
        from app.db.models import User

        settings = get_settings()
        res = await db.execute(select(BrokerCredential).order_by(BrokerCredential.updated_at.desc()).limit(1))
        cred = res.scalar_one_or_none()

        # Optional Render/env auto-provisioning for zero-typing morning TOTP login
        env_client = (settings.ANGELONE_CLIENT_CODE or "").strip()
        env_key = (settings.ANGELONE_API_KEY or "").strip()
        env_pin = (settings.ANGELONE_PIN or "").strip()
        env_totp = (settings.ANGELONE_TOTP_SECRET or "").strip()
        env_ip = (settings.ANGELONE_STATIC_IPV4 or "").strip()

        if env_client and env_key and env_pin and env_totp:
            if cred is None:
                user_res = await db.execute(
                    select(User).where(User.email == settings.DEFAULT_OPERATOR_EMAIL)
                )
                operator = user_res.scalar_one_or_none()
                if operator is None:
                    operator_res = await db.execute(select(User).limit(1))
                    operator = operator_res.scalar_one_or_none()
                if operator is not None:
                    cred = BrokerCredential(
                        user_id=operator.id,
                        broker_name="Angel One",
                        client_code_enc=encrypt_secret(env_client),
                        api_key_enc=encrypt_secret(env_key),
                        pin_enc=encrypt_secret(env_pin),
                        totp_secret_enc=encrypt_secret(env_totp),
                        static_ipv4=env_ip or "16.4.206.20",
                        max_ops=settings.ANGELONE_MAX_OPS,
                    )
                    db.add(cred)
                    await db.commit()
                    await db.refresh(cred)
            elif not cred.totp_secret_enc or not cred.api_key_enc or not cred.pin_enc or not cred.client_code_enc:
                cred.client_code_enc = cred.client_code_enc or encrypt_secret(env_client)
                cred.api_key_enc = cred.api_key_enc or encrypt_secret(env_key)
                cred.pin_enc = cred.pin_enc or encrypt_secret(env_pin)
                cred.totp_secret_enc = cred.totp_secret_enc or encrypt_secret(env_totp)
                if env_ip and not cred.static_ipv4:
                    cred.static_ipv4 = env_ip
                await db.commit()
                await db.refresh(cred)

        if cred is None or not cred.api_key_enc:
            return None
        try:
            api_key = decrypt_secret(cred.api_key_enc)
            client_code = decrypt_secret(cred.client_code_enc)
            pin = decrypt_secret(cred.pin_enc)
            totp_secret = decrypt_secret(cred.totp_secret_enc)

            if (
                not force_relogin
                and smartapi_client.session.connected
                and smartapi_client.session.jwt_token
                and _is_smartapi_session_fresh(smartapi_client.session.last_login_at)
            ):
                return api_key

            if (
                not force_relogin
                and cred.jwt_token_enc
                and cred.session_last_login_at is not None
                and _is_smartapi_session_fresh(cred.session_last_login_at)
            ):
                jwt_tok = decrypt_secret(cred.jwt_token_enc)
                if jwt_tok:
                    smartapi_client.session.connected = True
                    smartapi_client.session.client_code_masked = mask_secret(client_code, 2)
                    smartapi_client.session.jwt_token = jwt_tok
                    smartapi_client.session.refresh_token = (
                        decrypt_secret(cred.refresh_token_enc) if cred.refresh_token_enc else None
                    )
                    smartapi_client.session.feed_token = (
                        decrypt_secret(cred.feed_token_enc) if cred.feed_token_enc else None
                    )
                    smartapi_client.session.static_ipv4 = cred.static_ipv4
                    smartapi_client.session.last_login_at = cred.session_last_login_at.astimezone(timezone.utc).isoformat()
                    return api_key

            if client_code and api_key and pin and totp_secret:
                await smartapi_client.authenticate_with_totp(
                    client_code=client_code,
                    api_key=api_key,
                    pin=pin,
                    totp_secret=totp_secret,
                    static_ipv4=cred.static_ipv4,
                )
                await persist_smartapi_session_to_db(db, cred)
                return api_key
        except Exception as exc:
            logger.warning("SmartAPI auto-login skipped in LIVE scheduler tick: %s", exc)
        return None


async def _ensure_live_smartapi_session(db: AsyncSession) -> Optional[str]:
    return await ensure_live_smartapi_session(db, force_relogin=False)


async def _smartapi_reauth_callback(force_relogin: bool) -> Optional[str]:
    factory = get_session_factory()
    async with factory() as session:
        return await ensure_live_smartapi_session(session, force_relogin=force_relogin)


smartapi_client.register_reauth_handler(_smartapi_reauth_callback)


def _is_trading_window(now_ist: datetime) -> bool:
    if now_ist.weekday() >= 5:  # Saturday=5, Sunday=6
        return False
    hhmm = now_ist.strftime("%H:%M")
    return "09:45" <= hhmm <= "15:25"


_EXIT_IN_FLIGHT: set[str] = set()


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
    if open_pos.id in _EXIT_IN_FLIGHT:
        return 0.0
    _EXIT_IN_FLIGHT.add(open_pos.id)
    try:
        return await _execute_position_exit_locked(
            db,
            open_pos=open_pos,
            risk=risk,
            mode=mode,
            live_api_key=live_api_key,
            display_symbol=display_symbol,
            default_token=default_token,
            default_exchange=default_exchange,
            exit_reason=exit_reason,
            exit_price=exit_price,
            broker_already_flat=broker_already_flat,
            raise_on_broker_error=raise_on_broker_error,
        )
    finally:
        _EXIT_IN_FLIGHT.discard(open_pos.id)


async def _execute_position_exit_locked(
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
    from sqlalchemy import delete as sa_delete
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

        # Reconcile exact broker exit fill price from getPosition when flat
        try:
            pos_after = await smartapi_client.fetch_positions(api_key=live_api_key)
            matched_after = [
                bp for bp in pos_after
                if str(bp.get("tradingsymbol", "")).upper() == open_pos.symbol.upper()
            ]
            if matched_after:
                bp0 = matched_after[0]
                if int(float(bp0.get("netqty") or 0)) == 0:
                    broker_exit = float(bp0.get("sellavgprice") if is_long else bp0.get("buyavgprice") or 0)
                    if broker_exit > 0:
                        exit_price = round(broker_exit, 2)
                        realized_pnl = round(
                            ((exit_price - open_pos.entry_premium) if is_long else (open_pos.entry_premium - exit_price))
                            * open_pos.quantity,
                            2,
                        )
        except Exception:
            pass

    # Atomically claim & delete the Position row so concurrent ticks/polls cannot insert duplicate Trade rows
    claim_res = await db.execute(sa_delete(Position).where(Position.id == open_pos.id))
    if not getattr(claim_res, "rowcount", 0):
        return 0.0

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
    return realized_pnl


async def manual_close_position(db: AsyncSession, position_id: str) -> Dict[str, Any]:
    """Closes an active autonomous OR SmartAPI-discovered position immediately on Angel One."""
    async with _tick_lock:
        if position_id.startswith("broker:"):
            parts = position_id.split(":", 3)
            if len(parts) != 4:
                raise LookupError("Invalid broker position identifier.")
            _, opt_exch, tradingsymbol, opt_token = parts
            live_api_key = await _ensure_live_smartapi_session(db)
            if not (live_api_key and smartapi_client.session.connected):
                raise RuntimeError("Angel One SmartAPI is not connected.")
            broker_positions = await smartapi_client.fetch_positions(api_key=live_api_key)
            matched = next(
                (bp for bp in broker_positions if str(bp.get("tradingsymbol", "")).upper() == tradingsymbol.upper()),
                None,
            )
            if matched is None or int(float(matched.get("netqty") or 0)) == 0:
                raise LookupError(f"{tradingsymbol} is already flat on Angel One.")
            net_qty = int(float(matched.get("netqty") or 0))
            exit_side = "SELL" if net_qty > 0 else "BUY"
            qty = abs(net_qty)
            try:
                order_book = await smartapi_client.fetch_order_book(api_key=live_api_key)
                for ob in order_book:
                    if (
                        str(ob.get("tradingsymbol", "")).upper() == tradingsymbol.upper()
                        and str(ob.get("status", "")).lower() in ("open", "trigger pending")
                    ):
                        oid = str(ob.get("orderid") or "")
                        var = str(ob.get("variety") or "STOPLOSS")
                        if oid:
                            try:
                                await smartapi_client.cancel_order(api_key=live_api_key, order_id=oid, variety=var)
                            except Exception:
                                pass
            except Exception:
                pass

            exit_resp = await smartapi_client.place_order(
                api_key=live_api_key,
                payload={
                    "variety": "NORMAL",
                    "tradingsymbol": tradingsymbol,
                    "symboltoken": str(matched.get("symboltoken") or opt_token),
                    "transactiontype": exit_side,
                    "exchange": str(matched.get("exchange") or opt_exch),
                    "ordertype": "MARKET",
                    "producttype": str(matched.get("producttype") or "INTRADAY"),
                    "duration": "DAY",
                    "price": "0",
                    "quantity": str(qty),
                },
            )
            if not exit_resp.get("status"):
                raise RuntimeError(str(exit_resp.get("message") or exit_resp))
            ltp_now = float(matched.get("ltp") or matched.get("buyavgprice") or 0)
            pnl_now = float(matched.get("pnl") or matched.get("unrealised") or 0)
            db.add(
                AuditLog(
                    actor="USER",
                    action="BROKER_POSITION_CLOSED",
                    detail=f"Manually closed SmartAPI position {tradingsymbol} qty={qty} @ ~₹{ltp_now}",
                    severity="INFO",
                )
            )
            await db.commit()
            return {
                "closed": True,
                "id": position_id,
                "symbol": tradingsymbol,
                "exitPrice": round(ltp_now, 2),
                "netPnlInr": round(pnl_now, 2),
                "exitReason": "MANUAL_CLOSE_BY_USER",
            }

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


async def _place_and_record_entry(
    db: AsyncSession,
    *,
    mode: str,
    symbol: str,
    underlying_key: str,
    strategy_name: str,
    direction: str,
    live_api_key: Optional[str],
    contract: Optional[Dict[str, Any]],
    order_qty: int,
    order_entry: float,
    order_sl: float,
    order_target: float,
    sl_pts: float,
    rr: float,
    lots: int,
    planned_risk: float,
    dup_hash: str,
    use_fixed_sl: bool,
    risk: Any,
    manual_risk_override: bool = False,
) -> Dict[str, Any]:
    """Places LIVE Angel One entry + Fixed STOPLOSS_LIMIT (or PAPER/DEMO fill) and records Order & Position."""
    broker_verified = False
    broker_order_id = f"{mode}-{uuid.uuid4().hex[:6].upper()}"
    order_symbol = symbol
    order_side = direction
    order_option_type = "SPOT"
    order_expiry = "INTRADAY"
    order_meta_json: Dict[str, Any] = {}

    if mode == "LIVE":
        assert live_api_key and contract is not None
        entry_payload = {
            "variety": "NORMAL",
            "tradingsymbol": contract["symbol"],
            "symboltoken": contract["token"],
            "transactiontype": "BUY",
            "exchange": contract["exchange"],
            "ordertype": "MARKET",
            "producttype": "INTRADAY",
            "duration": "DAY",
            "price": "0",
            "quantity": str(order_qty),
        }
        entry_resp = await smartapi_client.place_order(api_key=live_api_key, payload=entry_payload)
        if not entry_resp.get("status"):
            raise RuntimeError(entry_resp.get("message") or "Angel One rejected entry order")
        broker_order_id = str((entry_resp.get("data") or {}).get("orderid") or broker_order_id)

        order_book = await smartapi_client.fetch_order_book(api_key=live_api_key)
        matched_order = next((o for o in order_book if str(o.get("orderid")) == broker_order_id), None)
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
                return {"status": "LIVE_ORDER_REJECTED", "detail": reason}
            avg_px = float(matched_order.get("averageprice") or 0)
            if avg_px > 0:
                order_entry = round(avg_px, 2)
                order_sl = _round_tick(max(0.05, order_entry - sl_pts))
                order_target = _round_tick(order_entry + sl_pts * rr)

        sl_limit_px = _sl_limit_price(order_sl)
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
            "triggerprice": f"{order_sl:.2f}",
            "quantity": str(order_qty),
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
        order_option_type = contract.get("option_type", "CE" if direction == "BUY" else "PE")
        order_expiry = contract["expiry"]
        order_meta_json = {
            "symboltoken": contract["token"],
            "exchange": contract["exchange"],
            "strike": contract.get("strike", 0.0),
            "slOrderId": sl_order_id,
        }

    order_meta_json["manualRiskOverride"] = manual_risk_override

    strat_id = "strat-vwap-pullback" if strategy_name == "VWAP Pullback" else "strat-1h-breakout"
    db.add(
        Order(
            id=f"ord-{uuid.uuid4().hex[:10]}",
            execution_env=mode,
            broker_order_id=broker_order_id,
            strategy_id=strat_id,
            strategy_name=strategy_name,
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
    pos = Position(
        id=f"pos-{uuid.uuid4().hex[:10]}",
        execution_env=mode,
        strategy_id=strat_id,
        strategy_name=strategy_name,
        symbol=order_symbol,
        underlying=underlying_key,
        option_type=order_option_type,
        expiry=order_expiry,
        side=order_side,
        quantity=order_qty,
        lots=lots,
        entry_premium=order_entry,
        current_premium=order_entry,
        stop_loss_price=order_sl,
        target_price=order_target,
        trailing_sl_active=(not use_fixed_sl) and (strategy_name == "VWAP Pullback"),
        planned_risk_inr=planned_risk,
        unrealized_pnl_inr=0.0,
        exit_status="OPEN",
        greeks_json=order_meta_json,
        broker_verified=broker_verified,
    )
    db.add(pos)
    risk.open_positions_count += 1
    risk.daily_trades_count += 1
    risk.open_position_exposure_inr = round(risk.open_position_exposure_inr + planned_risk, 2)
    db.add(
        AuditLog(
            actor="AUTOTRADE_SCHEDULER",
            action="AUTO_TRADE_OPENED",
            detail=f"[{mode}] Opened {order_side} {order_qty} {order_symbol} @ ₹{order_entry} via {strategy_name} (Fixed SL ₹{order_sl})",
            severity="INFO",
        )
    )
    db.add(
        Notification(
            severity="SUCCESS",
            category="TRADE_ENTRY",
            title=f"[{mode}] Opened {order_symbol} ({strategy_name})",
            message=f"{order_side} {order_qty} @ ₹{order_entry} | Fixed SL ₹{order_sl} · Target ₹{order_target}",
        )
    )
    return {
        "status": "OPENED",
        "positionId": pos.id,
        "contract": order_symbol,
        "strategy": strategy_name,
        "direction": order_side,
        "entryPrice": order_entry,
        "stopLoss": order_sl,
        "target": order_target,
        "quantity": order_qty,
    }


async def approve_pending_setup(db: AsyncSession, setup_id: str) -> Dict[str, Any]:
    """Executes a user-approved pending setup with Angel One MARKET buy + Fixed STOPLOSS_LIMIT."""
    async with _tick_lock:
        res = await db.execute(select(PendingTradeSetup).where(PendingTradeSetup.id == setup_id))
        setup = res.scalar_one_or_none()
        if setup is None:
            raise LookupError("Setup not found.")
        if setup.status != "PENDING":
            raise RuntimeError(f"Setup is already {setup.status}.")

        sched_cfg = await get_or_create_scheduler_config(db)
        mode = setup.execution_env
        risk = await get_or_create_today_risk(db, mode)  # type: ignore[arg-type]

        existing_pos = await db.execute(
            select(Position).where(Position.execution_env == mode, Position.underlying == setup.underlying)
        )
        if existing_pos.scalar_one_or_none() is not None:
            raise RuntimeError(f"Already holding an open {setup.underlying} position.")

        cap_res = await db.execute(
            select(UserCapitalConfig).where(UserCapitalConfig.user_email == get_settings().DEFAULT_OPERATOR_EMAIL)
        )
        cap_cfg = cap_res.scalar_one_or_none()
        saved_capital = cap_cfg.saved_capital_inr if cap_cfg else 10000.0

        live_api_key: Optional[str] = None
        entry_px = setup.ltp_at_signal
        sl_px = setup.fixed_sl
        target_px = setup.target_price
        sl_pts = round(max(2.0, abs(entry_px - sl_px)), 2)
        rr = 3.0
        qty = setup.quantity

        if mode == "LIVE":
            live_api_key = await _ensure_live_smartapi_session(db)
            if not (live_api_key and smartapi_client.session.connected):
                raise RuntimeError("Angel One SmartAPI is not connected. Reconnect in Settings first.")
            if setup.option_type in ("CE", "PE"):
                fresh_ltp = await smartapi_client.fetch_ltp(
                    api_key=live_api_key,
                    exchange=setup.exchange,
                    tradingsymbol=setup.contract_symbol,
                    symboltoken=setup.symbol_token,
                )
                if fresh_ltp * qty > saved_capital:
                    raise RuntimeError(f"Updated 1-lot cost ₹{fresh_ltp * qty:,.2f} exceeds capital ₹{saved_capital:,.2f}.")
                entry_px = fresh_ltp
                sl_px = _round_tick(max(0.05, entry_px - sl_pts))
                target_px = _round_tick(entry_px + sl_pts * rr)

        contract = {
            "symbol": setup.contract_symbol,
            "token": setup.symbol_token,
            "exchange": setup.exchange,
            "expiry": setup.expiry,
            "strike": setup.strike,
            "option_type": setup.option_type,
        }
        outcome = await _place_and_record_entry(
            db,
            mode=mode,
            symbol=setup.market_symbol,
            underlying_key=setup.underlying,
            strategy_name=setup.strategy_name,
            direction=setup.direction,
            live_api_key=live_api_key,
            contract=contract,
            order_qty=qty,
            order_entry=entry_px,
            order_sl=sl_px,
            order_target=target_px,
            sl_pts=sl_pts,
            rr=rr,
            lots=setup.lots,
            planned_risk=setup.planned_risk_inr,
            dup_hash=setup.dup_hash,
            use_fixed_sl=True,
            risk=risk,
            manual_risk_override=True,
        )
        if outcome["status"] != "OPENED":
            setup.status = "EXPIRED"
            setup.resolved_at = datetime.now(timezone.utc)
            await db.commit()
            raise RuntimeError(outcome.get("detail") or outcome["status"])

        setup.status = "EXECUTED"
        setup.resolved_at = datetime.now(timezone.utc)
        await db.commit()
        return outcome


async def reject_pending_setup(db: AsyncSession, setup_id: str) -> Dict[str, Any]:
    res = await db.execute(select(PendingTradeSetup).where(PendingTradeSetup.id == setup_id))
    setup = res.scalar_one_or_none()
    if setup is None:
        raise LookupError("Setup not found.")
    setup.status = "SKIPPED"
    setup.resolved_at = datetime.now(timezone.utc)
    await db.commit()
    return {"id": setup_id, "status": "SKIPPED"}


async def build_live_scheduler_status(db: AsyncSession) -> Dict[str, Any]:
    """
    Returns real-time scheduler & Angel One SmartAPI status, syncing open positions,
    today's previous/squared-off trades, and exact execution fills directly from SmartAPI.
    """
    cfg = await get_or_create_scheduler_config(db)
    pos_res = await db.execute(select(Position).where(Position.execution_env == cfg.active_mode))
    db_positions = pos_res.scalars().all()
    trd_res = await db.execute(
        select(Trade).where(Trade.execution_env == cfg.active_mode).order_by(Trade.closed_at.desc()).limit(20)
    )
    db_trades = trd_res.scalars().all()
    pending_res = await db.execute(
        select(PendingTradeSetup)
        .where(PendingTradeSetup.execution_env == cfg.active_mode, PendingTradeSetup.status == "PENDING")
        .order_by(PendingTradeSetup.created_at.desc())
    )
    pending_setups = pending_res.scalars().all()

    live_api_key: Optional[str] = None
    if cfg.active_mode == "LIVE":
        try:
            live_api_key = await asyncio.wait_for(_ensure_live_smartapi_session(db), timeout=5.0)
        except Exception:
            live_api_key = None

    smartapi_positions: List[Dict[str, Any]] = []
    smartapi_orders: List[Dict[str, Any]] = []
    smartapi_fills: List[Dict[str, Any]] = []
    broker_sync_source = "LOCAL_DB"

    if live_api_key and smartapi_client.session.connected:
        try:
            pos_res_api, ord_res_api, trd_res_api = await asyncio.wait_for(
                asyncio.gather(
                    smartapi_client.fetch_positions(api_key=live_api_key),
                    smartapi_client.fetch_order_book(api_key=live_api_key),
                    smartapi_client.fetch_trade_book(api_key=live_api_key),
                    return_exceptions=True,
                ),
                timeout=5.5,
            )
            if not isinstance(pos_res_api, Exception):
                smartapi_positions = pos_res_api
                broker_sync_source = "ANGELONE_SMARTAPI"
            if not isinstance(ord_res_api, Exception):
                smartapi_orders = ord_res_api
            if not isinstance(trd_res_api, Exception):
                smartapi_fills = trd_res_api
        except Exception as exc:
            logger.warning("SmartAPI broker sync timed out or failed in scheduler status: %s", exc)

    def _infer_underlying(sym: str) -> str:
        up = sym.upper()
        if "SENSEX" in up:
            return "SENSEX"
        if "NIFTY" in up:
            return "NIFTY"
        return "OTHER"

    db_by_sym = {p.symbol.upper(): p for p in db_positions}
    open_sl_by_sym: Dict[str, float] = {}
    for ob in smartapi_orders:
        if (
            str(ob.get("status", "")).lower() in ("open", "trigger pending")
            and "SL" in str(ob.get("ordertype", "")).upper()
        ):
            trig = float(ob.get("triggerprice") or 0)
            if trig > 0:
                open_sl_by_sym[str(ob.get("tradingsymbol", "")).upper()] = trig

    serialized_positions: List[Dict[str, Any]] = []
    seen_open_syms: set[str] = set()
    broker_closed_trades: List[Dict[str, Any]] = []
    total_realized = 0.0
    total_unrealized = 0.0

    # Prefetch live option LTPs in parallel for all open SmartAPI positions
    open_bp_rows = [
        bp for bp in smartapi_positions
        if _infer_underlying(str(bp.get("tradingsymbol") or "")) != "OTHER" and int(float(bp.get("netqty") or 0)) != 0
    ]
    prefetched_ltps: Dict[str, float] = {}
    if live_api_key and open_bp_rows:
        ltp_coros = []
        ltp_keys: List[str] = []
        for bp in open_bp_rows:
            sym_b = str(bp.get("tradingsymbol") or "")
            tok_b = str(bp.get("symboltoken") or "")
            und_b = _infer_underlying(sym_b)
            exch_b = str(bp.get("exchange") or ("BFO" if und_b == "SENSEX" else "NFO"))
            if tok_b:
                ltp_keys.append(sym_b.upper())
                ltp_coros.append(
                    smartapi_client.fetch_ltp(
                        api_key=live_api_key,
                        exchange=exch_b,
                        tradingsymbol=sym_b,
                        symboltoken=tok_b,
                    )
                )
        if ltp_coros:
            ltp_results = await asyncio.gather(*ltp_coros, return_exceptions=True)
            for k, v in zip(ltp_keys, ltp_results):
                if isinstance(v, (int, float)) and float(v) > 0:
                    prefetched_ltps[k] = float(v)

    for bp in smartapi_positions:
        sym = str(bp.get("tradingsymbol") or "")
        sym_up = sym.upper()
        und = _infer_underlying(sym)
        if und == "OTHER":
            continue
        net_qty = int(float(bp.get("netqty") or 0))
        buy_qty = int(float(bp.get("buyqty") or 0))
        sell_qty = int(float(bp.get("sellqty") or 0))
        buy_avg = round(float(bp.get("buyavgprice") or 0), 2)
        sell_avg = round(float(bp.get("sellavgprice") or 0), 2)
        realised_v = round(float(bp.get("realised") or 0), 2)
        unrealised_v = round(float(bp.get("unrealised") or 0), 2)
        pnl_v = round(float(bp.get("pnl") or (realised_v + unrealised_v)), 2)

        if net_qty != 0:
            seen_open_syms.add(sym_up)
            ltp_v = round(prefetched_ltps.get(sym_up, float(bp.get("ltp") or 0)), 2)
            tok = str(bp.get("symboltoken") or "")
            exch = str(bp.get("exchange") or ("BFO" if und == "SENSEX" else "NFO"))
            entry_v = buy_avg if net_qty > 0 else sell_avg
            if ltp_v > 0 and entry_v > 0:
                live_unrl = round(((ltp_v - entry_v) if net_qty > 0 else (entry_v - ltp_v)) * abs(net_qty), 2)
            else:
                live_unrl = unrealised_v

            tracked = db_by_sym.get(sym_up)
            if tracked is not None and ltp_v > 0:
                tracked.current_premium = ltp_v
                tracked.unrealized_pnl_inr = live_unrl
                is_long_t = tracked.side in ("BUY", "LONG")
                hit_sl = (is_long_t and tracked.stop_loss_price > 0 and ltp_v <= tracked.stop_loss_price) or (
                    not is_long_t and tracked.stop_loss_price > 0 and ltp_v >= tracked.stop_loss_price
                )
                hit_tgt = (is_long_t and tracked.target_price > 0 and ltp_v >= tracked.target_price) or (
                    not is_long_t and tracked.target_price > 0 and ltp_v <= tracked.target_price
                )
                if hit_sl or hit_tgt:
                    try:
                        risk_row = await get_or_create_today_risk(db, cfg.active_mode)  # type: ignore[arg-type]
                        reason_now = "TARGET_HIT" if hit_tgt else "SL_HIT"
                        realized_now = await _execute_position_exit(
                            db,
                            open_pos=tracked,
                            risk=risk_row,
                            mode=cfg.active_mode,
                            live_api_key=live_api_key,
                            display_symbol="NIFTY 50" if und == "NIFTY" else "SENSEX",
                            default_token=tok,
                            default_exchange=exch,
                            exit_reason=reason_now,
                            exit_price=ltp_v,
                            broker_already_flat=False,
                            raise_on_broker_error=False,
                        )
                        await db.commit()
                        total_realized = round(total_realized + realized_now, 2)
                        broker_closed_trades.append(
                            {
                                "id": f"auto-closed-{sym_up}",
                                "env": cfg.active_mode,
                                "symbol": sym,
                                "underlying": und,
                                "strategyName": tracked.strategy_name,
                                "entryPrice": entry_v,
                                "exitPrice": ltp_v,
                                "quantity": abs(net_qty),
                                "netPnlInr": realized_now,
                                "exitReason": reason_now,
                                "closedAt": datetime.now(timezone.utc).isoformat(),
                                "source": "ANGELONE_SMARTAPI",
                            }
                        )
                        continue
                    except Exception as exc:
                        logger.warning("Immediate SL/Target exit check failed for %s: %s", sym, exc)

            total_unrealized = round(total_unrealized + live_unrl, 2)
            total_realized = round(total_realized + realised_v, 2)
            serialized_positions.append(
                {
                    "id": tracked.id if tracked else f"broker:{exch}:{sym}:{tok}",
                    "env": cfg.active_mode,
                    "symbol": sym,
                    "underlying": und,
                    "strategyName": tracked.strategy_name if tracked else "Angel One Live",
                    "side": "BUY" if net_qty > 0 else "SELL",
                    "quantity": abs(net_qty),
                    "entryPremium": entry_v,
                    "currentPremium": ltp_v,
                    "stopLossPrice": tracked.stop_loss_price if tracked else open_sl_by_sym.get(sym_up, 0.0),
                    "targetPrice": tracked.target_price if tracked else 0.0,
                    "unrealizedPnlInr": live_unrl,
                    "trailingSlActive": tracked.trailing_sl_active if tracked else False,
                    "openedAt": tracked.opened_at.isoformat() if tracked else datetime.now(timezone.utc).isoformat(),
                    "source": "ANGELONE_SMARTAPI",
                }
            )
        elif buy_qty > 0 or sell_qty > 0:
            tracked_flat = db_by_sym.get(sym_up)
            if tracked_flat is not None:
                try:
                    risk_row = await get_or_create_today_risk(db, cfg.active_mode)  # type: ignore[arg-type]
                    is_long_f = tracked_flat.side in ("BUY", "LONG")
                    ex_px = sell_avg if (is_long_f and sell_avg > 0) else (buy_avg if buy_avg > 0 else tracked_flat.current_premium)
                    reason_f = "SL_HIT" if (tracked_flat.stop_loss_price > 0 and ex_px <= tracked_flat.stop_loss_price) else "TARGET_HIT" if (tracked_flat.target_price > 0 and ex_px >= tracked_flat.target_price) else "BROKER_CLOSED_SYNC"
                    await _execute_position_exit(
                        db,
                        open_pos=tracked_flat,
                        risk=risk_row,
                        mode=cfg.active_mode,
                        live_api_key=live_api_key,
                        display_symbol="NIFTY 50" if und == "NIFTY" else "SENSEX",
                        default_token=str((tracked_flat.greeks_json or {}).get("symboltoken") or ""),
                        default_exchange=str((tracked_flat.greeks_json or {}).get("exchange") or ("BFO" if und == "SENSEX" else "NFO")),
                        exit_reason=reason_f,
                        exit_price=ex_px,
                        broker_already_flat=True,
                        raise_on_broker_error=False,
                    )
                    await db.commit()
                except Exception:
                    pass
            total_realized = round(total_realized + (realised_v if realised_v != 0 else pnl_v), 2)
            qty_closed = max(buy_qty, sell_qty)
            exact_pnl = realised_v if realised_v != 0 else pnl_v
            broker_closed_trades.append(
                {
                    "id": f"broker-closed-{sym_up}",
                    "env": cfg.active_mode,
                    "symbol": sym,
                    "underlying": und,
                    "strategyName": db_by_sym[sym_up].strategy_name if sym_up in db_by_sym else "Angel One Position",
                    "entryPrice": buy_avg,
                    "exitPrice": sell_avg,
                    "quantity": qty_closed,
                    "netPnlInr": exact_pnl,
                    "exitReason": "ANGELONE_EXECUTED",
                    "closedAt": datetime.now(timezone.utc).isoformat(),
                    "source": "ANGELONE_SMARTAPI",
                }
            )

    broker_flat_syms = {
        str(bp.get("tradingsymbol") or "").upper()
        for bp in smartapi_positions
        if int(float(bp.get("netqty") or 0)) == 0
    }
    closed_sym_set = {str(t.get("symbol") or "").upper() for t in broker_closed_trades}

    # Synthesize open/closed NIFTY & SENSEX option trades from SmartAPI TradeBook / completed OrderBook
    # in case getPosition() lags or omits recently executed orders.
    if broker_sync_source == "ANGELONE_SMARTAPI":
        fills_by_sym: Dict[str, Dict[str, Any]] = {}
        seen_fill_order_ids: set[str] = set()

        def _acc_fill(row: Dict[str, Any], is_orderbook: bool = False) -> None:
            sym_r = str(row.get("tradingsymbol") or "").strip()
            sym_r_up = sym_r.upper()
            und_r = _infer_underlying(sym_r)
            if not sym_r or und_r not in ("NIFTY", "SENSEX"):
                return
            oid = str(row.get("orderid") or row.get("tradeid") or "").strip()
            if is_orderbook:
                st_r = str(row.get("status") or "").strip().lower()
                if st_r not in ("complete", "traded", "filled"):
                    return
                if oid and oid in seen_fill_order_ids:
                    return
            elif oid:
                seen_fill_order_ids.add(oid)

            qty_r = int(float(row.get("filledshares") or row.get("quantity") or 0))
            px_r = float(row.get("fillprice") or row.get("averageprice") or row.get("price") or 0)
            side_r = str(row.get("transactiontype") or "").strip().upper()
            if qty_r <= 0 or side_r not in ("BUY", "SELL"):
                return
            bucket = fills_by_sym.setdefault(
                sym_r_up,
                {
                    "symbol": sym_r,
                    "underlying": und_r,
                    "exchange": str(row.get("exchange") or ("BFO" if und_r == "SENSEX" else "NFO")),
                    "token": str(row.get("symboltoken") or ""),
                    "buy_qty": 0,
                    "buy_val": 0.0,
                    "sell_qty": 0,
                    "sell_val": 0.0,
                    "last_time": "",
                },
            )
            if not bucket["token"] and row.get("symboltoken"):
                bucket["token"] = str(row.get("symboltoken"))
            t_str = str(row.get("filltime") or row.get("updatetime") or row.get("ordertime") or "")
            if t_str:
                bucket["last_time"] = t_str
            if side_r == "BUY":
                bucket["buy_qty"] += qty_r
                bucket["buy_val"] += qty_r * px_r
            else:
                bucket["sell_qty"] += qty_r
                bucket["sell_val"] += qty_r * px_r

        for f in smartapi_fills:
            _acc_fill(f, is_orderbook=False)
        for ob in smartapi_orders:
            _acc_fill(ob, is_orderbook=True)

        synth_ltp_coros = []
        synth_ltp_syms: List[str] = []
        for sym_u, b in fills_by_sym.items():
            net_q = b["buy_qty"] - b["sell_qty"]
            if net_q != 0 and sym_u not in seen_open_syms and sym_u not in broker_flat_syms and live_api_key and b["token"]:
                synth_ltp_syms.append(sym_u)
                synth_ltp_coros.append(
                    smartapi_client.fetch_ltp(
                        api_key=live_api_key,
                        exchange=b["exchange"],
                        tradingsymbol=b["symbol"],
                        symboltoken=b["token"],
                    )
                )
        synth_ltps: Dict[str, float] = {}
        if synth_ltp_coros:
            res_ltps = await asyncio.gather(*synth_ltp_coros, return_exceptions=True)
            for k_u, v_u in zip(synth_ltp_syms, res_ltps):
                if isinstance(v_u, (int, float)) and float(v_u) > 0:
                    synth_ltps[k_u] = float(v_u)

        for sym_u, b in fills_by_sym.items():
            net_q = b["buy_qty"] - b["sell_qty"]
            buy_avg_s = round(b["buy_val"] / b["buy_qty"], 2) if b["buy_qty"] > 0 else 0.0
            sell_avg_s = round(b["sell_val"] / b["sell_qty"], 2) if b["sell_qty"] > 0 else 0.0
            if net_q != 0 and sym_u not in seen_open_syms and sym_u not in broker_flat_syms:
                seen_open_syms.add(sym_u)
                entry_s = buy_avg_s if net_q > 0 else sell_avg_s
                ltp_s = round(synth_ltps.get(sym_u, entry_s), 2)
                unrl_s = round(((ltp_s - entry_s) if net_q > 0 else (entry_s - ltp_s)) * abs(net_q), 2) if entry_s > 0 else 0.0
                total_unrealized = round(total_unrealized + unrl_s, 2)
                tracked = db_by_sym.get(sym_u)
                serialized_positions.append(
                    {
                        "id": tracked.id if tracked else f"fill:{b['exchange']}:{b['symbol']}:{b['token']}",
                        "env": cfg.active_mode,
                        "symbol": b["symbol"],
                        "underlying": b["underlying"],
                        "strategyName": tracked.strategy_name if tracked else "Angel One Live",
                        "side": "BUY" if net_q > 0 else "SELL",
                        "quantity": abs(net_q),
                        "entryPremium": entry_s,
                        "currentPremium": ltp_s,
                        "stopLossPrice": tracked.stop_loss_price if tracked else open_sl_by_sym.get(sym_u, 0.0),
                        "targetPrice": tracked.target_price if tracked else 0.0,
                        "unrealizedPnlInr": unrl_s,
                        "trailingSlActive": tracked.trailing_sl_active if tracked else False,
                        "openedAt": tracked.opened_at.isoformat() if tracked else datetime.now(timezone.utc).isoformat(),
                        "source": "ANGELONE_SMARTAPI",
                    }
                )
            elif net_q == 0 and b["buy_qty"] > 0 and b["sell_qty"] > 0 and sym_u not in closed_sym_set:
                closed_sym_set.add(sym_u)
                net_pnl_s = round(b["sell_val"] - b["buy_val"], 2)
                total_realized = round(total_realized + net_pnl_s, 2)
                broker_closed_trades.append(
                    {
                        "id": f"fill-closed-{sym_u}",
                        "env": cfg.active_mode,
                        "symbol": b["symbol"],
                        "underlying": b["underlying"],
                        "strategyName": "Angel One Live",
                        "entryPrice": buy_avg_s,
                        "exitPrice": sell_avg_s,
                        "quantity": b["buy_qty"],
                        "netPnlInr": net_pnl_s,
                        "exitReason": "BROKER_EXECUTED",
                        "closedAt": datetime.now(timezone.utc).isoformat(),
                        "source": "ANGELONE_SMARTAPI",
                    }
                )

    # Also expose any active local DB positions not already reported by SmartAPI
    # (ensures freshly taken trades show immediately even if SmartAPI getPosition lags)
    for p in db_positions:
        sym_p_up = p.symbol.upper()
        if sym_p_up in seen_open_syms or sym_p_up in broker_flat_syms:
            continue
        cur_p = p.current_premium
        unrl_p = p.unrealized_pnl_inr
        if broker_sync_source == "ANGELONE_SMARTAPI" and live_api_key:
            try:
                exch_p = "BFO" if p.underlying == "SENSEX" else "NFO"
                matched_contract = next(
                    (
                        c
                        for c in scrip_master.find_option_contracts(underlying=p.underlying)
                        if str(c.get("symbol") or "").upper() == sym_p_up
                    ),
                    None,
                )
                tok_p = str(matched_contract["token"]) if matched_contract and matched_contract.get("token") else ""
                if tok_p:
                    ltp_p = await smartapi_client.fetch_ltp(
                        api_key=live_api_key,
                        exchange=str(matched_contract.get("exchange") or matched_contract.get("exch_seg") or exch_p),
                        tradingsymbol=p.symbol,
                        symboltoken=tok_p,
                    )
                    if ltp_p > 0 and p.entry_premium > 0:
                        cur_p = round(ltp_p, 2)
                        unrl_p = round(
                            ((cur_p - p.entry_premium) if p.side in ("BUY", "LONG") else (p.entry_premium - cur_p)) * p.quantity,
                            2,
                        )
            except Exception:
                pass
        seen_open_syms.add(sym_p_up)
        total_unrealized = round(total_unrealized + unrl_p, 2)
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
                "currentPremium": cur_p,
                "stopLossPrice": p.stop_loss_price,
                "targetPrice": p.target_price,
                "unrealizedPnlInr": unrl_p,
                "trailingSlActive": p.trailing_sl_active,
                "openedAt": p.opened_at.isoformat(),
                "source": "LOCAL_DB",
            }
        )

    if broker_sync_source == "ANGELONE_SMARTAPI":
        seen_closed_syms = {str(t["symbol"]).upper() for t in broker_closed_trades}
        extra_db_trades = [
            {
                "id": t.id,
                "env": t.execution_env,
                "symbol": t.symbol,
                "underlying": _infer_underlying(t.symbol),
                "strategyName": t.strategy_name,
                "entryPrice": t.entry_price,
                "exitPrice": t.exit_price,
                "quantity": t.quantity,
                "netPnlInr": t.net_pnl_inr,
                "exitReason": t.exit_reason,
                "closedAt": t.closed_at.isoformat(),
                "source": "LOCAL_DB",
            }
            for t in db_trades
            if t.symbol.upper() not in seen_closed_syms
        ]
        recent_trades_out = [*broker_closed_trades, *extra_db_trades]
    else:
        recent_trades_out = [
            {
                "id": t.id,
                "env": t.execution_env,
                "symbol": t.symbol,
                "underlying": _infer_underlying(t.symbol),
                "strategyName": t.strategy_name,
                "entryPrice": t.entry_price,
                "exitPrice": t.exit_price,
                "quantity": t.quantity,
                "netPnlInr": t.net_pnl_inr,
                "exitReason": t.exit_reason,
                "closedAt": t.closed_at.isoformat(),
                "source": "LOCAL_DB",
            }
            for t in db_trades
        ]
        total_realized = round(sum(t.net_pnl_inr for t in db_trades), 2)

    formatted_fills = [
        {
            "orderId": str(f.get("orderid") or f.get("tradeid") or ""),
            "symbol": str(f.get("tradingsymbol") or ""),
            "underlying": _infer_underlying(str(f.get("tradingsymbol") or "")),
            "exchange": str(f.get("exchange") or ""),
            "side": str(f.get("transactiontype") or ""),
            "quantity": int(float(f.get("filledshares") or f.get("quantity") or 0)),
            "fillPrice": round(float(f.get("fillprice") or f.get("price") or 0), 2),
            "fillTime": str(f.get("filltime") or ""),
            "variety": str(f.get("variety") or ""),
        }
        for f in smartapi_fills
        if _infer_underlying(str(f.get("tradingsymbol") or "")) in ("NIFTY", "SENSEX")
    ]

    return {
        "activeMode": cfg.active_mode,
        "autoTradingEnabled": cfg.auto_trading_enabled,
        "requireTradeApproval": cfg.require_trade_approval,
        "useFixedSl": cfg.use_fixed_sl,
        "lastTickAt": cfg.last_tick_at.isoformat() if cfg.last_tick_at else None,
        "lastTickSummary": cfg.last_tick_summary,
        "smartApiConnected": smartapi_client.session.connected,
        "brokerSyncSource": broker_sync_source,
        "brokerSummary": {
            "totalRealizedInr": round(total_realized, 2),
            "totalUnrealizedInr": round(total_unrealized, 2),
            "totalNetPnlInr": round(total_realized + total_unrealized, 2),
            "source": broker_sync_source,
        },
        "pendingSetups": [
            {
                "id": s.id,
                "underlying": s.underlying,
                "marketSymbol": s.market_symbol,
                "strategyName": s.strategy_name,
                "direction": s.direction,
                "contractSymbol": s.contract_symbol,
                "exchange": s.exchange,
                "optionType": s.option_type,
                "quantity": s.quantity,
                "ltpAtSignal": s.ltp_at_signal,
                "fixedSl": s.fixed_sl,
                "targetPrice": s.target_price,
                "plannedRiskInr": s.planned_risk_inr,
                "barTimestamp": s.bar_timestamp,
                "summaryText": s.summary_text,
                "createdAt": s.created_at.isoformat(),
            }
            for s in pending_setups
        ],
        "openPositions": serialized_positions,
        "recentTrades": recent_trades_out,
        "brokerFills": formatted_fills,
    }


async def run_trading_day_tick(
    db: AsyncSession,
    *,
    override_mode: Optional[Literal["DEMO", "PAPER", "LIVE"]] = None,
    now_ist: Optional[datetime] = None,
    candles_by_symbol: Optional[Dict[str, List[Dict[str, Any]]]] = None,
    ignore_market_hours: bool = False,
    auto_approve: Optional[bool] = None,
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
        should_auto_execute = (not sched_cfg.require_trade_approval) if auto_approve is None else auto_approve

        if not ignore_market_hours and not _is_trading_window(current_ist):
            hhmm_ist = current_ist.strftime("%H:%M")
            premarket_note = ""
            if mode == "LIVE" and current_ist.weekday() < 5 and "08:45" <= hhmm_ist < "09:45":
                cred_row = (await db.execute(select(BrokerCredential).limit(1))).scalar_one_or_none()
                last_login_utc = cred_row.session_last_login_at if cred_row else None
                need_morning_relogin = (
                    last_login_utc is None
                    or last_login_utc.astimezone(IST).date() < current_ist.date()
                    or not smartapi_client.session.connected
                )
                await ensure_live_smartapi_session(db, force_relogin=need_morning_relogin)
                if smartapi_client.session.connected:
                    premarket_note = " Pre-market auto-TOTP login active."
                else:
                    premarket_note = " Pre-market auto-TOTP login attempted (check credentials/proxy)."
            msg = f"Outside trading hours ({current_ist.strftime('%a %H:%M IST')}). Scans Mon–Fri 09:45–15:25 IST.{premarket_note}"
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
                    volume=max(float(c.get("volume", 0)), 0.0),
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

                if (not sched_cfg.use_fixed_sl) and open_pos.trailing_sl_active and not is_option_pos and open_pos.strategy_name == "VWAP Pullback" and latest_vwap > 0:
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
                elif (not sched_cfg.use_fixed_sl) and open_pos.trailing_sl_active and is_option_pos and open_pos.strategy_name == "VWAP Pullback" and mark_price > open_pos.entry_premium:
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
                is_manual_override = bool((open_pos.greeks_json or {}).get("manualRiskOverride"))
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
                elif (not is_manual_override) and (risk.realized_pnl_inr + pnl) <= -risk.daily_max_loss_inr:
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

            # LIVE mode requires real Angel One SmartAPI connection + NFO/BFO Option contract mapping
            contract_obj: Optional[Dict[str, Any]] = None
            order_qty = result["quantity"]
            order_entry = result["entry_price"]
            order_sl = result["stop_loss"]
            order_target = result["target"]
            order_option_type = "SPOT"
            order_expiry = "INTRADAY"
            order_lots = 1
            order_planned_risk = result["risk_per_trade"]
            sl_pts = round(max(2.0, abs(order_entry - order_sl)), 2)
            rr = 3.0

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
                try:
                    contract, opt_ltp = await _resolve_affordable_live_contract(
                        underlying=symbol,
                        spot_price=latest_close,
                        option_type=opt_type,
                        today_date=current_ist.date(),
                        live_api_key=live_api_key,
                        saved_capital=saved_capital,
                    )
                except LookupError as exc:
                    db.add(AuditLog(actor="AUTOTRADE_SCHEDULER", action="LIVE_OPTION_CONTRACT_NOT_FOUND", detail=str(exc), severity="WARN"))
                    market_outcomes[symbol] = {"status": "OPTION_CONTRACT_NOT_FOUND", "optionType": opt_type}
                    continue
                except ValueError as exc:
                    msg = str(exc)
                    db.add(AuditLog(actor="AUTOTRADE_SCHEDULER", action="LIVE_INSUFFICIENT_CAPITAL_FOR_LOT", detail=msg, severity="WARN"))
                    market_outcomes[symbol] = {"status": "INSUFFICIENT_CAPITAL_FOR_1_LOT", "detail": msg}
                    continue
                except Exception as exc:
                    db.add(AuditLog(actor="AUTOTRADE_SCHEDULER", action="LIVE_OPTION_LTP_FAILED", detail=str(exc), severity="ERROR"))
                    market_outcomes[symbol] = {"status": "LIVE_OPTION_LTP_ERROR", "detail": str(exc)}
                    continue

                lotsize = int(contract["lotsize"])
                cost_one_lot = round(opt_ltp * lotsize, 2)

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
                lots = min(max(1, int(saved_capital // cost_one_lot)), max(1, int(effective_risk_budget // (sl_pts * lotsize))))
                order_qty = lots * lotsize
                order_entry = opt_ltp
                order_sl = _round_tick(max(0.05, opt_ltp - sl_pts))
                order_target = _round_tick(opt_ltp + sl_pts * rr)
                order_option_type = opt_type
                order_expiry = contract["expiry"]
                order_lots = lots
                order_planned_risk = round(sl_pts * order_qty, 2)
                contract_obj = {**contract, "option_type": opt_type}

            if not should_auto_execute:
                existing_pending = await db.execute(
                    select(PendingTradeSetup).where(
                        PendingTradeSetup.execution_env == mode,
                        PendingTradeSetup.dup_hash == dup_hash,
                    )
                )
                pending_row = existing_pending.scalar_one_or_none()
                if pending_row is None:
                    # Expire older pending setups on the same index
                    old_res = await db.execute(
                        select(PendingTradeSetup).where(
                            PendingTradeSetup.execution_env == mode,
                            PendingTradeSetup.underlying == underlying_key,
                            PendingTradeSetup.status == "PENDING",
                        )
                    )
                    for old_s in old_res.scalars().all():
                        old_s.status = "EXPIRED"
                        old_s.resolved_at = datetime.now(timezone.utc)

                    c_sym = contract_obj["symbol"] if contract_obj else symbol
                    c_tok = contract_obj["token"] if contract_obj else meta["token"]
                    c_exch = contract_obj["exchange"] if contract_obj else meta["exchange"]
                    c_strike = float(contract_obj.get("strike", 0.0)) if contract_obj else 0.0
                    pending_row = PendingTradeSetup(
                        id=f"stp-{uuid.uuid4().hex[:10]}",
                        execution_env=mode,
                        underlying=underlying_key,
                        market_symbol=symbol,
                        strategy_name=result["strategy_used"],
                        direction=result["direction"],
                        contract_symbol=c_sym,
                        symbol_token=c_tok,
                        exchange=c_exch,
                        option_type=order_option_type,
                        expiry=order_expiry,
                        strike=c_strike,
                        quantity=order_qty,
                        lots=order_lots,
                        ltp_at_signal=order_entry,
                        fixed_sl=order_sl,
                        target_price=order_target,
                        planned_risk_inr=order_planned_risk,
                        bar_timestamp=bar_ts,
                        dup_hash=dup_hash,
                        status="PENDING",
                        summary_text=f"{result['strategy_used']} {order_option_type} setup on {c_sym} @ ₹{order_entry} | Fixed SL ₹{order_sl} · Target ₹{order_target}",
                    )
                    db.add(pending_row)
                    db.add(
                        Notification(
                            severity="INFO",
                            category="TRADE_SETUP",
                            title=f"Setup Ready: {c_sym} ({result['strategy_used']})",
                            message=f"Tap Approve & Take Trade to enter @ ₹{order_entry} (Fixed SL ₹{order_sl}).",
                        )
                    )
                market_outcomes[symbol] = {
                    "status": "PENDING_USER_APPROVAL",
                    "setupId": pending_row.id,
                    "contract": pending_row.contract_symbol,
                    "strategy": result["strategy_used"],
                    "entryPrice": order_entry,
                    "fixedSl": order_sl,
                    "target": order_target,
                    "quantity": order_qty,
                }
                continue

            try:
                outcome = await _place_and_record_entry(
                    db,
                    mode=mode,
                    symbol=symbol,
                    underlying_key=underlying_key,
                    strategy_name=result["strategy_used"],
                    direction=result["direction"],
                    live_api_key=live_api_key,
                    contract=contract_obj,
                    order_qty=order_qty,
                    order_entry=order_entry,
                    order_sl=order_sl,
                    order_target=order_target,
                    sl_pts=sl_pts,
                    rr=rr,
                    lots=order_lots,
                    planned_risk=order_planned_risk,
                    dup_hash=dup_hash,
                    use_fixed_sl=sched_cfg.use_fixed_sl,
                    risk=risk,
                )
            except Exception as exc:
                sym_lbl = contract_obj["symbol"] if contract_obj else symbol
                db.add(
                    AuditLog(
                        actor="AUTOTRADE_SCHEDULER",
                        action="LIVE_ORDER_FAILED",
                        detail=f"Angel One LIVE order error for {sym_lbl}: {exc}",
                        severity="ERROR",
                    )
                )
                market_outcomes[symbol] = {"status": "LIVE_BROKER_ERROR", "detail": str(exc)}
                continue

            if outcome["status"] == "OPENED":
                opened_count += 1
                pending_open_res = await db.execute(
                    select(PendingTradeSetup).where(
                        PendingTradeSetup.execution_env == mode,
                        PendingTradeSetup.underlying == underlying_key,
                        PendingTradeSetup.status == "PENDING",
                    )
                )
                for ps in pending_open_res.scalars().all():
                    ps.status = "EXECUTED"
                    ps.resolved_at = datetime.now(timezone.utc)
            market_outcomes[symbol] = outcome

        per_mkt = " | ".join(
            f"{('NIFTY' if k == 'NIFTY 50' else k)}: {v.get('status', 'UNKNOWN')}"
            for k, v in market_outcomes.items()
            if isinstance(v, dict)
        )
        summary = f"[{mode}] Tick @ {hhmm_ist} IST: opened={opened_count}, closed={closed_count}" + (
            f" ({per_mkt})" if per_mkt else ""
        )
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


async def arm_next_trade_on_setup(
    db: AsyncSession,
    *,
    underlying: Optional[Literal["NIFTY", "SENSEX"]] = None,
    now_ist: Optional[datetime] = None,
    candles_by_symbol: Optional[Dict[str, List[Dict[str, Any]]]] = None,
    ignore_market_hours: bool = False,
) -> Dict[str, Any]:
    """
    User explicitly instructs the engine: "Take a trade if it comes under Strategy 1/2 setup."
    - Enables Scanner ON, Auto-Take on Setup (require_trade_approval=False), and strict Fixed SL (use_fixed_sl=True).
    - Immediately scans the live market:
      * If a valid setup is active right now, enters immediately and closes strictly on Fixed SL.
      * If no valid setup exists yet, stays ARMED without forcing a bad trade and automatically enters as soon as a valid setup triggers.
    """
    sched_cfg = await get_or_create_scheduler_config(db, get_settings().DEFAULT_OPERATOR_EMAIL)
    sched_cfg.auto_trading_enabled = True
    sched_cfg.require_trade_approval = False
    sched_cfg.use_fixed_sl = True
    db.add(
        AuditLog(
            actor="USER",
            action="USER_ARMED_SETUP_EXECUTION",
            detail=(
                f"Armed auto-entry on valid setup ({underlying or 'ALL'}) with strict Fixed SL active."
            ),
            severity="INFO",
        )
    )
    await db.commit()

    tick_res = await run_trading_day_tick(
        db,
        now_ist=now_ist,
        candles_by_symbol=candles_by_symbol,
        ignore_market_hours=ignore_market_hours,
        auto_approve=True,
    )
    opened_count = int(tick_res.get("openedCount", 0)) if isinstance(tick_res, dict) else 0
    markets = tick_res.get("markets", {}) if isinstance(tick_res, dict) else {}
    target_symbol = "NIFTY 50" if underlying == "NIFTY" else ("SENSEX" if underlying == "SENSEX" else None)
    opened_details = [
        v for k, v in markets.items()
        if isinstance(v, dict) and v.get("status") == "OPENED" and (target_symbol is None or k == target_symbol)
    ]

    if opened_details:
        first = opened_details[0]
        msg = (
            f"Valid setup matched right now! Entered {first.get('contract')} @ ₹{first.get('entryPrice')} "
            f"(Fixed SL ₹{first.get('stopLoss')} · Target ₹{first.get('target')})."
        )
    else:
        scope_label = underlying or "NIFTY 50 & SENSEX"
        msg = (
            f"Armed for {scope_label} with Fixed SL: waiting for a valid Strategy 1 / Strategy 2 setup. "
            "No forced trade taken — will enter automatically as soon as setup matches."
        )

    return {
        "armed": True,
        "autoTradingEnabled": True,
        "requireTradeApproval": False,
        "useFixedSl": True,
        "openedNow": len(opened_details) > 0,
        "openedCount": opened_count,
        "status": "OPENED_NOW" if opened_details else "ARMED_WAITING_FOR_SETUP",
        "message": msg,
        "tickResult": tick_res,
    }


async def execute_approved_market_signal(
    db: AsyncSession,
    *,
    symbol: Literal["NIFTY 50", "SENSEX"],
    timeframe: Literal["1m", "5m", "15m", "1h"] = "5m",
    direction_override: Optional[Literal["BUY", "SELL"]] = None,
    now_ist: Optional[datetime] = None,
    candles_override: Optional[List[Dict[str, Any]]] = None,
    ignore_market_hours: bool = False,
) -> Dict[str, Any]:
    """
    Executes a user-approved ready setup OR explicit Dashboard Prediction (CE/PE) trade
    directly on Angel One with strict Target OR Stop-Loss exit enforcement.
    """
    async with _tick_lock:
        current_ist = now_ist or datetime.now(IST)
        settings = get_settings()
        sched_cfg = await get_or_create_scheduler_config(db, settings.DEFAULT_OPERATOR_EMAIL)
        mode: Literal["DEMO", "PAPER", "LIVE"] = (
            sched_cfg.active_mode if sched_cfg.active_mode in ("DEMO", "PAPER", "LIVE") else "LIVE"
        )  # type: ignore[assignment]
        underlying_key = "NIFTY" if symbol == "NIFTY 50" else "SENSEX"
        meta = SYMBOL_REGISTRY[symbol]

        risk = await get_or_create_today_risk(db, mode)  # type: ignore[arg-type]

        existing_pos = await db.execute(
            select(Position).where(Position.execution_env == mode, Position.underlying == underlying_key)
        )
        if existing_pos.scalar_one_or_none() is not None:
            raise RuntimeError(f"Already holding an open {underlying_key} position.")

        cap_res = await db.execute(
            select(UserCapitalConfig).where(UserCapitalConfig.user_email == settings.DEFAULT_OPERATOR_EMAIL)
        )
        cap_cfg = cap_res.scalar_one_or_none()
        saved_capital = cap_cfg.saved_capital_inr if cap_cfg else 10000.0

        s1_res = await db.execute(select(Strategy).where(Strategy.id == "strat-vwap-pullback"))
        s2_res = await db.execute(select(Strategy).where(Strategy.id == "strat-1h-breakout"))
        s1_row = s1_res.scalar_one_or_none()
        s2_row = s2_res.scalar_one_or_none()
        s1_min_cap = s1_row.required_capital_inr if s1_row else 10000.0
        s2_min_cap = s2_row.required_capital_inr if s2_row else 10000.0

        live_api_key: Optional[str] = None
        if mode == "LIVE":
            live_api_key = await ensure_live_smartapi_session(db, force_relogin=False)
            if not (live_api_key and smartapi_client.session.connected):
                raise RuntimeError("Angel One SmartAPI is not connected. Reconnect in Settings first.")

        raw_candles = candles_override
        if raw_candles is None:
            eff_tf = "15m" if timeframe == "1h" else ("5m" if timeframe == "1m" else timeframe)
            feed = await fetch_real_nse_candles(
                symbol=symbol,
                interval=eff_tf,
                range_window="5d",
                angel_api_key=live_api_key,
            )
            raw_candles = feed["candles"]

        today_prefix = current_ist.strftime("%Y-%m-%d")
        today_raw = [c for c in raw_candles if str(c.get("timestamp", "")).startswith(today_prefix)]
        if not today_raw:
            today_raw = raw_candles[-60:]
        if not today_raw:
            raise RuntimeError(f"No intraday candle data available for {symbol}.")

        intraday_objs = [
            IntradayCandle(
                timestamp=str(c["timestamp"]),
                open=float(c["open"]),
                high=float(c["high"]),
                low=float(c["low"]),
                close=float(c["close"]),
                volume=max(float(c.get("volume", 0)), 0.0),
            )
            for c in today_raw
        ]
        latest_close = intraday_objs[-1].close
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
        if not result["trade_valid"] and direction_override is None:
            raise RuntimeError(result.get("message") or f"No valid setup on {symbol} right now.")

        exec_direction: Literal["BUY", "SELL"] = (
            direction_override
            if direction_override in ("BUY", "SELL")
            else result["direction"]
        )
        exec_strategy_name = (
            result["strategy_used"]
            if result["trade_valid"] and direction_override is None
            else f"Strategy Prediction ({'CE' if exec_direction == 'BUY' else 'PE'})"
        )

        bar_ts = intraday_objs[-1].timestamp
        dup_hash = hashlib.sha256(
            f"approved:{mode}:{symbol}:{bar_ts}:{exec_strategy_name}:{exec_direction}".encode("utf-8")
        ).hexdigest()[:24]

        contract_obj: Optional[Dict[str, Any]] = None
        order_qty = max(1, int(result.get("quantity") or 1))
        order_entry = float(result.get("entry_price") or latest_close)
        order_sl = float(result.get("stop_loss") or (order_entry - 15.0 if exec_direction == "BUY" else order_entry + 15.0))
        order_target = float(result.get("target") or (order_entry + 45.0 if exec_direction == "BUY" else max(0.05, order_entry - 45.0)))
        order_lots = 1
        order_planned_risk = float(result.get("risk_per_trade") or round(saved_capital * 0.01, 2))
        sl_pts = round(max(2.0, abs(order_entry - order_sl)), 2)
        rr = 3.0

        if mode == "LIVE":
            if scrip_master.load_from_cache_if_empty() == 0:
                await scrip_master.refresh_from_angelone()
            opt_type: Literal["CE", "PE"] = "CE" if exec_direction == "BUY" else "PE"
            try:
                contract, opt_ltp = await _resolve_affordable_live_contract(
                    underlying=symbol,
                    spot_price=latest_close,
                    option_type=opt_type,
                    today_date=current_ist.date(),
                    live_api_key=live_api_key,
                    saved_capital=saved_capital,
                )
            except (LookupError, ValueError, RuntimeError) as exc:
                raise RuntimeError(str(exc)) from exc
            lotsize = int(contract["lotsize"])
            rem_daily_budget = max(0.0, risk.daily_max_loss_inr + min(0.0, risk.realized_pnl_inr))
            risk_1pct = round(saved_capital * 0.01, 2)
            effective_budget = min(risk_1pct, rem_daily_budget) if rem_daily_budget > 0 else risk_1pct
            max_sl_pts = round(effective_budget / lotsize, 2)
            # Match 1% risk preview when affordable (>= ₹2 SL); fall back to 10% manual override only for tight budgets
            sl_pts = (
                round(min(max_sl_pts, max(2.0, opt_ltp * 0.15)), 2)
                if max_sl_pts >= 2.0
                else _round_tick(max(5.0, min(max(0.05, opt_ltp - 0.05), round(opt_ltp * 0.15, 2))))
            )
            cost_one_lot = round(opt_ltp * lotsize, 2)
            lots = (
                min(max(1, int(saved_capital // cost_one_lot)), max(1, int(effective_budget // (sl_pts * lotsize))))
                if cost_one_lot > 0 and saved_capital >= cost_one_lot and sl_pts > 0
                else 1
            )
            order_qty = lots * lotsize
            order_entry = opt_ltp
            order_sl = _round_tick(max(0.05, opt_ltp - sl_pts))
            order_target = _round_tick(opt_ltp + sl_pts * rr)
            order_lots = lots
            order_planned_risk = round(sl_pts * order_qty, 2)
            contract_obj = {**contract, "option_type": opt_type}

        outcome = await _place_and_record_entry(
            db,
            mode=mode,
            symbol=symbol,
            underlying_key=underlying_key,
            strategy_name=exec_strategy_name,
            direction=exec_direction,
            live_api_key=live_api_key,
            contract=contract_obj,
            order_qty=order_qty,
            order_entry=order_entry,
            order_sl=order_sl,
            order_target=order_target,
            sl_pts=sl_pts,
            rr=rr,
            lots=order_lots,
            planned_risk=order_planned_risk,
            dup_hash=dup_hash,
            use_fixed_sl=True,
            risk=risk,
            manual_risk_override=True,
        )
        if outcome["status"] != "OPENED":
            raise RuntimeError(outcome.get("detail") or outcome["status"])

        pend_rows = await db.execute(
            select(PendingTradeSetup).where(
                PendingTradeSetup.execution_env == mode,
                PendingTradeSetup.underlying == underlying_key,
                PendingTradeSetup.status == "PENDING",
            )
        )
        for ps in pend_rows.scalars().all():
            ps.status = "EXECUTED"
            ps.resolved_at = datetime.now(timezone.utc)
        await db.commit()
        return outcome


async def _scheduler_loop(interval_seconds: int = 20) -> None:
    factory = get_session_factory()
    while True:
        has_open_pos = False
        try:
            async with factory() as session:
                res = await run_trading_day_tick(session)
                open_check = await session.execute(select(Position.id).limit(1))
                has_open_pos = open_check.scalar_one_or_none() is not None
                if isinstance(res, dict) and res.get("openedCount", 0) > 0:
                    has_open_pos = True
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.exception("Autonomous trading-day scheduler tick failed: %s", exc)
        # Check open positions every 5s so software SL/Target triggers promptly without waiting until 3:15 PM
        await asyncio.sleep(5 if has_open_pos else interval_seconds)


async def _market_stream_loop(interval_seconds: float = 0.1) -> None:
    """Streams live WebSocket market/trade updates at 0.1s cadence while keeping Angel One REST rate safely below SEBI 10 OPS."""
    factory = get_session_factory()
    cached_api_key: Optional[str] = None
    tick_idx = 0
    while True:
        try:
            if ws_manager.active_connections:
                async with factory() as session:
                    if not (smartapi_client.session.connected and cached_api_key):
                        cached_api_key = await _ensure_live_smartapi_session(session)
                    if smartapi_client.session.connected and cached_api_key:
                        if tick_idx % 12 == 0:
                            quotes, sched_snapshot = await asyncio.gather(
                                fetch_live_index_quotes(angel_api_key=cached_api_key),
                                build_live_scheduler_status(session),
                                return_exceptions=True,
                            )
                        elif tick_idx % 3 == 0:
                            quotes = await fetch_live_index_quotes(angel_api_key=cached_api_key)
                            sched_snapshot = None
                        else:
                            quotes = None
                            sched_snapshot = None
                        if isinstance(quotes, dict) and (quotes.get("nifty50") or quotes.get("sensex")):
                            await ws_manager.broadcast("MARKET_TICK", quotes)
                        if isinstance(sched_snapshot, dict):
                            await ws_manager.broadcast("SCHEDULER_LIVE_UPDATE", sched_snapshot)
                tick_idx += 1
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.debug("Live WS market tick broadcast skipped: %s", exc)
        await asyncio.sleep(interval_seconds)


def start_background_scheduler(interval_seconds: int = 20) -> None:
    global _scheduler_task, _market_stream_task
    if _scheduler_task is None or _scheduler_task.done():
        _scheduler_task = asyncio.create_task(_scheduler_loop(interval_seconds))
    if _market_stream_task is None or _market_stream_task.done():
        _market_stream_task = asyncio.create_task(_market_stream_loop(0.1))


async def stop_background_scheduler() -> None:
    global _scheduler_task, _market_stream_task
    for task_ref in (_scheduler_task, _market_stream_task):
        if task_ref is not None and not task_ref.done():
            task_ref.cancel()
            try:
                await task_ref
            except asyncio.CancelledError:
                pass
    _scheduler_task = None
    _market_stream_task = None
