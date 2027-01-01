import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1 import v1_router
from app.api.ws import ws_router
from app.broker.scrip_master import scrip_master
from app.core.config import get_settings
from app.db.redis_state import redis_state
from app.db.seed import seed_initial_data
from app.db.session import get_session_factory, init_db
from app.workers.autotrade_scheduler import (
    ensure_live_smartapi_session,
    start_background_scheduler,
    stop_background_scheduler,
)
from app.workers.reconciler import reconcile_on_startup


async def _warm_startup_bg() -> None:
    await asyncio.sleep(2.0)
    try:
        factory = get_session_factory()
        async with factory() as session:
            await ensure_live_smartapi_session(session, force_relogin=False)
    except Exception:
        pass
    try:
        if scrip_master.load_from_cache_if_empty() == 0 or not scrip_master.find_option_contracts("NIFTY", limit=1):
            await scrip_master.refresh_from_angelone()
    except Exception:
        pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db()
    await redis_state.connect()
    scrip_master.load_from_cache_if_empty()
    factory = get_session_factory()
    async with factory() as session:
        await seed_initial_data(session)
        await reconcile_on_startup(session)
    warm_task = asyncio.create_task(_warm_startup_bg())
    start_background_scheduler(interval_seconds=20)
    yield
    if not warm_task.done():
        warm_task.cancel()
    await stop_background_scheduler()
    await redis_state.close()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="APEX NSE Algo Terminal API",
        version="0.2.0",
        description="Backend, PostgreSQL/Redis persistence, ₹800 Risk Engine & JWT Auth (Phase 2).",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=r"^https://([a-zA-Z0-9-]+\.)?(vercel\.app|github\.io)$",
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(v1_router)
    app.include_router(ws_router)

    @app.get("/", include_in_schema=False)
    async def root_status() -> dict:
        return {
            "status": "ok",
            "service": "APEX NSE Algo Terminal API",
            "health": "/api/v1/health",
            "egressIp": "/api/v1/broker/egress-ip",
            "frontendUrl": "https://nandhiniiselvam.github.io/nse-algo-terminal/",
        }

    return app


app = create_app()
