import math
from typing import Dict, List, Literal


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _norm_pdf(x: float) -> float:
    return (1.0 / math.sqrt(2.0 * math.pi)) * math.exp(-0.5 * x * x)


def compute_option_greeks(
    spot: float,
    strike: float,
    time_to_expiry_years: float,
    iv_annual: float,
    option_type: Literal["CE", "PE"],
    risk_free_rate: float = 0.068,
) -> Dict[str, float]:
    """
    Black-Scholes-Merton theoretical option price & Greeks (Delta, Gamma, Theta/day, Vega/1% IV).
    """
    t = max(time_to_expiry_years, 1e-4)
    sigma = max(iv_annual, 0.01)
    sqrt_t = math.sqrt(t)

    d1 = (math.log(max(spot, 1e-6) / max(strike, 1e-6)) + (risk_free_rate + 0.5 * sigma * sigma) * t) / (sigma * sqrt_t)
    d2 = d1 - sigma * sqrt_t

    nd1_pdf = _norm_pdf(d1)
    disc = math.exp(-risk_free_rate * t)

    if option_type == "CE":
        price = spot * _norm_cdf(d1) - strike * disc * _norm_cdf(d2)
        delta = _norm_cdf(d1)
        theta_annual = (-(spot * nd1_pdf * sigma) / (2.0 * sqrt_t)) - risk_free_rate * strike * disc * _norm_cdf(d2)
    else:
        price = strike * disc * _norm_cdf(-d2) - spot * _norm_cdf(-d1)
        delta = _norm_cdf(d1) - 1.0
        theta_annual = (-(spot * nd1_pdf * sigma) / (2.0 * sqrt_t)) + risk_free_rate * strike * disc * _norm_cdf(-d2)

    gamma = nd1_pdf / (spot * sigma * sqrt_t)
    vega_per_1pct = (spot * nd1_pdf * sqrt_t) / 100.0
    theta_per_day = theta_annual / 365.0

    return {
        "theoreticalPrice": round(max(0.05, price), 2),
        "delta": round(delta, 4),
        "gamma": round(gamma, 6),
        "theta": round(theta_per_day, 2),
        "vega": round(vega_per_1pct, 2),
    }


def implied_volatility_bs(
    market_price: float,
    spot: float,
    strike: float,
    time_to_expiry_years: float,
    option_type: Literal["CE", "PE"],
    risk_free_rate: float = 0.068,
) -> float:
    """Bisection solver for implied volatility (robust across deep ITM/OTM strikes)."""
    low, high = 0.02, 2.50
    for _ in range(32):
        mid = 0.5 * (low + high)
        val = compute_option_greeks(spot, strike, time_to_expiry_years, mid, option_type, risk_free_rate)[
            "theoreticalPrice"
        ]
        if val < market_price:
            low = mid
        else:
            high = mid
    return round(0.5 * (low + high) * 100.0, 2)


def classify_moneyness(spot: float, strike: float, option_type: Literal["CE", "PE"], step: int = 50) -> str:
    if abs(spot - strike) <= step * 0.6:
        return "ATM"
    if option_type == "CE":
        return "ITM" if strike < spot else "OTM"
    return "ITM" if strike > spot else "OTM"


def compute_defined_risk_spread_payoff(
    long_strike: float,
    short_strike: float,
    net_debit_or_credit: float,
    is_credit_spread: bool,
    quantity: int,
) -> Dict[str, float]:
    width = abs(long_strike - short_strike)
    if is_credit_spread:
        max_profit = max(0.0, net_debit_or_credit * quantity)
        max_loss = max(0.0, (width - net_debit_or_credit) * quantity)
    else:
        max_loss = max(0.0, net_debit_or_credit * quantity)
        max_profit = max(0.0, (width - net_debit_or_credit) * quantity)
    return {
        "spreadWidthPts": round(width, 2),
        "maxProfitInr": round(max_profit, 2),
        "maxPlannedLossInr": round(max_loss, 2),
    }


def assemble_option_chain(
    spot: float,
    underlying: Literal["NIFTY", "BANKNIFTY", "SENSEX"],
    expiry: str,
    ticks_by_strike: List[Dict],
    days_to_expiry: float = 3.0,
) -> List[Dict]:
    """
    Assembles live option chain from ScripMaster metadata + SmartWebSocketV2 quote ticks.
    """
    t_years = max(days_to_expiry / 365.0, 1 / 365.0)
    step = 50 if underlying == "NIFTY" else 100
    enriched: List[Dict] = []
    for row in ticks_by_strike:
        strike = float(row["strike"])
        opt_type: Literal["CE", "PE"] = row["optionType"]
        ltp = float(row["ltp"])
        bid = float(row.get("bid", ltp))
        ask = float(row.get("ask", ltp))
        spread_pct = round(((ask - bid) / max(ltp, 0.05)) * 100.0, 2) if ask >= bid else 0.0
        iv_pct = float(row.get("iv") or implied_volatility_bs(ltp, spot, strike, t_years, opt_type))
        greeks = compute_option_greeks(spot, strike, t_years, iv_pct / 100.0, opt_type)
        enriched.append(
            {
                **row,
                "moneyness": classify_moneyness(spot, strike, opt_type, step=step),
                "expiry": expiry,
                "spreadPct": spread_pct,
                "iv": iv_pct,
                "delta": greeks["delta"],
                "gamma": greeks["gamma"],
                "theta": greeks["theta"],
                "vega": greeks["vega"],
            }
        )
    return enriched
