import React, { useEffect, useRef } from 'react';
import { ColorType, createChart } from 'lightweight-charts';

interface EquityPoint {
  time: string;
  value: number;
}

interface EquityCurveChartProps {
  data: EquityPoint[];
  height?: number;
  title?: string;
}

export const EquityCurveChart: React.FC<EquityCurveChartProps> = ({ data, height = 240, title }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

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
      timeScale: { borderColor: '#1e293b' },
      rightPriceScale: { borderColor: '#1e293b' },
    });

    const area = chart.addAreaSeries({
      lineColor: '#22d3ee',
      topColor: 'rgba(34, 211, 238, 0.35)',
      bottomColor: 'rgba(34, 211, 238, 0.02)',
      lineWidth: 2,
    });
    area.setData(data);
    chart.timeScale().fitContent();

    const onResize = () => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.remove();
    };
  }, [data, height]);

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#0b101b]">
      {title && (
        <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2 text-xs">
          <span className="font-semibold text-slate-200">{title}</span>
          <span className="font-mono text-[11px] text-slate-400">Equity Curve (₹)</span>
        </div>
      )}
      <div ref={containerRef} className="w-full" />
    </div>
  );
};
