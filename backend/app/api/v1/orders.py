import hashlib
import uuid
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.v1.risk import get_or_create_today_risk
from app.api.ws import ws_manager
from app.core.config import get_settings
from app.db.models import AuditLog, Order, User
from app.db.redis_state import redis_state
from app.db.session import get_db
from app.schemas.domain import ExecutionEnv, OrderCreateRequest

router = APIRouter(prefix="/orders", tags=["Orders"])


def serialize_order(o: Order) -> dict:
    return {
        "id": o.id,
        "env": o.execution_env,
        "brokerOrderId": o.broker_order_id,
        "strategyName": o.strategy_name,
        "symbol": o.symbol,
        "side": o.side,
        "orderType": o.order_type,
        "quantity": o.quantity,
        "filledQty": o.filled_qty,
        "price": o.price,
        "triggerPrice": o.trigger_price,
        "stage": o.stage,
        "tradeQualityScore": o.trade_quality_score,
        "duplicateGuardHash": o.duplicate_guard_hash,
        "rejectionReason": o.rejection_reason,
        "timestamp": o.created_at.isoformat(),
    }


@router.get("")
async def list_orders(
    env: ExecutionEnv = Query(default="PAPER"),
    db: AsyncSession = Depends(get_db),
) -> List[dict]:
    res = await db.execute(select(Order).where(Order.execution_env == env).order_by(Order.created_at.desc()))
    return [serialize_order(o) for o in res.scalars().all()]


@router.post("", status_code=status.HTTP_201_CREATED)
async def submit_validated_order(
    body: OrderCreateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    settings = get_settings()
    risk = await get_or_create_today_risk(db, body.execution_env)

    guard_raw = f"{body.execution_env}:{body.strategy_name}:{body.symbol}:{body.side}:{body.quantity}"
    guard_hash = "sha256:" + hashlib.sha256(guard_raw.encode("utf-8")).hexdigest()[:16]

    async def record_rejection(reason: str, http_code: int) -> None:
        rej = Order(
            id=f"ord-{uuid.uuid4().hex[:10]}",
            execution_env=body.execution_env,
            broker_order_id="LOCAL-REJECT",
            strategy_id=body.strategy_id,
            strategy_name=body.strategy_name,
            symbol=body.symbol,
            side=body.side,
            order_type=body.order_type,
            quantity=body.quantity,
            filled_qty=0,
            price=body.price,
            trigger_price=body.trigger_price,
            stage="REJECTED",
            trade_quality_score=body.trade_quality_score,
            duplicate_guard_hash=guard_hash,
            rejection_reason=reason,
        )
        db.add(rej)
        db.add(AuditLog(actor="EXECUTION_ENGINE", action="ORDER_REJECTED", detail=reason, severity="WARN"))
        await db.commit()
        raise HTTPException(status_code=http_code, detail=reason)

    # 1. Centralized ₹800 shutdown guard
    if risk.emergency_shutdown_active:
        await record_rejection(f"Daily ₹{risk.daily_max_loss_inr} risk shutdown active for {body.execution_env}.", 423)

    # 2. Naked option selling block
    if body.side == "SELL" and risk.naked_selling_blocked and not body.is_hedged_spread:
        await record_rejection("Naked option selling is disabled by default. Use BUY or Defined-Risk Spread.", 422)

    # 3. Trade Quality Score gate
    if body.trade_quality_score < body.min_quality_threshold:
        await record_rejection(
            f"Trade Quality Score ({body.trade_quality_score}) below minimum threshold ({body.min_quality_threshold}).",
            422,
        )

    # 4. Concurrent planned risk cap
    if risk.open_position_exposure_inr + body.planned_risk_inr > risk.max_concurrent_planned_risk_inr:
        await record_rejection(
            f"Planned exposure ₹{risk.open_position_exposure_inr + body.planned_risk_inr} exceeds max concurrent ₹{risk.max_concurrent_planned_risk_inr}.",
            422,
        )

    # 5. SEBI <10 OPS rate limiter
    ops_ok, ops_count = await redis_state.check_and_consume_ops_slot(
        body.execution_env, max_ops=settings.ANGELONE_MAX_OPS
    )
    if not ops_ok:
        await record_rejection(
            f"SEBI OPS throttle triggered ({ops_count} >= {settings.ANGELONE_MAX_OPS} orders/sec).", 429
        )

    # 6. Duplicate order lock
    if not await redis_state.acquire_duplicate_guard(guard_hash, ttl_seconds=30):
        await record_rejection(f"Duplicate order blocked within 30s window ({guard_hash}).", 409)

    stage = "FILLED_SL_ARMED" if body.execution_env in ("DEMO", "PAPER") else "SUBMITTED_TO_BROKER"
    filled_qty = body.quantity if body.execution_env in ("DEMO", "PAPER") else 0

    order = Order(
        id=f"ord-{uuid.uuid4().hex[:10]}",
        execution_env=body.execution_env,
        broker_order_id=f"{body.execution_env}-{uuid.uuid4().hex[:6].upper()}",
        strategy_id=body.strategy_id,
        strategy_name=body.strategy_name,
        symbol=body.symbol,
        side=body.side,
        order_type=body.order_type,
        quantity=body.quantity,
        filled_qty=filled_qty,
        price=body.price,
        trigger_price=body.trigger_price,
        stage=stage,
        trade_quality_score=body.trade_quality_score,
        duplicate_guard_hash=guard_hash,
    )
    risk.daily_trades_count += 1
    db.add(order)
    db.add(
        AuditLog(
            actor="EXECUTION_ENGINE",
            action="ORDER_VALIDATED",
            detail=f"{user.email} submitted {body.side} {body.quantity} {body.symbol} ({body.execution_env})",
            severity="INFO",
        )
    )
    await db.commit()
    await db.refresh(order)
    payload = serialize_order(order)
    await ws_manager.broadcast("ORDER_UPDATE", payload)
    return payload
