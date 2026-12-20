import type { EChartsOption } from 'echarts';
import { CHART } from '../../chartTokens';
import { FONT_SANS, THEME } from '../../../../lib/theme';
import { escapeHtml, fmtMskTime } from '../format';

export interface AgentPoint {
  t: number;
  v: number | null;
}

export interface AgentSeries {
  id: string;
  name: string;
  color: string;
  points: AgentPoint[];
}

export interface AgentBalanceInput {
  series: AgentSeries[];
  windowLabel: string;
  demo: boolean;
  /** 390 px: подписи у концов заменяются легендой. */
  compact?: boolean;
  reducedMotion?: boolean;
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

const signed = (v: number): string => (v > 0 ? `+${v}` : String(v));

function tooltipHtml(title: string, rows: Array<{ color: string; name: string; value: number }>): string {
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  const body = sorted
    .map(row => `<div style="display:flex;gap:16px;justify-content:space-between;line-height:1.5">`
      + `<span style="color:${row.color}">${escapeHtml(row.name)}</span>`
      + `<span style="font-variant-numeric:tabular-nums;color:${THEME.ink}">${signed(row.value)}</span></div>`)
    .join('');
  return `<div style="max-width:260px;color:${THEME.ink}">`
    + `<div style="color:${CHART.axis};margin-bottom:4px">${escapeHtml(title)}</div>${body}</div>`;
}

/**
 * «Баланс агентов во времени»: линии по агентам, нулевая линия и пунктирные границы.
 * Нулевая и граничные линии — вспомогательные серии, чтобы не подключать markLine
 * в пилотной волне; в подсказку они не попадают.
 */
export function buildAgentBalanceOption(input: AgentBalanceInput): EChartsOption {
  const series = input.series
    .map(s => ({ ...s, points: downsample(s.points) }))
    .filter(s => s.points.length > 0);
  const values = series.flatMap(s => s.points.map(p => p.v).filter((v): v is number => v !== null));
  const bound = Math.max(1, ...values.map(v => Math.abs(v))) + 1;
  const times = series.flatMap(s => s.points.map(p => p.t)).filter(t => Number.isFinite(t));
  const t0 = times.length ? Math.min(...times) : Date.now() - 3_600_000;
  const t1 = times.length ? Math.max(...times) : Date.now();
  const pad = t1 === t0 ? 1_800_000 : Math.max(60_000, (t1 - t0) * 0.04);
  const endLabel = !input.compact && series.length <= 6;
  // У endLabel нет автоматического разведения: две серии с одинаковым итогом
  // дали бы наложенные подписи. Показываем подпись только первой из равных.
  const labelled = new Set<number>();
  const showEndLabel = new Map<string, boolean>();
  for (const s of series) {
    const lastValue = s.points[s.points.length - 1]?.v;
    if (!endLabel || lastValue === null || lastValue === undefined || labelled.has(lastValue)) {
      showEndLabel.set(s.id, false);
      continue;
    }
    labelled.add(lastValue);
    showEndLabel.set(s.id, true);
  }
  const points = series.reduce((n, s) => n + s.points.length, 0);
  const ariaLabel = `Баланс агентов во времени: ${series.length} агентов, ${points} точек, окно ${input.windowLabel}.`;
  const helper = (value: number, color: string, dashed: boolean) => ({
    name: '',
    type: 'line' as const,
    data: [[t0 - pad, value], [t1 + pad, value]],
    symbol: 'none',
    silent: true,
    z: 1,
    animation: false,
    emphasis: { disabled: true },
    tooltip: { show: false },
    lineStyle: { color, width: 1, type: dashed ? [2, 4] : 'solid' },
  });

  const option = {
    animation: !input.reducedMotion,
    animationDuration: 300,
    animationDurationUpdate: 0,
    animationEasing: 'cubicOut',
    aria: { enabled: true, decal: { show: false }, label: { description: ariaLabel } },
    grid: { left: 48, right: endLabel ? 112 : 24, top: 38, bottom: 30 },
    xAxis: {
      type: 'time',
      min: t0 - pad,
      max: t1 + pad,
      axisLabel: { hideOverlap: true, formatter: (value: number) => fmtMskTime(value) },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      min: -bound,
      max: bound,
      name: 'допуск − правки/отказы',
      nameLocation: 'end',
      nameGap: 12,
      nameTextStyle: { color: CHART.axis, fontFamily: CHART.fontSans, fontSize: 10, align: 'left' },
      axisLabel: { formatter: (value: number) => signed(value) },
    },
    labelLayout: { moveOverlap: 'shiftY', hideOverlap: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: CHART.crosshair } },
      formatter: (raw: unknown) => {
        const params = Array.isArray(raw) ? raw as Array<{
          axisValue?: number | string;
          seriesIndex: number;
          color: string;
          value: unknown;
        }> : [];
        const real = params.filter(p => p.seriesIndex < series.length);
        if (!real.length) return '';
        const first = real[0];
        const at = typeof first.axisValue === 'number'
          ? first.axisValue
          : Number(Array.isArray(first.value) ? first.value[0] : first.axisValue);
        return tooltipHtml(fmtMskTime(Number.isFinite(at) ? at : t0), real.map(p => ({
          color: series[p.seriesIndex]?.color ?? p.color,
          name: series[p.seriesIndex]?.name ?? '',
          value: Number(Array.isArray(p.value) ? p.value[1] : p.value),
        })));
      },
    },
    series: [
      ...series.map((s, index) => ({
        id: s.id,
        name: s.name,
        type: 'line' as const,
        data: s.points.map(p => [p.t, p.v]),
        connectNulls: false,
        showSymbol: s.points.length <= 40,
        symbolSize: 5,
        smooth: false,
        z: 3,
        lineStyle: { width: 2, color: s.color },
        itemStyle: { color: s.color },
        emphasis: { focus: 'series' as const },
        endLabel: showEndLabel.get(s.id) ? {
          show: true,
          formatter: s.name,
          color: s.color,
          fontFamily: FONT_SANS,
          fontSize: 11,
          distance: 6,
        } : { show: false },
        markLine: index === 0 ? undefined : undefined,
      })),
      helper(0, CHART.baseline, false),
      helper(bound, CHART.gridFaint, true),
      helper(-bound, CHART.gridFaint, true),
    ],
  };
  return option as unknown as EChartsOption;
}
