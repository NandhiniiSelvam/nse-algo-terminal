import React from 'react';
import { AlertCircle, FlaskConical, Radio } from 'lucide-react';
import { usePlatform } from '../../context/PlatformContext';

export const EnvironmentBanner: React.FC = () => {
  const { environment } = usePlatform();

  if (environment === 'DEMO') {
    return (
      <div className="flex items-center border-b border-amber-500/15 bg-amber-500/5 px-4 py-1.5 text-xs text-amber-200/90 lg:px-6">
        <FlaskConical className="mr-2 h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span>
          <strong>Demo Mode:</strong> Sample prices for safe practice — switch to <strong>Paper (Safe)</strong> for live market charts without real money.
        </span>
      </div>
    );
  }

  if (environment === 'PAPER') {
    return (
      <div className="flex items-center border-b border-cyan-500/15 bg-cyan-500/5 px-4 py-1.5 text-xs text-cyan-200/90 lg:px-6">
        <Radio className="mr-2 h-3.5 w-3.5 shrink-0 text-cyan-400" />
        <span>
          <strong>Paper Trading (Safe):</strong> Live NIFTY &amp; SENSEX market data — trades are simulated with no real broker orders.
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center border-b border-rose-500/25 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-200 lg:px-6">
      <AlertCircle className="mr-2 h-3.5 w-3.5 shrink-0 text-rose-400" />
      <span>
        <strong>Live Trading Armed:</strong> Real orders guarded by the ₹800 daily loss limit.
      </span>
    </div>
  );
};
