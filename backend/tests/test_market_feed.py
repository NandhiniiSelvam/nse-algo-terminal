import os
import pytest
from httpx import ASGITransport, AsyncClient

os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///./test_market_feed.db"
os.environ["REDIS_URL"] = "memory://"
os.environ["JWT_SECRET_KEY"] = "test-jwt-secret-key-at-least-32-bytes-long"

from app.broker.market_feed import (  # noqa: E402
    SYMBOL_REGISTRY,
    normalize_candles_from_angelone,
    normalize_candles_from_yahoo,
)
from app.core.config import get_settings  # noqa: E402
from app.db.redis_state import redis_state  # noqa: E402
from app.db.seed import seed_initial_data  # noqa: E402
from app.db.session import get_engine, get_session_factory, init_db  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(autouse=True)
async def setup_market_db():
    if os.path.exists("test_market_feed.db"):
        os.remove("test_market_feed.db")
    get_settings.cache_clear()
    await init_db()
    await redis_state.connect()
    factory = get_session_factory()
    async with factory() as session:
        await seed_initial_data(session)
    yield
    await redis_state.close()
    await get_engine().dispose()
    if os.path.exists("test_market_feed.db"):
        os.remove("test_market_feed.db")


def test_normalize_yahoo_and_angelone_candles():
    sample_yahoo = {
        "chart": {
            "result": [
                {
                    "timestamp": [1765683900, 1765684800],
                    "indicators": {
                        "quote": [
                            {
                                "open": [2950.0, 2955.5],
                                "high": [2962.0, 2968.0],
                                "low": [2948.0, 2953.0],
                                "close": [2955.5, 2965.0],
                                "volume": [120000, 185000],
                            }
                        ]
                    },
                }
            ]
        }
    }
    yc = normalize_candles_from_yahoo(sample_yahoo)
    assert len(yc) == 2
    assert yc[0]["open"] == 2950.0 and yc[1]["close"] == 2965.0

    angel_rows = [
        ["2026-12-14T09:15:00+05:30", 2950.0, 2962.0, 2948.0, 2955.5, 120000],
        ["2026-12-14T09:30:00+05:30", 2955.5, 2968.0, 2953.0, 2965.0, 185000],
    ]
    ac = normalize_candles_from_angelone(angel_rows)
    assert len(ac) == 2
    assert ac[0]["close"] == 2955.5 and ac[1]["volume"] == 185000


@pytest.mark.asyncio
async def test_market_symbols_and_nifty_sensex_option_chains():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r = await client.get("/api/v1/market/symbols")
        assert r.status_code == 200
        symbols = {x["symbol"] for x in r.json()}
        assert symbols == {"NIFTY 50", "SENSEX"} and len(SYMBOL_REGISTRY) == 2

        # Verify NIFTY (NFO) & SENSEX (BFO) option chain generation
        n_chain = await client.get("/api/v1/market/option-chain?underlying=NIFTY&spot_override=24380")
        assert n_chain.status_code == 200
        nd = n_chain.json()
        assert nd["exchange"] == "NFO" and nd["atmStrike"] == 24400 and len(nd["rows"]) == 11

        s_chain = await client.get("/api/v1/market/option-chain?underlying=SENSEX&spot_override=80450")
        assert s_chain.status_code == 200
        sd = s_chain.json()
        assert sd["exchange"] == "BFO" and sd["lotSize"] == 20 and len(sd["rows"]) == 11


@pytest.mark.asyncio
async def test_smartapi_fetch_respects_one_month_range_window(monkeypatch):
    from datetime import datetime
    from app.broker.market_feed import fetch_real_nse_candles
    from app.broker.smartapi_client import smartapi_client

    captured = {}

    async def mock_fetch_hist(**kwargs):
        captured.update(kwargs)
        return [["2026-12-01T09:15:00+05:30", 80000.0, 80100.0, 79950.0, 80050.0, 1000]]

    async def mock_fetch_ltp(**kwargs):
        return 80125.5

    smartapi_client.session.connected = True
    monkeypatch.setattr(smartapi_client, "fetch_historical_candles", mock_fetch_hist)
    monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_fetch_ltp)
    try:
        res = await fetch_real_nse_candles(symbol="SENSEX", interval="15m", range_window="1mo", angel_api_key="k")
        assert res["source"] == "ANGELONE_SMARTAPI"
        assert res["candles"][-1]["close"] == 80125.5
        assert res["candles"][-1]["high"] == 80125.5
        from_dt = datetime.strptime(captured["fromdate"], "%Y-%m-%d %H:%M")
        to_dt = datetime.strptime(captured["todate"], "%Y-%m-%d %H:%M")
        assert (to_dt - from_dt).days >= 29
    finally:
        smartapi_client.session.connected = False


@pytest.mark.asyncio
async def test_live_quotes_endpoint_fetches_nifty_and_sensex_from_smartapi(monkeypatch):
    from app.broker.market_feed import _LIVE_QUOTES_CACHE
    from app.broker.smartapi_client import smartapi_client

    _LIVE_QUOTES_CACHE["ts"] = 0.0
    _LIVE_QUOTES_CACHE["data"] = None

    async def mock_fetch_ltp(api_key: str, exchange: str, tradingsymbol: str, symboltoken: str) -> float:
        if symboltoken == "99926000":
            return 25480.75
        if symboltoken == "99919000":
            return 82150.25
        return 0.0

    smartapi_client.session.connected = True
    monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_fetch_ltp)
    try:
        from app.broker.market_feed import fetch_live_index_quotes

        q = await fetch_live_index_quotes(angel_api_key="test-key")
        assert q["source"] == "ANGELONE_SMARTAPI"
        assert q["nifty50"] == 25480.75
        assert q["sensex"] == 82150.25
    finally:
        smartapi_client.session.connected = False
        _LIVE_QUOTES_CACHE["ts"] = 0.0
        _LIVE_QUOTES_CACHE["data"] = None
