from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.v1.risk import get_or_create_today_risk
from app.db.models import AuditLog, Position, User
from app.db.session import get_db
from app.schemas.domain import ExecutionEnv

router = APIRouter(prefix="/positions", tags=["Positions"])


def serialize_position(p: Position) -> dict:
    return {
        "id": p.id,
        "env": p.execution_env,
        "strategyId": p.strategy_id,
        "strategyName": p.strategy_name,
        "symbol": p.symbol,
        "underlying": p.underlying,
        "optionType": p.option_type,
        "expiry": p.expiry,
        "side": p.side,
        "quantity": p.quantity,
        "lots": p.lots,
        "entryPremium": p.entry_premium,
        "currentPremium": p.current_premium,
        "stopLossPrice": p.stop_loss_price,
        "targetPrice": p.target_price,
        "trailingSlActive": p.trailing_sl_active,
        "plannedRiskInr": p.planned_risk_inr,
        "unrealizedPnlInr": p.unrealized_pnl_inr,
        "exitStatus": p.exit_status,
        "greeks": p.greeks_json,
        "brokerVerified": p.broker_verified,
        "openedAt": p.opened_at.isoformat(),
    }


@router.get("")
async def list_positions(
    env: ExecutionEnv = Query(default="PAPER"),
    db: AsyncSession = Depends(get_db),
) -> List[dict]:
    res = await db.execute(select(Position).where(Position.execution_env == env))
    return [serialize_position(p) for p in res.scalars().all()]


@router.delete("/{position_id}")
async def close_position(
    position_id: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    res = await db.execute(select(Position).where(Position.id == position_id))
    pos = res.scalar_one_or_none()
    if pos is None:
        raise HTTPException(status_code=404, detail="Position not found")

    risk = await get_or_create_today_risk(db, pos.execution_env)  # type: ignore[arg-type]
    risk.open_positions_count = max(0, risk.open_positions_count - 1)
    risk.open_position_exposure_inr = max(0.0, risk.open_position_exposure_inr - pos.planned_risk_inr)
    risk.realized_pnl_inr += pos.unrealized_pnl_inr

    await db.delete(pos)
    db.add(
        AuditLog(
            actor="EXECUTION_ENGINE",
            action="POSITION_CLOSED",
            detail=f"{user.email} closed {pos.symbol} ({pos.execution_env})",
            severity="INFO",
        )
    )
    await db.commit()
    return {"closed": True, "id": position_id}
