import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FileUp, Save, ShieldCheck } from 'lucide-react';
import { usePlatform } from '../context/PlatformContext';
import { Strategy, TradingSegment } from '../types/trading';

export const StrategyBuilderPage: React.FC = () => {
  const { strategies, addStrategy, updateStrategy } = usePlatform();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const editId = searchParams.get('edit');
  const existing = strategies.find((s) => s.id === editId) ?? strategies[0];

  const [targetId, setTargetId] = useState<string>(existing?.id ?? 'strat-vwap-pullback');
  const [name, setName] = useState(existing?.name ?? '');
  const [code, setCode] = useState(existing?.code ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [segment, setSegment] = useState<TradingSegment>(existing?.segment ?? 'NIFTY_OPTIONS');
  const [requiredCapital, setRequiredCapital] = useState(existing?.requiredCapitalInr ?? 25000);
  const [marginRequired, setMarginRequired] = useState(existing?.marginRequiredInr ?? 15000);
  const [riskPerTrade, setRiskPerTrade] = useState(existing?.riskPerTradeInr ?? 200);
  const [stopLossConfig, setStopLossConfig] = useState(existing?.stopLossConfig ?? '');
  const [targetConfig, setTargetConfig] = useState(existing?.targetConfig ?? '');
  const [instrumentSelection, setInstrumentSelection] = useState(existing?.rules.instrumentSelection ?? '');
  const [entryText, setEntryText] = useState(existing?.rules.entryConditions.join('\n') ?? '');
  const [exitText, setExitText] = useState(existing?.rules.exitConditions.join('\n') ?? '');
  const [uploadedFileName, setUploadedFileName] = useState<string | undefined>(existing?.rules.uploadedFileName);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    const found = strategies.find((s) => s.id === targetId);
    if (found) {
      setName(found.name);
      setCode(found.code);
      setDescription(found.description);
      setSegment(found.segment);
      setRequiredCapital(found.requiredCapitalInr);
      setMarginRequired(found.marginRequiredInr);
      setRiskPerTrade(found.riskPerTradeInr);
      setStopLossConfig(found.stopLossConfig);
      setTargetConfig(found.targetConfig);
      setInstrumentSelection(found.rules.instrumentSelection);
      setEntryText(found.rules.entryConditions.join('\n'));
      setExitText(found.rules.exitConditions.join('\n'));
      setUploadedFileName(found.rules.uploadedFileName);
    }
  }, [targetId, strategies]);

  const handleJsonUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadedFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (parsed.description) setDescription(parsed.description);
        if (parsed.instrumentSelection) setInstrumentSelection(parsed.instrumentSelection);
        if (Array.isArray(parsed.entryConditions)) setEntryText(parsed.entryConditions.join('\n'));
        if (Array.isArray(parsed.exitConditions)) setExitText(parsed.exitConditions.join('\n'));
        if (parsed.stopLossConfig) setStopLossConfig(parsed.stopLossConfig);
        if (parsed.targetConfig) setTargetConfig(parsed.targetConfig);
        setStatusMessage(`Loaded rule specification from ${file.name}. Review and save below.`);
      } catch {
        setStatusMessage('Invalid JSON file. Expected fields: entryConditions[], exitConditions[], stopLossConfig.');
      }
    };
    reader.readAsText(file);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const entries = entryText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const exits = exitText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    if (entries.length === 0 || exits.length === 0) {
      setStatusMessage('Please define at least one Entry Condition and one Exit Condition.');
      return;
    }

    const found = strategies.find((s) => s.id === targetId);
    if (found) {
      const updated: Strategy = {
        ...found,
        name: name || found.name,
        description,
        segment,
        rulesConfigured: true,
        requiredCapitalInr: Number(requiredCapital),
        marginRequiredInr: Number(marginRequired),
        riskPerTradeInr: Math.min(800, Number(riskPerTrade)),
        stopLossConfig,
        targetConfig,
        status: found.status === 'DRAFT' ? 'PAUSED' : found.status,
        rules: {
          ...found.rules,
          entryConditions: entries,
          exitConditions: exits,
          instrumentSelection,
          uploadedFileName,
          lastUpdatedAt: new Date().toISOString(),
        },
      };
      updateStrategy(updated);
      navigate('/marketplace');
      return;
    }

    const created: Strategy = {
      id: `strat-custom-${Date.now()}`,
      code: (code || name).toUpperCase().replace(/\s+/g, '_'),
      name: name || 'Custom Strategy',
      isCoreSlot: false,
      rulesConfigured: true,
      description: description || 'User-defined custom NSE strategy.',
      segment,
      status: 'PAUSED',
      executionMode: 'PAPER',
      requiredCapitalInr: Number(requiredCapital),
      marginRequiredInr: Number(marginRequired),
      riskPerTradeInr: Math.min(800, Number(riskPerTrade)),
      stopLossConfig,
      targetConfig,
      maxOpenPositions: 1,
      suitableRegimes: ['TRENDING_BULLISH', 'SIDEWAYS_RANGE'],
      rules: {
        entryConditions: entries,
        exitConditions: exits,
        instrumentSelection,
        expiryPreference: 'WEEKLY_CURRENT',
        optionSidePolicy: 'BUY_ONLY',
        nakedSellingAllowed: false,
        uploadedFileName,
        lastUpdatedAt: new Date().toISOString(),
      },
      metrics: {
        sampleSize: 0,
        winRatePct: 0,
        profitFactor: 0,
        maxDrawdownInr: 0,
        avgProfitInr: 0,
        avgLossInr: 0,
        netPnlInr: 0,
        sharpeRatio: 0,
        expectancyInr: 0,
        chargesPaidInr: 0,
        backtestReturnPct: 0,
        paperPnlInr: 0,
      },
    };
    addStrategy(created);
    navigate('/marketplace');
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <h1 className="text-lg font-bold text-slate-100">VWAP Pullback & 1-Hour Breakout Rule Editor</h1>
        <p className="text-xs text-slate-400">
          Review or customize Strategy 1 (VWAP Pullback) and Strategy 2 (1-Hour Breakout) parameters or upload a JSON
          rule specification.
        </p>
      </div>

      <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-slate-800 bg-[#0f1523] p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Target Strategy Slot</label>
            <select
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100"
            >
              <option value="NEW">+ Create New Custom Strategy</option>
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  Edit: {s.name} ({s.rulesConfigured ? 'Configured' : 'Awaiting Rules'})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Upload Rule Spec (.json)</label>
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-cyan-500/40 bg-cyan-500/5 px-3 py-2 text-xs text-cyan-300 hover:bg-cyan-500/10">
              <FileUp className="h-4 w-4" />
              <span>{uploadedFileName ? `Loaded: ${uploadedFileName}` : 'Choose JSON Strategy File'}</span>
              <input type="file" accept=".json" onChange={handleJsonUpload} className="hidden" />
            </label>
          </div>
        </div>

        {statusMessage && (
          <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-200">
            {statusMessage}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-slate-400">Strategy Name</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Alpha Opening Drive"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Trading Segment</label>
            <select
              value={segment}
              onChange={(e) => setSegment(e.target.value as TradingSegment)}
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100"
            >
              <option value="NIFTY_OPTIONS">NIFTY Options (NFO)</option>
              <option value="BANKNIFTY_OPTIONS">BANKNIFTY Options (NFO)</option>
              <option value="NFO_OPTIONS">Other NSE/NFO Options</option>
              <option value="EQUITY_INTRADAY">Equity Intraday (NSE)</option>
              <option value="FUTURES_MODULE">Futures (Future Module)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Instrument Selection Rule</label>
            <input
              required
              value={instrumentSelection}
              onChange={(e) => setInstrumentSelection(e.target.value)}
              placeholder="e.g. NIFTY Weekly ATM CE/PE"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs text-slate-400">Description</label>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100"
          />
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs text-slate-400">Req. Capital (₹)</label>
            <input
              type="number"
              value={requiredCapital}
              onChange={(e) => setRequiredCapital(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Req. Margin (₹)</label>
            <input
              type="number"
              value={marginRequired}
              onChange={(e) => setMarginRequired(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Risk / Trade (₹)</label>
            <input
              type="number"
              max={800}
              value={riskPerTrade}
              onChange={(e) => setRiskPerTrade(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 font-mono text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Stop Loss Rule</label>
            <input
              required
              value={stopLossConfig}
              onChange={(e) => setStopLossConfig(e.target.value)}
              placeholder="e.g. -10% option premium"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">Target Rule</label>
            <input
              required
              value={targetConfig}
              onChange={(e) => setTargetConfig(e.target.value)}
              placeholder="e.g. +20% + Trail SL"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] px-3 py-2 text-xs text-slate-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Entry Conditions (one per line)</label>
            <textarea
              rows={5}
              required
              value={entryText}
              onChange={(e) => setEntryText(e.target.value)}
              placeholder="e.g.&#10;5m Close > VWAP&#10;RSI(14) > 55&#10;Bid-Ask Spread <= 0.4%"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] p-3 font-mono text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Exit Conditions (one per line)</label>
            <textarea
              rows={5}
              required
              value={exitText}
              onChange={(e) => setExitText(e.target.value)}
              placeholder="e.g.&#10;Hard SL at ₹200 max risk&#10;Trail SL at +12%&#10;Square off at 15:15 IST"
              className="w-full rounded-lg border border-slate-700 bg-[#090d16] p-3 font-mono text-xs text-slate-100"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Naked option selling is locked OFF. Strategy enters PAUSED state until validated & activated.</span>
          </div>
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
          >
            <Save className="h-4 w-4" /> Save Strategy Rules
          </button>
        </div>
      </form>
    </div>
  );
};
