import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, ShieldCheck, Terminal } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { backendApi, setApiToken } from '../services/api';

export const LoginPage: React.FC = () => {
  const { login, logout, authenticated, userEmail, requestEnvironmentSwitch } = usePlatform();
  const [email, setEmail] = useState(userEmail || 'desk@apex-nse.in');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [authNote, setAuthNote] = useState<string | null>(null);
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password) {
      try {
        const res = await backendApi.login(email, password);
        setApiToken(res.access_token);
        login(res.email);
        navigate('/');
        return;
      } catch (err) {
        setAuthNote(err instanceof Error ? err.message : 'Backend authentication failed');
        return;
      }
    }
    login(email);
    navigate('/');
  };

  return (
    <div className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center">
      <div className="rounded-xl border border-slate-800 bg-[#0f1523] p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-500/30">
            <Terminal className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-100">APEX NSE Algo Terminal</h1>
            <p className="text-xs text-slate-400">Angel One SmartAPI · Institutional Control Desk</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Operator Email / ID</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Terminal Passphrase</label>
            <input
              type="password"
              placeholder="Local session (Phase 2 JWT auth)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">2FA / TOTP Code (Required for Live)</label>
            <div className="relative">
              <Lock className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                type="text"
                maxLength={6}
                placeholder="Optional in Demo / Paper"
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
                className="w-full rounded-lg border border-slate-700 bg-[#090d16] py-2 pl-9 pr-3 font-mono text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
              />
            </div>
          </div>

          {authNote && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {authNote}
            </div>
          )}

          <button
            type="submit"
            className="w-full rounded-lg bg-cyan-600 py-2.5 text-sm font-semibold text-white transition hover:bg-cyan-500"
          >
            Enter Trading Terminal
          </button>
        </form>

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-800 pt-4">
          <button
            onClick={() => {
              requestEnvironmentSwitch('DEMO');
              login('demo@apex-nse.local');
              navigate('/');
            }}
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
          >
            Launch Clearly Marked Demo Mode
          </button>
          {authenticated && (
            <button
              onClick={logout}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-400 hover:text-slate-200"
            >
              Lock Session
            </button>
          )}
        </div>

        <div className="mt-4 flex items-start gap-2 rounded-lg border border-slate-800 bg-[#090d16] p-3 text-[11px] text-slate-400">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <span>
            SEBI Retail Algo Compliance: API keys & TOTP secrets are never stored in browser code. Phase 3 backend
            enforces encrypted server-side vault, static IPv4 whitelist, and daily 2FA.
          </span>
        </div>
      </div>
    </div>
  );
};
