import React from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, PlugZap } from 'lucide-react';
import { usePlatform } from '../../context/PlatformContext';

export const EnvironmentBanner: React.FC = () => {
  const { brokerConnected, riskState } = usePlatform();

  if (brokerConnected) {
    return (
      <div className="flex items-center justify-between border-b border-emerald-500/20 bg-emerald-500/10 px-4 py-1.5 text-xs text-emerald-200 lg:px-6">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>
            <strong>Angel One Live API Active:</strong> Automated NIFTY 50 &amp; SENSEX option trading runs Mon–Fri (9:45 AM – 3:15 PM IST) even when offline · Daily loss guard ₹{riskState.dailyMaxLossInr}.
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-200 lg:px-6">
      <div className="flex items-center gap-2">
        <PlugZap className="h-3.5 w-3.5 shrink-0 text-amber-400" />
        <span>
          <strong>Angel One Live Mode:</strong> Connect your SmartAPI profile in{' '}
          <Link to="/settings" className="font-semibold underline hover:text-white">
            Settings
          </Link>{' '}
          to start automated live API trades (use <strong>Backtest</strong> anytime for offline historical verification).
        </span>
      </div>
    </div>
  );
};
