import { CandlePoint } from '../components/charts/PriceChart';

const TF_SECONDS: Record<'1m' | '5m' | '15m' | '1h', number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
};

/**
 * Updates the rightmost active candle smoothly in-place with a live Angel One tick
 * (rolling forward into a new bar at timeframe boundaries) without resetting chart zoom.
 */
export function applyLiveTickToCandles(
  prev: CandlePoint[],
  livePrice: number,
  unixTime: number,
  tf: '1m' | '5m' | '15m' | '1h'
): CandlePoint[] {
  if (prev.length === 0 || !Number.isFinite(livePrice) || livePrice <= 0 || !Number.isFinite(unixTime)) {
    return prev;
  }

  const last = prev[prev.length - 1];
  const safeUnixTime = Math.max(unixTime, last.time);
  const stepSec = TF_SECONDS[tf] ?? 300;
  const elapsed = safeUnixTime - last.time;

  if (elapsed >= stepSec) {
    const bucketOffset = Math.floor(elapsed / stepSec) * stepSec;
    const nextTime = last.time + bucketOffset;
    const nextBar: CandlePoint = {
      time: nextTime,
      open: last.close,
      high: Number(Math.max(last.close, livePrice).toFixed(2)),
      low: Number(Math.min(last.close, livePrice).toFixed(2)),
      close: Number(livePrice.toFixed(2)),
      volume: 0,
    };
    return [...prev, nextBar];
  }

  const updated: CandlePoint = {
    ...last,
    high: Number(Math.max(last.high, livePrice).toFixed(2)),
    low: Number(Math.min(last.low, livePrice).toFixed(2)),
    close: Number(livePrice.toFixed(2)),
  };
  return [...prev.slice(0, -1), updated];
}

/**
 * Merges incoming backend candle history without regressing an already-advanced live streaming bar
 * or triggering redundant React re-renders when bars are unchanged.
 */
export function mergeFreshCandles(prev: CandlePoint[], incoming: CandlePoint[]): CandlePoint[] {
  if (!incoming || incoming.length === 0) return prev;
  if (!prev || prev.length === 0) return incoming;

  const prevLast = prev[prev.length - 1];
  const incLast = incoming[incoming.length - 1];
  if (
    prev[0].time === incoming[0].time &&
    prev.length === incoming.length &&
    prevLast.time === incLast.time &&
    prevLast.close === incLast.close
  ) {
    return prev;
  }
  if (prev[0].time === incoming[0].time && prevLast.time > incLast.time) {
    return [...incoming, prevLast];
  }
  return incoming;
}
