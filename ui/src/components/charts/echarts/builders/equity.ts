import type { EChartsOption } from 'echarts';
import { CHART } from '../../chartTokens';
import { THEME } from '../../../../lib/theme';
import { downsample } from './agentMoney';
import { fmtMskDate, fmtMskDateTime, fmtMskTime } from '../format';

export interface EquityPoint { t: number; equity: number; cash: number }

export interface EquityInput {
  points: EquityPoint[];
  money: (value: number) => string;
  ariaLabel: string;
  /** Перерыв длиннее этого рисуется разрывом: в это время счёт никто не читал. */
  gapMs: number;
}

const whole = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

/** Капитал во времени. Шкала не от нуля, поэтому уровень начала показан пунктиром. */
export function buildEquityOption({ points: raw, money, ariaLabel, gapMs }: EquityInput): EChartsOption {
  const points = downsample(raw);
  const start = points[0]?.equity ?? 0;
  const values = points.map(p => p.equity);
  const low = Math.min(start, ...values), high = Math.max(start, ...values);
  const pad = Math.max((high - low) * 0.12, Math.abs(high) * 0.0005, 1e-6);
  const axis = high - low < 20 ? cents : whole;
  const t0 = points[0]?.t ?? 0, t1 = points[points.length - 1]?.t ?? 1;
  const days = t1 - t0 > 36 * 3_600_000;
  const step = Math.max(gapMs, (raw.length / Math.max(points.length, 1)) * gapMs);
  const data: Array<[number, number | null]> = [];
  points.forEach((p, i) => {
    const before = points[i - 1];
    if (before && p.t - before.t > step) data.push([before.t + 1, null]);
    data.push([p.t, p.equity]);
  });
  const byTime = new Map(points.map(p => [p.t, p]));
  return {
    animationDuration: 300,
    aria: { enabled: true, decal: { show: false }, label: { description: ariaLabel } },
    grid: { left: Math.max(axis.format(high).length, axis.format(low).length) * 7 + 14, right: 12, top: 12, bottom: 28 },
    xAxis: {
      type: 'time', min: t0, max: t1, ...(days ? { minInterval: 86_400_000 } : {}),
      axisLabel: { hideOverlap: true, formatter: (v: number) => (days ? fmtMskDate : fmtMskTime)(v) },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value', min: low - pad, max: high + pad, splitNumber: 4,
      axisLabel: { showMinLabel: false, showMaxLabel: false, formatter: (v: number) => axis.format(v) },
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: CHART.crosshair } },
      formatter: (rawParams: unknown) => {
        const first = (Array.isArray(rawParams) ? rawParams : [])[0] as { value?: [number, number | null] } | undefined;
        const p = first?.value ? byTime.get(first.value[0]) : undefined;
        if (!p) return '';
        const row = (name: string, value: string) => `<div style="display:flex;gap:18px;justify-content:space-between;line-height:1.6">`
          + `<span style="color:${CHART.axis}">${name}</span><span style="font-variant-numeric:tabular-nums">${value}</span></div>`;
        return `<div style="color:${THEME.ink}"><div style="color:${CHART.axis};margin-bottom:4px">${fmtMskDateTime(p.t)}</div>`
          + row('Капитал', money(p.equity)) + row('Свободно', money(p.cash)) + row('В позициях', money(p.equity - p.cash)) + '</div>';
      },
    },
    series: [
      {
        name: 'Капитал', type: 'line', data, connectNulls: false, showSymbol: false, z: 3,
        lineStyle: { width: 2, color: CHART.price }, itemStyle: { color: CHART.price },
        areaStyle: { origin: 'start', color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
          colorStops: [{ offset: 0, color: CHART.areaTop }, { offset: 1, color: CHART.areaBottom }] } },
      },
      {
        name: '', type: 'line', data: [[t0, start], [t1, start]], symbol: 'none', silent: true, z: 2, animation: false,
        tooltip: { show: false }, lineStyle: { width: 1, type: [3, 4], color: CHART.axis },
      },
    ],
  } as EChartsOption;
}
