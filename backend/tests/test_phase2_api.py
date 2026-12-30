import os
import pytest
from httpx import ASGITransport, AsyncClient

# Ensure isolated test DB and in-memory Redis before importing app
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///./test_phase2.db"
os.environ["REDIS_URL"] = "memory://"
os.environ["JWT_SECRET_KEY"] = "test-jwt-secret-key-at-least-32-bytes-long"

from app.core.config import get_settings  # noqa: E402
from app.db.redis_state import redis_state  # noqa: E402
from app.db.seed import seed_initial_data  # noqa: E402
from app.db.session import get_engine, get_session_factory, init_db  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(autouse=True)
async def setup_test_db():
    if os.path.exists("test_phase2.db"):
        os.remove("test_phase2.db")
    get_settings.cache_clear()
    await init_db()
    await redis_state.connect()
    factory = get_session_factory()
    async with factory() as session:
        await seed_initial_data(session)
    yield
    await redis_state.close()
    await get_engine().dispose()
    if os.path.exists("test_phase2.db"):
        os.remove("test_phase2.db")


async def get_auth_headers(client: AsyncClient) -> dict[str, str]:
    settings = get_settings()
    resp = await client.post(
        "/api/v1/auth/login",
        json={"email": settings.DEFAULT_OPERATOR_EMAIL, "password": settings.DEFAULT_OPERATOR_PASSWORD},
    )
    assert resp.status_code == 200
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
async def test_health_and_seeded_unconfigured_core_strategies():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        h = await client.get("/api/v1/health")
        assert h.status_code == 200
        assert h.json()["status"] == "HEALTHY"
        assert h.json()["riskDefaults"]["dailyMaxLossInr"] == 800.0
        assert h.json()["sebiCaps"]["maxOrdersPerSecond"] == 9

        s = await client.get("/api/v1/strategies")
        assert s.status_code == 200
        names = {item["code"]: item for item in s.json()}
        assert set(names.keys()) == {"VWAP_PULLBACK", "ONE_HOUR_BREAKOUT"}
        assert names["VWAP_PULLBACK"]["rulesConfigured"] is True


@pytest.mark.asyncio
async def test_vwap_pullback_rule_update_and_status_switch():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await get_auth_headers(client)

        upload = await client.put(
            "/api/v1/strategies/strat-vwap-pullback/rules",
            json={
                "entryConditions": ["9:45-11:30 AM VWAP pullback close > VWAP + vol > 20-avg"],
                "exitConditions": ["SL just beyond VWAP (<= 1% capital)", "Target = SL * 2.5"],
                "instrumentSelection": "NSE Turnover >= ₹50 Cr",
                "expiryPreference": "CUSTOM",
                "optionSidePolicy": "EQUITY_INTRADAY",
                "nakedSellingAllowed": False,
            },
            headers=headers,
        )
        assert upload.status_code == 200
        assert upload.json()["rulesConfigured"] is True

        ok = await client.patch(
            "/api/v1/strategies/strat-vwap-pullback/status",
            json={"status": "PAPER", "execution_mode": "PAPER"},
            headers=headers,
        )
        assert ok.status_code == 200
        assert ok.json()["status"] == "PAPER"


@pytest.mark.asyncio
async def test_encrypted_broker_settings_never_expose_plaintext_secrets():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await get_auth_headers(client)

        save = await client.put(
            "/api/v1/settings/broker",
            json={
                "client_code": "A123456",
                "api_key": "supersecretapikey9999",
                "pin": "4321",
                "totp_secret": "JBSWY3DPEHPK3PXP",
                "static_ipv4": "203.0.113.42",
                "max_ops": 9,
            },
            headers=headers,
        )
        assert save.status_code == 200
        data = save.json()
        assert data["configured"] is True
        assert data["client_code_masked"] == "*****56"
        assert data["api_key_masked"].endswith("9999")
        assert "supersecretapikey9999" not in str(data)
        assert "JBSWY3DPEHPK3PXP" not in str(data)
        assert "4321" not in str(data)


@pytest.mark.asyncio
async def test_risk_shutdown_naked_sell_block_and_isolated_ledgers():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await get_auth_headers(client)

        # 1. Naked SELL must be rejected
        naked = await client.post(
            "/api/v1/orders",
            json={
                "execution_env": "PAPER",
                "strategy_name": "Manual",
                "symbol": "NIFTY12DEC24400CE",
                "side": "SELL",
                "order_type": "LIMIT",
                "quantity": 75,
                "price": 90.0,
                "trade_quality_score": 85,
                "planned_risk_inr": 200.0,
                "is_hedged_spread": False,
            },
            headers=headers,
        )
        assert naked.status_code == 422

        # 2. Valid BUY order in PAPER succeeds and is absent from LIVE
        buy_ok = await client.post(
            "/api/v1/orders",
            json={
                "execution_env": "PAPER",
                "strategy_name": "Alpha",
                "symbol": "NIFTY12DEC24400CE",
                "side": "BUY",
                "order_type": "LIMIT",
                "quantity": 75,
                "price": 90.0,
                "trade_quality_score": 82,
                "planned_risk_inr": 200.0,
            },
            headers=headers,
        )
        assert buy_ok.status_code == 201

        paper_orders = await client.get("/api/v1/orders?env=PAPER")
        live_orders = await client.get("/api/v1/orders?env=LIVE")
        assert any(o["stage"] == "FILLED_SL_ARMED" for o in paper_orders.json())
        assert live_orders.json() == []

        # 3. Duplicate order within 30s is blocked
        dup = await client.post(
            "/api/v1/orders",
            json={
                "execution_env": "PAPER",
                "strategy_name": "Alpha",
                "symbol": "NIFTY12DEC24400CE",
                "side": "BUY",
                "order_type": "LIMIT",
                "quantity": 75,
                "price": 90.0,
                "trade_quality_score": 82,
                "planned_risk_inr": 200.0,
            },
            headers=headers,
        )
        assert dup.status_code == 409

        # 4. Trigger ₹800 emergency shutdown for PAPER; LIVE remains independent
        shut = await client.post(
            "/api/v1/risk/emergency-shutdown?env=PAPER",
            json={"reason": "Daily ₹800 loss threshold breached"},
            headers=headers,
        )
        assert shut.status_code == 200
        assert shut.json()["emergencyShutdownActive"] is True

        blocked = await client.post(
            "/api/v1/orders",
            json={
                "execution_env": "PAPER",
                "strategy_name": "Alpha",
                "symbol": "NIFTY12DEC24450CE",
                "side": "BUY",
                "order_type": "LIMIT",
                "quantity": 75,
                "price": 65.0,
                "trade_quality_score": 88,
                "planned_risk_inr": 150.0,
            },
            headers=headers,
        )
        assert blocked.status_code == 423


@pytest.mark.asyncio
async def test_smartapi_proxy_url_wiring_and_status_snapshot(monkeypatch):
    from app.broker.smartapi_client import smartapi_client

    monkeypatch.setenv("SMARTAPI_PROXY_URL", "http://apexuser:secretpass@13.232.10.20:8888")
    get_settings.cache_clear()
    try:
        client = smartapi_client._build_async_client(timeout=7.5)
        try:
            assert any(getattr(pat, "pattern", "") == "all://" for pat in client._mounts)
        finally:
            await client.aclose()

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as api:
            st = await api.get("/api/v1/broker/status")
            assert st.status_code == 200
            body_text = st.text
            assert st.json()["smartApi"]["proxyEnabled"] is True
            assert "secretpass" not in body_text
            assert "13.232.10.20" not in body_text
    finally:
        monkeypatch.delenv("SMARTAPI_PROXY_URL", raising=False)
        get_settings.cache_clear()
