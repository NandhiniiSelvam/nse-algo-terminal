# APEX NSE Algo Terminal — Angel One SmartAPI Platform

Next-generation algorithmic trading terminal for NSE Equity & NFO Options, prioritizing capital protection (centralized **₹800** daily max loss budget), reliable 18-step trade execution, multi-indicator market regime analysis, and transparent risk-adjusted analytics.

> **Risk & Compliance Notice:** Algorithmic trading involves substantial risk of capital loss. Neither backtesting nor AI-assisted scoring guarantees future performance. While the platform enforces a strict software ₹800 daily max loss budget across all strategies combined, actual losses can exceed ₹800 in the event of market gaps, extreme slippage, illiquidity, rejected orders, or broker/network disconnects.

---

## Project Completion Status (Phases 1–13 Complete)

- **Phase 1:** 20-page Institutional React + TypeScript + Tailwind + TradingView Lightweight Charts UI
- **Phase 2:** FastAPI, PostgreSQL (`asyncpg`) + Alembic Migrations, Redis state layer, JWT Auth
- **Phase 3:** Angel One SmartAPI (`SmartConnect`, TOTP 2FA, `OpenAPIScripMaster.json`, `SmartWebSocketV2` <= 3 sockets, <= 3 req/s candle throttle)
- **Phase 4:** Strategy Marketplace & Custom Strategy Rule Validator (`Alpha`, `Gamma`, `Theta` awaiting user rules — zero invented rules)
- **Phase 5:** Options Market Data Engine (Black-Scholes Greeks, IV solver, Moneyness, Spread Payoff, Option Chain builder)
- **Phase 6:** Centralized ₹800 Risk Engine (correlation/concentration/Greeks checks, 6-step shutdown)
- **Phase 7:** Smart Capital Allocation Engine (NSE statutory charges, anti-martingale, < 100% cap)
- **Phase 8:** 18-Step Execution Engine & Automated SL / Target / Trailing SL
- **Phase 9:** Multi-Indicator Market Intelligence (11 indicators, 11 regime flags), Trade Quality Score, Auto-Selector (`CONSERVATIVE` / `BALANCED` / `AGGRESSIVE`)
- **Phase 10:** Intraday Backtesting Engine (OOS, Walk-Forward, Overfit detection, slippage/spread) & Paper Trading Ledger
- **Phase 11:** AI Trade Analyst (human-in-the-loop rule proposals) & Sample-Size-Aware Leaderboard
- **Phase 12–13:** Live 2FA Confirmation Guard, SEBI Static IP & < 10 OPS throttling, Startup Risk Recovery & Reconciler, Docker/Caddy & Vercel configs

---

## Free Permanent Frontend URL (Demo UI Only, ~5 mins)

To host the 20-page Demo UI on a permanent `https://` URL for free:
1. Create a GitHub repository and upload/push this folder (`nse-algo-terminal/`).
2. Open [Vercel](https://vercel.com/new) (or Cloudflare Pages / Netlify) and import your repository.
3. Configure:
   - **Root Directory:** `frontend`
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Click **Deploy**. `frontend/vercel.json` and `frontend/public/_redirects` automatically handle SPA routing across all 20 pages, and the UI runs cleanly in clearly marked **DEMO MODE** without requiring a backend server.

*(When you later deploy the full-stack Python backend + PostgreSQL + Redis to a Mumbai Static-IPv4 VPS using `docker compose up -d --build`, set `VITE_API_BASE_URL` and `VITE_WS_URL` in Vercel or let `Caddyfile` + `nginx.conf` serve both together.)*

---

## Run Locally (Full Stack)

```powershell
# Backend (FastAPI + SQLite dev fallback / PostgreSQL in prod)
cd backend
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload

# Frontend
cd frontend
$env:NODE_USE_SYSTEM_CA = '1'
npm install
npm run dev
```
