import { useEffect, useRef, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { echarts } from './setup';
import { FINVEX_THEME } from './echartsTheme';

export interface EChartClick {
  dataIndex?: number;
  seriesIndex?: number;
  seriesName?: string;
  name?: string;
}

/**
 * Тонкая обёртка над ECharts: один экземпляр на смонтированный график, обновление
 * только через setOption (merge), resize по ResizeObserver, dispose при размонтировании.
 * Анимация выключается при prefers-reduced-motion.
 */
export function EChart({
  option,
  height,
  ariaLabel,
  className,
  onClick,
}: {
  option: EChartsOption;
  height: number;
  ariaLabel: string;
  className?: string;
  onClick?: (params: EChartClick) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null);
  const clickRef = useRef(onClick);
  clickRef.current = onClick;

  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const chart = echarts.init(host, FINVEX_THEME, { renderer: 'svg' });
    chartRef.current = chart;
    chart.on('click', (params: unknown) => {
      const p = params as { dataIndex?: number; seriesIndex?: number; seriesName?: string; name?: string };
      clickRef.current?.({ dataIndex: p.dataIndex, seriesIndex: p.seriesIndex, seriesName: p.seriesName, name: p.name });
    });

    const observer = new ResizeObserver(() => {
      if (chart.isDisposed()) return;
      chart.resize();
    });
    observer.observe(host);

    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || chart.isDisposed()) return;
    const base = option as EChartsOption & { animation?: boolean; animationDuration?: number };
    chart.setOption(
      {
        ...base,
        animation: reduced ? false : (base.animation ?? true),
        animationDuration: reduced ? 0 : Math.min(base.animationDuration ?? 300, 400),
        animationDurationUpdate: 0,
      },
      { notMerge: false, lazyUpdate: true },
    );
  }, [option, reduced]);

  return (
    <div
      ref={hostRef}
      role="img"
      aria-label={ariaLabel}
      data-chart-animation={reduced ? 'off' : 'on'}
      className={className}
      style={{ width: '100%', height }}
    />
  );
}
