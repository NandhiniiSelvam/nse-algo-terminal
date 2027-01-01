const ENV_API_BASE = import.meta.env.VITE_API_BASE_URL as string | undefined;

function normalizeApiBase(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.endsWith('/api/v1')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.pathname || parsed.pathname === '/') {
      return `${trimmed}/api/v1`;
    }
  } catch {
    // non-URL fallback
  }
  return trimmed;
}

export function getApiBaseUrl(): string {
  const custom = typeof window !== 'undefined' ? localStorage.getItem('apex_backend_url') : null;
  if (custom && custom.trim()) return normalizeApiBase(custom);
  if (ENV_API_BASE) return normalizeApiBase(ENV_API_BASE);
  if (
    typeof window !== 'undefined' &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1'
  ) {
    return '';
  }
  return 'http://127.0.0.1:8000/api/v1';
}

export function setCustomBackendUrl(url: string) {
  const normalized = normalizeApiBase(url);
  if (normalized) {
    localStorage.setItem('apex_backend_url', normalized);
  } else {
    localStorage.removeItem('apex_backend_url');
  }
}

const RAW_WS_URL = import.meta.env.VITE_WS_URL as string | undefined;

function resolveWsUrl(): string {
  if (RAW_WS_URL && (RAW_WS_URL.startsWith('ws://') || RAW_WS_URL.startsWith('wss://'))) {
    return RAW_WS_URL;
  }
  const apiBase = getApiBaseUrl();
  if (apiBase.startsWith('http://') || apiBase.startsWith('https://')) {
    try {
      const parsed = new URL(apiBase);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${parsed.host}/ws`;
    } catch {
      // fall through
    }
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export function isBackendConfigured(): boolean {
  return Boolean(getApiBaseUrl());
}

let authToken: string | null = localStorage.getItem('apex_jwt_token');

export function setApiToken(token: string | null) {
  authToken = token;
  if (token) {
    localStorage.setItem('apex_jwt_token', token);
  } else {
    localStorage.removeItem('apex_jwt_token');
  }
}

export function getApiToken(): string | null {
  return authToken;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const apiBase = getApiBaseUrl();
  if (!apiBase) {
    throw new Error('Static Demo Hosting: Connect a live backend URL in Angel One Setup to load real NSE charts.');
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  let resp: Response;
  try {
    resp = await fetch(`${apiBase}${path}`, { ...options, headers });
  } catch (err) {
    // Retry once cleanly in case Render backend is waking up from cold start / deploy
    await new Promise((r) => window.setTimeout(r, 2500));
    try {
      resp = await fetch(`${apiBase}${path}`, { ...options, headers });
    } catch {
      const baseMsg = err instanceof Error ? err.message : 'Network error';
      throw new Error(
        `Cannot reach backend (${apiBase}): ${baseMsg}. If you just pushed an update, Render may take ~60s to restart — retry in a moment.`
      );
    }
  }
  if (!resp.ok) {
    const rawText = await resp.text().catch(() => '');
    let detailMsg = '';
    try {
      const errBody = JSON.parse(rawText);
      detailMsg = errBody.detail || errBody.message || '';
    } catch {
      detailMsg = rawText.trim().slice(0, 160);
    }
    throw new Error(detailMsg || `API error ${resp.status}`);
  }
  return resp.json() as Promise<T>;
}

export interface BackendHealth {
  status: string;
  phase: string;
  database: { connected: boolean; dialect: string };
  redis: { mode: string };
  sebiCaps: { maxOrdersPerSecond: number; candleRps: number };
}

export interface OptionChainSide {
  token: string;
  symbol: string;
  underlying: 'NIFTY' | 'SENSEX';
  strike: number;
  optionType: 'CE' | 'PE';
  moneyness: string;
  expiry: string;
  lotSize: number;
  ltp: number;
  bid: number;
  ask: number;
  spreadPct: number;
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

export interface LiveOptionChainResponse {
  underlying: 'NIFTY' | 'SENSEX';
  exchange: 'NFO' | 'BFO';
  spot: number;
  atmStrike: number;
  expiry: string;
  lotSize: number;
  source: string;
  spotSource?: string;
  rows: {
    strike: number;
    isAtm: boolean;
    exchange: string;
    expiry: string;
    lotSize: number;
    ce: OptionChainSide;
    pe: OptionChainSide;
  }[];
}

export interface SchedulerStatusResponse {
  activeMode: 'DEMO' | 'PAPER' | 'LIVE';
  autoTradingEnabled: boolean;
  requireTradeApproval: boolean;
  useFixedSl: boolean;
  lastTickAt: string | null;
  lastTickSummary: string;
  smartApiConnected: boolean;
  brokerSyncSource?: string;
  brokerSummary?: {
    totalRealizedInr: number;
    totalUnrealizedInr: number;
    totalNetPnlInr: number;
    source: string;
  };
  pendingSetups?: {
    id: string;
    underlying: string;
    marketSymbol: string;
    strategyName: string;
    direction: string;
    contractSymbol: string;
    exchange: string;
    optionType: string;
    quantity: number;
    ltpAtSignal: number;
    fixedSl: number;
    targetPrice: number;
    plannedRiskInr: number;
    barTimestamp: string;
    summaryText: string;
    createdAt: string;
  }[];
  openPositions: {
    id: string;
    env: 'DEMO' | 'PAPER' | 'LIVE';
    symbol: string;
    underlying: string;
    strategyName: string;
    side: string;
    quantity: number;
    entryPremium: number;
    currentPremium: number;
    stopLossPrice: number;
    targetPrice: number;
    unrealizedPnlInr: number;
    trailingSlActive: boolean;
    openedAt: string;
    source?: string;
  }[];
  recentTrades: {
    id: string;
    env: 'DEMO' | 'PAPER' | 'LIVE';
    symbol: string;
    underlying?: string;
    strategyName: string;
    entryPrice: number;
    exitPrice: number;
    quantity: number;
    netPnlInr: number;
    exitReason: string;
    closedAt: string;
    source?: string;
  }[];
  brokerFills?: {
    orderId: string;
    symbol: string;
    underlying: string;
    exchange: string;
    side: string;
    quantity: number;
    fillPrice: number;
    fillTime: string;
    variety: string;
  }[];
}

export interface LiveMarketQuotesResponse {
  nifty50: number | null;
  sensex: number | null;
  unixTime: number;
  timestampIst: string;
  source: string;
}

export interface LiveBacktestReport {
  feedSource: string;
  candleCount?: number;
  symbol: string;
  initialCapitalInr: number;
  finalCapitalInr: number;
  netProfitInr: number;
  totalReturnPct: number;
  sampleSize: number;
  winRatePct: number;
  profitFactor: number;
  maxDrawdownInr: number;
  sharpeRatio: number;
  trades: {
    date: string;
    symbol: string;
    strategy: string;
    direction: string;
    entryTime: string;
    exitTime: string;
    entryPrice: number;
    exitPrice: number;
    quantity: number;
    netPnlInr: number;
    exitReason: string;
    failover: boolean;
  }[];
  equityCurve: { time: string; value: number }[];
  logs: string[];
  disclaimer: string;
}

export interface RealNseCandlesResponse {
  symbol: string;
  name: string;
  interval: string;
  source: 'ANGELONE_SMARTAPI' | 'NSE_PUBLIC_FEED';
  realtime: boolean;
  latestPrice: number;
  changePct: number;
  candles: {
    time: number;
    timestamp: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }[];
  marketIntel: {
    primaryRegime: string;
    allowNewEntries: boolean;
    gateReason: string;
  };
}

export interface AutotradeOptionPlan {
  contractSymbol: string;
  symbolToken: string;
  exchange: string;
  optionType: 'CE' | 'PE';
  strike: number;
  expiry: string;
  quantity: number;
  lots: number;
  lotSize: number;
  entryPrice: number;
  stopLoss: number;
  target: number;
  estimatedOrderValueInr: number;
  exceedsCapital?: boolean;
  liveQuote: boolean;
}

export interface AutotradePrediction {
  direction: 'BUY' | 'SELL';
  optionType: 'CE' | 'PE';
  biasLabel: string;
  confidence: 'HIGH' | 'MODERATE' | 'LOW';
  score: number;
  spotPrice: number;
  vwap: number;
  ema5: number;
  ema12: number;
  rsi14: number;
  h1High: number;
  h1Low: number;
  summary: string;
  recommendedPlan?: AutotradeOptionPlan;
  cePlan?: AutotradeOptionPlan;
  pePlan?: AutotradeOptionPlan;
}

export interface AutotradeResult {
  capital: number;
  required_capital?: number;
  capital_requirement_met?: boolean;
  strategy_used: 'VWAP Pullback' | '1-Hour Breakout' | 'None';
  risk_per_trade: number;
  stop_loss: number;
  target: number;
  quantity: number;
  direction: 'BUY' | 'SELL' | 'NONE';
  entry_price: number;
  trade_valid: boolean;
  logs: string[];
  failover_triggered: boolean;
  message?: string;
  optionPlan?: AutotradeOptionPlan;
  prediction?: AutotradePrediction;
  angel_one_api?: Record<string, unknown>;
}

export interface BrokerSettingsMasked {
  configured: boolean;
  broker_name: string;
  client_code_masked: string;
  api_key_masked: string;
  static_ipv4: string;
  max_ops: number;
  sebi_ops_limit: number;
  updated_at?: string | null;
}

export const backendApi = {
  getHealth: () => request<BackendHealth>('/health'),
  login: (email: string, password: string) =>
    request<{ access_token: string; email: string; role: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  getStrategies: () => request<unknown[]>('/strategies'),
  getRiskState: (env: string) => request<unknown>(`/risk?env=${env}`),
  triggerEmergencyShutdown: (env: string, reason: string) =>
    request<unknown>(`/risk/emergency-shutdown?env=${env}`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  getBrokerStatus: () => request<unknown>('/broker/status'),
  getBrokerEgressIp: () => request<{ egressIp: string; proxyEnabled: boolean }>('/broker/egress-ip'),
  connectBroker: () => request<unknown>('/broker/connect', { method: 'POST' }),
  confirmLive2fa: (totp_code: string, acknowledge_risk: boolean) =>
    request<{ liveConfirmed: boolean; warning: string }>('/broker/live-confirm', {
      method: 'POST',
      body: JSON.stringify({ totp_code, acknowledge_risk }),
    }),
  getBrokerSettings: () => request<BrokerSettingsMasked>('/settings/broker'),
  saveBrokerSettings: (payload: {
    client_code: string;
    api_key: string;
    pin: string;
    totp_secret: string;
    static_ipv4: string;
    max_ops: number;
  }) =>
    request<BrokerSettingsMasked>('/settings/broker', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  runBacktest: (payload: unknown) =>
    request<unknown>('/engines/backtest', { method: 'POST', body: JSON.stringify(payload) }),
  getSavedCapital: () =>
    request<{
      user_email: string;
      saved_capital_inr: number;
      risk_per_trade_inr?: number;
      risk_per_trade_1pct_inr: number;
      required_capital_inr?: number;
      meets_strategy_requirement?: boolean;
      updated_at: string;
    }>('/autotrade/capital'),
  updateSavedCapital: (saved_capital_inr: number) =>
    request<{
      user_email: string;
      saved_capital_inr: number;
      risk_per_trade_inr?: number;
      risk_per_trade_1pct_inr: number;
      required_capital_inr?: number;
      meets_strategy_requirement?: boolean;
      updated_at: string;
    }>('/autotrade/capital', { method: 'PUT', body: JSON.stringify({ saved_capital_inr }) }),
  fetchBrokerBalance: () =>
    request<{
      connected: boolean;
      fetchedBalanceInr: number;
      saved_capital_inr: number;
      risk_per_trade_inr?: number;
      risk_per_trade_1pct_inr: number;
      required_capital_inr: number;
      meets_strategy_requirement: boolean;
      updated_at: string;
    }>('/autotrade/fetch-broker-balance', { method: 'POST' }),
  runAutotrade: (payload: unknown) =>
    request<AutotradeResult>('/autotrade/run', { method: 'POST', body: JSON.stringify(payload) }),
  modifyVwapSlTarget: (payload: unknown) =>
    request<unknown>('/autotrade/modify-sl-target', { method: 'POST', body: JSON.stringify(payload) }),
  squareOff315pm: (execution_mode: 'PAPER' | 'LIVE') =>
    request<unknown>('/autotrade/square-off', {
      method: 'POST',
      body: JSON.stringify({ execution_mode, current_hhmm: '15:15' }),
    }),
  getSchedulerStatus: () => request<SchedulerStatusResponse>('/autotrade/scheduler/status'),
  setSchedulerMode: (
    active_mode: 'DEMO' | 'PAPER' | 'LIVE',
    auto_trading_enabled = true,
    require_trade_approval?: boolean,
    use_fixed_sl?: boolean
  ) =>
    request<{
      activeMode: string;
      autoTradingEnabled: boolean;
      requireTradeApproval: boolean;
      useFixedSl: boolean;
      lastTickSummary: string;
    }>('/autotrade/scheduler/mode', {
      method: 'PUT',
      body: JSON.stringify({ active_mode, auto_trading_enabled, require_trade_approval, use_fixed_sl }),
    }),
  approvePendingSetup: (setupId: string) =>
    request<{ status: string; contract: string; entryPrice: number; stopLoss: number; target: number }>(
      `/autotrade/scheduler/setups/${encodeURIComponent(setupId)}/approve`,
      { method: 'POST' }
    ),
  rejectPendingSetup: (setupId: string) =>
    request<{ id: string; status: string }>(
      `/autotrade/scheduler/setups/${encodeURIComponent(setupId)}/reject`,
      { method: 'POST' }
    ),
  armNextTradeOnSetup: (underlying?: 'NIFTY' | 'SENSEX') =>
    request<{
      armed: boolean;
      autoTradingEnabled: boolean;
      requireTradeApproval: boolean;
      useFixedSl: boolean;
      openedNow: boolean;
      openedCount: number;
      status: string;
      message: string;
    }>('/autotrade/scheduler/arm-next-trade', {
      method: 'POST',
      body: JSON.stringify({ underlying: underlying ?? null }),
    }),
  approveMarketSignal: (
    symbol: 'NIFTY 50' | 'SENSEX',
    timeframe: '1m' | '5m' | '15m' | '1h' = '5m',
    directionOverride?: 'BUY' | 'SELL'
  ) =>
    request<{
      status: string;
      contract: string;
      strategy: string;
      entryPrice: number;
      stopLoss: number;
      target: number;
      quantity: number;
    }>('/autotrade/scheduler/approve-signal', {
      method: 'POST',
      body: JSON.stringify({
        symbol,
        timeframe,
        ...(directionOverride ? { direction_override: directionOverride } : {}),
      }),
    }),
  triggerSchedulerTick: (mode?: 'DEMO' | 'PAPER' | 'LIVE') =>
    request<unknown>(`/autotrade/scheduler/tick${mode ? `?mode=${mode}` : ''}`, { method: 'POST' }),
  closeSchedulerPosition: (positionId: string) =>
    request<{ closed: boolean; id: string; symbol: string; exitPrice: number; netPnlInr: number }>(
      `/autotrade/scheduler/positions/${encodeURIComponent(positionId)}/close`,
      { method: 'POST' }
    ),
  getMarketCandles: (symbol: string, interval: '1m' | '5m' | '15m' | '1h' | '1d' = '15m', rangeWindow = '5d') =>
    request<RealNseCandlesResponse>(
      `/market/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}&range_window=${rangeWindow}`
    ),
  getLiveMarketQuotes: () =>
    request<{
      nifty50: number | null;
      sensex: number | null;
      unixTime: number;
      timestampIst: string;
      source: string;
    }>('/market/live-quotes'),
  getLiveOptionChain: (underlying: 'NIFTY' | 'SENSEX') =>
    request<LiveOptionChainResponse>(`/market/option-chain?underlying=${underlying}`),
  runAutotradeOnRealNse: (symbol: string, interval: '5m' | '15m' = '15m', executionMode: 'PAPER' | 'LIVE' = 'PAPER') =>
    request<{
      feedSource: string;
      realtime: boolean;
      latestDate: string;
      estimatedTurnoverInr: number;
      autotradeResult: AutotradeResult;
    }>(`/market/autotrade-live?symbol=${encodeURIComponent(symbol)}&interval=${interval}&execution_mode=${executionMode}`, {
      method: 'POST',
    }),
  runLiveBacktest: (
    symbol: 'NIFTY 50' | 'SENSEX' = 'NIFTY 50',
    interval: '5m' | '15m' = '15m',
    rangeWindow: '5d' | '1mo' = '1mo',
    capital?: number,
    strategyMode: 'COMBINED' | 'VWAP_ONLY' | 'BREAKOUT_ONLY' = 'COMBINED'
  ) =>
    request<LiveBacktestReport>(
      `/market/backtest-live?symbol=${encodeURIComponent(symbol)}&interval=${interval}&range_window=${rangeWindow}&strategy_mode=${strategyMode}${
        capital && capital > 0 ? `&capital=${encodeURIComponent(capital)}` : ''
      }`,
      { method: 'POST' }
    ),
  analyzeMarket: (payload: unknown) =>
    request<unknown>('/engines/market-intel', { method: 'POST', body: JSON.stringify(payload) }),
  getLeaderboard: () => request<unknown[]>('/engines/leaderboard'),
  getAiAnalyst: (env: string) => request<unknown>(`/engines/ai-analyst?env=${env}`),
  getAuditLogs: () => request<unknown[]>('/audit-logs'),
  connectWebSocket: (onEvent: (evt: { event: string; data: unknown }) => void) => {
    const ws = new WebSocket(resolveWsUrl());
    ws.onmessage = (msg) => {
      try {
        onEvent(JSON.parse(msg.data));
      } catch {
        // ignore malformed frames
      }
    };
    return ws;
  },
};
