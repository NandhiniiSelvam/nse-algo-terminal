from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.ws import ws_manager
from app.core.config import get_settings
from app.db.models import AuditLog, DailyRiskState, Notification, Strategy, User
from app.db.redis_state import redis_state
from app.db.session import get_db
from app.schemas.domain import ExecutionEnv, RiskUpdateRequest, ShutdownRequest

router = APIRouter(prefix="/risk", tags=["Centralized Risk Engine"])


async def get_or_create_today_risk(db: AsyncSession, env: ExecutionEnv) -> DailyRiskState:
    today = date.today()
    res = await db.execute(
        select(DailyRiskState).where(DailyRiskState.trading_date == today, DailyRiskState.execution_env == env)
    )
    risk = res.scalar_one_or_none()
    if risk is None:
        settings = get_settings()
        risk = DailyRiskState(
            trading_date=today,
            execution_env=env,
            daily_max_loss_inr=settings.CENTRAL_DAILY_MAX_LOSS_INR,
            initial_risk_per_trade_inr=settings.INITIAL_RISK_PER_TRADE_INR,
            max_concurrent_planned_risk_inr=settings.MAX_CONCURRENT_RISK_INR,
            remaining_risk_reserve_inr=settings.REMAINING_RISK_RESERVE_INR,
            naked_selling_blocked=not settings.ALLOW_NAKED_OPTION_SELLING,
        )
        db.add(risk)
        await db.commit()
        await db.refresh(risk)
    return risk


def serialize_risk(r: DailyRiskState) -> dict:
    consumed_loss = max(0.0, -r.realized_pnl_inr) + max(0.0, -r.unrealized_pnl_inr) + r.estimated_charges_inr
    remaining_budget = 0.0 if r.emergency_shutdown_active else max(0.0, r.daily_max_loss_inr - consumed_loss)
    return {
        "tradingDate": r.trading_date.isoformat(),
        "executionEnv": r.execution_env,
        "dailyMaxLossInr": r.daily_max_loss_inr,
        "initialRiskPerTradeInr": r.initial_risk_per_trade_inr,
        "maxConcurrentPlannedRiskInr": r.max_concurrent_planned_risk_inr,
        "remainingRiskReserveInr": r.remaining_risk_reserve_inr,
        "realizedPnlInr": r.realized_pnl_inr,
        "unrealizedPnlInr": r.unrealized_pnl_inr,
        "estimatedChargesInr": r.estimated_charges_inr,
        "pendingOrderExposureInr": r.pending_order_exposure_inr,
        "openPositionExposureInr": r.open_position_exposure_inr,
        "remainingDailyRiskBudgetInr": remaining_budget,
        "openPositionsCount": r.open_positions_count,
        "maxOpenPositions": r.max_open_positions,
        "maxCapitalUtilizationPct": r.max_capital_utilization_pct,
        "consecutiveLosses": r.consecutive_losses,
        "maxConsecutiveLosses": r.max_consecutive_losses,
        "dailyTradesCount": r.daily_trades_count,
        "dailyTradeLimit": r.daily_trade_limit,
        "emergencyShutdownActive": r.emergency_shutdown_active,
        "shutdownReason": r.shutdown_reason,
        "nakedSellingBlocked": r.naked_selling_blocked,
        "lastReconciledAt": r.last_reconciled_at.isoformat(),
    }


@router.get("")
async def get_risk_state(
    env: ExecutionEnv = Query(default="PAPER"),
    db: AsyncSession = Depends(get_db),
) -> dict:
    risk = await get_or_create_today_risk(db, env)
    return serialize_risk(risk)


@router.patch("")
async def update_risk_limits(
    body: RiskUpdateRequest,
    env: ExecutionEnv = Query(default="PAPER"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    risk = await get_or_create_today_risk(db, env)
    if body.daily_max_loss_inr is not None:
        risk.daily_max_loss_inr = body.daily_max_loss_inr
    if body.initial_risk_per_trade_inr is not None:
        risk.initial_risk_per_trade_inr = body.initial_risk_per_trade_inr
    if body.max_concurrent_planned_risk_inr is not None:
        risk.max_concurrent_planned_risk_inr = body.max_concurrent_planned_risk_inr
    risk.remaining_risk_reserve_inr = max(0.0, risk.daily_max_loss_inr - risk.max_concurrent_planned_risk_inr)
    if body.max_open_positions is not None:
        risk.max_open_positions = body.max_open_positions
    if body.max_consecutive_losses is not None:
        risk.max_consecutive_losses = body.max_consecutive_losses
    if body.daily_trade_limit is not None:
        risk.daily_trade_limit = body.daily_trade_limit

    risk.last_reconciled_at = datetime.now(timezone.utc)
    db.add(
        AuditLog(
            actor="USER",
            action="RISK_LIMITS_UPDATED",
            detail=f"{user.email} updated {env} risk limits: dailyMax=₹{risk.daily_max_loss_inr}",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(risk)
    payload = serialize_risk(risk)
    await redis_state.set_json(f"risk_state:{env}:{risk.trading_date.isoformat()}", payload)
    return payload


@router.post("/emergency-shutdown")
async def trigger_emergency_shutdown(
    body: ShutdownRequest,
    env: ExecutionEnv = Query(default="PAPER"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    risk = await get_or_create_today_risk(db, env)
    risk.emergency_shutdown_active = True
    risk.shutdown_reason = body.reason
    risk.last_reconciled_at = datetime.now(timezone.utc)

    # Lock active strategies for this session
    strat_res = await db.execute(select(Strategy).where(Strategy.status.in_(["ACTIVE", "PAPER"])))
    for strat in strat_res.scalars().all():
        strat.status = "STOPPED_BY_RISK"

    db.add(
        AuditLog(
            actor="RISK_ENGINE",
            action="EMERGENCY_SHUTDOWN",
            detail=f"[{env}] Triggered by {user.email}: {body.reason}",
            severity="ERROR",
        )
    )
    db.add(
        Notification(
            severity="CRITICAL",
            category="RISK_THRESHOLD",
            title=f"Emergency Risk Shutdown ({env})",
            message=f"All new entries disabled: {body.reason}",
        )
    )
    await db.commit()
    await db.refresh(risk)
    payload = serialize_risk(risk)
    await redis_state.set_json(f"risk_state:{env}:{risk.trading_date.isoformat()}", payload)
    await ws_manager.broadcast("EMERGENCY_SHUTDOWN", payload)
    return payload
