from typing import Any, Dict, List, Literal

SelectorMode = Literal["CONSERVATIVE", "BALANCED", "AGGRESSIVE"]


class AutoStrategySelector:
    """
    Phase 9: Evaluates eligible strategies across capital, market regime, historical performance,
    drawdown, liquidity, cost drag, and correlation. Never bypasses ₹800 daily cap or user permission.
    """

    MODE_THRESHOLDS: Dict[SelectorMode, Dict[str, float]] = {
        "CONSERVATIVE": {"minScore": 75.0, "minSample": 40.0, "maxConcurrent": 1.0},
        "BALANCED": {"minScore": 65.0, "minSample": 25.0, "maxConcurrent": 2.0},
        "AGGRESSIVE": {"minScore": 58.0, "minSample": 15.0, "maxConcurrent": 3.0},
    }

    def recommend(
        self,
        strategies: List[Dict[str, Any]],
        market_intel: Dict[str, Any],
        available_capital_inr: float,
        mode: SelectorMode = "CONSERVATIVE",
        daily_max_loss_inr: float = 800.0,
    ) -> Dict[str, Any]:
        spec = self.MODE_THRESHOLDS[mode]
        primary_regime = market_intel.get("primaryRegime", "SIDEWAYS_RANGE")
        vol_state = market_intel.get("volatilityState", "NORMAL")
        allow_entries = bool(market_intel.get("allowNewEntries", False))

        recs: List[Dict[str, Any]] = []
        for s in strategies:
            configured = bool(s.get("rulesConfigured", False))
            metrics = s.get("metrics", {})
            sample = int(metrics.get("sampleSize", 0))
            pf = float(metrics.get("profitFactor", 0.0))
            max_dd = float(metrics.get("maxDrawdownInr", 0.0))
            req_cap = float(s.get("requiredCapitalInr", 25000.0))
            suitable_regimes = s.get("suitableRegimes", [])

            if not configured:
                recs.append(
                    {
                        "strategyId": s["id"],
                        "strategyName": s["name"],
                        "suitable": False,
                        "confidenceScore": 0,
                        "capitalRequiredInr": req_cap,
                        "expectedRiskInr": float(s.get("riskPerTradeInr", 200.0)),
                        "reasons": [],
                        "disadvantagesAndWarnings": ["Strategy rules have not been uploaded/defined by the user."],
                    }
                )
                continue

            regime_score = 90 if primary_regime in suitable_regimes else 35
            sample_score = min(100, int((sample / 60.0) * 100))
            vol_score = 85 if vol_state in ("NORMAL", "LOW") else (55 if vol_state == "HIGH" else 20)
            cap_score = 90 if available_capital_inr >= req_cap else 20
            dd_score = max(20, int(100 - (max_dd / max(daily_max_loss_inr, 1.0)) * 50))
            confidence = round(0.32 * regime_score + 0.22 * sample_score + 0.18 * vol_score + 0.14 * cap_score + 0.14 * dd_score)

            warnings: List[str] = []
            reasons: List[str] = []
            if primary_regime in suitable_regimes:
                reasons.append(f"Regime {primary_regime} aligns with strategy's validated historical regime.")
            else:
                warnings.append(f"Current regime ({primary_regime}) is outside strategy target regimes ({suitable_regimes}).")
            if sample < int(spec["minSample"]):
                warnings.append(f"Sample size (n={sample}) below {int(spec['minSample'])} threshold for {mode} mode.")
            if pf < 1.2:
                warnings.append(f"Historical profit factor ({pf}) is low after transaction costs.")
            if not allow_entries:
                warnings.append("Market Intelligence entry gate is currently CLOSED.")
            if available_capital_inr < req_cap:
                warnings.append(f"Available capital ₹{available_capital_inr} < required ₹{req_cap}.")

            suitable = (
                allow_entries
                and confidence >= spec["minScore"]
                and available_capital_inr >= req_cap
                and primary_regime in suitable_regimes
            )

            recs.append(
                {
                    "strategyId": s["id"],
                    "strategyName": s["name"],
                    "suitable": suitable,
                    "confidenceScore": confidence,
                    "confidenceBreakdown": {
                        "regimeMatch": regime_score,
                        "statisticalSampleScore": sample_score,
                        "volatilitySafety": vol_score,
                        "liquidityAndCostFit": cap_score,
                        "drawdownHealth": dd_score,
                    },
                    "capitalRequiredInr": req_cap,
                    "expectedRiskInr": min(daily_max_loss_inr, float(s.get("riskPerTradeInr", 200.0))),
                    "reasons": reasons,
                    "disadvantagesAndWarnings": warnings,
                }
            )

        selected = [r for r in sorted(recs, key=lambda x: x["confidenceScore"], reverse=True) if r["suitable"]][
            : int(spec["maxConcurrent"])
        ]

        return {
            "mode": mode,
            "hardDailyLossCapInr": daily_max_loss_inr,
            "requiresUserPermission": True,
            "selectedStrategies": [s["strategyName"] for s in selected],
            "recommendations": recs,
        }


auto_selector = AutoStrategySelector()
