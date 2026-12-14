from typing import Any, Dict, List


class AiTradeAnalyst:
    """
    Phase 11: Dedicated AI Trading Analyst & Sample-Size-Aware Strategy Leaderboard.
    Analyzes actual trade records and validated market data.
    Never modifies live trading rules automatically without explicit user approval.
    """

    def analyze_trades(self, trades: List[Dict[str, Any]]) -> Dict[str, Any]:
        if not trades:
            return {
                "insights": [],
                "dailyReport": {
                    "totalTrades": 0,
                    "winningTrades": 0,
                    "losingTrades": 0,
                    "netPnlInr": 0.0,
                    "chargesInr": 0.0,
                    "mistakesIdentified": [],
                    "recommendationsForTesting": ["Execute paper/backtest trades first to collect verifiable trade records."],
                },
            }

        total = len(trades)
        wins = [t for t in trades if float(t.get("netPnlInr", 0.0)) > 0]
        losses = [t for t in trades if float(t.get("netPnlInr", 0.0)) <= 0]
        net_pnl = round(sum(float(t.get("netPnlInr", 0.0)) for t in trades), 2)
        charges = round(sum(float(t.get("chargesInr", 0.0)) for t in trades), 2)
        gross_pos = sum(max(0.0, float(t.get("grossPnlInr", 0.0))) for t in trades)

        insights: List[Dict[str, Any]] = []
        mistakes: List[str] = []
        recs: List[str] = []

        # 1. Regime mismatch detection
        sideways_losses = [t for t in losses if t.get("regimeAtEntry") == "SIDEWAYS_RANGE"]
        if sideways_losses:
            msg = f"{len(sideways_losses)} losing trade(s) occurred after entering in SIDEWAYS_RANGE conditions."
            mistakes.append(msg)
            recs.append("Test adding a regime filter blocking trend strategies during SIDEWAYS_RANGE via out-of-sample backtest.")
            insights.append(
                {
                    "strategyName": sideways_losses[0].get("strategyName", "Portfolio"),
                    "severity": "ACTIONABLE",
                    "finding": msg,
                    "evidence": f"Detected across {total} recorded trade(s).",
                    "suggestedRuleChange": "Restrict entries during SIDEWAYS_RANGE (requires backtest + user approval).",
                    "approvalStatus": "PENDING_USER_REVIEW",
                    "sampleSizeUsed": total,
                }
            )

        # 2. Cost drag analysis
        if gross_pos > 0 and (charges / gross_pos) > 0.25:
            drag_pct = round((charges / gross_pos) * 100.0, 1)
            msg = f"Transaction charges consumed {drag_pct}% of gross profits (₹{charges} out of ₹{gross_pos:.2f})."
            mistakes.append(msg)
            recs.append("Evaluate raising minimum expected target R:R or reducing over-trading frequency.")
            insights.append(
                {
                    "strategyName": "All Strategies",
                    "severity": "WARNING",
                    "finding": msg,
                    "evidence": f"Total statutory & brokerage charges ₹{charges} across {total} trades.",
                    "suggestedRuleChange": "Increase minimum profit target buffer above round-trip charges.",
                    "approvalStatus": "PENDING_USER_REVIEW",
                    "sampleSizeUsed": total,
                }
            )

        # 3. Stop-loss tightness check
        sl_hits = [t for t in losses if t.get("exitReason") == "SL_HIT"]
        if len(sl_hits) >= 2:
            insights.append(
                {
                    "strategyName": sl_hits[0].get("strategyName", "Portfolio"),
                    "severity": "INFO",
                    "finding": f"{len(sl_hits)} SL_HIT exits recorded; audit ATR-based option stop width vs noise.",
                    "evidence": "Repeated stop-outs without wide regime shifts can indicate tight SL placement.",
                    "suggestedRuleChange": "Run parameter sensitivity test on SL width within ₹200/trade risk cap.",
                    "approvalStatus": "PENDING_USER_REVIEW",
                    "sampleSizeUsed": total,
                }
            )

        return {
            "insights": insights,
            "dailyReport": {
                "totalTrades": total,
                "winningTrades": len(wins),
                "losingTrades": len(losses),
                "netPnlInr": net_pnl,
                "chargesInr": charges,
                "mistakesIdentified": mistakes,
                "recommendationsForTesting": recs or ["Continue tracking sample size >= 50 trades before parameter changes."],
            },
        }

    @staticmethod
    def build_leaderboard(strategies: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        rows = []
        for s in strategies:
            m = s.get("metrics", {})
            n = int(m.get("sampleSize", 0))
            sharpe = float(m.get("sharpeRatio", 0.0))
            pf = float(m.get("profitFactor", 0.0))
            dd = float(m.get("maxDrawdownInr", 0.0))
            # Multi-factor risk-adjusted score (never ranked by raw profit alone)
            composite = round(sharpe * 35.0 + pf * 25.0 - dd * 0.02, 2) if s.get("rulesConfigured") else -1.0
            rows.append(
                {
                    "id": s["id"],
                    "name": s["name"],
                    "sampleSize": n,
                    "lowSampleWarning": n < 50,
                    "sharpeRatio": sharpe,
                    "profitFactor": pf,
                    "winRatePct": float(m.get("winRatePct", 0.0)),
                    "maxDrawdownInr": dd,
                    "chargesPaidInr": float(m.get("chargesPaidInr", 0.0)),
                    "netPnlInr": float(m.get("netPnlInr", 0.0)),
                    "compositeRiskScore": composite,
                }
            )
        return sorted(rows, key=lambda r: r["compositeRiskScore"], reverse=True)


ai_analyst = AiTradeAnalyst()
