from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.autotrade import _get_or_create_capital
from app.broker.market_feed import SYMBOL_REGISTRY, fetch_real_nse_candles
from app.core.config import get_settings
from app.core.security import decrypt_secret
from app.db.models import BrokerCredential
from app.db.session import get_db
from app.engines.market_intel import market_intel_engine
from app.strategies.autotrader import IntradayCandle, run_autotrade_engine

router = APIRouter(prefix="/market", tags=["Real NSE Market Data"])


async def _optional_angel_api_key(db: AsyncSession) -> Optional[str]:
    res = await db.execute(select(BrokerCredential).limit(1))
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


@router.get("/candles")
async def get_real_nse_candles(
    symbol: str = Query(default="RELIANCE-EQ"),
    interval: Literal["1m", "5m", "15m", "1h", "1d"] = Query(default="15m"),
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
        raise HTTPException(status_code=502, detail=f"Unable to fetch NSE market feed: {exc}") from exc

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


@router.post("/autotrade-live")
async def run_autotrade_on_real_nse_data(
    symbol: str = Query(default="RELIANCE-EQ"),
    interval: Literal["5m", "15m"] = Query(default="15m"),
    execution_mode: Literal["PAPER", "LIVE"] = Query(default="PAPER"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    api_key = await _optional_angel_api_key(db)
    try:
        feed = await fetch_real_nse_candles(symbol=symbol, interval=interval, range_window="5d", angel_api_key=api_key)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to load real NSE candles: {exc}") from exc

    cfg = await _get_or_create_capital(db, get_settings().DEFAULT_OPERATOR_EMAIL)
    raw_candles = feed["candles"]
    # Estimate latest session turnover from bars of the latest trading date
    latest_date = raw_candles[-1]["timestamp"].split(" ")[0]
    today_bars = [c for c in raw_candles if c["timestamp"].startswith(latest_date)]
    turnover_est = sum(c["close"] * max(c["volume"], 0) for c in today_bars)
    intraday_objs = [
        IntradayCandle(
            timestamp=c["timestamp"],
            open=c["open"],
            high=c["high"],
            low=c["low"],
            close=c["close"],
            volume=c["volume"],
        )
        for c in today_bars
    ]

    result = run_autotrade_engine(
        symbol=symbol,
        symbol_token=SYMBOL_REGISTRY[symbol]["token"],
        saved_capital=cfg.saved_capital_inr,
        candles=intraday_objs,
        daily_turnover_inr=turnover_est,
        execution_mode=execution_mode,
    )
    return {
        "feedSource": feed["source"],
        "realtime": feed["realtime"],
        "latestDate": latest_date,
        "estimatedTurnoverInr": round(turnover_est, 2),
        "autotradeResult": result,
    }
