from fastapi import APIRouter

from app.api.v1 import auth, autotrade, broker, engines, health, market, orders, positions, risk, settings, strategies

v1_router = APIRouter(prefix="/api/v1")


@v1_router.get("", include_in_schema=False)
@v1_router.get("/", include_in_schema=False)
async def api_v1_index() -> dict:
    return {"status": "ok", "version": "v1", "health": "/api/v1/health"}


v1_router.include_router(auth.router)
v1_router.include_router(autotrade.router)
v1_router.include_router(market.router)
v1_router.include_router(broker.router)
v1_router.include_router(strategies.router)
v1_router.include_router(risk.router)
v1_router.include_router(orders.router)
v1_router.include_router(positions.router)
v1_router.include_router(engines.router)
v1_router.include_router(settings.router)
v1_router.include_router(health.router)
