from fastapi import APIRouter, Depends
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models import AuditLog, Notification
from app.db.redis_state import redis_state
from app.db.session import get_db

router = APIRouter(tags=["Health & Logs"])


@router.get("/health")
async def health_check(db: AsyncSession = Depends(get_db)) -> dict:
    settings = get_settings()
    db_ok = False
    try:
        await db.execute(text("SELECT 1"))
        db_ok = True
    except Exception:
        db_ok = False

    db_backend = "postgresql" if "postgresql" in settings.DATABASE_URL else "sqlite_dev"
    return {
        "status": "HEALTHY" if db_ok else "DEGRADED",
        "phase": "PHASE_13_COMPLETE",
        "database": {"connected": db_ok, "dialect": db_backend},
        "redis": {"mode": redis_state.mode},
        "sebiCaps": {"maxOrdersPerSecond": settings.ANGELONE_MAX_OPS, "candleRps": settings.ANGELONE_CANDLE_RPS},
        "riskDefaults": {
            "dailyMaxLossInr": settings.CENTRAL_DAILY_MAX_LOSS_INR,
            "initialRiskPerTradeInr": settings.INITIAL_RISK_PER_TRADE_INR,
            "maxConcurrentRiskInr": settings.MAX_CONCURRENT_RISK_INR,
        },
    }


@router.get("/audit-logs")
async def get_audit_logs(limit: int = 50, db: AsyncSession = Depends(get_db)) -> list[dict]:
    res = await db.execute(select(AuditLog).order_by(AuditLog.id.desc()).limit(limit))
    return [
        {
            "id": str(a.id),
            "timestamp": a.timestamp.isoformat(),
            "actor": a.actor,
            "action": a.action,
            "detail": a.detail,
            "severity": a.severity,
        }
        for a in res.scalars().all()
    ]


@router.get("/notifications")
async def get_notifications(limit: int = 50, db: AsyncSession = Depends(get_db)) -> list[dict]:
    res = await db.execute(select(Notification).order_by(Notification.id.desc()).limit(limit))
    return [
        {
            "id": str(n.id),
            "severity": n.severity,
            "category": n.category,
            "title": n.title,
            "message": n.message,
            "read": n.read,
            "timestamp": n.created_at.isoformat(),
        }
        for n in res.scalars().all()
    ]
