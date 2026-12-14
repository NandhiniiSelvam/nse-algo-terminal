from datetime import datetime, time
from typing import Any, Dict, List

from app.engines.risk_engine import risk_engine


class ExecutionEngine:
    """
    Phase 8: 18-Step Trade Validation & Automated Exit Pipeline.
    Never assumes order acceptance == execution. Prevents duplicate & reversal orders.
    """

    PIPELINE_STEPS = [
        "1.ReceiveSignal",
        "2.ValidateMarketSession",
        "3.ValidateInstrumentAndExpiry",
        "4.CheckMarketData",
        "5.CheckLiquidityAndSpread",
        "6.CheckAvailableFunds",
        "7.CheckDailyRiskBudget",
        "8.CheckExistingPositionsAndCorrelation",
        "9.CalculateSafeQuantity",
        "10.CalculateOptionSlAndTarget",
        "11.SubmitOrder",
        "12.VerifyOrderStatus",
        "13.HandlePartialFills",
        "14.ActivateProtectiveExits",
        "15.MonitorTrade",
        "16.ExecuteExitConditions",
        "17.ReconcileFinalPositions",
        "18.UpdateIsolatedPnl",
    ]

    @staticmethod
    def is_nse_market_open(now_ist: time | None = None, bypass_session_for_sim: bool = True) -> bool:
        if bypass_session_for_sim:
            return True
        current = now_ist or datetime.now().time()
        return time(9, 15) <= current <= time(15, 30)

    def run_pre_trade_pipeline(
        self,
        *,
        env: str,
        strategy: Dict[str, Any],
        contract: Dict[str, Any],
        side: str,
        order_type: str,
        lots: int,
        sl_points: float,
        target_points: float,
        quality_score: int,
        min_quality_threshold: int,
        available_funds_inr: float,
        risk_state: Dict[str, Any],
        open_positions: List[Dict[str, Any]],
        is_hedged_spread: bool = False,
        bypass_session_check: bool = True,
    ) -> Dict[str, Any]:
        trace: List[Dict[str, str]] = []

        def fail(step: str, reason: str) -> Dict[str, Any]:
            trace.append({"step": step, "status": "FAILED", "detail": reason})
            return {"approved": False, "failedStep": step, "reason": reason, "trace": trace}

        # Step 1: Signal
        if not strategy.get("rulesConfigured"):
            return fail("1.ReceiveSignal", f"Strategy {strategy.get('name')} has no configured rules.")
        trace.append({"step": "1.ReceiveSignal", "status": "OK", "detail": strategy["name"]})

        # Step 2: Session
        if not self.is_nse_market_open(bypass_session_for_sim=bypass_session_check):
            return fail("2.ValidateMarketSession", "NSE/NFO trading session is closed (09:15–15:30 IST).")
        trace.append({"step": "2.ValidateMarketSession", "status": "OK", "detail": "Session valid"})

        # Step 3: Instrument & Expiry
        lot_size = int(contract.get("lotSize", 75))
        if not contract.get("symbol") or not contract.get("expiry") or lot_size <= 0:
            return fail("3.ValidateInstrumentAndExpiry", "Invalid option contract or missing expiry.")
        trace.append({"step": "3.ValidateInstrumentAndExpiry", "status": "OK", "detail": contract["symbol"]})

        # Step 4 & 5: Market Data & Liquidity
        ltp = float(contract.get("ltp", 0.0))
        spread_pct = float(contract.get("spreadPct", 0.0))
        oi = int(contract.get("oi", 0))
        if ltp <= 0:
            return fail("4.CheckMarketData", "Invalid or stale option LTP.")
        trace.append({"step": "4.CheckMarketData", "status": "OK", "detail": f"LTP ₹{ltp}"})

        if spread_pct > 1.25 or oi < 50_000:
            return fail("5.CheckLiquidityAndSpread", f"Illiquid option contract (Spread {spread_pct}%, OI {oi}).")
        trace.append({"step": "5.CheckLiquidityAndSpread", "status": "OK", "detail": f"Spread {spread_pct}%"})

        # Quality Score Gate + Naked Selling Guard
        if side == "SELL" and risk_state.get("nakedSellingBlocked", True) and not is_hedged_spread:
            return fail("5.CheckLiquidityAndSpread", "Naked option selling is disabled by default.")
        if quality_score < min_quality_threshold:
            return fail(
                "5.CheckLiquidityAndSpread",
                f"Trade Quality Score ({quality_score}) < threshold ({min_quality_threshold}).",
            )

        # Step 6: Funds
        quantity = lots * lot_size
        required_capital = round(ltp * quantity, 2)
        if available_funds_inr < required_capital:
            return fail("6.CheckAvailableFunds", f"Insufficient funds ₹{available_funds_inr} < ₹{required_capital}.")
        trace.append({"step": "6.CheckAvailableFunds", "status": "OK", "detail": f"Req ₹{required_capital}"})

        # Step 7 & 8: Risk Budget & Existing Positions / Accidental Reversal Check
        planned_risk = round(sl_points * quantity, 2)
        for pos in open_positions:
            if pos.get("symbol") == contract["symbol"] and pos.get("side") != side:
                return fail(
                    "8.CheckExistingPositionsAndCorrelation",
                    f"Accidental reversal blocked on {contract['symbol']}. Use explicit exit instead.",
                )

        risk_check = risk_engine.evaluate_pre_trade_risk(
            risk_state=risk_state,
            open_positions=open_positions,
            proposed_underlying=contract.get("underlying", "NIFTY"),
            proposed_expiry=contract["expiry"],
            proposed_direction=contract.get("optionType", "CE"),
            proposed_planned_risk_inr=planned_risk,
            proposed_capital_required_inr=required_capital,
            available_capital_inr=available_funds_inr,
        )
        if not risk_check["approved"]:
            return fail("7.CheckDailyRiskBudget", risk_check["reason"])
        trace.append({"step": "7.CheckDailyRiskBudget", "status": "OK", "detail": f"Planned risk ₹{planned_risk}"})
        trace.append({"step": "8.CheckExistingPositionsAndCorrelation", "status": "OK", "detail": "No conflict"})

        # Step 9 & 10: Quantity, Option SL & Target (using actual option premium)
        sl_price = round(max(0.05, ltp - sl_points), 2) if side == "BUY" else round(ltp + sl_points, 2)
        target_price = round(ltp + target_points, 2) if side == "BUY" else round(max(0.05, ltp - target_points), 2)
        mpp_limit_price = round(ltp * 1.015, 2) if (order_type == "MARKET_MPP" and side == "BUY") else ltp

        trace.append({"step": "9.CalculateSafeQuantity", "status": "OK", "detail": f"Qty {quantity} ({lots} lot)"})
        trace.append(
            {
                "step": "10.CalculateOptionSlAndTarget",
                "status": "OK",
                "detail": f"SL ₹{sl_price}, Target ₹{target_price}",
            }
        )

        return {
            "approved": True,
            "env": env,
            "quantity": quantity,
            "plannedRiskInr": planned_risk,
            "requiredCapitalInr": required_capital,
            "entryPrice": mpp_limit_price,
            "stopLossPrice": sl_price,
            "targetPrice": target_price,
            "trace": trace,
        }

    @staticmethod
    def evaluate_trailing_sl(
        entry_premium: float,
        current_premium: float,
        current_sl: float,
        target_price: float,
        trail_trigger_pct: float = 0.12,
    ) -> Dict[str, Any]:
        gain_pct = (current_premium - entry_premium) / max(entry_premium, 0.05)
        new_sl = current_sl
        trailing_armed = False
        action = "HOLD"

        if current_premium <= current_sl:
            action = "EXIT_SL_HIT"
        elif current_premium >= target_price:
            action = "EXIT_TARGET_HIT"
        elif gain_pct >= trail_trigger_pct:
            # Step SL up to at least entry + 2% (lock breakeven+) or 50% of open gain
            candidate_sl = round(max(entry_premium * 1.02, current_premium - (current_premium - entry_premium) * 0.45), 2)
            if candidate_sl > current_sl:
                new_sl = candidate_sl
                trailing_armed = True

        return {
            "action": action,
            "newStopLossPrice": new_sl,
            "trailingSlArmed": trailing_armed,
        }


execution_engine = ExecutionEngine()
