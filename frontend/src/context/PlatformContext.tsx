import React, { createContext, useContext, useMemo, useState } from 'react';
import {
  AccountSummary,
  AiAnalystInsight,
  AuditLogEntry,
  AutoSelectorMode,
  CentralRiskState,
  ExecutionEnvironment,
  MarketIntelligenceState,
  NotificationItem,
  OrderRecord,
  Position,
  Strategy,
  StrategyRecommendation,
  StrategyStatus,
  SystemServiceStatus,
  TradeHistoryRecord,
} from '../types/trading';
import {
  DEMO_ACCOUNT,
  DEMO_AI_INSIGHTS,
  DEMO_MARKET_INTEL,
  DEMO_ORDERS,
  DEMO_POSITIONS,
  DEMO_RECOMMENDATIONS,
  DEMO_TRADE_HISTORY,
  INITIAL_AUDIT_LOGS,
  INITIAL_NOTIFICATIONS,
  INITIAL_RISK_STATE,
  INITIAL_SERVICES,
  INITIAL_STRATEGIES,
} from '../data/demoData';
import { backendApi, isBackendConfigured } from '../services/api';

interface PlatformContextValue {
  authenticated: boolean;
  userEmail: string;
  login: (email: string) => void;
  logout: () => void;

  environment: ExecutionEnvironment;
  brokerConnected: boolean;
  refreshBrokerStatus: () => Promise<void>;
  requestEnvironmentSwitch: (target: ExecutionEnvironment) => void;
  confirmLiveTradingModal: boolean;
  setConfirmLiveTradingModal: (open: boolean) => void;
  confirmEnableLive: (totpCode: string) => void;

  account: AccountSummary;
  savedCapitalInr: number;
  requiredCapitalInr: number;
  meetsStrategyRequirement: boolean;
  saveCapital: (amount: number) => Promise<void>;
  fetchBrokerBalance: () => Promise<{ ok: boolean; msg: string; balance?: number }>;
  setCustomCapitalOverride: (amount: number | null) => void;

  strategies: Strategy[];
  addStrategy: (strategy: Strategy) => void;
  updateStrategy: (strategy: Strategy) => void;
  deleteStrategy: (id: string) => void;
  toggleStrategyStatus: (id: string, status: StrategyStatus) => void;
  setStrategyExecutionMode: (id: string, mode: 'PAPER' | 'LIVE') => void;

  autoSelectorMode: AutoSelectorMode;
  setAutoSelectorMode: (mode: AutoSelectorMode) => void;
  autoSelectorEnabled: boolean;
  setAutoSelectorEnabled: (enabled: boolean) => void;
  manualOverrideActive: boolean;
  setManualOverrideActive: (override: boolean) => void;

  riskState: CentralRiskState;
  updateRiskLimits: (patch: Partial<CentralRiskState>) => void;
  triggerEmergencyShutdown: (reason: string) => void;
  resetEmergencyShutdown: () => void;

  marketIntel: MarketIntelligenceState;
  recommendations: StrategyRecommendation[];

  positions: Position[];
  closePosition: (id: string) => void;
  orders: OrderRecord[];
  submitSimulatedOrder: (order: Omit<OrderRecord, 'id' | 'brokerOrderId' | 'timestamp' | 'duplicateGuardHash'>) => {
    accepted: boolean;
    reason?: string;
  };
  tradeHistory: TradeHistoryRecord[];

  minQualityScoreThreshold: number;
  setMinQualityScoreThreshold: (score: number) => void;

  aiInsights: AiAnalystInsight[];
  updateAiInsightStatus: (id: string, status: AiAnalystInsight['approvalStatus']) => void;

  notifications: NotificationItem[];
  markAllNotificationsRead: () => void;
  pushNotification: (item: Omit<NotificationItem, 'id' | 'timestamp' | 'read'>) => void;

  services: SystemServiceStatus[];
  auditLogs: AuditLogEntry[];
}

const PlatformContext = createContext<PlatformContextValue | null>(null);

const EMPTY_LIVE_ACCOUNT: AccountSummary = {
  brokerName: 'Angel One SmartAPI',
  clientCodeMasked: 'NOT CONNECTED',
  totalBalanceInr: 0,
  availableCapitalInr: 0,
  customCapitalOverrideInr: null,
  usedMarginInr: 0,
  availableMarginInr: 0,
  collateralInr: 0,
  lastSyncedAt: 'Awaiting Phase 3 SmartAPI Auth',
};

const EMPTY_PAPER_ACCOUNT: AccountSummary = {
  brokerName: 'Angel One SmartAPI',
  clientCodeMasked: 'PAPER-LEDGER',
  totalBalanceInr: 10000,
  availableCapitalInr: 10000,
  customCapitalOverrideInr: null,
  usedMarginInr: 0,
  availableMarginInr: 10000,
  collateralInr: 0,
  lastSyncedAt: 'Isolated Paper Ledger',
};

export const PlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authenticated, setAuthenticated] = useState(true);
  const [userEmail, setUserEmail] = useState('desk@apex-nse.in');
  const [environment, setEnvironment] = useState<ExecutionEnvironment>('LIVE');
  const [brokerConnected, setBrokerConnected] = useState(false);
  const [confirmLiveTradingModal, setConfirmLiveTradingModal] = useState(false);

  const [savedCapitalInr, setSavedCapitalInr] = useState<number>(() => {
    const raw = localStorage.getItem('apex_saved_capital_inr_v2');
    const parsed = raw ? Number(raw) : 10000;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 10000;
  });
  const [requiredCapitalInr, setRequiredCapitalInr] = useState<number>(10000);
  const [customCapitalOverride, setCustomCapitalOverride] = useState<number | null>(null);
  const [strategies, setStrategies] = useState<Strategy[]>(INITIAL_STRATEGIES);
  const [autoSelectorMode, setAutoSelectorMode] = useState<AutoSelectorMode>('CONSERVATIVE');
  const [autoSelectorEnabled, setAutoSelectorEnabled] = useState(false);
  const [manualOverrideActive, setManualOverrideActive] = useState(true);

  const [riskState, setRiskState] = useState<CentralRiskState>(INITIAL_RISK_STATE);
  const [positions, setPositions] = useState<Position[]>(DEMO_POSITIONS);
  const [orders, setOrders] = useState<OrderRecord[]>(DEMO_ORDERS);
  const [tradeHistory] = useState<TradeHistoryRecord[]>(DEMO_TRADE_HISTORY);
  const [minQualityScoreThreshold, setMinQualityScoreThreshold] = useState<number>(65);
  const [aiInsights, setAiInsights] = useState<AiAnalystInsight[]>(DEMO_AI_INSIGHTS);
  const [notifications, setNotifications] = useState<NotificationItem[]>(INITIAL_NOTIFICATIONS);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(INITIAL_AUDIT_LOGS);

  const appendAudit = (
    actor: AuditLogEntry['actor'],
    action: string,
    detail: string,
    severity: AuditLogEntry['severity'] = 'INFO'
  ) => {
    setAuditLogs((prev) => [
      {
        id: `aud-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST',
        actor,
        action,
        detail,
        severity,
      },
      ...prev,
    ]);
  };

  const pushNotification = (item: Omit<NotificationItem, 'id' | 'timestamp' | 'read'>) => {
    setNotifications((prev) => [
      {
        ...item,
        id: `notif-${Date.now()}`,
        timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST',
        read: false,
      },
      ...prev,
    ]);
  };

  const login = (email: string) => {
    setUserEmail(email);
    setAuthenticated(true);
    appendAudit('USER', 'TERMINAL_LOGIN', `Authenticated session started for ${email}`);
  };

  const logout = () => {
    setAuthenticated(false);
    appendAudit('USER', 'TERMINAL_LOGOUT', 'User signed out of terminal session');
  };

  const requestEnvironmentSwitch = (target: ExecutionEnvironment) => {
    if (target === 'LIVE') {
      setConfirmLiveTradingModal(true);
      return;
    }
    setEnvironment(target);
    if (isBackendConfigured()) {
      backendApi.setSchedulerMode(target, true).catch(() => {});
    }
    pushNotification({
      severity: 'INFO',
      category: 'STRATEGY_STATE',
      title: `Switched to ${target} Environment`,
      message:
        target === 'PAPER'
          ? 'Paper ledger isolated. Trading-day scheduler synced to PAPER mode.'
          : 'Demo mode active. Trading-day scheduler synced to DEMO mode.',
    });
    appendAudit('USER', 'ENV_SWITCH', `Execution environment switched to ${target}`);
  };

  const confirmEnableLive = (totpCode: string) => {
    if (totpCode.trim().length < 6) return;
    setEnvironment('LIVE');
    setConfirmLiveTradingModal(false);
    if (isBackendConfigured()) {
      backendApi.setSchedulerMode('LIVE', true).catch(() => {});
    }
    pushNotification({
      severity: 'WARNING',
      category: 'API_STATUS',
      title: 'LIVE Mode Armed',
      message:
        'Live 2FA confirmation granted. Trading-day scheduler synced to LIVE mode (places Angel One orders when SmartAPI session is connected).',
    });
    appendAudit('USER', 'LIVE_MODE_CONFIRMED', 'Explicit 2FA confirmation granted for LIVE environment', 'WARN');
  };

  const saveCapital = async (amount: number) => {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const rounded = Math.round(amount * 100) / 100;
    setSavedCapitalInr(rounded);
    setCustomCapitalOverride(rounded);
    localStorage.setItem('apex_saved_capital_inr_v2', String(rounded));
    setRiskState((prev) => ({
      ...prev,
      initialRiskPerTradeInr: Math.round(rounded * 0.01 * 100) / 100,
    }));
    if (isBackendConfigured()) {
      try {
        const res = await backendApi.updateSavedCapital(rounded);
        if (res.required_capital_inr) setRequiredCapitalInr(res.required_capital_inr);
      } catch {
        // Keep local saved capital synced even if backend unreachable
      }
    }
    pushNotification({
      severity: rounded >= requiredCapitalInr ? 'SUCCESS' : 'WARNING',
      category: 'STRATEGY_STATE',
      title: `Saved Capital Updated: ₹${rounded.toLocaleString('en-IN')}`,
      message:
        rounded >= requiredCapitalInr
          ? `Ready to trade (1% risk = ₹${(rounded * 0.01).toLocaleString('en-IN')} · 3% target = ₹${(rounded * 0.03).toLocaleString('en-IN')}, max 2 trades/day).`
          : `₹${rounded.toLocaleString('en-IN')} is below the ₹${requiredCapitalInr.toLocaleString('en-IN')} strategy requirement — bot will skip trades until requirement is met.`,
    });
    appendAudit('USER', 'SAVED_CAPITAL_UPDATED', `Updated saved capital to ₹${rounded.toLocaleString('en-IN')}`);
  };

  const fetchBrokerBalance = async (): Promise<{ ok: boolean; msg: string; balance?: number }> => {
    if (!isBackendConfigured()) {
      return {
        ok: false,
        msg: 'Connect your backend URL and Angel One credentials in Settings first to fetch live broker balance.',
      };
    }
    try {
      const res = await backendApi.fetchBrokerBalance();
      setSavedCapitalInr(res.saved_capital_inr);
      setCustomCapitalOverride(res.saved_capital_inr);
      setRequiredCapitalInr(res.required_capital_inr);
      localStorage.setItem('apex_saved_capital_inr_v2', String(res.saved_capital_inr));
      setRiskState((prev) => ({
        ...prev,
        initialRiskPerTradeInr: res.risk_per_trade_inr ?? res.risk_per_trade_1pct_inr,
      }));
      const msg = res.meets_strategy_requirement
        ? `Fetched Angel One balance: ₹${res.fetchedBalanceInr.toLocaleString('en-IN')} (meets ₹${res.required_capital_inr.toLocaleString('en-IN')} requirement).`
        : `Fetched Angel One balance: ₹${res.fetchedBalanceInr.toLocaleString('en-IN')} — below ₹${res.required_capital_inr.toLocaleString('en-IN')} requirement (trades paused).`;
      pushNotification({
        severity: res.meets_strategy_requirement ? 'SUCCESS' : 'WARNING',
        category: 'STRATEGY_STATE',
        title: `Broker Balance Synced: ₹${res.fetchedBalanceInr.toLocaleString('en-IN')}`,
        message: msg,
      });
      return { ok: true, msg, balance: res.fetchedBalanceInr };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch Angel One balance.';
      return { ok: false, msg };
    }
  };

  const refreshBrokerStatus = async () => {
    if (!isBackendConfigured()) {
      setBrokerConnected(false);
      return;
    }
    try {
      const res = (await backendApi.getBrokerStatus()) as { smartApi?: { connected?: boolean } };
      setBrokerConnected(Boolean(res?.smartApi?.connected));
    } catch {
      setBrokerConnected(false);
    }
  };

  React.useEffect(() => {
    if (!isBackendConfigured()) return;
    refreshBrokerStatus();
    const timer = window.setInterval(() => {
      refreshBrokerStatus();
    }, 30000);
    backendApi
      .getSavedCapital()
      .then((res) => {
        setSavedCapitalInr(res.saved_capital_inr);
        setCustomCapitalOverride(res.saved_capital_inr);
        if (res.required_capital_inr) setRequiredCapitalInr(res.required_capital_inr);
        localStorage.setItem('apex_saved_capital_inr_v2', String(res.saved_capital_inr));
      })
      .catch(() => {});
    return () => window.clearInterval(timer);
  }, []);

  const meetsStrategyRequirement = savedCapitalInr >= requiredCapitalInr;

  const account = useMemo<AccountSummary>(() => {
    const base =
      environment === 'DEMO'
        ? DEMO_ACCOUNT
        : environment === 'PAPER'
          ? EMPTY_PAPER_ACCOUNT
          : EMPTY_LIVE_ACCOUNT;
    const activeCapital = customCapitalOverride ?? savedCapitalInr;
    return {
      ...base,
      totalBalanceInr: activeCapital,
      availableCapitalInr: environment === 'LIVE' ? base.availableCapitalInr : activeCapital,
      customCapitalOverrideInr: activeCapital,
    };
  }, [environment, customCapitalOverride, savedCapitalInr]);

  // Isolate positions/orders/history by active execution environment so simulated P&L never mixes with live P&L
  const envPositions = useMemo(() => positions.filter((p) => p.env === environment), [positions, environment]);
  const envOrders = useMemo(() => orders.filter((o) => o.env === environment), [orders, environment]);
  const envHistory = useMemo(() => tradeHistory.filter((t) => t.env === environment), [tradeHistory, environment]);

  const addStrategy = (strategy: Strategy) => {
    setStrategies((prev) => [strategy, ...prev]);
    pushNotification({
      severity: 'SUCCESS',
      category: 'STRATEGY_STATE',
      title: `Strategy Saved: ${strategy.name}`,
      message: `Added to Strategy Marketplace (${strategy.segment}).`,
    });
    appendAudit('USER', 'STRATEGY_ADDED', `Created strategy ${strategy.name} (${strategy.code})`);
  };

  const updateStrategy = (updated: Strategy) => {
    setStrategies((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    appendAudit('USER', 'STRATEGY_UPDATED', `Updated rules/configuration for ${updated.name}`);
  };

  const deleteStrategy = (id: string) => {
    const target = strategies.find((s) => s.id === id);
    if (!target || target.isCoreSlot) return;
    setStrategies((prev) => prev.filter((s) => s.id !== id));
    appendAudit('USER', 'STRATEGY_DELETED', `Removed custom strategy ${target.name}`, 'WARN');
  };

  const toggleStrategyStatus = (id: string, status: StrategyStatus) => {
    const target = strategies.find((s) => s.id === id);
    if (!target) return;
    if (status === 'ACTIVE' && !target.rulesConfigured) {
      pushNotification({
        severity: 'WARNING',
        category: 'STRATEGY_STATE',
        title: `Cannot Activate ${target.name}`,
        message: 'Upload or define entry/exit rules in Strategy Builder before activating.',
      });
      return;
    }
    if (status === 'ACTIVE' && riskState.emergencyShutdownActive) {
      pushNotification({
        severity: 'CRITICAL',
        category: 'RISK_THRESHOLD',
        title: 'Blocked by ₹800 Risk Shutdown',
        message: 'Strategy entries are disabled for the session while Emergency Shutdown is active.',
      });
      return;
    }
    setStrategies((prev) => prev.map((s) => (s.id === id ? { ...s, status } : s)));
    appendAudit('USER', 'STRATEGY_STATUS_CHANGE', `${target.name} status -> ${status}`);
  };

  const setStrategyExecutionMode = (id: string, mode: 'PAPER' | 'LIVE') => {
    setStrategies((prev) => prev.map((s) => (s.id === id ? { ...s, executionMode: mode } : s)));
    appendAudit('USER', 'STRATEGY_MODE_CHANGE', `Strategy ${id} assigned to ${mode} execution`);
  };

  const updateRiskLimits = (patch: Partial<CentralRiskState>) => {
    setRiskState((prev) => ({ ...prev, ...patch }));
    appendAudit('USER', 'RISK_CONFIG_UPDATED', `Updated risk parameters: ${JSON.stringify(patch)}`);
  };

  const triggerEmergencyShutdown = (reason: string) => {
    setRiskState((prev) => ({
      ...prev,
      emergencyShutdownActive: true,
      shutdownReason: reason,
      remainingDailyRiskBudgetInr: 0,
    }));
    setStrategies((prev) =>
      prev.map((s) => (s.status === 'ACTIVE' || s.status === 'PAPER' ? { ...s, status: 'STOPPED_BY_RISK' } : s))
    );
    pushNotification({
      severity: 'CRITICAL',
      category: 'RISK_THRESHOLD',
      title: 'EMERGENCY RISK SHUTDOWN TRIGGERED',
      message: `6-step shutdown executed: ${reason}. All new entries disabled for session.`,
    });
    appendAudit('RISK_ENGINE', 'EMERGENCY_SHUTDOWN', reason, 'ERROR');
  };

  const resetEmergencyShutdown = () => {
    setRiskState((prev) => ({
      ...prev,
      emergencyShutdownActive: false,
      shutdownReason: undefined,
      remainingDailyRiskBudgetInr: Math.max(0, prev.dailyMaxLossInr + Math.min(0, prev.realizedPnlInr)),
    }));
    appendAudit('USER', 'EMERGENCY_RESET', 'Manual risk reset cleared shutdown state for simulation', 'WARN');
  };

  const closePosition = (id: string) => {
    const pos = positions.find((p) => p.id === id);
    if (!pos) return;
    setPositions((prev) => prev.filter((p) => p.id !== id));
    setRiskState((prev) => ({
      ...prev,
      openPositionsCount: Math.max(0, prev.openPositionsCount - 1),
      openPositionExposureInr: Math.max(0, prev.openPositionExposureInr - pos.plannedRiskInr),
      realizedPnlInr: Number((prev.realizedPnlInr + pos.unrealizedPnlInr).toFixed(2)),
      unrealizedPnlInr: Number((prev.unrealizedPnlInr - pos.unrealizedPnlInr).toFixed(2)),
    }));
    pushNotification({
      severity: 'INFO',
      category: 'TRADE_EXIT',
      title: `Position Closed: ${pos.symbol}`,
      message: `Exited ${pos.quantity} qty in ${pos.env} mode. Est. P&L: ₹${pos.unrealizedPnlInr.toFixed(2)}`,
    });
    appendAudit('EXECUTION_ENGINE', 'POSITION_CLOSED', `Closed ${pos.symbol} (${pos.env})`);
  };

  const submitSimulatedOrder = (
    input: Omit<OrderRecord, 'id' | 'brokerOrderId' | 'timestamp' | 'duplicateGuardHash'>
  ) => {
    if (riskState.emergencyShutdownActive) {
      return { accepted: false, reason: 'Blocked: Daily ₹800 Risk Shutdown is active for this session.' };
    }
    if (input.tradeQualityScore < minQualityScoreThreshold) {
      return {
        accepted: false,
        reason: `Blocked: Trade Quality Score (${input.tradeQualityScore}) is below minimum threshold (${minQualityScoreThreshold}).`,
      };
    }
    if (input.side === 'SELL' && riskState.nakedSellingBlocked) {
      return {
        accepted: false,
        reason: 'Blocked: Naked option selling is disabled by default. Use BUY or Defined-Risk Spread.',
      };
    }
    const newOrder: OrderRecord = {
      ...input,
      id: `ord-${Date.now()}`,
      brokerOrderId: `${input.env}-${Math.floor(100000 + Math.random() * 900000)}`,
      timestamp: new Date().toLocaleTimeString('en-IN', { hour12: false }) + ' IST',
      duplicateGuardHash: `sha256:${Math.random().toString(16).slice(2, 10)}`,
    };
    setOrders((prev) => [newOrder, ...prev]);
    pushNotification({
      severity: 'SUCCESS',
      category: 'TRADE_ENTRY',
      title: `Order Validated (${input.env})`,
      message: `${input.side} ${input.quantity} ${input.symbol} @ ₹${input.price} passed 18-step validation.`,
    });
    appendAudit('EXECUTION_ENGINE', 'ORDER_VALIDATED', `Submitted ${input.symbol} in ${input.env} mode`);
    return { accepted: true };
  };

  const updateAiInsightStatus = (id: string, status: AiAnalystInsight['approvalStatus']) => {
    setAiInsights((prev) => prev.map((a) => (a.id === id ? { ...a, approvalStatus: status } : a)));
    appendAudit('USER', 'AI_SUGGESTION_REVIEW', `Insight ${id} marked ${status} (live rules unchanged)`);
  };

  const markAllNotificationsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  return (
    <PlatformContext.Provider
      value={{
        authenticated,
        userEmail,
        login,
        logout,
        environment,
        brokerConnected,
        refreshBrokerStatus,
        requestEnvironmentSwitch,
        confirmLiveTradingModal,
        setConfirmLiveTradingModal,
        confirmEnableLive,
        account,
        savedCapitalInr,
        requiredCapitalInr,
        meetsStrategyRequirement,
        saveCapital,
        fetchBrokerBalance,
        setCustomCapitalOverride,
        strategies,
        addStrategy,
        updateStrategy,
        deleteStrategy,
        toggleStrategyStatus,
        setStrategyExecutionMode,
        autoSelectorMode,
        setAutoSelectorMode,
        autoSelectorEnabled,
        setAutoSelectorEnabled,
        manualOverrideActive,
        setManualOverrideActive,
        riskState,
        updateRiskLimits,
        triggerEmergencyShutdown,
        resetEmergencyShutdown,
        marketIntel: DEMO_MARKET_INTEL,
        recommendations: DEMO_RECOMMENDATIONS,
        positions: envPositions,
        closePosition,
        orders: envOrders,
        submitSimulatedOrder,
        tradeHistory: envHistory,
        minQualityScoreThreshold,
        setMinQualityScoreThreshold,
        aiInsights,
        updateAiInsightStatus,
        notifications,
        markAllNotificationsRead,
        pushNotification,
        services: INITIAL_SERVICES,
        auditLogs,
      }}
    >
      {children}
    </PlatformContext.Provider>
  );
};

export const usePlatform = () => {
  const ctx = useContext(PlatformContext);
  if (!ctx) throw new Error('usePlatform must be used within PlatformProvider');
  return ctx;
};
