from datetime import date

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import hash_password
from app.db.models import AuditLog, DailyRiskState, Notification, Strategy, User, UserCapitalConfig


async def seed_initial_data(db: AsyncSession) -> None:
    """Idempotent seed: operator, saved capital, ONLY Strategy 1 (VWAP Pullback) & Strategy 2 (1-Hour Breakout)."""
    settings = get_settings()

    res_user = await db.execute(select(User).where(User.email == settings.DEFAULT_OPERATOR_EMAIL))
    if res_user.scalar_one_or_none() is None:
        db.add(
            User(
                email=settings.DEFAULT_OPERATOR_EMAIL,
                password_hash=hash_password(settings.DEFAULT_OPERATOR_PASSWORD),
                role="operator",
                is_active=True,
            )
        )

    res_cap = await db.execute(
        select(UserCapitalConfig).where(UserCapitalConfig.user_email == settings.DEFAULT_OPERATOR_EMAIL)
    )
    if res_cap.scalar_one_or_none() is None:
        db.add(UserCapitalConfig(user_email=settings.DEFAULT_OPERATOR_EMAIL, saved_capital_inr=10000.0))

    # Delete all previous strategies; keep only VWAP Pullback & 1-Hour Breakout
    keep_ids = ("strat-vwap-pullback", "strat-1h-breakout")
    await db.execute(delete(Strategy).where(Strategy.id.notin_(keep_ids)))

    seeds = [
        Strategy(
            id="strat-vwap-pullback",
            code="VWAP_PULLBACK",
            name="VWAP Pullback",
            is_core_slot=True,
            rules_configured=True,
            description=(
                "Strategy 1 (Primary — NIFTY & SENSEX Only): 9:45–11:30 AM VWAP pullback/retest with volume confirmation, "
                "1% capital risk/trade (₹100 on ₹10k), SL just beyond VWAP (distance <= risk), 1:3 target (3% profit), >= ₹50 Cr turnover, no news/gaps."
            ),
            segment="NIFTY_OPTIONS",
            status="PAPER",
            execution_mode="PAPER",
            required_capital_inr=10000,
            margin_required_inr=5000,
            risk_per_trade_inr=100,
            stop_loss_config="Just beyond VWAP (SL distance <= 1% saved capital)",
            target_config="SL distance × 3.0 (1:3 Risk-Reward Target)",
            max_open_positions=1,
            suitable_regimes=["TRENDING_BULLISH", "TRENDING_BEARISH"],
            rules_json={
                "entryConditions": [
                    "Markets: NIFTY 50 (NSE / NFO) & SENSEX (BSE / BFO) ONLY",
                    "Time window: 09:45 AM to 11:30 AM IST",
                    "BUY: Pullback to VWAP and close > VWAP with Volume > 20-period avg & bullish VWAP trend",
                    "SELL: Retest VWAP from below and close < VWAP with Volume > 20-period avg & bearish VWAP trend",
                    "Filters: Daily turnover >= ₹50 Crore, avoid major news events, skip sudden spikes/gaps",
                ],
                "exitConditions": [
                    "SL placed just beyond VWAP (must not exceed 1% of saved capital)",
                    "Target = SL × 3.0 (1:3 RR -> 3% profit on 1% risk)",
                    "Auto square-off at 3:15 PM IST; fails over to Strategy 2 on any rejection",
                ],
                "instrumentSelection": "NIFTY 50 (NFO) & SENSEX (BFO) Only",
                "expiryPreference": "WEEKLY_CURRENT",
                "optionSidePolicy": "BUY_ONLY",
                "nakedSellingAllowed": False,
            },
            metrics_json={"sampleSize": 0, "winRatePct": 0, "profitFactor": 0, "maxDrawdownInr": 0, "netPnlInr": 0},
        ),
        Strategy(
            id="strat-1h-breakout",
            code="ONE_HOUR_BREAKOUT",
            name="1-Hour Breakout",
            is_core_slot=True,
            rules_configured=True,
            description=(
                "Strategy 2 (Secondary Failover — NIFTY & SENSEX Only): Uses first 1-hour candle (9:15–10:15 AM) High/Low/Close, "
                "EMA5 vs EMA12 & RSI(14) > 50 / < 50 filters, fixed 15-pt SL & 45-pt Target (1:3 RR · 1% risk / 3% target)."
            ),
            segment="NIFTY_OPTIONS",
            status="PAPER",
            execution_mode="PAPER",
            required_capital_inr=10000,
            margin_required_inr=5000,
            risk_per_trade_inr=100,
            stop_loss_config="Fixed SL = 15 points",
            target_config="Fixed Target = 45 points (1:3 Risk-Reward)",
            max_open_positions=1,
            suitable_regimes=["TRENDING_BULLISH", "TRENDING_BEARISH", "VOLATILITY_EXPANSION"],
            rules_json={
                "entryConditions": [
                    "Markets: NIFTY 50 (NSE / NFO) & SENSEX (BSE / BFO) ONLY",
                    "Mark High, Low, Close of first 1-hour candle (09:15–10:15 AM IST)",
                    "BUY: Break above 1h High with EMA5 > EMA12 & RSI(14) > 50",
                    "SELL: Break below 1h Low with EMA5 < EMA12 & RSI(14) < 50",
                ],
                "exitConditions": [
                    "Fixed SL = 15 points | Fixed Target = 45 points (1:3 RR)",
                    "Auto square-off at 3:15 PM IST; returns 'No valid trade today' if rejected",
                ],
                "instrumentSelection": "NIFTY 50 (NFO) & SENSEX (BFO) Only (Post 10:15 AM Failover)",
                "expiryPreference": "WEEKLY_CURRENT",
                "optionSidePolicy": "BUY_ONLY",
                "nakedSellingAllowed": False,
            },
            metrics_json={"sampleSize": 0, "winRatePct": 0, "profitFactor": 0, "maxDrawdownInr": 0, "netPnlInr": 0},
        ),
    ]

    for s in seeds:
        existing = await db.execute(select(Strategy).where(Strategy.id == s.id))
        if existing.scalar_one_or_none() is None:
            db.add(s)

    today = date.today()
    for env in ("DEMO", "PAPER", "LIVE"):
        res_risk = await db.execute(
            select(DailyRiskState).where(DailyRiskState.trading_date == today, DailyRiskState.execution_env == env)
        )
        if res_risk.scalar_one_or_none() is None:
            db.add(
                DailyRiskState(
                    trading_date=today,
                    execution_env=env,
                    daily_max_loss_inr=settings.CENTRAL_DAILY_MAX_LOSS_INR,
                    initial_risk_per_trade_inr=settings.INITIAL_RISK_PER_TRADE_INR,
                    max_concurrent_planned_risk_inr=settings.MAX_CONCURRENT_RISK_INR,
                    remaining_risk_reserve_inr=settings.REMAINING_RISK_RESERVE_INR,
                    naked_selling_blocked=not settings.ALLOW_NAKED_OPTION_SELLING,
                )
            )

    res_audit = await db.execute(select(AuditLog).limit(1))
    if res_audit.scalar_one_or_none() is None:
        db.add(
            AuditLog(
                actor="SYSTEM",
                action="AUTOTRADER_STRATEGIES_SEEDED",
                detail="Seeded Strategy 1 (VWAP Pullback) and Strategy 2 (1-Hour Breakout failover) with saved capital.",
                severity="INFO",
            )
        )
        db.add(
            Notification(
                severity="INFO",
                category="STRATEGY_STATE",
                title="Autotrader Strategies Loaded",
                message="Configured with Strategy 1 (VWAP Pullback) and automatic failover to Strategy 2 (1-Hour Breakout).",
            )
        )

    await db.commit()
