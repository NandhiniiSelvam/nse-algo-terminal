import React, { useState } from 'react';
import { AlertTriangle, Lock, X } from 'lucide-react';

interface ConfirmLiveModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (totpCode: string) => void;
}

export const ConfirmLiveModal: React.FC<ConfirmLiveModalProps> = ({ open, onClose, onConfirm }) => {
  const [totp, setTotp] = useState('');
  const [ackRisk, setAckRisk] = useState(false);

  if (!open) return null;

  const canSubmit = totp.trim().length >= 6 && ackRisk;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-xl border border-rose-500/40 bg-[#0f1523] p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5 text-rose-400">
            <AlertTriangle className="h-5 w-5" />
            <h3 className="text-base font-semibold text-slate-100">Explicit Live Trading Confirmation</h3>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs leading-relaxed text-slate-300">
          <p className="rounded border border-rose-500/30 bg-rose-500/10 p-3 text-rose-200">
            You are switching execution mode to <strong>LIVE ANGEL ONE</strong>. Real capital is at risk. Neither
            backtesting nor AI confidence scores guarantee profits. Slippage, gaps, or API disconnects can cause losses
            beyond the ₹800 software limit.
          </p>
          <ul className="list-disc space-y-1 pl-4 text-slate-400">
            <li>SEBI Static IPv4 whitelist & daily TOTP 2FA required (Phase 3/12 backend).</li>
            <li>Naked option selling remains blocked by default.</li>
            <li>Live P&L ledger stays strictly isolated from Paper and Demo ledgers.</li>
          </ul>
        </div>

        <div className="mt-4 space-y-3">
          <label className="flex items-start gap-2.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={ackRisk}
              onChange={(e) => setAckRisk(e.target.checked)}
              className="mt-0.5 rounded border-slate-600 bg-slate-900"
            />
            <span>
              I understand live execution places real NSE/NFO orders via Angel One SmartAPI and acknowledge capital risk.
            </span>
          </label>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">
              Enter 6-digit 2FA / TOTP Verification Code
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                type="text"
                maxLength={6}
                placeholder="e.g. 482910"
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pl-9 pr-3 font-mono text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Cancel (Stay Safe)
          </button>
          <button
            disabled={!canSubmit}
            onClick={() => {
              onConfirm(totp);
              setTotp('');
              setAckRisk(false);
            }}
            className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Confirm & Arm LIVE Mode
          </button>
        </div>
      </div>
    </div>
  );
};
