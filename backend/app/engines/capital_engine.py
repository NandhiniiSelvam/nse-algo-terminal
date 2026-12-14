from typing import Any, Dict, List, Literal


class CapitalAllocationEngine:
    """
    Phase 7: Smart Capital Allocation & Indian NSE/Angel One Statutory Charges Engine.
    Invariants:
    - Never allocates 100% of account balance
    - Never increases lot size solely because prior trades were profitable
    - Prevents simultaneous strategies from exceeding combined capital or ₹800 risk caps
    """

    @staticmethod
    def estimate_nse_options_charges(
        buy_value_inr: float,
        sell_value_inr: float,
        orders_count: int = 2,
    ) -> Dict[str, float]:
        turnover = buy_value_inr + sell_value_inr
        brokerage = round(orders_count * 20.0, 2)  # Angel One flat ₹20 per executed F&O order
        stt = round(sell_value_inr * 0.001, 2)  # 0.1% on option sell premium
        exchange_txn = round(turnover * 0.0003503, 2)  # NSE options txn fee ~0.03503%
        sebi_fee = round(turnover * 0.000001, 2)  # ₹10 per crore
        stamp_duty = round(buy_value_inr * 0.00003, 2)  # 0.003% on buy side
        gst = round((brokerage + exchange_txn + sebi_fee) * 0.18, 2)
        total = round(brokerage + stt + exchange_txn + sebi_fee + stamp_duty + gst, 2)
        return {
            "brokerageInr": brokerage,
            "sttInr": stt,
            "exchangeTxnInr": exchange_txn,
            "sebiFeeInr": sebi_fee,
            "stampDutyInr": stamp_duty,
            "gstInr": gst,
            "totalChargesInr": total,
        }

    def allocate(
        self,
        available_funds_inr: float,
        custom_capital_override_inr: float | None,
        strategies: List[Dict[str, Any]],
        max_utilization_pct: float = 50.0,
        daily_max_loss_inr: float = 800.0,
        max_concurrent_risk_inr: float = 400.0,
    ) -> Dict[str, Any]:
        basis = custom_capital_override_inr if (custom_capital_override_inr and custom_capital_override_inr > 0) else available_funds_inr
        # Hard guard: never allocate 100% of account balance (cap at <= 85% even if overridden higher)
        effective_pct = min(max_utilization_pct, 85.0)
        deployable_pool = round(basis * (effective_pct / 100.0), 2)

        remaining_pool = deployable_pool
        remaining_risk = max_concurrent_risk_inr
        allocations: List[Dict[str, Any]] = []

        for s in strategies:
            req_cap = float(s.get("requiredCapitalInr", 25000.0))
            req_margin = float(s.get("marginRequiredInr", 15000.0))
            risk_per_trade = float(s.get("riskPerTradeInr", 200.0))
            configured = bool(s.get("rulesConfigured", False))

            if not configured or remaining_pool < req_margin or remaining_risk < risk_per_trade:
                affordable_lots = 0
                recommended_alloc = 0.0
            else:
                # Never scale lot size up based on previous wins — size strictly by risk & capital
                recommended_alloc = min(req_cap, remaining_pool)
                max_lots_by_capital = int(recommended_alloc // max(req_margin, 1.0))
                max_lots_by_risk = int(remaining_risk // max(risk_per_trade, 1.0))
                affordable_lots = max(0, min(2, max_lots_by_capital, max_lots_by_risk))
                used_alloc = affordable_lots * req_margin
                remaining_pool = max(0.0, remaining_pool - used_alloc)
                remaining_risk = max(0.0, remaining_risk - affordable_lots * risk_per_trade)
                recommended_alloc = round(used_alloc, 2)

            est_charges = (
                self.estimate_nse_options_charges(buy_value_inr=7500.0 * affordable_lots, sell_value_inr=7800.0 * affordable_lots)
                if affordable_lots > 0
                else {"brokerageInr": 0.0, "totalChargesInr": 0.0}
            )

            allocations.append(
                {
                    "strategyId": s["id"],
                    "strategyName": s["name"],
                    "rulesConfigured": configured,
                    "minRequiredCapitalInr": req_cap,
                    "requiredMarginInr": req_margin,
                    "recommendedAllocationInr": recommended_alloc,
                    "maxPlannedRiskInr": risk_per_trade * affordable_lots if affordable_lots > 0 else risk_per_trade,
                    "affordableLots": affordable_lots,
                    "estimatedBrokerageInr": est_charges["brokerageInr"],
                    "estimatedTotalChargesInr": est_charges["totalChargesInr"],
                    "remainingDeployableFundsInr": round(remaining_pool, 2),
                }
            )

        return {
            "capitalBasisInr": round(basis, 2),
            "safeDeployableCapInr": deployable_pool,
            "reserveCashInr": round(max(0.0, basis - deployable_pool), 2),
            "dailyMaxLossCapInr": daily_max_loss_inr,
            "maxConcurrentPlannedRiskInr": max_concurrent_risk_inr,
            "allocations": allocations,
        }


capital_engine = CapitalAllocationEngine()
