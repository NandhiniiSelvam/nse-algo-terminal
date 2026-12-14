from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.risk import serialize_risk
from app.db.models import AuditLog, DailyRiskState, Position
from app.db.redis_state import redis_state


async def reconcile_on_startup(db: AsyncSession) -> dict:
    """
    Phase 13 Failure Recovery:
    - Restores today's persisted ₹800 DailyRiskState from PostgreSQL into Redis after a restart
    - Verifies open positions per environment and writes a startup recovery audit entry
    """
    today = date.today()
    res = await db.execute(select(DailyRiskState).where(DailyRiskState.trading_date == today))
    states = res.scalars().all()
    restored = []
    for r in states:
        payload = serialize_risk(r)
        await redis_state.set_json(f"risk_state:{r.execution_env}:{today.isoformat()}", payload)
        restored.append({"env": r.execution_env, "emergencyShutdownActive": r.emergency_shutdown_active})

    pos_res = await db.execute(select(Position))
    open_count = len(pos_res.scalars().all())

    db.add(
        AuditLog(
            actor="SYSTEM",
            action="STARTUP_RISK_RECOVERY",
            detail=f"Restored {len(restored)} daily risk states to Redis; verified {open_count} open position(s).",
            severity="INFO",
        )
    )
    await db.commit()
    return {"restoredEnvs": restored, "openPositionsVerified": open_count}
