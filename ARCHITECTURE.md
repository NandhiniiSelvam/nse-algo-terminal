# NEXT-GENERATION NSE ALGORITHMIC TRADING PLATFORM
## System Architecture & Complete Folder Structure

> **Core Priority Hierarchy:**
> 1. Capital Protection (Centralized ₹800 Daily Max Loss Guard)
> 2. Reliable Trade Execution (18-Step Validation & Reconciliation Pipeline)
> 3. Intelligent Strategy Selection (Regime + Statistical Validation)
> 4. Consistent Risk-Adjusted Performance
> 5. Transparent Performance Analytics (Isolated Demo / Paper / Live Ledgers)
> 6. Institutional Terminal UX

---

## 1. High-Level Architecture

```
+-------------------------------------------------------------------------+
|                    FRONTEND (React + TS + Tailwind)                     |
|   20 Terminal Pages | TradingView Lightweight Charts | WebSocket Hub   |
+------------------------------------+------------------------------------+
                                     | HTTPS / WSS (JWT + CSRF)
                                     v
+-------------------------------------------------------------------------+
|                   BACKEND API GATEWAY (Python FastAPI)                  |
|  Auth & Encrypted Vault | Rate Limiter (<10 OPS) | Audit & RBAC Layer   |
+------+--------------------+--------------------+--------------------+---+
       |                    |                    |                    |
       v                    v                    v                    v
+--------------+   +-----------------+   +--------------+   +-------------+
| Risk Engine  |   | Strategy &      |   | Options &    |   | Execution   |
| (₹800 Guard) |   | Market Intel    |   | Greeks Engine|   | Engine      |
| Redis State  |   | (Multi-Ind)     |   | (Master JSON)|   | (18-Step)   |
+------+-------+   +--------+--------+   +------+-------+   +------+------+
       |                    |                    |                 |
       +--------------------+--------------------+-----------------+
                            |                    |
                            v                    v
             +--------------------------+  +------------------------------+
             | PostgreSQL (Timescale)   |  | Celery + Redis Streams       |
             | Trades, Audits, Candles, |  | Backtests, AI Analyst,       |
             | Strategy Rules, Ledgers  |  | Daily Reports, Reconciler    |
             +--------------------------+  +--------------+---------------+
                                                          |
                                                          v
                                           +------------------------------+
                                           | Angel One SmartAPI           |
                                           | - SmartConnect REST (Static  |
                                           |   Whitelisted IPv4 + TOTP)   |
                                           | - SmartWebSocketV2 (<=3 WS)  |
                                           | - OpenAPIScripMaster JSON    |
                                           +------------------------------+
```

---

## 2. Angel One SmartAPI & SEBI Retail Algo Compliance Notes

Verified platform realities built into the architecture:
1. **No Native Option Chain Endpoint:** Angel One SmartAPI does not expose a dedicated `/optionchain` REST endpoint. The Options Market Data Engine parses `OpenAPIScripMaster.json` daily and subscribes to strike tokens over `SmartWebSocketV2` (Mode 2/3) to compute live option chains, OI, PCR, IV, and Greeks.
2. **Rate Limits & Connection Caps:**
   - `getCandleData`: throttled to <= 3 req/sec and <= 200 req/min (pre-market preload + WebSocket tick aggregation during live market hours).
   - Order APIs: throttled to <= 9 req/sec (strictly under SEBI's **10 Orders Per Second** retail threshold).
   - `SmartWebSocketV2`: maximum 3 concurrent connections per client code.
3. **SEBI Retail Algo Mandate (April 1, 2026+):**
   - **Static IPv4 Whitelisting:** All SmartAPI order endpoints originate from a static egress IP registered on the Angel One developer portal.
   - **Daily 2FA / TOTP Session:** No indefinite unattended sessions; daily TOTP login required.
   - **Market Price Protection (MPP):** Applied automatically when market orders are used in low-liquidity or volatile conditions.
4. **No Invented Strategy Rules or Guarantees:**
   - `Alpha`, `Gamma`, and `Theta` ship as configurable strategy containers awaiting user-defined or uploaded rule specifications.
   - The ₹800 daily maximum loss limit is a hard software control enforced across all strategies combined, while explicitly accounting for slippage, gaps, illiquidity, rejected orders, and disconnects (never promising zero-loss or guaranteed ₹800 cap under extreme market gaps).

---

## 3. Complete Project Folder Structure

```text
nse-algo-terminal/
├── ARCHITECTURE.md                     # Complete multi-phase architecture blueprint
├── README.md                           # Quickstart, phase roadmap, compliance & safety notices
├── .env.example                        # Root environment template (never committed with secrets)
├── docker-compose.yml                  # PostgreSQL, Redis, FastAPI, Celery Worker, Frontend (Phase 2/13)
│
├── frontend/                           # PHASE 1: React + TypeScript + Tailwind + Lightweight Charts
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.app.json
│   ├── tsconfig.node.json
│   ├── vite.config.ts
│   ├── index.html
│   └── src/
│       ├── main.tsx
│       ├── index.css                   # Institutional dark terminal design tokens & Tailwind setup
│       ├── App.tsx                     # Router, Auth/Environment guard, Layout shell
│       ├── types/
│       │   └── trading.ts              # Strict TypeScript interfaces for all 18+ domain modules
│       ├── context/
│       │   └── PlatformContext.tsx     # Execution mode (DEMO/PAPER/LIVE), active strategies, ₹800 risk state
│       ├── data/
│       │   └── demoData.ts             # Clearly marked realistic DEMO MODE dataset (isolated ledgers)
│       ├── components/
│       │   ├── layout/
│       │   │   ├── Sidebar.tsx         # 20-page grouped terminal navigation
│       │   │   ├── TopBar.tsx          # Environment badge, NIFTY/BANKNIFTY/VIX ticker, Kill Switch, Clock
│       │   │   └── EnvironmentBanner.tsx # Prominent DEMO / PAPER / LIVE safety indicator
│       │   ├── charts/
│       │   │   ├── PriceChart.tsx      # TradingView Lightweight Charts (Candles + VWAP/EMA + Volume)
│       │   │   └── EquityCurveChart.tsx# TradingView Lightweight Charts Area/Baseline curve
│       │   └── common/
│       │       ├── StatCard.tsx
│       │       ├── RiskMeter.tsx       # ₹800 Centralized Daily Risk Budget visual meter
│       │       ├── StatusBadge.tsx
│       │       └── ConfirmModal.tsx    # Explicit Live Trading / Kill Switch confirmation modal
│       └── pages/                      # All 20 Required Website Pages
│           ├── LoginPage.tsx           # 1. Login + TOTP 2FA + Demo Mode
│           ├── DashboardPage.tsx       # 2. Main Dashboard
│           ├── MarketplacePage.tsx     # 3. Strategy Marketplace (Alpha/Gamma/Theta awaiting user rules)
│           ├── StrategyBuilderPage.tsx # 4. Strategy Builder & Rule Uploader
│           ├── AutoSelectorPage.tsx    # 5. Auto Strategy Selector (Conservative/Balanced/Aggressive)
│           ├── MarketIntelPage.tsx     # 6. Market Intelligence & Multi-Indicator Regime Engine
│           ├── CapitalPage.tsx         # 7. Smart Capital Allocation & Charges Calculator
│           ├── TerminalPage.tsx        # 8. Live Trading Terminal + Option Chain + Quality Score
│           ├── PositionsPage.tsx       # 9. Open Positions & Greeks MTM
│           ├── OrdersPage.tsx          # 10. Order Management & 18-Step Validation Pipeline
│           ├── RiskManagerPage.tsx     # 11. Portfolio Risk Manager (₹800 Guard & Correlation)
│           ├── BacktestingPage.tsx     # 12. Advanced Backtesting (Walk-forward / OOS / Overfit)
│           ├── PaperTradingPage.tsx    # 13. Live-Market Paper Trading (Isolated Ledger)
│           ├── LeaderboardPage.tsx     # 14. Strategy Performance Leaderboard (Sample-size aware)
│           ├── AiAnalystPage.tsx       # 15. AI Trading Analyst (User-approved rule suggestions)
│           ├── TradeHistoryPage.tsx    # 16. Trade History & Execution Audit
│           ├── AnalyticsPage.tsx       # 17. Performance Analytics & Attribution
│           ├── NotificationsPage.tsx   # 18. Notifications & Daily Reports
│           ├── ApiSettingsPage.tsx     # 19. API Settings (Encrypted Vault & SEBI Static IP)
│           └── SystemHealthPage.tsx    # 20. System Health, Reconciler & Audit Logs
│
└── backend/                            # PHASES 2-13 (Scaffolded in Phase 2+)
    ├── pyproject.toml
    ├── requirements.txt
    ├── alembic.ini
    ├── alembic/                        # Database migrations
    └── app/
        ├── main.py                     # FastAPI entrypoint & WebSocket gateway
        ├── core/                       # Config, encryption (Fernet/AES), JWT auth, rate-limiter
        ├── db/                         # PostgreSQL async SQLAlchemy models & Redis state manager
        ├── broker/                     # Angel One SmartAPI REST + SmartWebSocketV2 + ScripMaster
        ├── engines/
        │   ├── market_intel.py         # Multi-indicator regime classifier
        │   ├── options_engine.py       # Black-Scholes Greeks, IV, spreads, option chain builder
        │   ├── risk_engine.py          # Centralized ₹800 loss guard & correlation/Greeks limits
        │   ├── capital_engine.py       # Margin, lot sizing, NSE/SEBI/Brokerage fee engine
        │   ├── execution_engine.py     # 18-step trade validation, MPP, SL/Target/Trailing SL
        │   ├── quality_scorer.py       # Out-of-sample validated Trade Quality Score
        │   ├── auto_selector.py        # Conservative / Balanced / Aggressive selector
        │   ├── backtester.py           # Intraday options backtester + OOS + Walk-forward
        │   └── ai_analyst.py           # Post-trade diagnostics & daily report generator
        ├── workers/                    # Celery background tasks & position reconciler
        └── api/v1/                     # Versioned REST & WebSocket routers
```

---

## 4. Phased Delivery Roadmap

- **Phase 1:** Complete UI & Dashboard (All 20 pages, TradingView Lightweight Charts, Demo Mode isolation)
- **Phase 2:** Backend & Database Architecture (FastAPI, PostgreSQL, Redis, Alembic)
- **Phase 3:** Angel One SmartAPI Integration (TOTP Auth, Encrypted Vault, ScripMaster, Rate-Limiters)
- **Phase 4:** Strategy Marketplace & Custom Strategy Builder (Rule Schema, Upload/Validation)
- **Phase 5:** Options Market Data Engine (SmartWebSocketV2 Option Chain, Greeks, IV, OI)
- **Phase 6:** Centralized ₹800 Risk Engine (Redis persistent state, 6-step emergency shutdown)
- **Phase 7:** Capital Allocation Engine (SmartAPI funds sync, brokerage/taxes calculator)
- **Phase 8:** Strategy Execution & Automated SL/Target (18-step pipeline, Trailing SL, Reconciler)
- **Phase 9:** Market Intelligence & Automatic Strategy Selection
- **Phase 10:** Backtesting & Paper Trading (Walk-forward, OOS, Slippage, Isolated Paper Ledger)
- **Phase 11:** AI Trade Analyst & Strategy Leaderboard
- **Phase 12:** Live Trading with Safeguards (2FA confirmation, SEBI Static IP & <10 OPS guards)
- **Phase 13:** Security, Failure Recovery & Production Deployment
