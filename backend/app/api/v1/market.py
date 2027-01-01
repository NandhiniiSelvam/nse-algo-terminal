from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.autotrade import _get_or_create_capital, get_strategy_min_capitals
from app.broker.market_feed import SYMBOL_REGISTRY, fetch_live_index_quotes, fetch_real_nse_candles
from app.broker.scrip_master import scrip_master
from app.broker.smartapi_client import smartapi_client
from app.core.config import get_settings
from app.core.security import decrypt_secret
from app.db.models import BrokerCredential
from app.db.session import get_db
from app.engines.market_intel import market_intel_engine
from app.engines.options_engine import classify_moneyness, compute_option_greeks
from app.strategies.autotrader import IntradayCandle, backtest_autotrade_strategy, run_autotrade_engine
from app.workers.autotrade_scheduler import _ensure_live_smartapi_session

router = APIRouter(prefix="/market", tags=["Real NSE/BSE Market Data & Option Chain"])


async def _optional_angel_api_key(db: AsyncSession) -> Optional[str]:
    key = await _ensure_live_smartapi_session(db)
    if key:
        return key
    res = await db.execute(select(BrokerCredential).order_by(BrokerCredential.updated_at.desc()).limit(1))
    cred = res.scalar_one_or_none()
    if cred and cred.api_key_enc:
        try:
            return decrypt_secret(cred.api_key_enc)
        except Exception:
            return None
    return None


@router.get("/symbols")
async def list_supported_nse_symbols() -> list[dict]:
    return [{"symbol": sym, **meta} for sym, meta in SYMBOL_REGISTRY.items()]


@router.get("/live-quotes")
async def get_live_index_quotes(db: AsyncSession = Depends(get_db)) -> dict:
    api_key = await _optional_angel_api_key(db)
    return await fetch_live_index_quotes(angel_api_key=api_key)


@router.get("/candles")
async def get_real_nse_candles(
    symbol: str = Query(default="NIFTY 50"),
    interval: Literal["1m", "5m", "15m", "1h", "1d"] = Query(default="5m"),
    range_window: str = Query(default="5d"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    api_key = await _optional_angel_api_key(db)
    try:
        data = await fetch_real_nse_candles(
            symbol=symbol,
            interval=interval,
            range_window=range_window,
            angel_api_key=api_key,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Unable to fetch market feed: {exc}") from exc

    candles = data["candles"]
    latest = candles[-1]
    prev_close = candles[-2]["close"] if len(candles) >= 2 else latest["open"]
    change_pct = round(((latest["close"] - prev_close) / max(prev_close, 1.0)) * 100.0, 2)
    intel = market_intel_engine.analyze(candles, prev_close=prev_close)

    return {
        **data,
        "latestPrice": latest["close"],
        "changePct": change_pct,
        "marketIntel": intel,
    }


def build_index_option_chain(
    *,
    underlying: Literal["NIFTY", "SENSEX"],
    spot: float,
    iv_annual: float = 0.135,
    days_to_expiry: float = 3.0,
) -> Dict[str, Any]:
    """
    Builds ATM ± 5 strike option chain anchored to live NIFTY (NFO) or SENSEX (BFO) spot.
    Maps live Angel One ScripMaster tokens when refreshed; otherwise marks as SPOT_DERIVED_GREEKS.
    """
    step = 50 if underlying == "NIFTY" else 100
    exch_seg = "NFO" if underlying == "NIFTY" else "BFO"
    lot_size = 75 if underlying == "NIFTY" else 20
    atm_strike = round(spot / step) * step

    ist = timezone(timedelta(hours=5, minutes=30))
    now_ist = datetime.now(ist)
    # Next Thursday for NIFTY / Next Friday for SENSEX reference label
    target_wd = 3 if underlying == "NIFTY" else 4
    delta_days = (target_wd - now_ist.weekday()) % 7
    expiry_dt = now_ist + timedelta(days=delta_days)
    expiry_label = expiry_dt.strftime("%d-%b-%Y").upper()
    sym_prefix = f"{underlying}{expiry_dt.strftime('%d%b').upper()}"

    t_years = max(days_to_expiry / 365.0, 1.0 / 365.0)
    master_loaded = bool(scrip_master.find_option_contracts(underlying=underlying, limit=5))

    rows: List[Dict[str, Any]] = []
    for offset in range(-5, 6):
        strike = int(atm_strike + offset * step)
        ce_sym = f"{sym_prefix}{strike}CE"
        pe_sym = f"{sym_prefix}{strike}PE"
        ce_meta = scrip_master.get_by_symbol(ce_sym)
        pe_meta = scrip_master.get_by_symbol(pe_sym)

        ce_g = compute_option_greeks(spot, strike, t_years, iv_annual, "CE")
        pe_g = compute_option_greeks(spot, strike, t_years, iv_annual, "PE")
        ce_ltp = ce_g["theoreticalPrice"]
        pe_ltp = pe_g["theoreticalPrice"]

        rows.append(
            {
                "strike": strike,
                "isAtm": strike == atm_strike,
                "exchange": exch_seg,
                "expiry": expiry_label,
                "lotSize": int(ce_meta.get("lotsize", lot_size)) if ce_meta else lot_size,
                "ce": {
                    "token": str(ce_meta["token"]) if ce_meta else f"{exch_seg}-CE-{strike}",
                    "symbol": ce_sym,
                    "underlying": underlying,
                    "strike": strike,
                    "optionType": "CE",
                    "moneyness": classify_moneyness(spot, strike, "CE", step=step),
                    "expiry": expiry_label,
                    "lotSize": lot_size,
                    "ltp": ce_ltp,
                    "bid": round(max(0.05, ce_ltp - 0.15), 2),
                    "ask": round(ce_ltp + 0.15, 2),
                    "spreadPct": round((0.30 / max(ce_ltp, 1.0)) * 100.0, 2),
                    "iv": round(iv_annual * 100.0, 2),
                    "delta": ce_g["delta"],
                    "gamma": ce_g["gamma"],
                    "theta": ce_g["theta"],
                    "vega": ce_g["vega"],
                },
                "pe": {
                    "token": str(pe_meta["token"]) if pe_meta else f"{exch_seg}-PE-{strike}",
                    "symbol": pe_sym,
                    "underlying": underlying,
                    "strike": strike,
                    "optionType": "PE",
                    "moneyness": classify_moneyness(spot, strike, "PE", step=step),
                    "expiry": expiry_label,
                    "lotSize": lot_size,
                    "ltp": pe_ltp,
                    "bid": round(max(0.05, pe_ltp - 0.15), 2),
                    "ask": round(pe_ltp + 0.15, 2),
                    "spreadPct": round((0.30 / max(pe_ltp, 1.0)) * 100.0, 2),
                    "iv": round(iv_annual * 100.0, 2),
                    "delta": pe_g["delta"],
                    "gamma": pe_g["gamma"],
                    "theta": pe_g["theta"],
                    "vega": pe_g["vega"],
                },
            }
        )

    source = (
        "ANGELONE_SCRIPMASTER_CONNECTED"
        if (smartapi_client.session.connected and master_loaded)
        else "LIVE_SPOT_BLACK_SCHOLES_MODEL (Connect Angel One for Live Option Ticks)"
    )

    return {
        "underlying": underlying,
        "exchange": exch_seg,
        "spot": round(spot, 2),
        "atmStrike": atm_strike,
        "expiry": expiry_label,
        "lotSize": lot_size,
        "source": source,
        "rows": rows,
    }


@router.get("/option-chain")
async def get_live_option_chain(
    underlying: Literal["NIFTY", "SENSEX"] = Query(default="NIFTY"),
    spot_override: Optional[float] = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> dict:
    index_sym = "NIFTY 50" if underlying == "NIFTY" else "SENSEX"
    spot = spot_override
    spot_source = "OVERRIDE"
    if spot is None:
        api_key = await _optional_angel_api_key(db)
        try:
            feed = await fetch_real_nse_candles(symbol=index_sym, interval="5m", range_window="1d", angel_api_key=api_key)
            spot = float(feed["candles"][-1]["close"])
            spot_source = feed["source"]
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Unable to fetch live {underlying} spot: {exc}") from exc

    chain = build_index_option_chain(underlying=underlying, spot=spot)
    chain["spotSource"] = spot_source
    return chain


@router.post("/autotrade-live")
async def run_autotrade_on_real_nse_data(
    symbol: str = Query(default="NIFTY 50"),
    interval: Literal["5m", "15m"] = Query(default="15m"),
    execution_mode: Literal["PAPER", "LIVE"] = Query(default="PAPER"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    api_key = await _optional_angel_api_key(db)
    try:
        feed = await fetch_real_nse_candles(symbol=symbol, interval=interval, range_window="5d", angel_api_key=api_key)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to load real market candles: {exc}") from exc

    cfg = await _get_or_create_capital(db, get_settings().DEFAULT_OPERATOR_EMAIL)
    s1_min, s2_min = await get_strategy_min_capitals(db)
    raw_candles = feed["candles"]
    latest_date = raw_candles[-1]["timestamp"].split(" ")[0]
    today_bars = [c for c in raw_candles if c["timestamp"].startswith(latest_date)]
    turnover_est = sum(c["close"] * max(c["volume"], 100000) for c in today_bars)
    intraday_objs = [
        IntradayCandle(
            timestamp=c["timestamp"],
            open=c["open"],
            high=c["high"],
            low=c["low"],
            close=c["close"],
            volume=max(c["volume"], 0),
        )
        for c in today_bars
    ]

    result = run_autotrade_engine(
        symbol=symbol,
        symbol_token=SYMBOL_REGISTRY[symbol]["token"],
        exchange=SYMBOL_REGISTRY[symbol]["exchange"],
        saved_capital=cfg.saved_capital_inr,
        candles=intraday_objs,
        daily_turnover_inr=turnover_est,
        execution_mode=execution_mode,
        s1_min_capital=s1_min,
        s2_min_capital=s2_min,
    )
    from app.workers.autotrade_scheduler import preview_live_option_plan

    pred = result.get("prediction")
    if result.get("trade_valid") and result.get("direction") in ("BUY", "SELL"):
        try:
            opt_plan = await preview_live_option_plan(
                db,
                symbol=symbol,
                spot_price=float(result["entry_price"]),
                direction=result["direction"],
                saved_capital=cfg.saved_capital_inr,
                risk_per_trade=float(result["risk_per_trade"]),
            )
            if opt_plan is not None:
                result["optionPlan"] = opt_plan
                if isinstance(pred, dict):
                    pred["recommendedPlan"] = opt_plan
        except Exception:
            pass
    elif isinstance(pred, dict) and pred.get("spotPrice", 0) > 0:
        import asyncio

        try:
            spot_px = float(pred["spotPrice"])
            risk_amt = float(result.get("risk_per_trade") or round(cfg.saved_capital_inr * 0.01, 2))
            ce_plan, pe_plan = await asyncio.gather(
                preview_live_option_plan(
                    db,
                    symbol=symbol,
                    spot_price=spot_px,
                    direction="BUY",
                    saved_capital=cfg.saved_capital_inr,
                    risk_per_trade=risk_amt,
                ),
                preview_live_option_plan(
                    db,
                    symbol=symbol,
                    spot_price=spot_px,
                    direction="SELL",
                    saved_capital=cfg.saved_capital_inr,
                    risk_per_trade=risk_amt,
                ),
                return_exceptions=True,
            )
            if not isinstance(ce_plan, Exception) and ce_plan is not None:
                pred["cePlan"] = ce_plan
            if not isinstance(pe_plan, Exception) and pe_plan is not None:
                pred["pePlan"] = pe_plan
            rec_plan = pred.get("cePlan") if pred.get("direction") == "BUY" else pred.get("pePlan")
            if rec_plan is not None:
                pred["recommendedPlan"] = rec_plan
        except Exception:
            pass

    return {
        "feedSource": feed["source"],
        "realtime": feed["realtime"],
        "latestDate": latest_date,
        "estimatedTurnoverInr": round(turnover_est, 2),
        "autotradeResult": result,
    }


@router.post("/backtest-live")
async def run_live_market_backtest(
    symbol: Literal["NIFTY 50", "SENSEX"] = Query(default="NIFTY 50"),
    interval: Literal["5m", "15m"] = Query(default="15m"),
    range_window: Literal["5d", "1mo"] = Query(default="1mo"),
    capital: Optional[float] = Query(default=None, gt=0),
    strategy_mode: Literal["COMBINED", "VWAP_ONLY", "BREAKOUT_ONLY"] = Query(default="COMBINED"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    api_key = await _optional_angel_api_key(db)
    try:
        feed = await fetch_real_nse_candles(
            symbol=symbol,
            interval=interval,
            range_window=range_window,
            angel_api_key=api_key,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to fetch historical candles for {symbol}: {exc}") from exc

    cfg = await _get_or_create_capital(db, get_settings().DEFAULT_OPERATOR_EMAIL)
    s1_min, s2_min = await get_strategy_min_capitals(db)
    effective_capital = float(capital) if capital is not None else cfg.saved_capital_inr
    candles = [
        IntradayCandle(
            timestamp=c["timestamp"],
            open=c["open"],
            high=c["high"],
            low=c["low"],
            close=c["close"],
            volume=max(c["volume"], 0),
        )
        for c in feed["candles"]
    ]
    report = backtest_autotrade_strategy(
        symbol=symbol,
        candles=candles,
        saved_capital=effective_capital,
        s1_min_capital=s1_min,
        s2_min_capital=s2_min,
        strategy_mode=strategy_mode,
    )
    return {
        "feedSource": feed["source"],
        "candleCount": len(candles),
        "rangeWindow": range_window,
        "interval": interval,
        **report,
    }
