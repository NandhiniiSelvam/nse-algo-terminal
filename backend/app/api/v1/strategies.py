from datetime import date
import uuid
from typing import List

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.ws import ws_manager
from app.db.models import AuditLog, DailyRiskState, Strategy, User
from app.db.session import get_db
from app.schemas.domain import StrategyCreateRequest, StrategyRulesSchema, StrategyStatusUpdate

router = APIRouter(prefix="/strategies", tags=["Strategies"])


def serialize_strategy(s: Strategy) -> dict:
    return {
        "id": s.id,
        "code": s.code,
        "name": s.name,
        "isCoreSlot": s.is_core_slot,
        "rulesConfigured": s.rules_configured,
        "description": s.description,
        "segment": s.segment,
        "status": s.status,
        "executionMode": s.execution_mode,
        "requiredCapitalInr": s.required_capital_inr,
        "marginRequiredInr": s.margin_required_inr,
        "riskPerTradeInr": s.risk_per_trade_inr,
        "stopLossConfig": s.stop_loss_config,
        "targetConfig": s.target_config,
        "maxOpenPositions": s.max_open_positions,
        "suitableRegimes": s.suitable_regimes,
        "rules": s.rules_json,
        "metrics": s.metrics_json,
    }


@router.get("")
async def list_strategies(db: AsyncSession = Depends(get_db)) -> List[dict]:
    res = await db.execute(select(Strategy).order_by(Strategy.is_core_slot.desc(), Strategy.name))
    return [serialize_strategy(s) for s in res.scalars().all()]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_strategy(
    body: StrategyCreateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    code = body.code.upper().strip()
    existing = await db.execute(select(Strategy).where(Strategy.code == code))
    if existing.scalar_one_or_none() is not None:
        raise HTTPException(status_code=409, detail=f"Strategy code {code} already exists")

    has_rules = bool(body.rules.entryConditions) and bool(body.rules.exitConditions)
    strat = Strategy(
        id=f"strat-{uuid.uuid4().hex[:8]}",
        code=code,
        name=body.name,
        is_core_slot=False,
        rules_configured=has_rules,
        description=body.description,
        segment=body.segment,
        status="PAUSED" if has_rules else "DRAFT",
        execution_mode="PAPER",
        required_capital_inr=body.required_capital_inr,
        margin_required_inr=body.margin_required_inr,
        risk_per_trade_inr=body.risk_per_trade_inr,
        stop_loss_config=body.stop_loss_config,
        target_config=body.target_config,
        suitable_regimes=body.suitable_regimes,
        rules_json=body.rules.model_dump(),
        metrics_json={"sampleSize": 0, "winRatePct": 0, "profitFactor": 0, "maxDrawdownInr": 0, "netPnlInr": 0},
    )
    db.add(strat)
    db.add(AuditLog(actor="USER", action="STRATEGY_CREATED", detail=f"{user.email} created {strat.name}", severity="INFO"))
    await db.commit()
    await db.refresh(strat)
    return serialize_strategy(strat)


@router.put("/{strategy_id}/rules")
async def upload_strategy_rules(
    strategy_id: str,
    rules: StrategyRulesSchema,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    res = await db.execute(select(Strategy).where(Strategy.id == strategy_id))
    strat = res.scalar_one_or_none()
    if strat is None:
        raise HTTPException(status_code=404, detail="Strategy not found")

    if not rules.entryConditions or not rules.exitConditions:
        raise HTTPException(status_code=422, detail="At least one entryCondition and one exitCondition are required")

    strat.rules_json = rules.model_dump()
    strat.rules_configured = True
    if strat.status == "DRAFT":
        strat.status = "PAUSED"
    db.add(
        AuditLog(
            actor="USER",
            action="STRATEGY_RULES_UPLOADED",
            detail=f"{user.email} configured rules for {strat.name}",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(strat)
    return serialize_strategy(strat)


@router.patch("/{strategy_id}/status")
async def update_strategy_status(
    strategy_id: str,
    body: StrategyStatusUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    res = await db.execute(select(Strategy).where(Strategy.id == strategy_id))
    strat = res.scalar_one_or_none()
    if strat is None:
        raise HTTPException(status_code=404, detail="Strategy not found")

    if body.status in ("ACTIVE", "PAPER") and not strat.rules_configured:
        raise HTTPException(
            status_code=422,
            detail=f"Cannot activate {strat.name}: user-defined entry/exit rules have not been configured.",
        )

    target_env = body.execution_mode or (strat.execution_mode if strat.execution_mode in ("PAPER", "LIVE") else "PAPER")
    if body.status in ("ACTIVE", "PAPER"):
        risk_res = await db.execute(
            select(DailyRiskState).where(
                DailyRiskState.trading_date == date.today(),
                DailyRiskState.execution_env == target_env,
            )
        )
        risk = risk_res.scalar_one_or_none()
        if risk and risk.emergency_shutdown_active:
            raise HTTPException(
                status_code=423,
                detail=f"Blocked by ₹{risk.daily_max_loss_inr} Daily Risk Shutdown: {risk.shutdown_reason}",
            )

    strat.status = body.status
    if body.execution_mode:
        strat.execution_mode = body.execution_mode

    db.add(
        AuditLog(
            actor="USER",
            action="STRATEGY_STATUS_UPDATED",
            detail=f"{user.email} set {strat.name} -> {strat.status} ({strat.execution_mode})",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(strat)
    await ws_manager.broadcast("STRATEGY_STATUS", {"id": strat.id, "status": strat.status})
    return serialize_strategy(strat)


@router.delete("/{strategy_id}")
async def delete_strategy(
    strategy_id: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    res = await db.execute(select(Strategy).where(Strategy.id == strategy_id))
    strat = res.scalar_one_or_none()
    if strat is None:
        raise HTTPException(status_code=404, detail="Strategy not found")
    if strat.is_core_slot:
        raise HTTPException(status_code=400, detail="Core slots (Alpha, Gamma, Theta) cannot be deleted")

    await db.delete(strat)
    db.add(AuditLog(actor="USER", action="STRATEGY_DELETED", detail=f"{user.email} deleted {strat.name}", severity="WARN"))
    await db.commit()
    return {"deleted": True, "id": strategy_id}
