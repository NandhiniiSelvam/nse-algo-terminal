import React, { useEffect, useRef } from 'react';
import { ColorType, createChart, IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts';

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

interface PriceChartProps {
  candles: CandlePoint[];
  height?: number;
  title?: string;
  /** Change this key (e.g. `${symbol}-${interval}`) only when switching market/timeframe to fit content once */
  resetViewKey?: string;
}

export const PriceChart: React.FC<PriceChartProps> = ({ candles, height = 320, title, resetViewKey }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const vwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const lastResetKeyRef = useRef<string | undefined>(undefined);
  const hasFittedOnceRef = useRef<boolean>(false);

  // Create chart instance once
  useEffect(() => {
    if (!containerRef.current) return;
    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: '#0b101b' },
        textColor: '#94a3b8',
      },
      grid: {
        vertLines: { color: '#161f33' },
        horzLines: { color: '#161f33' },
      },
      width: containerRef.current.clientWidth,
      height,
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: '#1e293b',
      },
      rightPriceScale: {
        borderColor: '#1e293b',
      },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderVisible: false,
      wickUpColor: '#10b981',
      wickDownColor: '#f43f5e',
    });

    const vwapLine = chart.addLineSeries({
      color: '#22d3ee',
      lineWidth: 2,
      title: 'VWAP',
    });

    const volumeSeries = chart.addHistogramSeries({
      color: '#334155',
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    vwapSeriesRef.current = vwapLine;
    volumeSeriesRef.current = volumeSeries;

    const handleResize = () => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      vwapSeriesRef.current = null;
      volumeSeriesRef.current = null;
      hasFittedOnceRef.current = false;
    };
  }, [height]);

  // Update data in-place while preserving the user's exact zoom & scroll position
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    const vwapLine = vwapSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!chart || !candleSeries || !vwapLine || !volumeSeries || candles.length === 0) return;

    const shouldFit = !hasFittedOnceRef.current || (resetViewKey !== undefined && lastResetKeyRef.current !== resetViewKey);
    const savedLogicalRange = !shouldFit ? chart.timeScale().getVisibleLogicalRange() : null;

    candleSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    let cumPv = 0;
    let cumVol = 0;
    const vwapData = candles.map((c) => {
      const typical = (c.high + c.low + c.close) / 3;
      const vol = Math.max(c.volume ?? 1000, 1);
      cumPv += typical * vol;
      cumVol += vol;
      return {
        time: c.time as UTCTimestamp,
        value: Number((cumPv / cumVol).toFixed(2)),
      };
    });
    vwapLine.setData(vwapData);

    volumeSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume ?? 0,
        color: c.close >= c.open ? 'rgba(16, 185, 129, 0.25)' : 'rgba(244, 63, 94, 0.25)',
      }))
    );

    if (shouldFit) {
      chart.timeScale().fitContent();
      hasFittedOnceRef.current = true;
      lastResetKeyRef.current = resetViewKey;
    } else if (savedLogicalRange) {
      chart.timeScale().setVisibleLogicalRange(savedLogicalRange);
    }
  }, [candles, resetViewKey]);

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#0b101b]">
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-2 text-xs">
          <span className="font-semibold text-slate-200">{title}</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => chartRef.current?.timeScale().fitContent()}
              className="rounded border border-slate-700 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:bg-slate-800"
              title="Reset zoom to fit all candles"
            >
              Reset Zoom
            </button>
            <span className="font-mono text-[11px] text-cyan-400">Candles + VWAP</span>
          </div>
        </div>
      )}
      <div ref={containerRef} className="w-full" />
    </div>
  );
};
