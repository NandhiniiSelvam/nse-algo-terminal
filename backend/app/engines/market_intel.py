import math
from typing import Any, Dict, List, Optional


def _ema(values: List[float], period: int) -> List[float]:
    if not values:
        return []
    k = 2.0 / (period + 1.0)
    out = [values[0]]
    for v in values[1:]:
        out.append(v * k + out[-1] * (1.0 - k))
    return out


def _rsi(closes: List[float], period: int = 14) -> float:
    if len(closes) < 2:
        return 50.0
    gains, losses = [], []
    for i in range(1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))
    window = min(period, len(gains))
    avg_gain = sum(gains[-window:]) / window
    avg_loss = sum(losses[-window:]) / window
    if avg_loss == 0:
        return 100.0 if avg_gain > 0 else 50.0
    rs = avg_gain / avg_loss
    return round(100.0 - (100.0 / (1.0 + rs)), 2)


class MarketIntelligenceEngine:
    """
    Phase 9: Multi-Indicator NSE Market Regime Classifier.
    Detects Trending, Sideways, High/Low Vol, Vol Expansion, Gap-Up/Down,
    Bullish/Bearish Momentum, Unusual Volume, Low Liquidity, Abnormal Spread.
    """

    def analyze(
        self,
        candles: List[Dict[str, float]],
        *,
        prev_close: Optional[float] = None,
        pcr: float = 1.0,
        atm_iv: float = 14.0,
        india_vix: Optional[float] = None,
        avg_option_spread_pct: float = 0.35,
        total_option_oi: int = 4_000_000,
    ) -> Dict[str, Any]:
        if len(candles) < 3:
            return {
                "primaryRegime": "SIDEWAYS_RANGE",
                "activeFlags": ["LOW_LIQUIDITY"],
                "allowNewEntries": False,
                "gateReason": "Insufficient candle history for multi-indicator consensus.",
                "indicators": [],
            }

        closes = [float(c["close"]) for c in candles]
        highs = [float(c["high"]) for c in candles]
        lows = [float(c["low"]) for c in candles]
        vols = [float(c.get("volume", 1000.0)) for c in candles]

        last_close = closes[-1]
        first_open = float(candles[0]["open"])
        ref_prev = prev_close if prev_close is not None else first_open

        # VWAP
        cum_pv = sum(((float(c["high"]) + float(c["low"]) + float(c["close"])) / 3.0) * float(c.get("volume", 1.0)) for c in candles)
        cum_v = sum(float(c.get("volume", 1.0)) for c in candles)
        vwap = round(cum_pv / max(cum_v, 1.0), 2)

        ema20 = round(_ema(closes, min(20, len(closes)))[-1], 2)
        ema50 = round(_ema(closes, min(50, len(closes)))[-1], 2)
        sma200 = round(sum(closes[-min(200, len(closes)) :]) / min(200, len(closes)), 2)
        rsi14 = _rsi(closes, 14)

        # MACD (12, 26, 9)
        ema12_series = _ema(closes, min(12, len(closes)))
        ema26_series = _ema(closes, min(26, len(closes)))
        macd_series = [a - b for a, b in zip(ema12_series, ema26_series)]
        sig_series = _ema(macd_series, min(9, len(macd_series)))
        macd_val = round(macd_series[-1], 2)
        macd_sig = round(sig_series[-1], 2)

        # ATR(14) & Bollinger Bands(20, 2)
        trs = [
            max(highs[i] - lows[i], abs(highs[i] - closes[i - 1]), abs(lows[i] - closes[i - 1]))
            for i in range(1, len(candles))
        ]
        atr14 = round(sum(trs[-min(14, len(trs)) :]) / max(1, min(14, len(trs))), 2)
        bb_window = closes[-min(20, len(closes)) :]
        bb_mean = sum(bb_window) / len(bb_window)
        bb_std = math.sqrt(sum((x - bb_mean) ** 2 for x in bb_window) / len(bb_window))
        bb_width_pct = round(((4.0 * bb_std) / max(bb_mean, 1.0)) * 100.0, 2)

        # Supertrend proxy (price vs ATR band around mid)
        st_level = round(ema20 - 1.5 * atr14 if last_close >= ema20 else ema20 + 1.5 * atr14, 2)
        st_bullish = last_close >= st_level

        # Volume ratio
        avg_vol = sum(vols[:-1]) / max(1, len(vols) - 1)
        vol_ratio = round(vols[-1] / max(avg_vol, 1.0), 2)

        # Detect regime flags
        flags: List[str] = []
        gap_pct = ((first_open - ref_prev) / max(ref_prev, 1.0)) * 100.0
        if gap_pct >= 0.65:
            flags.append("GAP_UP")
        elif gap_pct <= -0.65:
            flags.append("GAP_DOWN")

        if vol_ratio >= 1.4:
            flags.append("UNUSUAL_VOLUME")
        if total_option_oi < 200_000:
            flags.append("LOW_LIQUIDITY")
        if avg_option_spread_pct > 0.90:
            flags.append("ABNORMAL_SPREAD")

        atr_pct = (atr14 / max(last_close, 1.0)) * 100.0
        if atr_pct >= 0.35 or (india_vix is not None and india_vix >= 22.0):
            flags.append("HIGH_VOLATILITY")
        elif atr_pct <= 0.08 and (india_vix is None or india_vix <= 11.5):
            flags.append("LOW_VOLATILITY")

        if len(trs) >= 5 and trs[-1] > 2.2 * (sum(trs[:-1]) / max(1, len(trs) - 1)):
            flags.append("VOLATILITY_EXPANSION")

        bull_votes = sum(
            [
                last_close > vwap,
                ema20 > ema50,
                rsi14 >= 55,
                macd_val > macd_sig,
                st_bullish,
                pcr >= 1.05,
            ]
        )
        bear_votes = sum(
            [
                last_close < vwap,
                ema20 < ema50,
                rsi14 <= 45,
                macd_val < macd_sig,
                not st_bullish,
                pcr <= 0.85,
            ]
        )

        if bull_votes >= 4:
            primary_regime = "TRENDING_BULLISH"
        elif bear_votes >= 4:
            primary_regime = "TRENDING_BEARISH"
        else:
            primary_regime = "SIDEWAYS_RANGE"

        if primary_regime not in flags:
            flags.insert(0, primary_regime)

        blocking_flags = [f for f in flags if f in ("LOW_LIQUIDITY", "ABNORMAL_SPREAD", "VOLATILITY_EXPANSION")]
        allow_entries = len(blocking_flags) == 0
        gate_reason = (
            f"Blocked due to {', '.join(blocking_flags)} — platform refuses to force trades in unfavorable conditions."
            if not allow_entries
            else f"Multi-indicator consensus ({bull_votes} bull / {bear_votes} bear) classifies {primary_regime} with healthy spreads ({avg_option_spread_pct}%)."
        )

        indicators = [
            {"name": "VWAP", "value": f"{vwap:,.2f}", "signal": "BULLISH" if last_close > vwap else "BEARISH", "weight": 15, "detail": f"Spot vs VWAP: {last_close - vwap:+.2f}"},
            {"name": "EMA (20/50)", "value": f"{ema20:,.1f} / {ema50:,.1f}", "signal": "BULLISH" if ema20 > ema50 else "BEARISH", "weight": 12, "detail": "Short vs medium trend alignment"},
            {"name": "SMA (200)", "value": f"{sma200:,.1f}", "signal": "BULLISH" if last_close > sma200 else "BEARISH", "weight": 8, "detail": "Intraday baseline"},
            {"name": "RSI (14)", "value": f"{rsi14}", "signal": "BULLISH" if rsi14 >= 55 else ("BEARISH" if rsi14 <= 45 else "NEUTRAL"), "weight": 10, "detail": "Momentum oscillator"},
            {"name": "MACD (12,26,9)", "value": f"{macd_val} / {macd_sig}", "signal": "BULLISH" if macd_val > macd_sig else "BEARISH", "weight": 10, "detail": "MACD vs Signal line"},
            {"name": "Supertrend", "value": f"{st_level:,.1f}", "signal": "BULLISH" if st_bullish else "BEARISH", "weight": 12, "detail": "ATR-based trend stop"},
            {"name": "ATR (14)", "value": f"{atr14} pts", "signal": "CAUTION" if "HIGH_VOLATILITY" in flags else "NEUTRAL", "weight": 8, "detail": f"{atr_pct:.2f}% of spot"},
            {"name": "Bollinger Width", "value": f"{bb_width_pct}%", "signal": "NEUTRAL", "weight": 8, "detail": "Band compression/expansion"},
            {"name": "Volume Ratio", "value": f"{vol_ratio}x", "signal": "BULLISH" if vol_ratio >= 1.3 else "NEUTRAL", "weight": 7, "detail": "Latest bar vs session avg"},
            {"name": "OI & PCR", "value": f"PCR {pcr}", "signal": "BULLISH" if pcr >= 1.05 else ("BEARISH" if pcr <= 0.85 else "NEUTRAL"), "weight": 5, "detail": f"Total OI {total_option_oi:,}"},
            {"name": "Implied Volatility", "value": f"{atm_iv}%", "signal": "CAUTION" if atm_iv >= 22 else "NEUTRAL", "weight": 5, "detail": "ATM option IV"},
        ]

        return {
            "primaryRegime": primary_regime,
            "activeFlags": flags,
            "volatilityState": "EXPANSION" if "VOLATILITY_EXPANSION" in flags else ("HIGH" if "HIGH_VOLATILITY" in flags else ("LOW" if "LOW_VOLATILITY" in flags else "NORMAL")),
            "liquidityState": "LOW_LIQUIDITY" if "LOW_LIQUIDITY" in flags else "HEALTHY",
            "bidAskSpreadStatus": "ABNORMAL" if "ABNORMAL_SPREAD" in flags else "NORMAL",
            "allowNewEntries": allow_entries,
            "gateReason": gate_reason,
            "pcr": pcr,
            "atmIv": atm_iv,
            "indiaVix": india_vix,
            "indicators": indicators,
        }


market_intel_engine = MarketIntelligenceEngine()
