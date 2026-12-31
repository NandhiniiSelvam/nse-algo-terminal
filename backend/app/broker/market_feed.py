"""
Real NSE Market Data Service:
1. Primary (Real-Time): Angel One SmartAPI `getCandleData` + `SmartWebSocketV2` when authenticated.
2. Fallback (Public Market Data): Real NSE OHLCV candles from Yahoo Finance NSE endpoints (.NS / ^NSEI / ^NSEBANK)
   when Angel One is not yet logged in — always labeled transparently with data source & timestamp.
Never invents market prices.
"""

from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import httpx

from app.broker.smartapi_client import smartapi_client

SYMBOL_REGISTRY: Dict[str, Dict[str, str]] = {
    "NIFTY 50": {"exchange": "NSE", "optionExchange": "NFO", "token": "99926000", "tradingsymbol": "Nifty 50", "yahoo": "^NSEI", "name": "NIFTY 50 Index (NSE / NFO)"},
    "SENSEX": {"exchange": "BSE", "optionExchange": "BFO", "token": "99919000", "tradingsymbol": "SENSEX", "yahoo": "^BSESN", "name": "BSE SENSEX Index (BSE / BFO)"},
}

_LIVE_QUOTES_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_CANDLE_CACHE: Dict[Tuple[str, str, str], Tuple[float, Dict[str, Any]]] = {}
_CANDLE_INFLIGHT: Dict[Tuple[str, str, str], asyncio.Task] = {}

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
    """Fetches real-time NIFTY 50 & SENSEX index quotes directly from Angel One getLtpData (0.35s dedupe to stay < 10 OPS)."""
    now_mono = time.monotonic()
    cached = _LIVE_QUOTES_CACHE.get("data")
    if cached is not None and (now_mono - float(_LIVE_QUOTES_CACHE.get("ts", 0.0))) < 0.35:
        return cached

    ist = timezone(timedelta(hours=5, minutes=30))
    now_ist = datetime.now(ist)
    quotes: Dict[str, float] = {}
    source = "ANGELONE_SMARTAPI"

    if smartapi_client.session.connected and angel_api_key:
        syms = ("NIFTY 50", "SENSEX")
        results = await asyncio.gather(
            *(
                smartapi_client.fetch_ltp(
                    api_key=angel_api_key,
                    exchange=SYMBOL_REGISTRY[s]["exchange"],
                    tradingsymbol=SYMBOL_REGISTRY[s].get("tradingsymbol", s),
                    symboltoken=SYMBOL_REGISTRY[s]["token"],
                )
                for s in syms
            ),
            return_exceptions=True,
        )
        for sym, ltp_res in zip(syms, results):
            if isinstance(ltp_res, (int, float)) and float(ltp_res) > 0:
                quotes[sym] = float(ltp_res)

    if len(quotes) < 2:
        source = "NSE_PUBLIC_FEED" if not quotes else "HYBRID_SMARTAPI"
        missing = [s for s in ("NIFTY 50", "SENSEX") if s not in quotes]

        async def _fetch_yahoo_quote(sym: str) -> tuple[str, Optional[float]]:
            try:
                meta = SYMBOL_REGISTRY[sym]
                url = f"https://query1.finance.yahoo.com/v8/finance/chart/{meta['yahoo']}"
                async with httpx.AsyncClient(timeout=6.0, headers={"User-Agent": "Mozilla/5.0"}) as client:
                    resp = await client.get(url, params={"interval": "1m", "range": "1d"})
                    resp.raise_for_status()
                    bars = normalize_candles_from_yahoo(resp.json())
                    if bars:
                        return sym, float(bars[-1]["close"])
            except Exception:
                pass
            return sym, None

        for sym, val in await asyncio.gather(*(_fetch_yahoo_quote(s) for s in missing)):
            if val is not None:
                quotes[sym] = val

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


async def _fetch_candles_uncached(
    symbol: str,
    interval: str,
    range_window: str,
    angel_api_key: Optional[str],
) -> Dict[str, Any]:
    meta = SYMBOL_REGISTRY[symbol.upper()]

    # 1. Try Angel One SmartAPI real-time historical candle API + live LTP in parallel
    if smartapi_client.session.connected and angel_api_key:
        ist = timezone(timedelta(hours=5, minutes=30))
        now_ist = datetime.now(ist)
        lookback_days = _RANGE_DAYS_MAP.get(range_window, 5)
        from_ist = now_ist - timedelta(days=lookback_days)
        try:
            candles_task = smartapi_client.fetch_historical_candles(
                api_key=angel_api_key,
                exchange=meta["exchange"],
                symboltoken=meta["token"],
                interval=ANGEL_INTERVAL_MAP.get(interval, "FIFTEEN_MINUTE"),
                fromdate=from_ist.strftime("%Y-%m-%d 09:15"),
                todate=now_ist.strftime("%Y-%m-%d %H:%M"),
            )
            ltp_task = smartapi_client.fetch_ltp(
                api_key=angel_api_key,
                exchange=meta["exchange"],
                tradingsymbol=meta.get("tradingsymbol", symbol),
                symboltoken=meta["token"],
            )
            raw_rows, live_ltp = await asyncio.gather(candles_task, ltp_task, return_exceptions=True)
            if isinstance(raw_rows, Exception):
                raise raw_rows
            candles = normalize_candles_from_angelone(raw_rows)
            if isinstance(live_ltp, (int, float)) and float(live_ltp) > 0 and candles:
                last = candles[-1]
                last["close"] = float(live_ltp)
                last["high"] = max(float(last["high"]), float(live_ltp))
                last["low"] = min(float(last["low"]), float(live_ltp))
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
    async with httpx.AsyncClient(timeout=10.0, headers=headers) as client:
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


async def fetch_real_nse_candles(
    symbol: str = "RELIANCE-EQ",
    interval: str = "15m",
    range_window: str = "5d",
    angel_api_key: Optional[str] = None,
) -> Dict[str, Any]:
    meta = SYMBOL_REGISTRY.get(symbol.upper())
    if meta is None:
        raise ValueError(f"Unsupported symbol '{symbol}'. Choose from: {', '.join(SYMBOL_REGISTRY.keys())}")

    cache_key = (symbol.upper(), interval, range_window)
    now_mono = time.monotonic()
    cached_entry = _CANDLE_CACHE.get(cache_key)
    if cached_entry is not None and (now_mono - cached_entry[0]) < 15.0:
        data = cached_entry[1]
        # Upgrade NSE fallback immediately if SmartAPI just authenticated
        if data.get("source") == "ANGELONE_SMARTAPI" or not (smartapi_client.session.connected and angel_api_key):
            return data

    inflight = _CANDLE_INFLIGHT.get(cache_key)
    if inflight is None or inflight.done():
        inflight = asyncio.create_task(_fetch_candles_uncached(symbol, interval, range_window, angel_api_key))
        _CANDLE_INFLIGHT[cache_key] = inflight

    try:
        result = await asyncio.shield(inflight)
        _CANDLE_CACHE[cache_key] = (time.monotonic(), result)
        return result
    finally:
        if _CANDLE_INFLIGHT.get(cache_key) is inflight and inflight.done():
            _CANDLE_INFLIGHT.pop(cache_key, None)
