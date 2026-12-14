export type ExecutionEnvironment = 'DEMO' | 'PAPER' | 'LIVE';

export type TradingSegment =
  | 'NIFTY_OPTIONS'
  | 'BANKNIFTY_OPTIONS'
  | 'NFO_OPTIONS'
  | 'EQUITY_INTRADAY'
  | 'FUTURES_MODULE';

export type StrategyStatus = 'ACTIVE' | 'PAUSED' | 'PAPER' | 'DRAFT' | 'STOPPED_BY_RISK';

export type AutoSelectorMode = 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE';

export type StrategyCode = 'ALPHA' | 'GAMMA' | 'THETA' | string;

export interface StrategyRuleSpec {
  entryConditions: string[];
  exitConditions: string[];
  instrumentSelection: string;
  expiryPreference: 'WEEKLY_CURRENT' | 'WEEKLY_NEXT' | 'MONTHLY' | 'CUSTOM';
  optionSidePolicy: 'BUY_ONLY' | 'DEFINED_RISK_SPREAD' | 'EQUITY_INTRADAY';
  nakedSellingAllowed: false; // Explicitly disabled by default
  uploadedFileName?: string;
  lastUpdatedAt: string;
}

export interface StrategyPerformanceMetrics {
  sampleSize: number;
  winRatePct: number;
  profitFactor: number;
  maxDrawdownInr: number;
  avgProfitInr: number;
  avgLossInr: number;
  netPnlInr: number;
  sharpeRatio: number;
  expectancyInr: number;
  chargesPaidInr: number;
  backtestReturnPct: number;
  paperPnlInr: number;
}

export interface Strategy {
  id: string;
  code: StrategyCode;
  name: string;
  isCoreSlot: boolean;
  rulesConfigured: boolean;
  description: string;
  segment: TradingSegment;
  status: StrategyStatus;
  executionMode: 'PAPER' | 'LIVE' | 'UNASSIGNED';
  requiredCapitalInr: number;
  marginRequiredInr: number;
  riskPerTradeInr: number;
  stopLossConfig: string;
  targetConfig: string;
  maxOpenPositions: number;
  suitableRegimes: MarketRegimeType[];
  rules: StrategyRuleSpec;
  metrics: StrategyPerformanceMetrics;
}

export type MarketRegimeType =
  | 'TRENDING_BULLISH'
  | 'TRENDING_BEARISH'
  | 'SIDEWAYS_RANGE'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'VOLATILITY_EXPANSION'
  | 'GAP_UP'
  | 'GAP_DOWN'
  | 'UNUSUAL_VOLUME'
  | 'LOW_LIQUIDITY'
  | 'ABNORMAL_SPREAD';

export interface IndicatorSnapshot {
  name: string;
  value: string;
  signal: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'CAUTION';
  weight: number;
  detail: string;
}

export interface MarketIntelligenceState {
  timestamp: string;
  niftySpot: number;
  niftyChangePct: number;
  bankNiftySpot: number;
  bankNiftyChangePct: number;
  indiaVix: number | null;
  vixAvailability: 'AVAILABLE' | 'DELAYED' | 'UNAVAILABLE';
  primaryRegime: MarketRegimeType;
  activeFlags: MarketRegimeType[];
  volatilityState: 'LOW' | 'NORMAL' | 'HIGH' | 'EXPANSION';
  liquidityState: 'HEALTHY' | 'MODERATE' | 'LOW_LIQUIDITY';
  bidAskSpreadStatus: 'NORMAL' | 'WIDE' | 'ABNORMAL';
  allowNewEntries: boolean;
  gateReason: string;
  indicators: IndicatorSnapshot[];
  pcr: number;
  atmIv: number;
  oiBias: string;
}

export interface StrategyRecommendation {
  strategyId: string;
  strategyName: string;
  suitable: boolean;
  confidenceScore: number; // Statistical validation + regime fit, never a profit guarantee
  confidenceBreakdown: {
    regimeMatch: number;
    statisticalSampleScore: number;
    volatilitySafety: number;
    liquidityAndCostFit: number;
    drawdownHealth: number;
  };
  capitalRequiredInr: number;
  expectedRiskInr: number;
  historicalPerformanceInSimilarRegime: string;
  reasons: string[];
  disadvantagesAndWarnings: string[];
}

export interface CentralRiskState {
  dailyMaxLossInr: number; // Default 800
  initialRiskPerTradeInr: number; // Default 200
  maxConcurrentPlannedRiskInr: number; // Default 400
  remainingRiskReserveInr: number; // Default 400
  realizedPnlInr: number;
  unrealizedPnlInr: number;
  estimatedChargesInr: number;
  pendingOrderExposureInr: number;
  openPositionExposureInr: number;
  remainingDailyRiskBudgetInr: number;
  openPositionsCount: number;
  maxOpenPositions: number;
  maxCapitalUtilizationPct: number;
  currentCapitalUtilizationPct: number;
  consecutiveLosses: number;
  maxConsecutiveLosses: number;
  dailyTradesCount: number;
  dailyTradeLimit: number;
  emergencyShutdownActive: boolean;
  shutdownReason?: string;
  nakedSellingBlocked: boolean;
  lastReconciledAt: string;
}

export interface AccountSummary {
  brokerName: 'Angel One SmartAPI';
  clientCodeMasked: string;
  totalBalanceInr: number;
  availableCapitalInr: number;
  customCapitalOverrideInr: number | null;
  usedMarginInr: number;
  availableMarginInr: number;
  collateralInr: number;
  lastSyncedAt: string;
}

export interface OptionContract {
  token: string;
  symbol: string;
  underlying: 'NIFTY' | 'BANKNIFTY';
  strike: number;
  optionType: 'CE' | 'PE';
  moneyness: 'ITM' | 'ATM' | 'OTM';
  expiry: string;
  lotSize: number;
  ltp: number;
  bid: number;
  ask: number;
  spreadPct: number;
  oi: number;
  oiChange: number;
  volume: number;
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

export interface Position {
  id: string;
  env: ExecutionEnvironment;
  strategyId: string;
  strategyName: string;
  symbol: string;
  underlying: 'NIFTY' | 'BANKNIFTY' | 'NSE_EQ';
  optionType?: 'CE' | 'PE' | 'SPREAD';
  expiry: string;
  side: 'BUY' | 'DEFINED_SPREAD';
  quantity: number;
  lots: number;
  entryPremium: number;
  currentPremium: number;
  stopLossPrice: number;
  targetPrice: number;
  trailingSlActive: boolean;
  plannedRiskInr: number;
  unrealizedPnlInr: number;
  exitStatus: 'OPEN' | 'TRAILING_SL_ARMED' | 'PARTIAL_EXIT' | 'EXIT_PENDING';
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  brokerVerified: boolean;
  openedAt: string;
}

export type OrderPipelineStage =
  | 'SIGNAL_RECEIVED'
  | 'SESSION_VALIDATED'
  | 'RISK_BUDGET_APPROVED'
  | 'QUALITY_SCORE_PASSED'
  | 'SUBMITTED_TO_BROKER'
  | 'PARTIAL_FILL'
  | 'FILLED_SL_ARMED'
  | 'REJECTED'
  | 'CANCELLED';

export interface OrderRecord {
  id: string;
  env: ExecutionEnvironment;
  brokerOrderId: string;
  strategyName: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  orderType: 'LIMIT' | 'MARKET_MPP' | 'SL_L' | 'SL_M';
  quantity: number;
  price: number;
  triggerPrice?: number;
  filledQty: number;
  stage: OrderPipelineStage;
  tradeQualityScore: number;
  duplicateGuardHash: string;
  rejectionReason?: string;
  timestamp: string;
}

export interface TradeHistoryRecord {
  id: string;
  env: ExecutionEnvironment;
  date: string;
  strategyId: string;
  strategyName: string;
  symbol: string;
  regimeAtEntry: MarketRegimeType;
  qualityScore: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  grossPnlInr: number;
  chargesInr: number;
  slippageInr: number;
  netPnlInr: number;
  exitReason: 'TARGET_HIT' | 'SL_HIT' | 'TRAILING_SL' | 'TIME_EXIT' | 'RISK_GUARD_EXIT' | 'MANUAL_EXIT';
  entryJustification: string;
}

export interface NotificationItem {
  id: string;
  severity: 'INFO' | 'SUCCESS' | 'WARNING' | 'CRITICAL';
  category:
    | 'TRADE_ENTRY'
    | 'TRADE_EXIT'
    | 'SL_HIT'
    | 'TARGET_HIT'
    | 'STRATEGY_STATE'
    | 'RISK_THRESHOLD'
    | 'API_STATUS'
    | 'ORDER_REJECTED'
    | 'MARGIN'
    | 'MARKET_ABNORMAL';
  title: string;
  message: string;
  timestamp: string;
  read: boolean;
}

export interface AiAnalystInsight {
  id: string;
  strategyName: string;
  severity: 'INFO' | 'WARNING' | 'ACTIONABLE';
  finding: string;
  evidence: string;
  suggestedRuleChange: string;
  approvalStatus: 'PENDING_USER_REVIEW' | 'APPROVED_FOR_BACKTEST' | 'DISMISSED';
  sampleSizeUsed: number;
}

export interface SystemServiceStatus {
  name: string;
  status: 'HEALTHY' | 'DEGRADED' | 'DISCONNECTED' | 'STANDBY';
  latencyMs: number | null;
  detail: string;
  lastHeartbeat: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor: 'SYSTEM' | 'RISK_ENGINE' | 'EXECUTION_ENGINE' | 'USER' | 'BROKER_WS';
  action: string;
  detail: string;
  severity: 'INFO' | 'WARN' | 'ERROR';
}
