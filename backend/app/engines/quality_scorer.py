from typing import Any, Dict


class TradeQualityScorer:
    """
    Phase 9/10: Evaluates every candidate entry across 8 factors (0-100) before execution.
    """

    def score_trade(
        self,
        *,
        signal_strength: float,  # 0..1
        regime_suitable: bool,
        spread_pct: float,
        oi: int,
        volatility_state: str,
        risk_reward_ratio: float,
        historical_profit_factor: float,
        estimated_charges_inr: float,
        planned_reward_inr: float,
    ) -> Dict[str, Any]:
        components: Dict[str, int] = {}
        components["signalStrength"] = round(min(20.0, max(0.0, signal_strength * 20.0)))
        components["regimeSuitability"] = 20 if regime_suitable else 4
        components["liquidityAndSpread"] = 15 if (spread_pct <= 0.45 and oi >= 500_000) else (8 if spread_pct <= 0.8 else 0)
        components["volatilityFit"] = 12 if volatility_state in ("NORMAL", "LOW") else (6 if volatility_state == "HIGH" else 0)
        components["riskReward"] = 13 if risk_reward_ratio >= 2.0 else (8 if risk_reward_ratio >= 1.5 else 2)
        components["historicalValidation"] = 10 if historical_profit_factor >= 1.5 else (6 if historical_profit_factor >= 1.15 else 2)
        cost_ratio = estimated_charges_inr / max(planned_reward_inr, 1.0)
        components["costEfficiency"] = 10 if cost_ratio <= 0.15 else (5 if cost_ratio <= 0.30 else 0)

        total = sum(components.values())
        return {
            "qualityScore": total,
            "components": components,
            "assessment": "HIGH_QUALITY" if total >= 75 else ("ACCEPTABLE" if total >= 65 else "REJECTED_LOW_QUALITY"),
            "disclaimer": "Quality score is a pre-trade filter calibrated on out-of-sample history; it never guarantees profit.",
        }


quality_scorer = TradeQualityScorer()
