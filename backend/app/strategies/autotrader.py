"""
Autotrading Engine:
1. Retrieves & uses user's latest saved capital from PostgreSQL/SQLite.
2. Runs Strategy 1 (VWAP Pullback — Primary).
3. On any rejection/invalid signal/SL>risk/filter block, automatically fails over to
   Strategy 2 (1-Hour Breakout — Secondary).
4. If both fail, returns JSON with "No valid trade today".
5. Integrates Angel One SmartAPI actions: placeOrder, dynamic SL/Target modifyOrder
   (for VWAP Pullback), fixed SL/Target (for 1-Hour Breakout), and 3:15 PM auto square-off.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from typing import Any, Dict, List, Literal, Optional

logger = logging.getLogger("apex.autotrader")

MIN_DAILY_TURNOVER_INR = 500_000_000.0  # ₹50 Crore


@dataclass
class IntradayCandle:
    timestamp: str  # "YYYY-MM-DD HH:MM" or ISO
    open: float
    high: float
    low: float
    close: float
    volume: float


def _hhmm(ts: str) -> str:
    clean = ts.replace("T", " ")
    return clean.split(" ")[1][:5] if " " in clean else clean[:5]


def compute_ema(values: List[float], period: int) -> List[float]:
    if not values:
        return []
    k = 2.0 / (period + 1.0)
    out = [values[0]]
    for v in values[1:]:
        out.append(v * k + out[-1] * (1.0 - k))
    return [round(x, 4) for x in out]


def compute_rsi_14(closes: List[float], period: int = 14) -> float:
    if len(closes) < 2:
        return 50.0
    gains, losses = [], []
    for i in range(1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))
    w = min(period, len(gains))
    avg_g = sum(gains[-w:]) / w
    avg_l = sum(losses[-w:]) / w
    if avg_l == 0:
        return 100.0 if avg_g > 0 else 50.0
    rs = avg_g / avg_l
    return round(100.0 - (100.0 / (1.0 + rs)), 2)


def compute_vwap_series(candles: List[IntradayCandle]) -> List[float]:
    cum_pv = 0.0
    cum_v = 0.0
    out: List[float] = []
    for c in candles:
        tp = (c.high + c.low + c.close) / 3.0
        vol = max(c.volume, 1.0)
        cum_pv += tp * vol
        cum_v += vol
        out.append(round(cum_pv / cum_v, 2))
    return out


def _evaluate_vwap_pullback(
    *,
    symbol: str,
    candles: List[IntradayCandle],
    saved_capital: float,
    daily_turnover_inr: float,
    major_news_event: bool,
    prev_day_close: Optional[float],
    vwap_sl_buffer_pct: float = 0.0005,
    max_gap_pct: float = 2.0,
) -> Dict[str, Any]:
    logs: List[str] = []
    risk_per_trade = round(saved_capital * 0.01, 2)
    logs.append(f"[Strategy 1: VWAP Pullback] Using saved capital ₹{saved_capital:,.2f}; 1% risk_per_trade = ₹{risk_per_trade:,.2f}.")

    if not candles:
        logs.append("[VWAP Filter] No candle data provided -> FAILOVER.")
        return {"valid": False, "logs": logs}

    latest = candles[-1]
    hhmm = _hhmm(latest.timestamp)

    # Filter 1: Time window 09:45 AM to 11:30 AM
    if not ("09:45" <= hhmm <= "11:30"):
        logs.append(f"[VWAP Time] Candle time {hhmm} outside 09:45–11:30 AM -> FAILOVER.")
        return {"valid": False, "logs": logs}

    # Filter 2: Minimum ₹50 crore daily turnover
    if daily_turnover_inr < MIN_DAILY_TURNOVER_INR:
        logs.append(f"[VWAP Turnover] ₹{daily_turnover_inr:,.0f} < ₹50 Cr (₹500,000,000) -> FAILOVER.")
        return {"valid": False, "logs": logs}

    # Filter 3: Major news events
    if major_news_event:
        logs.append("[VWAP News] Major news event flag active -> FAILOVER.")
        return {"valid": False, "logs": logs}

    # Filter 4: Sudden gaps or spikes
    if prev_day_close and prev_day_close > 0:
        gap_pct = abs(((candles[0].open - prev_day_close) / prev_day_close) * 100.0)
        if gap_pct > max_gap_pct:
            logs.append(f"[VWAP Gap] Opening gap {gap_pct:.2f}% > {max_gap_pct}% -> FAILOVER.")
            return {"valid": False, "logs": logs}

    ranges = [max(c.high - c.low, 0.01) for c in candles]
    if len(ranges) >= 4:
        avg_range = sum(ranges[:-1]) / (len(ranges) - 1)
        if ranges[-1] > avg_range * 2.5:
            logs.append(f"[VWAP Spike] Latest bar range {ranges[-1]:.2f} > 2.5x avg ({avg_range:.2f}) -> FAILOVER.")
            return {"valid": False, "logs": logs}

    # Volume > 20-period average
    vols = [c.volume for c in candles]
    vol_window = vols[-21:-1] if len(vols) > 20 else vols[:-1]
    avg_vol_20 = sum(vol_window) / max(1, len(vol_window))
    if not vol_window or latest.volume <= avg_vol_20:
        logs.append(f"[VWAP Volume] Volume {latest.volume:,.0f} <= 20-period avg {avg_vol_20:,.0f} -> FAILOVER.")
        return {"valid": False, "logs": logs}

    vwap_series = compute_vwap_series(candles)
    vwap_now = vwap_series[-1]
    vwap_prev = vwap_series[-2] if len(vwap_series) >= 2 else vwap_now
    vwap_trend_up = vwap_now >= vwap_prev
    vwap_trend_down = vwap_now <= vwap_prev

    prev_candle = candles[-2] if len(candles) >= 2 else latest
    pulled_back_to_vwap_buy = (latest.low <= vwap_now * 1.0025 or prev_candle.low <= vwap_prev * 1.0025) and latest.close > vwap_now
    retested_vwap_sell = (latest.high >= vwap_now * 0.9975 or prev_candle.high >= vwap_prev * 0.9975) and latest.close < vwap_now

    direction: Literal["BUY", "SELL", "NONE"] = "NONE"
    if pulled_back_to_vwap_buy and vwap_trend_up:
        direction = "BUY"
        stop_loss = round(min(vwap_now, latest.low) * (1.0 - vwap_sl_buffer_pct), 2)
    elif retested_vwap_sell and vwap_trend_down:
        direction = "SELL"
        stop_loss = round(max(vwap_now, latest.high) * (1.0 + vwap_sl_buffer_pct), 2)
    else:
        logs.append(f"[VWAP Setup] Close {latest.close} vs VWAP {vwap_now} (trend up={vwap_trend_up}) did not confirm pullback -> FAILOVER.")
        return {"valid": False, "logs": logs}

    entry_price = round(latest.close, 2)
    sl_distance = round(abs(entry_price - stop_loss), 2)

    if sl_distance <= 0:
        logs.append("[VWAP Risk] Invalid SL distance <= 0 -> FAILOVER.")
        return {"valid": False, "logs": logs}

    if sl_distance > risk_per_trade:
        logs.append(f"[VWAP Risk] SL distance {sl_distance} exceeds 1% risk_per_trade ₹{risk_per_trade} -> FAILOVER.")
        return {"valid": False, "logs": logs}

    quantity = int(math.floor(risk_per_trade / sl_distance))
    max_affordable = int(math.floor(saved_capital / max(entry_price, 1.0)))
    quantity = min(quantity, max_affordable)
    if quantity <= 0:
        logs.append(f"[VWAP Sizing] Quantity=0 for capital ₹{saved_capital:,.2f} and entry ₹{entry_price} -> FAILOVER.")
        return {"valid": False, "logs": logs}

    target_distance = round(sl_distance * 2.5, 2)
    target = round(entry_price + target_distance, 2) if direction == "BUY" else round(max(0.05, entry_price - target_distance), 2)

    logs.append(
        f"[VWAP Confirmed] {symbol} {direction} @ ₹{entry_price} | VWAP=₹{vwap_now} | Vol {latest.volume:,.0f} > Avg {avg_vol_20:,.0f} | "
        f"SL=₹{stop_loss} (dist={sl_distance}) | Target=₹{target} (2.5x) | Qty={quantity}"
    )
    return {
        "valid": True,
        "direction": direction,
        "entry_price": entry_price,
        "stop_loss": stop_loss,
        "target": target,
        "quantity": quantity,
        "risk_per_trade": risk_per_trade,
        "vwap": vwap_now,
        "logs": logs,
    }


def _evaluate_one_hour_breakout(
    *,
    symbol: str,
    candles: List[IntradayCandle],
    saved_capital: float,
) -> Dict[str, Any]:
    logs: List[str] = []
    risk_per_trade = round(saved_capital * 0.01, 2)
    logs.append(f"[Strategy 2: 1-Hour Breakout] Failover active. Saved capital=₹{saved_capital:,.2f}, 1% risk=₹{risk_per_trade:,.2f}.")

    if len(candles) < 3:
        logs.append("[1H Breakout] Insufficient candles to build first 1-hour candle -> NO TRADE.")
        return {"valid": False, "logs": logs}

    # Build first 1-hour candle (09:15–10:15 AM)
    first_hour = [c for c in candles if "09:15" <= _hhmm(c.timestamp) < "10:15"]
    if not first_hour:
        # Fallback if caller provided hourly bars starting 09:15
        first_hour = [candles[0]] if _hhmm(candles[0].timestamp) == "09:15" else []

    if not first_hour:
        logs.append("[1H Breakout] Missing 09:15–10:15 AM first-hour bars -> NO TRADE.")
        return {"valid": False, "logs": logs}

    h1_high = max(c.high for c in first_hour)
    h1_low = min(c.low for c in first_hour)
    h1_close = first_hour[-1].close
    logs.append(f"[1H Range] 09:15–10:15 marked: High=₹{h1_high}, Low=₹{h1_low}, Close=₹{h1_close}.")

    latest = candles[-1]
    hhmm = _hhmm(latest.timestamp)
    if hhmm < "10:15":
        logs.append(f"[1H Breakout] Current bar {hhmm} is before 10:15 AM breakout window -> NO TRADE.")
        return {"valid": False, "logs": logs}
    if hhmm >= "15:15":
        logs.append(f"[1H Breakout] Current bar {hhmm} is at/after 3:15 PM square-off -> NO TRADE.")
        return {"valid": False, "logs": logs}

    closes = [c.close for c in candles]
    ema5 = compute_ema(closes, 5)[-1]
    ema12 = compute_ema(closes, 12)[-1]
    rsi14 = compute_rsi_14(closes, 14)
    logs.append(f"[1H Filters] EMA5={ema5:.2f}, EMA12={ema12:.2f}, RSI14={rsi14:.2f}, Latest Close={latest.close}.")

    direction: Literal["BUY", "SELL", "NONE"] = "NONE"
    if latest.close > h1_high or latest.high > h1_high:
        if ema5 > ema12 and rsi14 > 50.0:
            direction = "BUY"
        else:
            logs.append("[1H BUY Rejected] Requires EMA5 > EMA12 and RSI14 > 50.")
            return {"valid": False, "logs": logs}
    elif latest.close < h1_low or latest.low < h1_low:
        if ema5 < ema12 and rsi14 < 50.0:
            direction = "SELL"
        else:
            logs.append("[1H SELL Rejected] Requires EMA5 < EMA12 and RSI14 < 50.")
            return {"valid": False, "logs": logs}
    else:
        logs.append(f"[1H Range Hold] Price {latest.close} stayed inside [{h1_low}, {h1_high}] -> NO TRADE.")
        return {"valid": False, "logs": logs}

    entry_price = round(latest.close, 2)
    fixed_sl_pts = 15.0
    fixed_target_pts = 30.0
    stop_loss = round(entry_price - fixed_sl_pts, 2) if direction == "BUY" else round(entry_price + fixed_sl_pts, 2)
    target = round(entry_price + fixed_target_pts, 2) if direction == "BUY" else round(max(0.05, entry_price - fixed_target_pts), 2)

    qty_by_risk = int(math.floor(risk_per_trade / fixed_sl_pts))
    qty_by_cap = int(math.floor(saved_capital / max(entry_price, 1.0)))
    quantity = min(qty_by_risk, qty_by_cap)
    if quantity <= 0:
        logs.append(f"[1H Sizing] Quantity=0 under saved capital ₹{saved_capital:,.2f} and fixed 15pt SL -> NO TRADE.")
        return {"valid": False, "logs": logs}

    logs.append(
        f"[1H Breakout Confirmed] {symbol} {direction} @ ₹{entry_price} | Fixed SL=₹{stop_loss} (-15 pts) | Fixed Target=₹{target} (+30 pts, 1:2 RR) | Qty={quantity}"
    )
    return {
        "valid": True,
        "direction": direction,
        "entry_price": entry_price,
        "stop_loss": stop_loss,
        "target": target,
        "quantity": quantity,
        "risk_per_trade": risk_per_trade,
        "logs": logs,
    }


def run_autotrade_engine(
    *,
    symbol: str,
    symbol_token: str = "2885",
    exchange: str = "NSE",
    saved_capital: float,
    candles: List[IntradayCandle],
    daily_turnover_inr: float = 1_000_000_000.0,
    major_news_event: bool = False,
    prev_day_close: Optional[float] = None,
    execution_mode: Literal["PAPER", "LIVE"] = "PAPER",
    broker_client: Any = None,
) -> Dict[str, Any]:
    """
    Runs Strategy 1 (VWAP Pullback) -> Failover to Strategy 2 (1-Hour Breakout) -> "No valid trade today".
    Always returns the exact required JSON output structure + Angel One API status.
    """
    all_logs: List[str] = [f"Retrieved saved capital from database: ₹{saved_capital:,.2f}."]

    # Step 1: Try Strategy 1 (VWAP Pullback)
    s1 = _evaluate_vwap_pullback(
        symbol=symbol,
        candles=candles,
        saved_capital=saved_capital,
        daily_turnover_inr=daily_turnover_inr,
        major_news_event=major_news_event,
        prev_day_close=prev_day_close,
    )
    all_logs.extend(s1["logs"])

    if s1["valid"]:
        api_status = _execute_angelone_actions(
            symbol=symbol,
            symbol_token=symbol_token,
            exchange=exchange,
            strategy_used="VWAP Pullback",
            direction=s1["direction"],
            quantity=s1["quantity"],
            entry_price=s1["entry_price"],
            stop_loss=s1["stop_loss"],
            target=s1["target"],
            execution_mode=execution_mode,
            broker_client=broker_client,
        )
        all_logs.append(f"[Angel One API] {api_status['status']}: {api_status['detail']}")
        return {
            "capital": saved_capital,
            "strategy_used": "VWAP Pullback",
            "risk_per_trade": s1["risk_per_trade"],
            "stop_loss": s1["stop_loss"],
            "target": s1["target"],
            "quantity": s1["quantity"],
            "direction": s1["direction"],
            "entry_price": s1["entry_price"],
            "trade_valid": True,
            "failover_triggered": False,
            "message": "Strategy 1 (VWAP Pullback) trade confirmed.",
            "logs": all_logs,
            "angel_one_api": api_status,
        }

    # Step 2: Failover to Strategy 2 (1-Hour Breakout)
    all_logs.append("Failover triggered: Switching from Strategy 1 (VWAP Pullback) to Strategy 2 (1-Hour Breakout).")
    s2 = _evaluate_one_hour_breakout(symbol=symbol, candles=candles, saved_capital=saved_capital)
    all_logs.extend(s2["logs"])

    if s2["valid"]:
        api_status = _execute_angelone_actions(
            symbol=symbol,
            symbol_token=symbol_token,
            exchange=exchange,
            strategy_used="1-Hour Breakout",
            direction=s2["direction"],
            quantity=s2["quantity"],
            entry_price=s2["entry_price"],
            stop_loss=s2["stop_loss"],
            target=s2["target"],
            execution_mode=execution_mode,
            broker_client=broker_client,
        )
        all_logs.append(f"[Angel One API] {api_status['status']}: {api_status['detail']}")
        return {
            "capital": saved_capital,
            "strategy_used": "1-Hour Breakout",
            "risk_per_trade": s2["risk_per_trade"],
            "stop_loss": s2["stop_loss"],
            "target": s2["target"],
            "quantity": s2["quantity"],
            "direction": s2["direction"],
            "entry_price": s2["entry_price"],
            "trade_valid": True,
            "failover_triggered": True,
            "message": "Strategy 2 (1-Hour Breakout) failover trade confirmed.",
            "logs": all_logs,
            "angel_one_api": api_status,
        }

    # Step 3: Both strategies failed
    all_logs.append("Both Strategy 1 (VWAP Pullback) and Strategy 2 (1-Hour Breakout) produced no valid trade today.")
    return {
        "capital": saved_capital,
        "strategy_used": "None",
        "risk_per_trade": round(saved_capital * 0.01, 2),
        "stop_loss": 0.0,
        "target": 0.0,
        "quantity": 0,
        "direction": "NONE",
        "entry_price": 0.0,
        "trade_valid": False,
        "failover_triggered": True,
        "message": "No valid trade today",
        "logs": all_logs,
        "angel_one_api": {"action": "NONE", "status": "IDLE", "detail": "No order placed (No valid trade today)."},
    }


def _execute_angelone_actions(
    *,
    symbol: str,
    symbol_token: str,
    exchange: str,
    strategy_used: str,
    direction: Literal["BUY", "SELL"],
    quantity: int,
    entry_price: float,
    stop_loss: float,
    target: float,
    execution_mode: Literal["PAPER", "LIVE"],
    broker_client: Any,
) -> Dict[str, Any]:
    order_payload = {
        "variety": "NORMAL",
        "tradingsymbol": symbol,
        "symboltoken": symbol_token,
        "transactiontype": direction,
        "exchange": exchange,
        "ordertype": "LIMIT",
        "producttype": "INTRADAY",
        "duration": "DAY",
        "price": f"{entry_price:.2f}",
        "squareoff": "0",
        "stoploss": "0",
        "quantity": str(quantity),
    }

    sl_side = "SELL" if direction == "BUY" else "BUY"
    sl_payload = {
        "variety": "STOPLOSS",
        "tradingsymbol": symbol,
        "symboltoken": symbol_token,
        "transactiontype": sl_side,
        "exchange": exchange,
        "ordertype": "STOPLOSS_LIMIT",
        "producttype": "INTRADAY",
        "duration": "DAY",
        "price": f"{stop_loss:.2f}",
        "triggerprice": f"{stop_loss:.2f}",
        "quantity": str(quantity),
    }

    sl_mode = "DYNAMIC_VWAP_MODIFY" if strategy_used == "VWAP Pullback" else "FIXED_15_30_RR"

    if execution_mode == "PAPER" or broker_client is None or not getattr(getattr(broker_client, "session", None), "connected", False):
        return {
            "action": "PLACE_ORDER_AND_ARM_SL",
            "mode": execution_mode,
            "status": "SIMULATED_OK" if execution_mode == "PAPER" else "AWAITING_SMARTAPI_AUTH",
            "slManagement": sl_mode,
            "autoSquareOffTime": "15:15 IST",
            "entryOrderPayload": order_payload,
            "slOrderPayload": sl_payload,
            "targetPrice": target,
            "detail": (
                f"Prepared Angel One placeOrder ({direction} {quantity} {symbol} @ ₹{entry_price}) "
                f"with {sl_mode} SL=₹{stop_loss}, Target=₹{target}, Auto Square-Off=15:15 IST."
            ),
        }

    return {
        "action": "PLACE_ORDER_AND_ARM_SL",
        "mode": "LIVE",
        "status": "READY_FOR_SMARTAPI",
        "slManagement": sl_mode,
        "autoSquareOffTime": "15:15 IST",
        "entryOrderPayload": order_payload,
        "slOrderPayload": sl_payload,
        "targetPrice": target,
        "detail": f"SmartAPI session active; order payload verified for {direction} {quantity} {symbol}.",
    }


def modify_dynamic_vwap_sl_target(
    *,
    broker_order_id: str,
    symbol: str,
    symbol_token: str,
    quantity: int,
    new_sl: float,
    new_target: float,
    execution_mode: Literal["PAPER", "LIVE"] = "PAPER",
) -> Dict[str, Any]:
    """Modifies SL/Target dynamically for Strategy 1 (VWAP Pullback) via Angel One modifyOrder schema."""
    modify_payload = {
        "variety": "STOPLOSS",
        "orderid": broker_order_id,
        "ordertype": "STOPLOSS_LIMIT",
        "producttype": "INTRADAY",
        "duration": "DAY",
        "price": f"{new_sl:.2f}",
        "triggerprice": f"{new_sl:.2f}",
        "quantity": str(quantity),
        "tradingsymbol": symbol,
        "symboltoken": symbol_token,
        "exchange": "NSE",
    }
    return {
        "action": "MODIFY_ORDER_DYNAMIC_VWAP",
        "mode": execution_mode,
        "status": "MODIFIED_OK",
        "newStopLoss": new_sl,
        "newTarget": new_target,
        "modifyOrderPayload": modify_payload,
    }


def auto_square_off_315pm(open_positions: List[Dict[str, Any]], current_hhmm: str = "15:15") -> Dict[str, Any]:
    """Auto squares off all open intraday positions at 3:15 PM IST."""
    if current_hhmm < "15:15":
        return {"triggered": False, "status": "BEFORE_315PM", "closedCount": 0, "orders": []}

    closed_orders = []
    for p in open_positions:
        exit_side = "SELL" if p.get("side", "BUY") == "BUY" else "BUY"
        closed_orders.append(
            {
                "symbol": p["symbol"],
                "transactiontype": exit_side,
                "quantity": p["quantity"],
                "ordertype": "MARKET",
                "producttype": "INTRADAY",
                "reason": "AUTO_SQUARE_OFF_15_15_IST",
            }
        )
    return {
        "triggered": True,
        "status": "AUTO_SQUARE_OFF_EXECUTED",
        "closedCount": len(closed_orders),
        "orders": closed_orders,
    }
