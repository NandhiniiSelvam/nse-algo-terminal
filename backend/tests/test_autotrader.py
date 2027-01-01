import os
import pytest
from httpx import ASGITransport, AsyncClient

os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///./test_autotrader.db"
os.environ["REDIS_URL"] = "memory://"
os.environ["JWT_SECRET_KEY"] = "test-jwt-secret-key-at-least-32-bytes-long"

from app.core.config import get_settings  # noqa: E402
from app.db.redis_state import redis_state  # noqa: E402
from app.db.seed import seed_initial_data  # noqa: E402
from app.db.session import get_engine, get_session_factory, init_db  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(autouse=True)
async def setup_autotrade_db():
    os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///./test_autotrader.db"
    if os.path.exists("test_autotrader.db"):
        os.remove("test_autotrader.db")
    get_settings.cache_clear()
    await init_db()
    await redis_state.connect()
    factory = get_session_factory()
    async with factory() as session:
        await seed_initial_data(session)
    yield
    await redis_state.close()
    await get_engine().dispose()
    if os.path.exists("test_autotrader.db"):
        os.remove("test_autotrader.db")


async def _auth_headers(client: AsyncClient) -> dict[str, str]:
    s = get_settings()
    r = await client.post("/api/v1/auth/login", json={"email": s.DEFAULT_OPERATOR_EMAIL, "password": s.DEFAULT_OPERATOR_PASSWORD})
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _vwap_pullback_candles():
    # Rising session from 09:15 to 10:30, then pullback touching VWAP and closing above with volume surge
    bars = [
        {"timestamp": "2026-12-14 09:15", "open": 1000, "high": 1008, "low": 998, "close": 1005, "volume": 100000},
        {"timestamp": "2026-12-14 09:30", "open": 1005, "high": 1012, "low": 1003, "close": 1010, "volume": 100000},
        {"timestamp": "2026-12-14 09:45", "open": 1010, "high": 1016, "low": 1008, "close": 1014, "volume": 100000},
        {"timestamp": "2026-12-14 10:00", "open": 1014, "high": 1018, "low": 1010, "close": 1012, "volume": 95000},
        {"timestamp": "2026-12-14 10:15", "open": 1012, "high": 1015, "low": 1007, "close": 1011, "volume": 90000},
        {"timestamp": "2026-12-14 10:30", "open": 1011, "high": 1016, "low": 1008, "close": 1015, "volume": 180000},
    ]
    return bars


@pytest.mark.asyncio
async def test_capital_persistence_and_strategy1_vwap_pullback():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await _auth_headers(client)

        # 1. Read default saved capital (10,000) -> meets ₹10,000 strategy requirement
        cap0 = await client.get("/api/v1/autotrade/capital")
        assert cap0.status_code == 200
        assert cap0.json()["saved_capital_inr"] == 10000.0
        assert cap0.json()["required_capital_inr"] == 10000.0
        assert cap0.json()["meets_strategy_requirement"] is True

        # Lower capital to 5,000 (< 10,000 requirement) -> must refuse trade
        await client.put("/api/v1/autotrade/capital", json={"saved_capital_inr": 5000.0}, headers=headers)
        blocked = await client.post(
            "/api/v1/autotrade/run",
            json={
                "symbol": "NIFTY 50",
                "candles": _vwap_pullback_candles(),
                "daily_turnover_inr": 800_000_000.0,
                "major_news_event": False,
                "execution_mode": "PAPER",
            },
        )
        assert blocked.status_code == 200
        assert blocked.json()["trade_valid"] is False
        assert blocked.json()["capital_requirement_met"] is False

        # Update capital to 200,000 (meets requirement) -> Strategy 1 executes (1% risk = ₹2,000)
        cap1 = await client.put("/api/v1/autotrade/capital", json={"saved_capital_inr": 200000.0}, headers=headers)
        assert cap1.status_code == 200
        assert cap1.json()["saved_capital_inr"] == 200000.0
        assert cap1.json()["risk_per_trade_inr"] == 2000.0
        assert cap1.json()["risk_per_trade_1pct_inr"] == 2000.0
        assert cap1.json()["meets_strategy_requirement"] is True

        # 2. Run autotrader on NIFTY 50 -> must use updated 200,000 capital and select Strategy 1 (VWAP Pullback)
        res = await client.post(
            "/api/v1/autotrade/run",
            json={
                "symbol": "NIFTY 50",
                "candles": _vwap_pullback_candles(),
                "daily_turnover_inr": 800_000_000.0,
                "major_news_event": False,
                "execution_mode": "PAPER",
            },
        )
        assert res.status_code == 200
        data = res.json()
        assert data["capital"] == 200000.0
        assert data["strategy_used"] == "VWAP Pullback"
        assert data["risk_per_trade"] == 2000.0
        assert data["direction"] == "BUY"
        assert data["trade_valid"] is True
        assert data["failover_triggered"] is False
        assert data["angel_one_api"]["slManagement"] == "DYNAMIC_VWAP_MODIFY"

        # 3. Verify non-NIFTY/SENSEX symbol is rejected
        rej = await client.post(
            "/api/v1/autotrade/run",
            json={"symbol": "RELIANCE-EQ", "candles": _vwap_pullback_candles(), "execution_mode": "PAPER"},
        )
        assert rej.status_code == 200
        assert rej.json()["trade_valid"] is False
        assert "Only NIFTY 50 and SENSEX" in rej.json()["message"]


@pytest.mark.asyncio
async def test_failover_to_1h_breakout_and_no_valid_trade_today():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Ensure capital meets strategy requirement for breakout test
        await client.put("/api/v1/autotrade/capital", json={"saved_capital_inr": 100000.0})

        # 1. Time after 11:30 AM (12:00) -> Strategy 1 fails over to Strategy 2 (1-Hour Breakout)
        breakout_candles = [
            {"timestamp": "2026-12-14 09:15", "open": 1000, "high": 1012, "low": 996, "close": 1008, "volume": 100000},
            {"timestamp": "2026-12-14 09:30", "open": 1008, "high": 1016, "low": 1004, "close": 1014, "volume": 100000},
            {"timestamp": "2026-12-14 10:00", "open": 1014, "high": 1020, "low": 1010, "close": 1018, "volume": 100000},
            {"timestamp": "2026-12-14 10:30", "open": 1018, "high": 1025, "low": 1016, "close": 1024, "volume": 110000},
            {"timestamp": "2026-12-14 12:00", "open": 1024, "high": 1034, "low": 1022, "close": 1032, "volume": 120000},
        ]
        r2 = await client.post(
            "/api/v1/autotrade/run",
            json={"symbol": "SENSEX", "exchange": "BSE", "symbol_token": "99919000", "candles": breakout_candles, "execution_mode": "PAPER"},
        )
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["strategy_used"] == "1-Hour Breakout"
        assert d2["failover_triggered"] is True
        assert d2["trade_valid"] is True
        assert d2["direction"] == "BUY"
        assert d2["stop_loss"] == round(d2["entry_price"] - 15.0, 2)
        assert d2["target"] == round(d2["entry_price"] + 45.0, 2)

        # 2. Both fail (news event blocks S1, price inside 1h range blocks S2) -> "No valid trade today"
        flat_candles = [
            {"timestamp": "2026-12-14 09:15", "open": 1000, "high": 1025, "low": 990, "close": 1005, "volume": 100000},
            {"timestamp": "2026-12-14 10:00", "open": 1005, "high": 1020, "low": 995, "close": 1008, "volume": 100000},
            {"timestamp": "2026-12-14 12:00", "open": 1008, "high": 1015, "low": 1002, "close": 1010, "volume": 90000},
        ]
        r3 = await client.post(
            "/api/v1/autotrade/run",
            json={"symbol": "SENSEX", "exchange": "BSE", "candles": flat_candles, "major_news_event": True, "execution_mode": "PAPER"},
        )
        assert r3.status_code == 200
        d3 = r3.json()
        assert d3["strategy_used"] == "None"
        assert d3["trade_valid"] is False
        assert d3["message"] == "No valid trade today"

        # 3. Dynamic VWAP modify & 3:15 PM auto square-off endpoints
        mod = await client.post(
            "/api/v1/autotrade/modify-sl-target",
            json={
                "broker_order_id": "AO-123",
                "symbol": "RELIANCE-EQ",
                "quantity": 10,
                "new_sl": 1012.0,
                "new_target": 1030.0,
            },
        )
        assert mod.status_code == 200
        assert mod.json()["status"] == "MODIFIED_OK"

        sq = await client.post("/api/v1/autotrade/square-off", json={"execution_mode": "PAPER", "current_hhmm": "15:15"})
        assert sq.status_code == 200
        assert sq.json()["triggered"] is True


def test_backtest_autotrade_strategy_multi_day():
    from app.strategies.autotrader import IntradayCandle, backtest_autotrade_strategy

    candles = [
        IntradayCandle("2026-12-11 09:15", 24310, 24328, 24298, 24320, 100000),
        IntradayCandle("2026-12-11 09:30", 24320, 24334, 24315, 24325, 100000),
        IntradayCandle("2026-12-11 09:45", 24325, 24348, 24318, 24342, 110000),
        IntradayCandle("2026-12-11 10:00", 24342, 24350, 24326, 24330, 90000),
        IntradayCandle("2026-12-11 10:30", 24330, 24360, 24328, 24355, 180000),
        IntradayCandle("2026-12-11 15:15", 24355, 24395, 24350, 24390, 140000),
    ]
    report = backtest_autotrade_strategy(symbol="NIFTY 50", candles=candles, saved_capital=100000.0)
    assert report["symbol"] == "NIFTY 50"
    assert report["sampleSize"] >= 1
    assert len(report["equityCurve"]) >= 2


@pytest.mark.asyncio
async def test_trading_day_scheduler_every_mode_open_and_autoclose():
    from datetime import datetime, timedelta, timezone
    from app.db.session import get_session_factory
    from app.workers.autotrade_scheduler import run_trading_day_tick

    ist = timezone(timedelta(hours=5, minutes=30))
    weekday_morning = datetime(2026, 12, 14, 10, 30, tzinfo=ist)  # Monday 10:30 IST
    weekday_close = datetime(2026, 12, 14, 15, 16, tzinfo=ist)  # Monday 15:16 IST
    vwap_bars = _vwap_pullback_candles()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 0. With capital 5,000 (< 10,000 requirement), scheduler must skip trades
        await client.put("/api/v1/autotrade/capital", json={"saved_capital_inr": 5000.0})
        factory = get_session_factory()
        async with factory() as db:
            res_low = await run_trading_day_tick(
                db,
                override_mode="PAPER",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": vwap_bars},
            )
            assert res_low["openedCount"] == 0

        # 1. Sync scheduler mode & update capital >= 10,000 via API
        await client.put("/api/v1/autotrade/capital", json={"saved_capital_inr": 100000.0})
        upd = await client.put(
            "/api/v1/autotrade/scheduler/mode",
            json={"active_mode": "PAPER", "auto_trading_enabled": True},
        )
        assert upd.status_code == 200
        assert upd.json()["activeMode"] == "PAPER"

        async with factory() as db:
            # 2. Trading-day tick in PAPER mode opens VWAP Pullback position automatically when auto_approve=True
            res_open = await run_trading_day_tick(
                db,
                override_mode="PAPER",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": vwap_bars},
                auto_approve=True,
            )
            assert res_open["executed"] is True
            assert res_open["openedCount"] >= 1

            # 3. Trading-day tick at 3:16 PM IST closes position automatically
            res_close = await run_trading_day_tick(
                db,
                override_mode="PAPER",
                now_ist=weekday_close,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": vwap_bars},
                auto_approve=True,
            )
            assert res_close["closedCount"] >= 1

            # 4. DEMO mode also takes trades automatically on valid trading-day setups
            res_demo = await run_trading_day_tick(
                db,
                override_mode="DEMO",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": vwap_bars},
                auto_approve=True,
            )
            assert res_demo["executed"] is True
            assert res_demo["mode"] == "DEMO"
            assert res_demo["openedCount"] >= 1

            # 5. LIVE mode refuses to fake fills when Angel One SmartAPI isn't connected
            res_live = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": vwap_bars},
                auto_approve=True,
            )
            assert res_live["openedCount"] == 0
            assert res_live["markets"]["NIFTY 50"]["status"] == "AWAITING_SMARTAPI_AUTH"

        st = await client.get("/api/v1/autotrade/scheduler/status")
        assert st.status_code == 200
        assert "activeMode" in st.json()


@pytest.mark.asyncio
async def test_fetch_broker_balance_syncs_capital(monkeypatch):
    from app.broker.smartapi_client import smartapi_client

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await _auth_headers(client)

        # Before saving Angel One settings, fetch-broker-balance returns 400 honestly
        no_cred = await client.post("/api/v1/autotrade/fetch-broker-balance")
        assert no_cred.status_code == 400

        # Save encrypted broker settings
        await client.put(
            "/api/v1/settings/broker",
            json={
                "client_code": "A12345",
                "api_key": "test-api-key",
                "pin": "1234",
                "totp_secret": "JBSWY3DPEHPK3PXP",
                "static_ipv4": "1.2.3.4",
                "max_ops": 9,
            },
            headers=headers,
        )

        # Mock connected SmartAPI RMS balance fetch
        smartapi_client.session.connected = True
        smartapi_client.session.jwt_token = "mock-jwt"

        async def mock_fetch_funds(api_key: str):
            return {"availablecash": "62500.50", "net": "62500.50"}

        monkeypatch.setattr(smartapi_client, "fetch_funds", mock_fetch_funds)
        res = await client.post("/api/v1/autotrade/fetch-broker-balance")
        assert res.status_code == 200
        body = res.json()
        assert body["fetchedBalanceInr"] == 62500.50
        assert body["saved_capital_inr"] == 62500.50
        assert body["meets_strategy_requirement"] is True

        # Reset mock session state
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None


@pytest.mark.asyncio
async def test_live_option_contract_resolver_and_orderbook_verification(monkeypatch):
    from datetime import date, datetime, timedelta, timezone
    from app.broker.scrip_master import scrip_master
    from app.broker.smartapi_client import smartapi_client
    from app.db.session import get_session_factory
    from app.workers.autotrade_scheduler import run_trading_day_tick

    # Seed sample Angel One OpenAPIScripMaster records (including *100 strike scaling)
    scrip_master.load_records(
        [
            {
                "exch_seg": "NFO",
                "name": "NIFTY",
                "instrumenttype": "OPTIDX",
                "symbol": "NIFTY17DEC261000CE",
                "token": "41001",
                "strike": "100000.000000",  # 1000.0 scaled by 100
                "expiry": "17DEC2026",
                "lotsize": "75",
            },
            {
                "exch_seg": "NFO",
                "name": "NIFTY",
                "instrumenttype": "OPTIDX",
                "symbol": "NIFTY17DEC261000PE",
                "token": "41002",
                "strike": "100000.000000",
                "expiry": "17DEC2026",
                "lotsize": "75",
            },
            {
                "exch_seg": "BFO",
                "name": "SENSEX",
                "instrumenttype": "OPTIDX",
                "symbol": "SENSEX18DEC261000CE",
                "token": "51001",
                "strike": "1000.0",
                "expiry": "18DEC2026",
                "lotsize": "20",
            },
        ],
        source="TEST_MASTER",
    )

    resolved_ce = scrip_master.resolve_atm_option_contract(
        underlying="NIFTY 50",
        spot_price=1015.0,
        option_type="CE",
        today_date=date(2026, 12, 14),
    )
    assert resolved_ce is not None
    assert resolved_ce["symbol"] == "NIFTY17DEC261000CE"
    assert resolved_ce["exchange"] == "NFO"
    assert resolved_ce["strike"] == 1000.0
    assert resolved_ce["lotsize"] == 75

    ist = timezone(timedelta(hours=5, minutes=30))
    weekday_morning = datetime(2026, 12, 14, 10, 30, tzinfo=ist)
    vwap_bars = _vwap_pullback_candles()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await _auth_headers(client)
        await client.put(
            "/api/v1/settings/broker",
            json={
                "client_code": "A12345",
                "api_key": "test-api-key",
                "pin": "1234",
                "totp_secret": "JBSWY3DPEHPK3PXP",
                "static_ipv4": "1.2.3.4",
                "max_ops": 9,
            },
            headers=headers,
        )

        smartapi_client.session.connected = True
        smartapi_client.session.jwt_token = "mock-jwt"

        async def mock_fetch_ltp(api_key: str, exchange: str, tradingsymbol: str, symboltoken: str) -> float:
            return 85.0  # 75 * 85 = ₹6,375 cost for 1 NIFTY lot

        placed_payloads = []

        async def mock_place_order(api_key: str, payload: dict):
            placed_payloads.append(payload)
            return {"status": True, "data": {"orderid": f"ORD-{len(placed_payloads)}"}}

        order_status_mode = {"status": "rejected"}

        async def mock_order_book(api_key: str):
            return [
                {
                    "orderid": "ORD-1",
                    "status": order_status_mode["status"],
                    "averageprice": "86.0",
                    "text": "Insufficient margin" if order_status_mode["status"] == "rejected" else "",
                }
            ]

        monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_fetch_ltp)
        monkeypatch.setattr(smartapi_client, "place_order", mock_place_order)
        monkeypatch.setattr(smartapi_client, "fetch_order_book", mock_order_book)

        factory = get_session_factory()

        # 1. With ₹10,000 capital (2% = ₹200), if daily risk budget remaining is < ₹2/unit (or lotsize 150 -> ₹1.33/unit),
        #    simulate ₹700 prior daily loss so remaining daily risk budget is ₹100 -> safely blocked
        from app.api.v1.risk import get_or_create_today_risk

        async with factory() as db:
            risk = await get_or_create_today_risk(db, "LIVE")
            assert risk.daily_trade_limit == 2
            risk.realized_pnl_inr = -700.0
            await db.commit()
            res_small = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": []},
                auto_approve=True,
            )
            assert res_small["openedCount"] == 0
            assert res_small["markets"]["NIFTY 50"]["status"] == "RISK_TOO_SMALL_FOR_1_LOT"
            risk.realized_pnl_inr = 0.0
            await db.commit()

        # 1b. With ₹10,000 capital and fresh 2% (₹200) risk on SENSEX (20 qty), option SL is ₹10/unit (>= ₹2) and enters cleanly
        placed_payloads.clear()
        sensex_bars = vwap_bars
        async with factory() as db:
            res_sensex = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": [], "SENSEX": sensex_bars},
                auto_approve=True,
            )
            assert res_sensex["markets"]["SENSEX"]["status"] == "LIVE_ORDER_REJECTED"  # Reached placeOrder & checked mock getOrderBook!

        # 1c. Verify max daily_trade_limit = 2 blocks a 3rd entry on the same day
        async with factory() as db:
            risk = await get_or_create_today_risk(db, "LIVE")
            risk.daily_trades_count = 2
            await db.commit()
            res_capped = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": [], "SENSEX": sensex_bars},
                auto_approve=True,
            )
            assert res_capped["openedCount"] == 0
            assert res_capped["markets"]["SENSEX"]["status"] == "DAILY_TRADE_LIMIT_REACHED"
            risk.daily_trades_count = 0
            await db.commit()

        # 2. Raise capital to ₹60,000, but broker rejects order in getOrderBook -> must abort cleanly
        placed_payloads.clear()
        await client.put("/api/v1/autotrade/capital", json={"saved_capital_inr": 60000.0}, headers=headers)
        async with factory() as db:
            res_rej = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": []},
                auto_approve=True,
            )
            assert res_rej["openedCount"] == 0
            assert res_rej["markets"]["NIFTY 50"]["status"] == "LIVE_ORDER_REJECTED"

        # 3. Broker fills entry in getOrderBook -> buys NFO ATM CE, arms protective SL order, verifies tick & cancel before SL exit
        placed_payloads.clear()
        canceled_orders = []
        ltp_state = {"price": 85.0}

        async def mock_fetch_ltp_dynamic(api_key: str, exchange: str, tradingsymbol: str, symboltoken: str) -> float:
            return ltp_state["price"]

        async def mock_cancel_order(api_key: str, order_id: str, variety: str = "STOPLOSS"):
            canceled_orders.append((order_id, variety))
            return {"status": True}

        monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_fetch_ltp_dynamic)
        monkeypatch.setattr(smartapi_client, "cancel_order", mock_cancel_order)
        order_status_mode["status"] = "complete"
        async with factory() as db:
            res_fill = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": []},
                auto_approve=True,
            )
            assert res_fill["openedCount"] == 1
            assert res_fill["markets"]["NIFTY 50"]["contract"] == "NIFTY17DEC261000CE"
            assert res_fill["markets"]["NIFTY 50"]["entryPrice"] == 86.0
            assert len(placed_payloads) == 2
            assert placed_payloads[0]["exchange"] == "NFO"
            assert placed_payloads[0]["transactiontype"] == "BUY"
            assert placed_payloads[1]["variety"] == "STOPLOSS"
            assert placed_payloads[1]["transactiontype"] == "SELL"
            # Verify STOPLOSS_LIMIT uses ₹0.05 tick size and limit price < triggerprice so fast drops fill cleanly
            trig_px = float(placed_payloads[1]["triggerprice"])
            lim_px = float(placed_payloads[1]["price"])
            assert lim_px < trig_px
            assert round(trig_px * 20) == pytest.approx(trig_px * 20)
            assert round(lim_px * 20) == pytest.approx(lim_px * 20)

        # 4. Option drops below SL -> scheduler cancels pending STOPLOSS order before firing MARKET SELL exit
        ltp_state["price"] = 70.0
        async with factory() as db:
            res_sl_exit = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars, "SENSEX": []},
                auto_approve=True,
            )
            assert res_sl_exit["closedCount"] == 1
            assert res_sl_exit["markets"]["NIFTY 50"]["exitReason"] == "SL_HIT"
            assert canceled_orders == [("ORD-2", "STOPLOSS")]
            assert placed_payloads[-1]["transactiontype"] == "SELL"
            assert placed_payloads[-1]["ordertype"] == "MARKET"

        # 5. Re-open a LIVE position on a fresh bar and close it manually via POST /autotrade/scheduler/positions/{id}/close
        ltp_state["price"] = 85.0
        canceled_orders.clear()
        placed_payloads.clear()
        vwap_bars_2 = [*vwap_bars[:-1], {**vwap_bars[-1], "timestamp": "2026-12-14 10:45"}]
        async with factory() as db:
            risk = await get_or_create_today_risk(db, "LIVE")
            risk.realized_pnl_inr = 0.0
            risk.emergency_shutdown_active = False
            await db.commit()
            res_fill2 = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars_2, "SENSEX": []},
                auto_approve=True,
            )
            assert res_fill2["openedCount"] == 1

        st_open = await client.get("/api/v1/autotrade/scheduler/status")
        assert len(st_open.json()["openPositions"]) == 1
        pos_id = st_open.json()["openPositions"][0]["id"]
        ltp_state["price"] = 92.0
        manual_res = await client.post(f"/api/v1/autotrade/scheduler/positions/{pos_id}/close")
        assert manual_res.status_code == 200
        assert manual_res.json()["closed"] is True
        assert manual_res.json()["exitPrice"] == 92.0
        assert manual_res.json()["exitReason"] == "MANUAL_CLOSE_BY_USER"
        assert len(canceled_orders) == 1
        assert placed_payloads[-1]["transactiontype"] == "SELL"
        assert placed_payloads[-1]["ordertype"] == "MARKET"

        # 6. Verify offline default require_trade_approval=False, then toggle Ask-Before-Trade=True & verify SmartAPI sync
        st_def = await client.get("/api/v1/autotrade/scheduler/status")
        assert st_def.json()["requireTradeApproval"] is False
        assert st_def.json()["useFixedSl"] is True
        await client.put(
            "/api/v1/autotrade/scheduler/mode",
            json={
                "active_mode": "LIVE",
                "auto_trading_enabled": True,
                "require_trade_approval": True,
                "use_fixed_sl": True,
            },
        )
        placed_payloads.clear()
        vwap_bars_3 = [*vwap_bars[:-1], {**vwap_bars[-1], "timestamp": "2026-12-14 11:00"}]
        async with factory() as db:
            risk = await get_or_create_today_risk(db, "LIVE")
            risk.daily_trades_count = 0
            risk.realized_pnl_inr = 0.0
            await db.commit()
            res_pending = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars_3, "SENSEX": []},
            )
            assert res_pending["openedCount"] == 0
            assert res_pending["markets"]["NIFTY 50"]["status"] == "PENDING_USER_APPROVAL"
            setup_id = res_pending["markets"]["NIFTY 50"]["setupId"]

        st_pend = await client.get("/api/v1/autotrade/scheduler/status")
        assert len(st_pend.json()["pendingSetups"]) == 1
        assert st_pend.json()["requireTradeApproval"] is True
        assert st_pend.json()["useFixedSl"] is True

        app_res = await client.post(f"/api/v1/autotrade/scheduler/setups/{setup_id}/approve")
        assert app_res.status_code == 200
        assert app_res.json()["status"] == "OPENED"
        fixed_sl_initial = app_res.json()["stopLoss"]

        # Price rises above entry -> Fixed SL must remain unchanged when use_fixed_sl=True
        ltp_state["price"] = 105.0
        async with factory() as db:
            await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_morning,
                candles_by_symbol={"NIFTY 50": vwap_bars_3, "SENSEX": []},
            )

        async def mock_fetch_positions(api_key: str):
            return [
                {
                    "tradingsymbol": "NIFTY17DEC261000CE",
                    "exchange": "NFO",
                    "symboltoken": "41001",
                    "netqty": "75",
                    "buyqty": "75",
                    "sellqty": "0",
                    "buyavgprice": "86.0",
                    "sellavgprice": "0.0",
                    "ltp": "105.0",
                    "realised": "0.0",
                    "unrealised": "1425.0",
                    "pnl": "1425.0",
                },
                {
                    "tradingsymbol": "SENSEX18DEC261000CE",
                    "exchange": "BFO",
                    "symboltoken": "51001",
                    "netqty": "0",
                    "buyqty": "20",
                    "sellqty": "20",
                    "buyavgprice": "200.0",
                    "sellavgprice": "185.0",
                    "ltp": "185.0",
                    "realised": "-300.0",
                    "unrealised": "0.0",
                    "pnl": "-300.0",
                },
            ]

        async def mock_fetch_trade_book(api_key: str):
            return [
                {
                    "orderid": "TB-1",
                    "tradingsymbol": "SENSEX18DEC261000CE",
                    "exchange": "BFO",
                    "transactiontype": "SELL",
                    "filledshares": "20",
                    "fillprice": "185.0",
                    "filltime": "10:12:00",
                    "variety": "STOPLOSS",
                }
            ]

        monkeypatch.setattr(smartapi_client, "fetch_positions", mock_fetch_positions)
        monkeypatch.setattr(smartapi_client, "fetch_trade_book", mock_fetch_trade_book)
        st_sync = await client.get("/api/v1/autotrade/scheduler/status")
        sync_body = st_sync.json()
        assert sync_body["brokerSyncSource"] == "ANGELONE_SMARTAPI"
        assert sync_body["openPositions"][0]["stopLossPrice"] == fixed_sl_initial
        assert sync_body["brokerSummary"]["totalUnrealizedInr"] == 1425.0
        assert sync_body["brokerSummary"]["totalRealizedInr"] == -300.0
        assert sync_body["recentTrades"][0]["entryPrice"] == 200.0
        assert sync_body["recentTrades"][0]["exitPrice"] == 185.0
        assert sync_body["brokerFills"][0]["fillPrice"] == 185.0

        # 7. Immediate SL enforcement inside /scheduler/status when live LTP crosses Fixed SL (does not wait until 3:15 PM)
        canceled_orders.clear()
        placed_payloads.clear()
        ltp_state["price"] = round(fixed_sl_initial - 1.0, 2)
        st_sl_now = await client.get("/api/v1/autotrade/scheduler/status")
        assert st_sl_now.status_code == 200
        sl_body = st_sl_now.json()
        assert len(sl_body["openPositions"]) == 0
        assert any(t["exitReason"] == "SL_HIT" for t in sl_body["recentTrades"])
        assert len(canceled_orders) == 1
        assert placed_payloads[-1]["transactiontype"] == "SELL"
        assert placed_payloads[-1]["ordertype"] == "MARKET"

        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        scrip_master.load_records([], source="UNLOADED")


def test_neon_database_url_normalization(monkeypatch):
    monkeypatch.setenv(
        "DATABASE_URL",
        "psql 'postgresql://user:pass@ep-cool-pooler.us-west-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require'",
    )
    get_settings.cache_clear()
    resolved = get_settings().resolved_database_url
    assert resolved.startswith("postgresql+asyncpg://user:pass@ep-cool-pooler.us-west-2.aws.neon.tech/neondb")
    assert "channel_binding" not in resolved
    assert "ssl=require" in resolved
    monkeypatch.delenv("DATABASE_URL", raising=False)
    get_settings.cache_clear()


def test_backtest_breakout_only_strategy_mode():
    from app.strategies.autotrader import IntradayCandle, backtest_autotrade_strategy

    candles = [
        IntradayCandle("2026-12-14 09:15", 1000, 1012, 996, 1008, 100000),
        IntradayCandle("2026-12-14 09:30", 1008, 1016, 1004, 1014, 100000),
        IntradayCandle("2026-12-14 10:00", 1014, 1020, 1010, 1018, 100000),
        IntradayCandle("2026-12-14 10:30", 1018, 1025, 1016, 1024, 110000),
        IntradayCandle("2026-12-14 12:00", 1024, 1034, 1022, 1032, 120000),
        IntradayCandle("2026-12-14 15:15", 1032, 1065, 1030, 1062, 130000),
    ]
    report = backtest_autotrade_strategy(
        symbol="SENSEX",
        candles=candles,
        saved_capital=100000.0,
        strategy_mode="BREAKOUT_ONLY",
    )
    assert report["sampleSize"] == 1
    assert report["trades"][0]["strategy"] == "1-Hour Breakout"


@pytest.mark.asyncio
async def test_arm_next_trade_on_setup_waits_then_auto_enters_with_fixed_sl(tmp_path):
    """When user asks to take trade if setup comes, engine stays armed without forcing a bad trade and auto-enters on next valid setup with Fixed SL."""
    from datetime import datetime, timedelta, timezone

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.db.models import Base, UserCapitalConfig
    from app.workers.autotrade_scheduler import (
        IST,
        arm_next_trade_on_setup,
        get_or_create_scheduler_config,
        run_trading_day_tick,
    )

    db_url = f"sqlite+aiosqlite:///{tmp_path / 'arm_next_test.db'}"
    engine = create_async_engine(db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    weekday_morning = datetime(2026, 12, 14, 10, 35, tzinfo=IST)

    no_setup_bars = [
        {"timestamp": "2026-12-14 09:15", "open": 1000, "high": 1010, "low": 990, "close": 1000, "volume": 100000},
        {"timestamp": "2026-12-14 09:30", "open": 1000, "high": 1004, "low": 996, "close": 1000, "volume": 100000},
        {"timestamp": "2026-12-14 10:30", "open": 1000, "high": 1002, "low": 998, "close": 1000, "volume": 100000},
    ]
    valid_vwap_bars = [
        {"timestamp": "2026-12-14 09:15", "open": 1000, "high": 1008, "low": 998, "close": 1005, "volume": 100000},
        {"timestamp": "2026-12-14 09:30", "open": 1005, "high": 1015, "low": 1004, "close": 1012, "volume": 100000},
        {"timestamp": "2026-12-14 09:45", "open": 1012, "high": 1020, "low": 1010, "close": 1018, "volume": 100000},
        {"timestamp": "2026-12-14 10:00", "open": 1018, "high": 1024, "low": 1015, "close": 1022, "volume": 100000},
        {"timestamp": "2026-12-14 10:15", "open": 1022, "high": 1026, "low": 1011, "close": 1014, "volume": 110000},
        {"timestamp": "2026-12-14 10:35", "open": 1014, "high": 1021, "low": 1012, "close": 1019, "volume": 120000},
    ]

    async with factory() as db:
        cfg = await get_or_create_scheduler_config(db)
        cfg.active_mode = "PAPER"
        cfg.require_trade_approval = True
        cfg.use_fixed_sl = False
        cfg.auto_trading_enabled = False
        db.add(UserCapitalConfig(user_email="desk@apex-nse.in", saved_capital_inr=50000.0))
        await db.commit()

        # 1. Arm when NO setup matches right now -> must stay armed & NOT force a trade
        arm_res = await arm_next_trade_on_setup(
            db,
            underlying="NIFTY",
            now_ist=weekday_morning,
            candles_by_symbol={"NIFTY 50": no_setup_bars, "SENSEX": no_setup_bars},
            ignore_market_hours=True,
        )
        assert arm_res["armed"] is True
        assert arm_res["openedNow"] is False
        assert arm_res["status"] == "ARMED_WAITING_FOR_SETUP"
        assert arm_res["requireTradeApproval"] is False
        assert arm_res["useFixedSl"] is True

        # 2. Next tick when valid VWAP Pullback setup triggers -> opens automatically with Fixed SL (trailing=False)
        tick_res = await run_trading_day_tick(
            db,
            override_mode="PAPER",
            now_ist=weekday_morning,
            candles_by_symbol={"NIFTY 50": valid_vwap_bars, "SENSEX": []},
            ignore_market_hours=True,
        )
        assert tick_res["openedCount"] == 1
        assert tick_res["markets"]["NIFTY 50"]["status"] == "OPENED"

        from sqlalchemy import select
        from app.db.models import Position

        pos = (await db.execute(select(Position))).scalar_one()
        assert pos.trailing_sl_active is False

    await engine.dispose()


@pytest.mark.asyncio
async def test_smartapi_session_persists_hydrates_and_auto_reauths_on_expired_token(monkeypatch):
    """
    Verifies SmartAPI never stays disconnected:
    1. TOTP login persists encrypted JWT in BrokerCredential.
    2. Wiping in-memory session (Render restart/sleep) + calling GET /broker/status hydrates from DB without re-login.
    3. An 'Invalid Token' error mid-session triggers automatic TOTP re-login and retries the broker call seamlessly.
    """
    from datetime import datetime, timezone

    from sqlalchemy import select

    from app.broker.smartapi_client import smartapi_client
    from app.core.security import decrypt_secret
    from app.db.models import BrokerCredential
    from app.db.session import get_session_factory

    await init_db()
    smartapi_client.session.connected = False
    smartapi_client.session.jwt_token = None
    smartapi_client.session.last_login_at = None

    login_calls = {"count": 0}
    rms_calls = {"count": 0}

    async def mock_auth(client_code: str, api_key: str, pin: str, totp_secret: str, static_ipv4: str):
        login_calls["count"] += 1
        smartapi_client.session.connected = True
        smartapi_client.session.client_code_masked = f"***{client_code[-2:]}"
        smartapi_client.session.jwt_token = f"jwt-token-{login_calls['count']}"
        smartapi_client.session.refresh_token = f"ref-token-{login_calls['count']}"
        smartapi_client.session.feed_token = f"feed-token-{login_calls['count']}"
        smartapi_client.session.static_ipv4 = static_ipv4
        smartapi_client.session.last_login_at = datetime.now(timezone.utc).isoformat()
        return {"connected": True, "clientCodeMasked": smartapi_client.session.client_code_masked}

    monkeypatch.setattr(smartapi_client, "authenticate_with_totp", mock_auth)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        headers = await _auth_headers(client)
        await client.put(
            "/api/v1/settings/broker",
            json={
                "client_code": "A99988",
                "api_key": "perm-api-key",
                "pin": "4321",
                "totp_secret": "JBSWY3DPEHPK3PXP",
                "static_ipv4": "13.127.24.29",
                "max_ops": 9,
            },
            headers=headers,
        )

        # 1. Connect once -> saves encrypted JWT into DB
        conn = await client.post("/api/v1/broker/connect", headers=headers)
        assert conn.status_code == 200
        assert login_calls["count"] == 1

        factory = get_session_factory()
        async with factory() as db:
            cred = (await db.execute(select(BrokerCredential))).scalar_one()
            assert decrypt_secret(cred.jwt_token_enc) == "jwt-token-1"

        # 2. Simulate Render sleep/restart by wiping in-memory session; /broker/status hydrates from DB without hitting login again
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        smartapi_client.session.last_login_at = None

        st = await client.get("/api/v1/broker/status")
        assert st.status_code == 200
        assert st.json()["smartApi"]["connected"] is True
        assert smartapi_client.session.jwt_token == "jwt-token-1"
        assert login_calls["count"] == 1

        # 3. Simulate Angel One returning 'Invalid Token' mid-day -> auto-reauths via TOTP & retries fetch_funds transparently
        class _FakeResp:
            def __init__(self, payload: dict, status_code: int = 200):
                self._payload = payload
                self.status_code = status_code
                self.text = ""

            def json(self):
                return self._payload

        class _FakeHttpClient:
            def __init__(self, *args, **kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

            async def get(self, url: str, headers: dict):
                rms_calls["count"] += 1
                if rms_calls["count"] == 1:
                    return _FakeResp({"status": False, "errorcode": "AG8001", "message": "Invalid Token"})
                assert headers.get("Authorization") == "Bearer jwt-token-2"
                return _FakeResp({"status": True, "data": {"availablecash": "10000.0"}})

        monkeypatch.setattr(smartapi_client, "_build_async_client", lambda timeout=10.0: _FakeHttpClient())
        funds = await smartapi_client.fetch_funds("perm-api-key")
        assert funds["availablecash"] == "10000.0"
        assert login_calls["count"] == 2
        assert rms_calls["count"] == 2

        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        smartapi_client.session.last_login_at = None


@pytest.mark.asyncio
async def test_approve_market_signal_opens_and_closes_strictly_on_target_or_sl(tmp_path):
    """Approving a ready setup (e.g. 1-Hour Breakout Ready) opens with trailing_sl_active=False and closes on Target OR SL."""
    from datetime import datetime

    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.db.models import Base, Position, Trade, UserCapitalConfig
    from app.workers.autotrade_scheduler import (
        IST,
        execute_approved_market_signal,
        get_or_create_scheduler_config,
        run_trading_day_tick,
    )

    db_url = f"sqlite+aiosqlite:///{tmp_path / 'approve_signal_test.db'}"
    engine = create_async_engine(db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    weekday_morning = datetime(2026, 12, 14, 12, 30, tzinfo=IST)
    breakout_bars = [
        {"timestamp": "2026-12-14 09:15", "open": 25200, "high": 25210, "low": 25190, "close": 25205, "volume": 100000},
        {"timestamp": "2026-12-14 09:45", "open": 25205, "high": 25212, "low": 25195, "close": 25208, "volume": 100000},
        {"timestamp": "2026-12-14 10:15", "open": 25208, "high": 25215, "low": 25198, "close": 25210, "volume": 100000},
        {"timestamp": "2026-12-14 10:30", "open": 25210, "high": 25216, "low": 25202, "close": 25214, "volume": 110000},
        {"timestamp": "2026-12-14 12:30", "open": 25214, "high": 25220, "low": 25212, "close": 25216.8, "volume": 125000},
    ]

    async with factory() as db:
        cfg = await get_or_create_scheduler_config(db)
        cfg.active_mode = "PAPER"
        db.add(UserCapitalConfig(user_email="desk@apex-nse.in", saved_capital_inr=50000.0))
        await db.commit()

        opened = await execute_approved_market_signal(
            db,
            symbol="NIFTY 50",
            timeframe="5m",
            now_ist=weekday_morning,
            candles_override=breakout_bars,
            ignore_market_hours=True,
        )
        assert opened["status"] == "OPENED"
        assert opened["strategy"] == "1-Hour Breakout"

        pos = (await db.execute(select(Position))).scalar_one()
        assert pos.trailing_sl_active is False
        target_px = pos.target_price

        # Market hits Target -> must close cleanly at TARGET_HIT
        target_bars = [*breakout_bars, {**breakout_bars[-1], "timestamp": "2026-12-14 12:35", "close": target_px + 1.0}]
        tick_tgt = await run_trading_day_tick(
            db,
            override_mode="PAPER",
            now_ist=weekday_morning,
            candles_by_symbol={"NIFTY 50": target_bars, "SENSEX": []},
            ignore_market_hours=True,
        )
        assert tick_tgt["closedCount"] == 1
        assert tick_tgt["markets"]["NIFTY 50"]["exitReason"] == "TARGET_HIT"
        assert (await db.execute(select(Position))).scalar_one_or_none() is None
        tr = (await db.execute(select(Trade))).scalar_one()
        assert tr.exit_reason == "TARGET_HIT"

    await engine.dispose()


@pytest.mark.asyncio
async def test_manual_approve_overrides_zero_remaining_risk_budget_and_closes_only_on_sl_or_target(monkeypatch, tmp_path):
    """Manual Approve & Take Trade succeeds even with remaining budget ₹0 and 65-qty lot, and exits strictly at Target/SL."""
    from datetime import datetime

    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.api.v1.risk import get_or_create_today_risk
    from app.broker.scrip_master import scrip_master
    from app.broker.smartapi_client import smartapi_client
    from app.core.security import encrypt_secret
    from app.db.models import Base, BrokerCredential, Position, Trade, User, UserCapitalConfig
    from app.workers.autotrade_scheduler import (
        IST,
        execute_approved_market_signal,
        get_or_create_scheduler_config,
        run_trading_day_tick,
    )

    scrip_master.load_records(
        [
            {
                "exch_seg": "NFO",
                "name": "NIFTY",
                "instrumenttype": "OPTIDX",
                "symbol": "NIFTY31DEC2625200CE",
                "token": "61001",
                "strike": "2520000.000000",
                "expiry": "31DEC2026",
                "lotsize": "65",
            }
        ],
        source="TEST_65",
    )
    smartapi_client.session.connected = True
    smartapi_client.session.jwt_token = "mock-jwt-override"

    ltp_state = {"price": 120.0}
    placed_orders = []

    async def mock_fetch_ltp(api_key: str, exchange: str, tradingsymbol: str, symboltoken: str) -> float:
        return ltp_state["price"]

    async def mock_place_order(api_key: str, payload: dict):
        placed_orders.append(payload)
        return {"status": True, "data": {"orderid": f"OVR-{len(placed_orders)}"}}

    async def mock_order_book(api_key: str):
        return [{"orderid": "OVR-1", "status": "complete", "averageprice": "120.0", "text": ""}]

    async def mock_cancel_order(api_key: str, order_id: str, variety: str = "STOPLOSS"):
        return {"status": True}

    async def mock_positions(api_key: str):
        return []

    monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_fetch_ltp)
    monkeypatch.setattr(smartapi_client, "place_order", mock_place_order)
    monkeypatch.setattr(smartapi_client, "fetch_order_book", mock_order_book)
    monkeypatch.setattr(smartapi_client, "cancel_order", mock_cancel_order)
    monkeypatch.setattr(smartapi_client, "fetch_positions", mock_positions)

    db_url = f"sqlite+aiosqlite:///{tmp_path / 'manual_override_65.db'}"
    engine = create_async_engine(db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    weekday_day = datetime(2026, 12, 31, 13, 25, tzinfo=IST)
    breakout_bars = [
        {"timestamp": "2026-12-31 09:15", "open": 25200, "high": 25210, "low": 25190, "close": 25205, "volume": 100000},
        {"timestamp": "2026-12-31 09:45", "open": 25205, "high": 25212, "low": 25195, "close": 25208, "volume": 100000},
        {"timestamp": "2026-12-31 10:15", "open": 25208, "high": 25215, "low": 25198, "close": 25210, "volume": 100000},
        {"timestamp": "2026-12-31 10:30", "open": 25210, "high": 25216, "low": 25202, "close": 25214, "volume": 110000},
        {"timestamp": "2026-12-31 13:20", "open": 25214, "high": 25220, "low": 25212, "close": 25216.8, "volume": 125000},
    ]

    try:
        async with factory() as db:
            cfg = await get_or_create_scheduler_config(db)
            cfg.active_mode = "LIVE"
            u = User(email="desk@apex-nse.in", password_hash="x", role="operator", is_active=True)
            db.add(u)
            await db.flush()
            db.add(
                BrokerCredential(
                    user_id=u.id,
                    client_code_enc=encrypt_secret("A12345"),
                    api_key_enc=encrypt_secret("test-api-key"),
                    pin_enc=encrypt_secret("1234"),
                    totp_secret_enc=encrypt_secret("JBSWY3DPEHPK3PXP"),
                    static_ipv4="13.127.24.29",
                )
            )
            db.add(UserCapitalConfig(user_email="desk@apex-nse.in", saved_capital_inr=10000.0))
            risk = await get_or_create_today_risk(db, "LIVE")
            risk.realized_pnl_inr = -800.0
            risk.emergency_shutdown_active = True
            risk.daily_trades_count = 2
            await db.commit()

            opened = await execute_approved_market_signal(
                db,
                symbol="NIFTY 50",
                timeframe="5m",
                now_ist=weekday_day,
                candles_override=breakout_bars,
                ignore_market_hours=True,
            )
            assert opened["status"] == "OPENED"
            assert opened["quantity"] == 65
            assert opened["stopLoss"] == 102.0  # 120 - 18 (15% of 120)
            assert opened["target"] == 174.0  # 120 + 18*3.0 (1:3 RR)

            # Mid-trade small fluctuation: must stay OPEN despite prior -₹800 daily loss
            ltp_state["price"] = 115.0
            mid_tick = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_day,
                candles_by_symbol={"NIFTY 50": breakout_bars, "SENSEX": []},
                ignore_market_hours=True,
            )
            assert mid_tick["closedCount"] == 0
            assert (await db.execute(select(Position))).scalar_one() is not None

            # Hits SL -> closes strictly as SL_HIT
            ltp_state["price"] = 101.0
            sl_tick = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=weekday_day,
                candles_by_symbol={"NIFTY 50": breakout_bars, "SENSEX": []},
                ignore_market_hours=True,
            )
            assert sl_tick["closedCount"] == 1
            assert sl_tick["markets"]["NIFTY 50"]["exitReason"] == "SL_HIT"
            assert (await db.execute(select(Trade))).scalar_one().exit_reason == "SL_HIT"
    finally:
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        scrip_master.load_records([], source="UNLOADED")
        await engine.dispose()


@pytest.mark.asyncio
async def test_authenticate_with_totp_retries_once_on_read_timeout(monkeypatch):
    """If SmartAPI/Lightsail proxy raises a transient ReadTimeout on login, authenticate_with_totp retries automatically."""
    import httpx

    from app.broker.smartapi_client import smartapi_client

    attempts = {"count": 0}

    class _FakeResp:
        status_code = 200
        text = ""

        def json(self):
            return {
                "status": True,
                "data": {"jwtToken": "retry-jwt", "refreshToken": "retry-ref", "feedToken": "retry-feed"},
            }

    class _RetryHttpClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url: str, json: dict, headers: dict):
            attempts["count"] += 1
            if attempts["count"] == 1:
                raise httpx.ReadTimeout("Transient proxy/SmartAPI timeout")
            return _FakeResp()

    monkeypatch.setattr(smartapi_client, "_build_async_client", lambda timeout=10.0: _RetryHttpClient())
    try:
        res = await smartapi_client.authenticate_with_totp(
            client_code="A12345",
            api_key="test-key",
            pin="1234",
            totp_secret="JBSWY3DPEHPK3PXP",
            static_ipv4="16.4.206.20",
        )
        assert res["connected"] is True
        assert smartapi_client.session.jwt_token == "retry-jwt"
        assert attempts["count"] == 2
    finally:
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None


def test_generate_totp_handles_otpauth_uri_and_rejects_6digit_code():
    from app.broker.smartapi_client import generate_totp

    code_plain = generate_totp("JBSWY3DPEHPK3PXP")
    code_uri = generate_totp("otpauth://totp/AngelOne:A12345?secret=jbsw-y3dp-ehpk-3pxp&issuer=AngelOne")
    assert len(code_plain) == 6 and code_plain.isdigit()
    assert code_uri == code_plain

    with pytest.raises(ValueError, match="not the 6-digit OTP"):
        generate_totp("123456")


@pytest.mark.asyncio
async def test_spot_zero_volume_vwap_and_otm_fallback_within_10k(monkeypatch, tmp_path):
    """
    Verifies two fixes for ₹10,000 LIVE accounts:
    1. Index candles with volume=0 (real NSE/BSE spot feed) trigger VWAP Pullback instead of failing volume<=1 check.
    2. When exact ATM option 1-lot exceeds ₹10,000, scheduler automatically steps outward to nearest affordable OTM strike.
    """
    from datetime import datetime

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.broker.scrip_master import scrip_master
    from app.broker.smartapi_client import smartapi_client
    from app.core.security import encrypt_secret
    from app.db.models import Base, BrokerCredential, User, UserCapitalConfig
    from app.workers.autotrade_scheduler import IST, get_or_create_scheduler_config, run_trading_day_tick

    scrip_master.load_records(
        [
            {
                "exch_seg": "BFO",
                "name": "SENSEX",
                "instrumenttype": "OPTIDX",
                "symbol": "SENSEX07JAN2784000CE",
                "token": "71001",
                "strike": "84000.0",
                "expiry": "07JAN2027",
                "lotsize": "20",
            },
            {
                "exch_seg": "BFO",
                "name": "SENSEX",
                "instrumenttype": "OPTIDX",
                "symbol": "SENSEX07JAN2784400CE",
                "token": "71002",
                "strike": "84400.0",
                "expiry": "07JAN2027",
                "lotsize": "20",
            },
        ],
        source="TEST_OTM",
    )
    smartapi_client.session.connected = True
    smartapi_client.session.jwt_token = "mock-jwt-otm"

    async def mock_fetch_ltp(api_key: str, exchange: str, tradingsymbol: str, symboltoken: str) -> float:
        # ATM 84000CE = ₹650 (₹13,000 > ₹10k); OTM 84400CE = ₹320 (₹6,400 <= ₹10k)
        return 650.0 if "84000" in tradingsymbol else 320.0

    placed_orders = []

    async def mock_place_order(api_key: str, payload: dict):
        placed_orders.append(payload)
        return {"status": True, "data": {"orderid": f"OTM-{len(placed_orders)}"}}

    async def mock_order_book(api_key: str):
        return [{"orderid": "OTM-1", "status": "complete", "averageprice": "320.0", "text": ""}]

    monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_fetch_ltp)
    monkeypatch.setattr(smartapi_client, "place_order", mock_place_order)
    monkeypatch.setattr(smartapi_client, "fetch_order_book", mock_order_book)

    db_url = f"sqlite+aiosqlite:///{tmp_path / 'spot_otm_10k.db'}"
    engine = create_async_engine(db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    morning = datetime(2027, 1, 1, 10, 45, tzinfo=IST)
    zero_vol_vwap_bars = [
        {"timestamp": "2027-01-01 09:15", "open": 83900, "high": 83980, "low": 83850, "close": 83950, "volume": 0},
        {"timestamp": "2027-01-01 09:30", "open": 83950, "high": 84050, "low": 83920, "close": 84020, "volume": 0},
        {"timestamp": "2027-01-01 09:45", "open": 84020, "high": 84120, "low": 84000, "close": 84090, "volume": 0},
        {"timestamp": "2027-01-01 10:15", "open": 84090, "high": 84140, "low": 83960, "close": 84010, "volume": 0},
        {"timestamp": "2027-01-01 10:45", "open": 84010, "high": 84100, "low": 83970, "close": 84060, "volume": 0},
    ]

    try:
        async with factory() as db:
            cfg = await get_or_create_scheduler_config(db)
            cfg.active_mode = "LIVE"
            cfg.require_trade_approval = False
            u = User(email="desk@apex-nse.in", password_hash="x", role="operator", is_active=True)
            db.add(u)
            await db.flush()
            db.add(
                BrokerCredential(
                    user_id=u.id,
                    client_code_enc=encrypt_secret("A12345"),
                    api_key_enc=encrypt_secret("test-api-key"),
                    pin_enc=encrypt_secret("1234"),
                    totp_secret_enc=encrypt_secret("JBSWY3DPEHPK3PXP"),
                    static_ipv4="16.4.206.20",
                )
            )
            db.add(UserCapitalConfig(user_email="desk@apex-nse.in", saved_capital_inr=10000.0))
            await db.commit()

            tick_res = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=morning,
                candles_by_symbol={"NIFTY 50": [], "SENSEX": zero_vol_vwap_bars},
                ignore_market_hours=True,
            )
            assert tick_res["openedCount"] == 1
            assert tick_res["markets"]["SENSEX"]["status"] == "OPENED"
            assert tick_res["markets"]["SENSEX"]["contract"] == "SENSEX07JAN2784400CE"
            assert tick_res["markets"]["SENSEX"]["stopLoss"] == 315.0  # ₹5/pt SL (1% = ₹100 on 20 qty)
            assert tick_res["markets"]["SENSEX"]["target"] == 335.0    # ₹15/pt Target (1:3 RR = +₹300)
    finally:
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        scrip_master.load_records([], source="UNLOADED")
        await engine.dispose()


@pytest.mark.asyncio
async def test_premarket_morning_totp_autologin_and_env_provisioning(monkeypatch, tmp_path):
    """
    Verifies zero-manual-typing morning TOTP login before market open (08:45–09:45 IST)
    and optional env-based BrokerCredential auto-provisioning.
    """
    from datetime import datetime

    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.broker.smartapi_client import smartapi_client
    from app.db.models import Base, BrokerCredential, User
    from app.workers.autotrade_scheduler import IST, get_or_create_scheduler_config, run_trading_day_tick

    monkeypatch.setenv("ANGELONE_CLIENT_CODE", "ENV999")
    monkeypatch.setenv("ANGELONE_API_KEY", "env-api-key")
    monkeypatch.setenv("ANGELONE_PIN", "4321")
    monkeypatch.setenv("ANGELONE_TOTP_SECRET", "JBSWY3DPEHPK3PXP")
    monkeypatch.setenv("ANGELONE_STATIC_IPV4", "16.4.206.20")
    get_settings.cache_clear()

    login_calls = []

    async def mock_auth(client_code: str, api_key: str, pin: str, totp_secret: str, static_ipv4: str = ""):
        login_calls.append((client_code, api_key, totp_secret, static_ipv4))
        smartapi_client.session.connected = True
        smartapi_client.session.jwt_token = "morning-jwt"
        smartapi_client.session.refresh_token = "morning-ref"
        smartapi_client.session.feed_token = "morning-feed"
        return {"connected": True, "apiKey": api_key}

    monkeypatch.setattr(smartapi_client, "authenticate_with_totp", mock_auth)
    smartapi_client.session.connected = False
    smartapi_client.session.jwt_token = None

    db_url = f"sqlite+aiosqlite:///{tmp_path / 'premarket_totp.db'}"
    engine = create_async_engine(db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    premarket_ist = datetime(2027, 1, 1, 8, 55, tzinfo=IST)  # Friday 08:55 IST (weekday)
    try:
        async with factory() as db:
            db.add(User(email=get_settings().DEFAULT_OPERATOR_EMAIL, password_hash="x", role="operator", is_active=True))
            await db.flush()
            cfg = await get_or_create_scheduler_config(db)
            cfg.active_mode = "LIVE"
            await db.commit()

            res = await run_trading_day_tick(
                db,
                override_mode="LIVE",
                now_ist=premarket_ist,
                ignore_market_hours=False,
            )
            assert res["executed"] is False
            assert "Pre-market auto-TOTP login active" in res["reason"]
            assert len(login_calls) == 1
            assert login_calls[0][0] == "ENV999"
            assert login_calls[0][2] == "JBSWY3DPEHPK3PXP"

            cred = (await db.execute(select(BrokerCredential).limit(1))).scalar_one()
            assert cred.session_last_login_at is not None
    finally:
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        get_settings.cache_clear()
        await engine.dispose()


@pytest.mark.asyncio
async def test_build_live_status_surfaces_smartapi_fills_and_local_db_fallback(monkeypatch, tmp_path):
    """
    Verifies live trades show up reliably even when SmartAPI getPosition() lags/returns empty:
    1. Synthesizes open & closed NIFTY/SENSEX trades from TradeBook / OrderBook fills.
    2. Retains active local DB positions when not yet present or flat in SmartAPI positions.
    """
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.broker.scrip_master import scrip_master
    from app.broker.smartapi_client import smartapi_client
    from app.core.security import encrypt_secret
    from app.db.models import Base, BrokerCredential, Position, User
    from app.workers.autotrade_scheduler import build_live_scheduler_status, get_or_create_scheduler_config

    scrip_master.load_records(
        [
            {
                "exch_seg": "BFO",
                "name": "SENSEX",
                "instrumenttype": "OPTIDX",
                "symbol": "SENSEX07JAN2784400CE",
                "token": "71002",
                "strike": "84400.0",
                "expiry": "07JAN2027",
                "lotsize": "20",
            }
        ],
        source="TEST_FILLS",
    )
    smartapi_client.session.connected = True
    smartapi_client.session.jwt_token = "live-jwt"

    async def mock_positions(api_key: str):
        return []  # Simulate lagging or empty net-position endpoint

    async def mock_orders(api_key: str):
        return []

    async def mock_trades(api_key: str):
        return [
            {
                "orderid": "ORD-OPEN-1",
                "tradingsymbol": "NIFTY07JAN2725200CE",
                "exchange": "NFO",
                "symboltoken": "45001",
                "transactiontype": "BUY",
                "filledshares": "65",
                "fillprice": "100.0",
                "filltime": "10:15:00",
            },
            {
                "orderid": "ORD-CLOSED-B",
                "tradingsymbol": "SENSEX07JAN2784200PE",
                "exchange": "BFO",
                "symboltoken": "71010",
                "transactiontype": "BUY",
                "filledshares": "20",
                "fillprice": "200.0",
                "filltime": "09:50:00",
            },
            {
                "orderid": "ORD-CLOSED-S",
                "tradingsymbol": "SENSEX07JAN2784200PE",
                "exchange": "BFO",
                "symboltoken": "71010",
                "transactiontype": "SELL",
                "filledshares": "20",
                "fillprice": "230.0",
                "filltime": "10:05:00",
            },
        ]

    async def mock_ltp(api_key: str, exchange: str, tradingsymbol: str, symboltoken: str) -> float:
        if "25200" in tradingsymbol:
            return 118.0
        if "84400" in tradingsymbol:
            return 330.0
        return 100.0

    monkeypatch.setattr(smartapi_client, "fetch_positions", mock_positions)
    monkeypatch.setattr(smartapi_client, "fetch_order_book", mock_orders)
    monkeypatch.setattr(smartapi_client, "fetch_trade_book", mock_trades)
    monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_ltp)

    db_url = f"sqlite+aiosqlite:///{tmp_path / 'status_fills.db'}"
    engine = create_async_engine(db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    try:
        async with factory() as db:
            u = User(email="desk@apex-nse.in", password_hash="x", role="operator", is_active=True)
            db.add(u)
            await db.flush()
            db.add(
                BrokerCredential(
                    user_id=u.id,
                    client_code_enc=encrypt_secret("A12345"),
                    api_key_enc=encrypt_secret("test-api-key"),
                    pin_enc=encrypt_secret("1234"),
                    totp_secret_enc=encrypt_secret("JBSWY3DPEHPK3PXP"),
                    static_ipv4="16.4.206.20",
                )
            )
            cfg = await get_or_create_scheduler_config(db)
            cfg.active_mode = "LIVE"
            db.add(
                Position(
                    id="pos-sensex-db-1",
                    execution_env="LIVE",
                    symbol="SENSEX07JAN2784400CE",
                    underlying="SENSEX",
                    expiry="07JAN2027",
                    strategy_name="VWAP Pullback",
                    side="BUY",
                    quantity=20,
                    entry_premium=320.0,
                    current_premium=320.0,
                    stop_loss_price=315.0,
                    target_price=335.0,
                    planned_risk_inr=100.0,
                )
            )
            await db.commit()

            status = await build_live_scheduler_status(db)
            open_syms = {p["symbol"]: p for p in status["openPositions"]}
            assert "NIFTY07JAN2725200CE" in open_syms
            assert open_syms["NIFTY07JAN2725200CE"]["currentPremium"] == 118.0
            assert open_syms["NIFTY07JAN2725200CE"]["unrealizedPnlInr"] == 1170.0
            assert "SENSEX07JAN2784400CE" in open_syms
            assert open_syms["SENSEX07JAN2784400CE"]["currentPremium"] == 330.0
            closed_syms = {t["symbol"]: t for t in status["recentTrades"]}
            assert "SENSEX07JAN2784200PE" in closed_syms
            assert closed_syms["SENSEX07JAN2784200PE"]["netPnlInr"] == 600.0
    finally:
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        scrip_master.load_records([], source="UNLOADED")
        await engine.dispose()


@pytest.mark.asyncio
async def test_preview_live_option_plan_returns_real_option_entry_and_1to3_levels(monkeypatch, tmp_path):
    """Verifies Bot Status preview attaches real Option Contract, Entry LTP, 1% SL & 1:3 Target."""
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.broker.scrip_master import scrip_master
    from app.broker.smartapi_client import smartapi_client
    from app.core.security import encrypt_secret
    from app.db.models import Base, BrokerCredential, User
    from app.workers.autotrade_scheduler import preview_live_option_plan

    scrip_master.load_records(
        [
            {
                "exch_seg": "BFO",
                "name": "SENSEX",
                "instrumenttype": "OPTIDX",
                "symbol": "SENSEX07JAN2784400CE",
                "token": "71002",
                "strike": "84400.0",
                "expiry": "07JAN2027",
                "lotsize": "20",
            }
        ],
        source="TEST_PREVIEW",
    )
    smartapi_client.session.connected = True
    smartapi_client.session.jwt_token = "mock-jwt-preview"

    async def mock_fetch_ltp(api_key: str, exchange: str, tradingsymbol: str, symboltoken: str) -> float:
        return 320.0

    monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_fetch_ltp)

    db_url = f"sqlite+aiosqlite:///{tmp_path / 'preview_plan.db'}"
    engine = create_async_engine(db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    try:
        async with factory() as db:
            u = User(email="desk@apex-nse.in", password_hash="x", role="operator", is_active=True)
            db.add(u)
            await db.flush()
            db.add(
                BrokerCredential(
                    user_id=u.id,
                    client_code_enc=encrypt_secret("A12345"),
                    api_key_enc=encrypt_secret("test-api-key"),
                    pin_enc=encrypt_secret("1234"),
                    totp_secret_enc=encrypt_secret("JBSWY3DPEHPK3PXP"),
                    static_ipv4="16.4.206.20",
                )
            )
            await db.commit()

            plan = await preview_live_option_plan(
                db,
                symbol="SENSEX",
                spot_price=84060.0,
                direction="BUY",
                saved_capital=10000.0,
                risk_per_trade=100.0,
            )
            assert plan is not None
            assert plan["contractSymbol"] == "SENSEX07JAN2784400CE"
            assert plan["quantity"] == 20
            assert plan["entryPrice"] == 320.0
            assert plan["stopLoss"] == 315.0
            assert plan["target"] == 335.0
            assert plan["liveQuote"] is True
    finally:
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        scrip_master.load_records([], source="UNLOADED")
        await engine.dispose()


@pytest.mark.asyncio
async def test_strategy_prediction_bearish_pe_and_manual_direction_override(monkeypatch, tmp_path):
    """
    Verifies Dashboard Strategy Prediction computes live PE/CE outlook and
    direction_override=('SELL') allows taking a predicted Put trade even when strategies wait inside 1H range.
    """
    from datetime import datetime

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.broker.scrip_master import scrip_master
    from app.broker.smartapi_client import smartapi_client
    from app.core.security import encrypt_secret
    from app.db.models import Base, BrokerCredential, User, UserCapitalConfig
    from app.strategies.autotrader import IntradayCandle, compute_strategy_prediction
    from app.workers.autotrade_scheduler import IST, execute_approved_market_signal, get_or_create_scheduler_config

    bearish_bars = [
        {"timestamp": "2027-01-01 09:15", "open": 82200, "high": 82280, "low": 81780, "close": 82100, "volume": 0},
        {"timestamp": "2027-01-01 10:15", "open": 82100, "high": 82220, "low": 82020, "close": 82050, "volume": 0},
        {"timestamp": "2027-01-01 11:45", "open": 82050, "high": 82100, "low": 81920, "close": 81940, "volume": 0},
        {"timestamp": "2027-01-01 13:30", "open": 81940, "high": 81980, "low": 81840, "close": 81860, "volume": 0},
    ]
    pred = compute_strategy_prediction([IntradayCandle(**b) for b in bearish_bars])
    assert pred is not None
    assert pred["direction"] == "SELL"
    assert pred["optionType"] == "PE"

    scrip_master.load_records(
        [
            {
                "exch_seg": "BFO",
                "name": "SENSEX",
                "instrumenttype": "OPTIDX",
                "symbol": "SENSEX07JAN2781800PE",
                "token": "71088",
                "strike": "81800.0",
                "expiry": "07JAN2027",
                "lotsize": "20",
            }
        ],
        source="TEST_PRED_PE",
    )
    smartapi_client.session.connected = True
    smartapi_client.session.jwt_token = "mock-jwt-pred"

    async def mock_fetch_ltp(api_key: str, exchange: str, tradingsymbol: str, symboltoken: str) -> float:
        return 210.0

    placed = []

    async def mock_place(api_key: str, payload: dict):
        placed.append(payload)
        return {"status": True, "data": {"orderid": f"PE-{len(placed)}"}}

    async def mock_ob(api_key: str):
        return [{"orderid": "PE-1", "status": "complete", "averageprice": "210.0", "text": ""}]

    monkeypatch.setattr(smartapi_client, "fetch_ltp", mock_fetch_ltp)
    monkeypatch.setattr(smartapi_client, "place_order", mock_place)
    monkeypatch.setattr(smartapi_client, "fetch_order_book", mock_ob)

    db_url = f"sqlite+aiosqlite:///{tmp_path / 'pred_pe.db'}"
    engine = create_async_engine(db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    try:
        async with factory() as db:
            cfg = await get_or_create_scheduler_config(db)
            cfg.active_mode = "LIVE"
            u = User(email="desk@apex-nse.in", password_hash="x", role="operator", is_active=True)
            db.add(u)
            await db.flush()
            db.add(
                BrokerCredential(
                    user_id=u.id,
                    client_code_enc=encrypt_secret("A12345"),
                    api_key_enc=encrypt_secret("test-api-key"),
                    pin_enc=encrypt_secret("1234"),
                    totp_secret_enc=encrypt_secret("JBSWY3DPEHPK3PXP"),
                    static_ipv4="16.4.206.20",
                )
            )
            db.add(UserCapitalConfig(user_email="desk@apex-nse.in", saved_capital_inr=10000.0))
            await db.commit()

            outcome = await execute_approved_market_signal(
                db,
                symbol="SENSEX",
                timeframe="5m",
                direction_override="SELL",
                now_ist=datetime(2027, 1, 1, 13, 30, tzinfo=IST),
                candles_override=bearish_bars,
            )
            assert outcome["status"] == "OPENED"
            assert outcome["contract"] == "SENSEX07JAN2781800PE"
            assert outcome["strategy"] == "Strategy Prediction (PE)"
            assert outcome["entryPrice"] == 210.0
    finally:
        smartapi_client.session.connected = False
        smartapi_client.session.jwt_token = None
        scrip_master.load_records([], source="UNLOADED")
        await engine.dispose()
