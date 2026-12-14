from typing import Any, Dict, List


class CentralizedRiskEngine:
    """
    Phase 6: Centralized ₹800 Daily Risk Guard & Portfolio Correlation Engine.
    Priority #1: Capital protection across ALL active strategies combined.
    """

    def evaluate_pre_trade_risk(
        self,
        risk_state: Dict[str, Any],
        open_positions: List[Dict[str, Any]],
        proposed_underlying: str,
        proposed_expiry: str,
        proposed_direction: str,
        proposed_planned_risk_inr: float,
        proposed_capital_required_inr: float,
        available_capital_inr: float,
    ) -> Dict[str, Any]:
        if risk_state.get("emergencyShutdownActive"):
            return {"approved": False, "reason": "Emergency ₹800 daily shutdown is active for this session."}

        daily_max = float(risk_state.get("dailyMaxLossInr", 800.0))
        per_trade_cap = float(risk_state.get("initialRiskPerTradeInr", 200.0))
        max_concurrent = float(risk_state.get("maxConcurrentPlannedRiskInr", 400.0))
        max_open = int(risk_state.get("maxOpenPositions", 2))
        max_consec = int(risk_state.get("maxConsecutiveLosses", 3))
        daily_trade_limit = int(risk_state.get("dailyTradeLimit", 6))

        if proposed_planned_risk_inr > per_trade_cap:
            return {
                "approved": False,
                "reason": f"Per-trade risk ₹{proposed_planned_risk_inr:.2f} exceeds cap ₹{per_trade_cap:.2f}.",
            }

        realized_loss = max(0.0, -float(risk_state.get("realizedPnlInr", 0.0)))
        unrealized_loss = max(0.0, -float(risk_state.get("unrealizedPnlInr", 0.0)))
        charges = float(risk_state.get("estimatedChargesInr", 0.0))
        consumed = realized_loss + unrealized_loss + charges
        remaining_budget = max(0.0, daily_max - consumed)

        if remaining_budget < proposed_planned_risk_inr:
            return {
                "approved": False,
                "reason": f"Remaining daily risk budget ₹{remaining_budget:.2f} < trade risk ₹{proposed_planned_risk_inr:.2f}.",
            }

        open_exp = float(risk_state.get("openPositionExposureInr", 0.0))
        pending_exp = float(risk_state.get("pendingOrderExposureInr", 0.0))
        if open_exp + pending_exp + proposed_planned_risk_inr > max_concurrent:
            return {
                "approved": False,
                "reason": f"Concurrent planned exposure would exceed ₹{max_concurrent:.2f} limit.",
            }

        if len(open_positions) >= max_open:
            return {"approved": False, "reason": f"Max open positions limit ({max_open}) reached."}

        if int(risk_state.get("consecutiveLosses", 0)) >= max_consec:
            return {"approved": False, "reason": f"Max consecutive losses ({max_consec}) reached; pause required."}

        if int(risk_state.get("dailyTradesCount", 0)) >= daily_trade_limit:
            return {"approved": False, "reason": f"Daily trade limit ({daily_trade_limit}) reached."}

        # Capital utilization check
        max_util_pct = float(risk_state.get("maxCapitalUtilizationPct", 50.0))
        if available_capital_inr > 0 and (proposed_capital_required_inr / available_capital_inr) * 100.0 > max_util_pct:
            return {
                "approved": False,
                "reason": f"Capital utilization exceeds configured {max_util_pct}% safety cap.",
            }

        # Correlation / Concentration / Duplicate Directional Exposure Check
        same_underlying_dir = [
            p
            for p in open_positions
            if p.get("underlying") == proposed_underlying and p.get("optionType") == proposed_direction
        ]
        if same_underlying_dir:
            return {
                "approved": False,
                "reason": f"Correlated duplicate exposure blocked: already holding {proposed_underlying} {proposed_direction}.",
            }

        same_expiry = [p for p in open_positions if p.get("expiry") == proposed_expiry]
        if len(same_expiry) >= max_open:
            return {"approved": False, "reason": f"Expiry concentration limit reached for {proposed_expiry}."}

        return {"approved": True, "remainingDailyBudgetInr": round(remaining_budget, 2)}

    def check_session_breach(self, risk_state: Dict[str, Any]) -> Dict[str, Any]:
        daily_max = float(risk_state.get("dailyMaxLossInr", 800.0))
        realized_loss = max(0.0, -float(risk_state.get("realizedPnlInr", 0.0)))
        unrealized_loss = max(0.0, -float(risk_state.get("unrealizedPnlInr", 0.0)))
        charges = float(risk_state.get("estimatedChargesInr", 0.0))
        consumed = realized_loss + unrealized_loss + charges
        breached = consumed >= daily_max
        return {
            "breached": breached,
            "consumedLossInr": round(consumed, 2),
            "dailyMaxLossInr": daily_max,
            "remainingBudgetInr": round(max(0.0, daily_max - consumed), 2),
            "actionsRequired": [
                "STOP_NEW_TRADES",
                "CANCEL_ELIGIBLE_PENDING_ENTRIES",
                "EMERGENCY_POSITION_MANAGEMENT",
                "VERIFY_BROKER_POSITIONS",
                "DISABLE_SESSION_ENTRIES",
                "NOTIFY_USER",
            ]
            if breached
            else [],
        }


risk_engine = CentralizedRiskEngine()
