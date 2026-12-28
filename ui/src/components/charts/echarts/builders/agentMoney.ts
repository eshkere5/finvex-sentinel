import type { EChartsOption } from 'echarts';
import { CHART } from '../../chartTokens';
import { FONT_SANS, THEME } from '../../../../lib/theme';
import { escapeHtml, fmtMskDate, fmtMskDateTime, fmtMskTime } from '../format';

export interface AgentMoneyPoint { t: number; v: number }

export interface AgentMoneySeries { id: string; name: string; points: AgentMoneyPoint[] }

export interface AgentMoneyInput {
  series: AgentMoneySeries[];
  /** Агент, выбранный в таблице: его линия яркая, остальные приглушены. */
  selected: string | null;
  money: (value: number) => string;
  ariaLabel: string;
  /** 390 px: подписи у концов линий не помещаются. */
  compact?: boolean;
}

/** Больше ~2000 точек не рисуем: прореживаем равномерно, последнюю точку сохраняем. */
export function downsample<T>(items: T[], max = 2000): T[] {
  if (items.length <= max) return items;
  const step = items.length / max;
  const out: T[] = [];
  for (let i = 0; i < max - 1; i++) out.push(items[Math.floor(i * step)]);
  out.push(items[items.length - 1]);
  return out;
}

const last = (s: AgentMoneySeries): number => s.points[s.points.length - 1].v;
const whole = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

/** Обычный шаг между точками: разрыв заметно длиннее него рисуется разрывом линии. */
function usualStep(points: AgentMoneyPoint[]): number {
  const steps = points.slice(1).map((p, i) => p.t - points[i].t).sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)] ?? 0;
}

function withGaps(points: AgentMoneyPoint[]): Array<[number, number | null]> {
  const limit = usualStep(points) * 4;
  return points.flatMap((p, i): Array<[number, number | null]> => {
    const before = points[i - 1];
    return before && p.t - before.t > limit ? [[before.t + 1, null], [p.t, p.v]] : [[p.t, p.v]];
  });
}

/** Результат каждого агента в деньгах. Подписаны выбранный, лучший и худший: двенадцать подписей не прочитать. */
export function buildAgentMoneyOption({ series: raw, selected, money, ariaLabel, compact }: AgentMoneyInput): EChartsOption {
  const series = raw.filter(s => s.points.length > 0);
  const values = series.flatMap(s => s.points.map(p => p.v));
  const low = Math.min(0, ...values), high = Math.max(0, ...values);
  const pad = Math.max((high - low) * 0.1, 1e-6);
  const axis = high - low < 20 ? cents : whole;
  const times = series.flatMap(s => s.points.map(p => p.t));
  const t0 = times.length ? Math.min(...times) : 0, t1 = times.length ? Math.max(...times) : 1;
  const days = t1 - t0 > 36 * 3_600_000;
  const ranked = [...series].sort((a, b) => last(b) - last(a));
  const named: AgentMoneySeries[] = [];
  for (const s of compact ? [] : [ranked.find(r => r.id === selected), ranked[0], ranked[ranked.length - 1]]) {
    // Подписи у концов сами не расходятся: близкую к уже показанной пропускаем.
    if (s && named.every(n => Math.abs(last(n) - last(s)) > (high - low) * 0.09)) named.push(s);
  }
  const room = named.length ? 132 : 12;
  const short = (name: string) => (name.length > 16 ? `${name.slice(0, 15)}…` : name);
  return {
    animationDuration: 300,
    animationDurationUpdate: 0,
    aria: { enabled: true, decal: { show: false }, label: { description: ariaLabel } },
    grid: { left: Math.max(axis.format(high).length, axis.format(low).length) * 7 + 18, right: room, top: 12, bottom: 28 },
    xAxis: {
      type: 'time', min: t0, max: t1,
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
        if (!first?.value) return '';
        const at = first.value[0];
        const rows = series
          .map(s => ({ s, p: [...s.points].reverse().find(p => p.t <= at) }))
          .filter((r): r is { s: AgentMoneySeries; p: AgentMoneyPoint } => Boolean(r.p))
          .sort((a, b) => b.p.v - a.p.v)
          .map(({ s, p }) => `<div style="display:flex;gap:18px;justify-content:space-between;line-height:1.6">`
            + `<span style="color:${s.id === selected ? CHART.price : CHART.axis}">${escapeHtml(s.name)}</span>`
            + `<span style="font-variant-numeric:tabular-nums">${escapeHtml(money(p.v))}</span></div>`);
        return `<div style="color:${THEME.ink}"><div style="color:${CHART.axis};margin-bottom:4px">${fmtMskDateTime(at)}</div>${rows.join('')}</div>`;
      },
    },
    series: [
      ...series.map(s => {
        const on = s.id === selected;
        const color = on ? CHART.price : THEME.ink4;
        return {
          id: s.id, name: s.name, type: 'line', data: withGaps(s.points), connectNulls: false, showSymbol: false,
          z: on ? 4 : 3, triggerLineEvent: true,
          lineStyle: { width: on ? 2.5 : 1.25, color }, itemStyle: { color },
          emphasis: { lineStyle: { width: 2.5, color: on ? CHART.price : THEME.ink2 } },
          endLabel: named.includes(s) ? {
            show: true, formatter: short(s.name), color: on ? CHART.price : THEME.ink2, fontFamily: FONT_SANS, fontSize: 12, distance: 8,
          } : { show: false },
        };
      }),
      {
        name: '', type: 'line', data: [[t0, 0], [t1, 0]], symbol: 'none', silent: true, z: 2, animation: false,
        tooltip: { show: false }, lineStyle: { width: 1, type: [3, 4], color: CHART.axis },
      },
    ],
  } as unknown as EChartsOption;
}
