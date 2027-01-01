import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { PlatformProvider, usePlatform } from './context/PlatformContext';
import { Sidebar } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { EnvironmentBanner } from './components/layout/EnvironmentBanner';
import { ConfirmLiveModal } from './components/common/ConfirmModal';
import { ErrorBoundary } from './components/common/ErrorBoundary';

import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { MarketplacePage } from './pages/MarketplacePage';
import { StrategyBuilderPage } from './pages/StrategyBuilderPage';
import { AutoSelectorPage } from './pages/AutoSelectorPage';
import { MarketIntelPage } from './pages/MarketIntelPage';
import { CapitalPage } from './pages/CapitalPage';
import { TerminalPage } from './pages/TerminalPage';
import { PositionsPage } from './pages/PositionsPage';
import { OrdersPage } from './pages/OrdersPage';
import { RiskManagerPage } from './pages/RiskManagerPage';
import { BacktestingPage } from './pages/BacktestingPage';
import { PaperTradingPage } from './pages/PaperTradingPage';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { AiAnalystPage } from './pages/AiAnalystPage';
import { TradeHistoryPage } from './pages/TradeHistoryPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { ApiSettingsPage } from './pages/ApiSettingsPage';
import { SystemHealthPage } from './pages/SystemHealthPage';

const TerminalShell: React.FC = () => {
  const { confirmLiveTradingModal, setConfirmLiveTradingModal, confirmEnableLive } = usePlatform();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  return (
    <div className="flex h-screen overflow-hidden bg-[#090d16] text-slate-100">
      <Sidebar mobileOpen={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar onOpenMenu={() => setMobileMenuOpen(true)} />
        <EnvironmentBanner />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/marketplace" element={<MarketplacePage />} />
            <Route path="/builder" element={<StrategyBuilderPage />} />
            <Route path="/auto-selector" element={<AutoSelectorPage />} />
            <Route path="/market-intelligence" element={<MarketIntelPage />} />
            <Route path="/capital" element={<CapitalPage />} />
            <Route path="/nifty" element={<TerminalPage fixedMarket="NIFTY" />} />
            <Route path="/sensex" element={<TerminalPage fixedMarket="SENSEX" />} />
            <Route path="/terminal" element={<Navigate to="/nifty" replace />} />
            <Route path="/positions" element={<PositionsPage />} />
            <Route path="/orders" element={<OrdersPage />} />
            <Route path="/risk" element={<RiskManagerPage />} />
            <Route path="/backtest" element={<BacktestingPage />} />
            <Route path="/paper-trading" element={<PaperTradingPage />} />
            <Route path="/leaderboard" element={<LeaderboardPage />} />
            <Route path="/ai-analyst" element={<AiAnalystPage />} />
            <Route path="/history" element={<TradeHistoryPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="/settings" element={<ApiSettingsPage />} />
            <Route path="/system-health" element={<SystemHealthPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>

      <ConfirmLiveModal
        open={confirmLiveTradingModal}
        onClose={() => setConfirmLiveTradingModal(false)}
        onConfirm={confirmEnableLive}
      />
    </div>
  );
};

export function App() {
  return (
    <ErrorBoundary>
      <PlatformProvider>
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <TerminalShell />
        </BrowserRouter>
      </PlatformProvider>
    </ErrorBoundary>
  );
}

export default App;
