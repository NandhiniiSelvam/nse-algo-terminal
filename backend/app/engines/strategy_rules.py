from typing import Any, Dict, List


class StrategyRuleEngine:
    """
    Phase 4: Validates user-uploaded/defined rules for Alpha, Gamma, Theta, and custom strategies.
    Never invents rules if none are provided.
    """

    @staticmethod
    def validate_rule_spec(rules: Dict[str, Any]) -> Dict[str, Any]:
        entries: List[str] = [str(x).strip() for x in rules.get("entryConditions", []) if str(x).strip()]
        exits: List[str] = [str(x).strip() for x in rules.get("exitConditions", []) if str(x).strip()]
        naked_allowed = bool(rules.get("nakedSellingAllowed", False))

        errors: List[str] = []
        if not entries:
            errors.append("At least one entryCondition is required.")
        if not exits:
            errors.append("At least one exitCondition is required.")
        if naked_allowed:
            errors.append("Naked option selling cannot be enabled by default.")

        return {"valid": len(errors) == 0, "errors": errors, "entryCount": len(entries), "exitCount": len(exits)}

    @staticmethod
    def evaluate_signal(strategy: Dict[str, Any], market_intel: Dict[str, Any]) -> Dict[str, Any]:
        if not strategy.get("rulesConfigured"):
            return {"signal": "NO_TRADE", "reason": "Strategy rules not configured by user."}
        if not market_intel.get("allowNewEntries", False):
            return {"signal": "BLOCKED", "reason": market_intel.get("gateReason", "Unfavorable market conditions.")}

        regime = market_intel.get("primaryRegime", "")
        suitable = strategy.get("suitableRegimes", [])
        if suitable and regime not in suitable:
            return {
                "signal": "HOLD",
                "reason": f"Regime {regime} outside strategy suitable regimes {suitable}. Do not force trades.",
            }

        return {
            "signal": "ELIGIBLE",
            "reason": f"Regime {regime} aligns with configured rules for {strategy.get('name')}.",
        }


strategy_rule_engine = StrategyRuleEngine()
