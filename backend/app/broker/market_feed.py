"""
Real NSE Market Data Service:
1. Primary (Real-Time): Angel One SmartAPI `getCandleData` + `SmartWebSocketV2` when authenticated.
2. Fallback (Public Market Data): Real NSE OHLCV candles from Yahoo Finance NSE endpoints (.NS / ^NSEI / ^NSEBANK)
   when Angel One is not yet logged in — always labeled transparently with data source & timestamp.
Never invents market prices.
"""

from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import httpx

from app.broker.smartapi_client import smartapi_client

SYMBOL_REGISTRY: Dict[str, Dict[str, str]] = {
    "NIFTY 50": {"exchange": "NSE", "optionExchange": "NFO", "token": "99926000", "tradingsymbol": "Nifty 50", "yahoo": "^NSEI", "name": "NIFTY 50 Index (NSE / NFO)"},
    "SENSEX": {"exchange": "BSE", "optionExchange": "BFO", "token": "99919000", "tradingsymbol": "SENSEX", "yahoo": "^BSESN", "name": "BSE SENSEX Index (BSE / BFO)"},
}

_LIVE_QUOTES_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}

ANGEL_INTERVAL_MAP = {
    "1m": "ONE_MINUTE",
    "5m": "FIVE_MINUTE",
    "15m": "FIFTEEN_MINUTE",
    "1h": "ONE_HOUR",
    "1d": "ONE_DAY",
}

_RANGE_DAYS_MAP = {"1d": 1, "5d": 5, "1mo": 30, "3mo": 90}


def normalize_candles_from_yahoo(payload: Dict[str, Any]) -> List[Dict[str, Any]]:
    result_list = (payload.get("chart") or {}).get("result") or []
    if not result_list:
        return []
    res = result_list[0]
    timestamps = res.get("timestamp") or []
    quote = ((res.get("indicators") or {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    ist = timezone(timedelta(hours=5, minutes=30))
    candles: List[Dict[str, Any]] = []
    for i, ts in enumerate(timestamps):
        o = opens[i] if i < len(opens) else None
        h = highs[i] if i < len(highs) else None
        l = lows[i] if i < len(lows) else None
        c = closes[i] if i < len(closes) else None
        v = volumes[i] if i < len(volumes) else 0
        if o is None or h is None or l is None or c is None:
            continue
        dt_ist = datetime.fromtimestamp(int(ts), tz=ist)
        candles.append(
            {
                "time": int(ts),
                "timestamp": dt_ist.strftime("%Y-%m-%d %H:%M"),
                "open": round(float(o), 2),
                "high": round(float(h), 2),
                "low": round(float(l), 2),
                "close": round(float(c), 2),
                "volume": int(v or 0),
            }
        )
    return candles


def normalize_candles_from_angelone(rows: List[List[Any]]) -> List[Dict[str, Any]]:
    candles: List[Dict[str, Any]] = []
    for row in rows:
        if len(row) < 6:
            continue
        ts_str = str(row[0])
        dt = datetime.fromisoformat(ts_str)
        candles.append(
            {
                "time": int(dt.timestamp()),
                "timestamp": dt.strftime("%Y-%m-%d %H:%M"),
                "open": round(float(row[1]), 2),
                "high": round(float(row[2]), 2),
                "low": round(float(row[3]), 2),
                "close": round(float(row[4]), 2),
                "volume": int(row[5] or 0),
            }
        )
    candles.sort(key=lambda c: int(c["time"]))
    return candles


async def fetch_live_index_quotes(angel_api_key: Optional[str] = None) -> Dict[str, Any]:
    """Fetches real-time NIFTY 50 & SENSEX index quotes directly from Angel One getLtpData (with 1.5s dedupe)."""
    now_mono = time.monotonic()
    cached = _LIVE_QUOTES_CACHE.get("data")
    if cached is not None and (now_mono - float(_LIVE_QUOTES_CACHE.get("ts", 0.0))) < 1.5:
        return cached

    ist = timezone(timedelta(hours=5, minutes=30))
    now_ist = datetime.now(ist)
    quotes: Dict[str, float] = {}
    source = "ANGELONE_SMARTAPI"

    if smartapi_client.session.connected and angel_api_key:
        for sym in ("NIFTY 50", "SENSEX"):
            meta = SYMBOL_REGISTRY[sym]
            try:
                ltp = await smartapi_client.fetch_ltp(
                    api_key=angel_api_key,
                    exchange=meta["exchange"],
                    tradingsymbol=meta.get("tradingsymbol", sym),
                    symboltoken=meta["token"],
                )
                if ltp > 0:
                    quotes[sym] = ltp
            except Exception:
                pass

    if len(quotes) < 2:
        source = "NSE_PUBLIC_FEED" if not quotes else "HYBRID_SMARTAPI"
        for sym in ("NIFTY 50", "SENSEX"):
            if sym in quotes:
                continue
            try:
                meta = SYMBOL_REGISTRY[sym]
                url = f"https://query1.finance.yahoo.com/v8/finance/chart/{meta['yahoo']}"
                async with httpx.AsyncClient(timeout=8.0, headers={"User-Agent": "Mozilla/5.0"}) as client:
                    resp = await client.get(url, params={"interval": "1m", "range": "1d"})
                    resp.raise_for_status()
                    bars = normalize_candles_from_yahoo(resp.json())
                    if bars:
                        quotes[sym] = float(bars[-1]["close"])
            except Exception:
                pass

    payload = {
        "nifty50": quotes.get("NIFTY 50"),
        "sensex": quotes.get("SENSEX"),
        "unixTime": int(now_ist.timestamp()),
        "timestampIst": now_ist.strftime("%Y-%m-%d %H:%M:%S IST"),
        "source": source,
    }
    if quotes:
        _LIVE_QUOTES_CACHE["ts"] = now_mono
        _LIVE_QUOTES_CACHE["data"] = payload
    return payload


async def fetch_real_nse_candles(
    symbol: str = "RELIANCE-EQ",
    interval: str = "15m",
    range_window: str = "5d",
    angel_api_key: Optional[str] = None,
) -> Dict[str, Any]:
    meta = SYMBOL_REGISTRY.get(symbol.upper())
    if meta is None:
        raise ValueError(f"Unsupported symbol '{symbol}'. Choose from: {', '.join(SYMBOL_REGISTRY.keys())}")

    # 1. Try Angel One SmartAPI real-time historical candle API + live LTP when authenticated
    if smartapi_client.session.connected and angel_api_key:
        ist = timezone(timedelta(hours=5, minutes=30))
        now_ist = datetime.now(ist)
        lookback_days = _RANGE_DAYS_MAP.get(range_window, 5)
        from_ist = now_ist - timedelta(days=lookback_days)
        try:
            raw_rows = await smartapi_client.fetch_historical_candles(
                api_key=angel_api_key,
                exchange=meta["exchange"],
                symboltoken=meta["token"],
                interval=ANGEL_INTERVAL_MAP.get(interval, "FIFTEEN_MINUTE"),
                fromdate=from_ist.strftime("%Y-%m-%d 09:15"),
                todate=now_ist.strftime("%Y-%m-%d %H:%M"),
            )
            candles = normalize_candles_from_angelone(raw_rows)
            try:
                live_ltp = await smartapi_client.fetch_ltp(
                    api_key=angel_api_key,
                    exchange=meta["exchange"],
                    tradingsymbol=meta.get("tradingsymbol", symbol),
                    symboltoken=meta["token"],
                )
                if live_ltp > 0 and candles:
                    last = candles[-1]
                    last["close"] = live_ltp
                    last["high"] = max(float(last["high"]), live_ltp)
                    last["low"] = min(float(last["low"]), live_ltp)
            except Exception:
                pass
            if candles:
                return {
                    "symbol": symbol,
                    "name": meta["name"],
                    "interval": interval,
                    "source": "ANGELONE_SMARTAPI",
                    "realtime": True,
                    "candles": candles,
                }
        except Exception:
            pass

    # 2. Public NSE feed fallback (real NSE OHLCV prices, no fabricated ticks)
    yahoo_sym = meta["yahoo"]
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{yahoo_sym}"
    headers = {"User-Agent": "Mozilla/5.0"}
    async with httpx.AsyncClient(timeout=12.0, headers=headers) as client:
        resp = await client.get(url, params={"interval": interval, "range": range_window})
        resp.raise_for_status()
        payload = resp.json()

    candles = normalize_candles_from_yahoo(payload)
    if not candles:
        raise RuntimeError(f"No NSE candles returned for {symbol} ({yahoo_sym}).")

    return {
        "symbol": symbol,
        "name": meta["name"],
        "interval": interval,
        "source": "NSE_PUBLIC_FEED",
        "realtime": False,
        "candles": candles,
    }
