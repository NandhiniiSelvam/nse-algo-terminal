import os
import pytest
from httpx import ASGITransport, AsyncClient

os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///./test_all_engines.db"
os.environ["REDIS_URL"] = "memory://"
os.environ["JWT_SECRET_KEY"] = "test-jwt-secret-key-at-least-32-bytes-long"

from app.broker.scrip_master import scrip_master  # noqa: E402
from app.broker.smartapi_client import generate_totp  # noqa: E402
from app.core.config import get_settings  # noqa: E402
from app.db.redis_state import redis_state  # noqa: E402
from app.db.seed import seed_initial_data  # noqa: E402
from app.db.session import get_engine, get_session_factory, init_db  # noqa: E402
from app.engines.execution_engine import execution_engine  # noqa: E402
from app.engines.options_engine import compute_option_greeks, implied_volatility_bs  # noqa: E402
from app.main import app  # noqa: E402
from app.workers.reconciler import reconcile_on_startup  # noqa: E402


@pytest.fixture(autouse=True)
async def setup_engines_db():
    if os.path.exists("test_all_engines.db"):
        os.remove("test_all_engines.db")
    get_settings.cache_clear()
    await init_db()
    await redis_state.connect()
    factory = get_session_factory()
    async with factory() as session:
        await seed_initial_data(session)
        await reconcile_on_startup(session)
    yield
    await redis_state.close()
    await get_engine().dispose()
    if os.path.exists("test_all_engines.db"):
        os.remove("test_all_engines.db")


def _sample_candles(n: int = 24, start: float = 24250.0, step: float = 6.0):
    candles = []
    price = start
    for i in range(n):
        o = price
        c = price + (step if i % 3 != 0 else -step * 0.4)
        h = max(o, c) + 8.0
        l = min(o, c) - 6.0
        candles.append({"time": 1765251900 + i * 300, "open": o, "high": h, "low": l, "close": c, "volume": 150000 + i * 2500})
        price = c
    return candles


def test_totp_and_black_scholes_greeks_and_iv():
    code = generate_totp("JBSWY3DPEHPK3PXP")
    assert len(code) == 6 and code.isdigit()

    greeks = compute_option_greeks(spot=24380, strike=24400, time_to_expiry_years=3 / 365, iv_annual=0.14, option_type="CE")
    assert 0.35 < greeks["delta"] < 0.60
    assert greeks["theta"] < 0
    assert greeks["vega"] > 0

    iv = implied_volatility_bs(greeks["theoreticalPrice"], spot=24380, strike=24400, time_to_expiry_years=3 / 365, option_type="CE")
    assert abs(iv - 14.0) < 0.25


def test_scrip_master_and_trailing_sl():
    count = scrip_master.load_records(
        [
            {"token": "48205", "symbol": "NIFTY12DEC24400CE", "name": "NIFTY", "exch_seg": "NFO", "instrumenttype": "OPTIDX", "expiry": "12DEC2026"},
            {"token": "99926000", "symbol": "Nifty 50", "name": "NIFTY", "exch_seg": "NSE", "instrumenttype": ""},
        ]
    )
    assert count == 2
    assert len(scrip_master.find_option_contracts("NIFTY")) == 1

    trail = execution_engine.evaluate_trailing_sl(entry_premium=90.0, current_premium=104.0, current_sl=87.0, target_price=112.0)
    assert trail["trailingSlArmed"] is True
    assert trail["newStopLossPrice"] > 90.0


@pytest.mark.asyncio
async def test_full_end_to_end_engines_and_live_2fa_guard():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        settings = get_settings()
        login = await client.post(
            "/api/v1/auth/login",
            json={"email": settings.DEFAULT_OPERATOR_EMAIL, "password": settings.DEFAULT_OPERATOR_PASSWORD},
        )
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

        # 1. Market Intelligence multi-indicator regime detection
        candles = _sample_candles(24)
        intel_resp = await client.post(
            "/api/v1/engines/market-intel",
            json={"candles": candles, "pcr": 1.18, "atm_iv": 13.5, "india_vix": 13.8, "avg_option_spread_pct": 0.28},
        )
        assert intel_resp.status_code == 200
        intel = intel_resp.json()
        assert intel["primaryRegime"] == "TRENDING_BULLISH"
        assert intel["allowNewEntries"] is True
        assert len(intel["indicators"]) == 11

        # 2. Option Chain assembly
        chain_resp = await client.post(
            "/api/v1/engines/options/chain",
            json={
                "spot": 24380,
                "underlying": "NIFTY",
                "expiry": "12-DEC-2026",
                "ticks": [{"token": "48205", "symbol": "NIFTY12DEC24400CE", "strike": 24400, "optionType": "CE", "ltp": 91.2, "bid": 91.0, "ask": 91.3, "oi": 4500000}],
            },
        )
        assert chain_resp.status_code == 200
        assert chain_resp.json()["contracts"][0]["moneyness"] == "ATM"

        # 3. Verify 15m ORB Strategy + Capital Allocation + Auto-Selector + 18-Step Pipeline
        cap_resp = await client.post(
            "/api/v1/engines/capital/allocate",
            json={"available_funds_inr": 100000, "max_utilization_pct": 50},
        )
        assert cap_resp.status_code == 200
        assert cap_resp.json()["safeDeployableCapInr"] == 50000.0

        sel_resp = await client.post(
            "/api/v1/engines/auto-select",
            json={"mode": "CONSERVATIVE", "available_capital_inr": 100000, "market_intel": intel},
        )
        assert sel_resp.status_code == 200
        assert sel_resp.json()["hardDailyLossCapInr"] == 800.0

        pipe_resp = await client.post(
            "/api/v1/engines/execution/validate",
            json={
                "env": "PAPER",
                "strategy_id": "strat-vwap-pullback",
                "contract": {"symbol": "RELIANCE-EQ", "underlying": "NIFTY", "optionType": "CE", "expiry": "INTRADAY", "lotSize": 10, "ltp": 91.2, "spreadPct": 0.28, "oi": 4500000},
                "lots": 1,
                "sl_points": 2.5,
                "target_points": 6.0,
                "quality_score": 82,
            },
        )
        assert pipe_resp.status_code == 200
        assert pipe_resp.json()["approved"] is True
        assert pipe_resp.json()["plannedRiskInr"] == 25.0

        # 4. Backtesting OOS + Walk-Forward + Disclaimer
        bt_resp = await client.post("/api/v1/engines/backtest", json={"candles": candles})
        assert bt_resp.status_code == 200
        assert "disclaimer" in bt_resp.json()

        # 5. Live 2FA confirmation guard & AI Analyst + Leaderboard
        live_bad = await client.post("/api/v1/broker/live-confirm", json={"totp_code": "123456", "acknowledge_risk": False}, headers=headers)
        assert live_bad.status_code == 422

        live_ok = await client.post("/api/v1/broker/live-confirm", json={"totp_code": "123456", "acknowledge_risk": True}, headers=headers)
        assert live_ok.status_code == 200
        assert live_ok.json()["liveConfirmed"] is True

        lb = await client.get("/api/v1/engines/leaderboard")
        assert lb.status_code == 200
        assert len(lb.json()) == 2

        ai = await client.get("/api/v1/engines/ai-analyst?env=PAPER")
        assert ai.status_code == 200
