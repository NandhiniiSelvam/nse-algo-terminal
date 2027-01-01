import { AutotradeResult } from '../services/api';

export interface SimCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function hhmm(ts: string): string {
  const clean = ts.replace('T', ' ');
  return clean.includes(' ') ? clean.split(' ')[1].slice(0, 5) : clean.slice(0, 5);
}

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function rsi14(closes: number[]): number {
  if (closes.length < 2) return 50;
  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gains.push(Math.max(d, 0));
    losses.push(Math.max(-d, 0));
  }
  const w = Math.min(14, gains.length);
  const avgG = gains.slice(-w).reduce((a, b) => a + b, 0) / w;
  const avgL = losses.slice(-w).reduce((a, b) => a + b, 0) / w;
  if (avgL === 0) return avgG > 0 ? 100 : 50;
  return Number((100 - 100 / (1 + avgG / avgL)).toFixed(2));
}

export function runClientAutotradeEngine(params: {
  symbol: string;
  savedCapital: number;
  candles: SimCandle[];
  dailyTurnoverCr: number;
  majorNewsEvent: boolean;
  mode: 'DEMO' | 'PAPER' | 'LIVE';
  minRequiredCapital?: number;
}): AutotradeResult {
  const { symbol, savedCapital, candles, dailyTurnoverCr, majorNewsEvent, mode, minRequiredCapital = 10000 } = params;
  const riskPerTrade = Number((savedCapital * 0.01).toFixed(2));
  const normSym = symbol.toUpperCase().trim();
  if (normSym !== 'NIFTY 50' && normSym !== 'NIFTY' && normSym !== 'SENSEX') {
    return {
      capital: savedCapital,
      required_capital: minRequiredCapital,
      capital_requirement_met: savedCapital >= minRequiredCapital,
      strategy_used: 'None',
      risk_per_trade: riskPerTrade,
      stop_loss: 0,
      target: 0,
      quantity: 0,
      direction: 'NONE',
      entry_price: 0,
      trade_valid: false,
      logs: [`Market '${symbol}' disabled. Only NIFTY 50 and SENSEX markets are enabled.`],
      failover_triggered: false,
      message: `Market '${symbol}' disabled. Only NIFTY 50 and SENSEX markets are enabled.`,
    };
  }
  const logs: string[] = [`Market: ${symbol} | Retrieved latest saved capital: ₹${savedCapital.toLocaleString('en-IN')}.`];
  logs.push(`[Strategy 1: VWAP Pullback] Risk per trade (1%) = ₹${riskPerTrade.toLocaleString('en-IN')} (1:3 RR).`);

  if (savedCapital < minRequiredCapital) {
    const msg = `Capital ₹${savedCapital.toLocaleString('en-IN')} below strategy requirement (₹${minRequiredCapital.toLocaleString('en-IN')}) — no trade taken.`;
    logs.push(`[Capital Guard] ${msg}`);
    return {
      capital: savedCapital,
      required_capital: minRequiredCapital,
      capital_requirement_met: false,
      strategy_used: 'None',
      risk_per_trade: riskPerTrade,
      stop_loss: 0,
      target: 0,
      quantity: 0,
      direction: 'NONE',
      entry_price: 0,
      trade_valid: false,
      logs,
      failover_triggered: true,
      message: msg,
      angel_one_api: { action: 'NONE', status: 'CAPITAL_REQUIREMENT_NOT_MET' },
    };
  }

  const latest = candles[candles.length - 1];
  const barTime = hhmm(latest.timestamp);

  // Strategy 1 checks
  let s1FailReason: string | null = null;
  if (barTime < '09:45' || barTime > '11:30') {
    s1FailReason = `Time ${barTime} outside 9:45 AM–11:30 AM window.`;
  } else if (dailyTurnoverCr < 50) {
    s1FailReason = `Daily turnover ₹${dailyTurnoverCr} Cr < ₹50 Cr minimum.`;
  } else if (majorNewsEvent) {
    s1FailReason = 'Major news event flag active.';
  }

  // Compute VWAP & 20-bar avg volume
  let cumPv = 0;
  let cumV = 0;
  const vwaps = candles.map((c) => {
    const tp = (c.high + c.low + c.close) / 3;
    cumPv += tp * c.volume;
    cumV += c.volume;
    return Number((cumPv / Math.max(cumV, 1)).toFixed(2));
  });
  const vwapNow = vwaps[vwaps.length - 1];
  const vwapPrev = vwaps[Math.max(0, vwaps.length - 2)];
  const prevVols = candles.slice(0, -1).slice(-20);
  const avgVol = prevVols.reduce((a, c) => a + c.volume, 0) / Math.max(1, prevVols.length);

  if (!s1FailReason) {
    if (avgVol > 1 && latest.volume <= avgVol) {
      s1FailReason = `Volume ${latest.volume} <= 20-period avg ${Math.round(avgVol)}.`;
    } else {
      const prevC = candles[Math.max(0, candles.length - 2)];
      const buyPullback = (latest.low <= vwapNow * 1.0025 || prevC.low <= vwapPrev * 1.0025) && latest.close > vwapNow && vwapNow >= vwapPrev;
      const sellRetest = (latest.high >= vwapNow * 0.9975 || prevC.high >= vwapPrev * 0.9975) && latest.close < vwapNow && vwapNow <= vwapPrev;

      if (buyPullback || sellRetest) {
        const direction = buyPullback ? 'BUY' : 'SELL';
        const sl = Number((direction === 'BUY' ? Math.min(vwapNow, latest.low) * 0.9995 : Math.max(vwapNow, latest.high) * 1.0005).toFixed(2));
        const slDist = Number(Math.abs(latest.close - sl).toFixed(2));
        const spotSlCap = Math.max(riskPerTrade, Number((latest.close * 0.005).toFixed(2)));
        if (slDist <= 0 || slDist > spotSlCap) {
          s1FailReason = `SL distance ₹${slDist} invalid or > ₹${spotSlCap}.`;
        } else {
          let qty = Math.min(Math.floor(riskPerTrade / slDist), Math.max(1, Math.floor(savedCapital / (latest.close * 0.1))));
          if (qty <= 0) qty = 1;
          if (qty <= 0) {
            s1FailReason = 'Calculated quantity is 0 for current saved capital.';
          } else {
            const target = Number((direction === 'BUY' ? latest.close + slDist * 3 : Math.max(0.05, latest.close - slDist * 3)).toFixed(2));
            logs.push(`[VWAP Confirmed] ${symbol} ${direction} @ ₹${latest.close} | VWAP=₹${vwapNow} | SL=₹${sl} | Target=₹${target} (1:3 RR) | Qty=${qty}`);
            return {
              capital: savedCapital,
              strategy_used: 'VWAP Pullback',
              risk_per_trade: riskPerTrade,
              stop_loss: sl,
              target,
              quantity: qty,
              direction,
              entry_price: latest.close,
              trade_valid: true,
              logs,
              failover_triggered: false,
              message: 'Strategy 1 (VWAP Pullback) trade confirmed.',
              angel_one_api: { action: 'PLACE_ORDER', mode, slManagement: 'DYNAMIC_VWAP_MODIFY', autoSquareOffTime: '15:15 IST' },
            };
          }
        }
      } else {
        s1FailReason = `No confirmed VWAP pullback/retest close (Close ₹${latest.close}, VWAP ₹${vwapNow}).`;
      }
    }
  }

  logs.push(`[Strategy 1 Failed] ${s1FailReason} -> Switching to Strategy 2 (1-Hour Breakout).`);

  // Strategy 2: 1-Hour Breakout
  const firstHour = candles.filter((c) => {
    const t = hhmm(c.timestamp);
    return t >= '09:15' && t < '10:15';
  });
  if (firstHour.length === 0 || barTime < '10:15' || barTime >= '15:15') {
    logs.push(`[1-Hour Breakout] Outside valid post-10:15 AM breakout window or missing 9:15–10:15 candle.`);
    return {
      capital: savedCapital,
      strategy_used: 'None',
      risk_per_trade: riskPerTrade,
      stop_loss: 0,
      target: 0,
      quantity: 0,
      direction: 'NONE',
      entry_price: 0,
      trade_valid: false,
      logs: [...logs, 'No valid trade today'],
      failover_triggered: true,
      message: 'No valid trade today',
      angel_one_api: { action: 'NONE', status: 'IDLE' },
    };
  }

  const h1High = Math.max(...firstHour.map((c) => c.high));
  const h1Low = Math.min(...firstHour.map((c) => c.low));
  const closes = candles.map((c) => c.close);
  const ema5 = ema(closes, 5).slice(-1)[0];
  const ema12 = ema(closes, 12).slice(-1)[0];
  const rsi = rsi14(closes);
  logs.push(`[1H Range] High=₹${h1High}, Low=₹${h1Low} | EMA5=${ema5.toFixed(2)}, EMA12=${ema12.toFixed(2)}, RSI14=${rsi}`);

  let s2Dir: 'BUY' | 'SELL' | 'NONE' = 'NONE';
  if ((latest.close > h1High || latest.high > h1High) && ema5 > ema12 && rsi > 50) s2Dir = 'BUY';
  if ((latest.close < h1Low || latest.low < h1Low) && ema5 < ema12 && rsi < 50) s2Dir = 'SELL';

  if (s2Dir === 'NONE') {
    logs.push('[1-Hour Breakout] Breakout or EMA/RSI filter rejected -> No valid trade today.');
    return {
      capital: savedCapital,
      strategy_used: 'None',
      risk_per_trade: riskPerTrade,
      stop_loss: 0,
      target: 0,
      quantity: 0,
      direction: 'NONE',
      entry_price: 0,
      trade_valid: false,
      logs: [...logs, 'No valid trade today'],
      failover_triggered: true,
      message: 'No valid trade today',
      angel_one_api: { action: 'NONE', status: 'IDLE' },
    };
  }

  const sl = Number((s2Dir === 'BUY' ? latest.close - 15 : latest.close + 15).toFixed(2));
  const target = Number((s2Dir === 'BUY' ? latest.close + 45 : Math.max(0.05, latest.close - 45)).toFixed(2));
  const qty = Math.min(Math.floor(riskPerTrade / 15), Math.max(1, Math.floor(savedCapital / (latest.close * 0.1))));

  if (qty <= 0) {
    logs.push('[1-Hour Breakout] Quantity=0 under saved capital -> No valid trade today.');
    return {
      capital: savedCapital,
      strategy_used: 'None',
      risk_per_trade: riskPerTrade,
      stop_loss: 0,
      target: 0,
      quantity: 0,
      direction: 'NONE',
      entry_price: 0,
      trade_valid: false,
      logs,
      failover_triggered: true,
      message: 'No valid trade today',
    };
  }

  logs.push(`[1H Breakout Confirmed] ${symbol} ${s2Dir} @ ₹${latest.close} | Fixed SL=₹${sl} | Fixed Target=₹${target} | Qty=${qty}`);
  return {
    capital: savedCapital,
    strategy_used: '1-Hour Breakout',
    risk_per_trade: riskPerTrade,
    stop_loss: sl,
    target,
    quantity: qty,
    direction: s2Dir,
    entry_price: latest.close,
    trade_valid: true,
    logs,
    failover_triggered: true,
    message: 'Strategy 2 (1-Hour Breakout) failover trade confirmed.',
    angel_one_api: { action: 'PLACE_ORDER', mode, slManagement: 'FIXED_15_30_RR', autoSquareOffTime: '15:15 IST' },
  };
}
