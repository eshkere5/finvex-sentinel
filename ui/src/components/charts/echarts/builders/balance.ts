import type { EChartsOption } from 'echarts';
import { CHART } from '../../chartTokens';
import { DECISION_COLOR, FONT_SANS, THEME } from '../../../../lib/theme';
import { escapeHtml } from '../format';

export interface BalanceBucket {
  minKey: number;
  label: string;
  allow: number;
  revise: number;
  deny: number;
  needs: number;
}

export interface BalanceInput {
  buckets: BalanceBucket[];
  /** 390 px: подписи у концов заменяются легендой. */
  compact?: boolean;
  reducedMotion?: boolean;
}

const SERIES = [
  { key: 'allow' as const, label: 'допуск', color: DECISION_COLOR.allow },
  { key: 'stopped' as const, label: 'барьеры', color: DECISION_COLOR.revise },
];

const stoppedOf = (b: BalanceBucket): number => b.revise + b.deny + b.needs;

function tooltipHtml(bucket: BalanceBucket): string {
  const rows = [
    { label: 'Разрешено', value: bucket.allow, color: DECISION_COLOR.allow },
    { label: 'Доработать', value: bucket.revise, color: DECISION_COLOR.revise },
    { label: 'Отклонено', value: bucket.deny, color: DECISION_COLOR.deny },
    { label: 'Нужно согласование', value: bucket.needs, color: DECISION_COLOR.needs_approval },
  ].filter(row => row.value > 0).sort((a, b) => b.value - a.value);
  const total = bucket.allow + bucket.revise + bucket.deny + bucket.needs;
  const body = rows.map(row => `<div style="display:flex;gap:16px;justify-content:space-between;line-height:1.5">`
    + `<span style="color:${row.color}">${escapeHtml(row.label)}</span>`
    + `<span style="font-variant-numeric:tabular-nums;color:${THEME.ink}">${row.value}</span></div>`).join('');
  return `<div style="max-width:280px;color:${THEME.ink}">`
    + `<div style="color:${CHART.axis};margin-bottom:4px">${escapeHtml(bucket.label)} · всего ${total}</div>${body}</div>`;
}

/**
 * «Допуск и барьеры»: две линии по интервалам, средние пунктиром и метки максимумов.
 * При равных итогах подпись у конца одна — иначе строки наложились бы.
 */
export function buildBalanceOption(input: BalanceInput): EChartsOption {
  const buckets = input.buckets;
  const allow = buckets.map(b => b.allow);
  const stopped = buckets.map(stoppedOf);
  const all = [...allow, ...stopped];
  const maxV = Math.max(1, ...all);
  const scaleMax = maxV + (maxV >= 4 ? Math.ceil(maxV * 0.25) : 1);
  const last = buckets.length - 1;
  const allowLast = allow[last] ?? 0;
  const stoppedLast = stopped[last] ?? 0;
  const sameEnds = allowLast === stoppedLast;
  const averages = [allow, stopped].map(values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0));
  const maxima = [allow, stopped].map(values => {
    let index = 0;
    values.forEach((v, i) => { if (v > values[index]) index = i; });
    return { index, value: values[index] ?? 0 };
  });
  const badgePosition = (si: number) =>
    si === 1 && maxima[0].index === maxima[1].index && maxima[0].value > 0 ? 'bottom' as const : 'top' as const;
  const allowN = allow.reduce((a, b) => a + b, 0);
  const reviseN = buckets.reduce((a, b) => a + b.revise, 0);
  const denyN = buckets.reduce((a, b) => a + b.deny, 0);
  const needsN = buckets.reduce((a, b) => a + b.needs, 0);
  const netN = allowN - reviseN - denyN - needsN;
  const ariaLabel = `Допуск и барьеры по ${buckets.length} интервалам. Разрешено ${allowN}, барьеры ${reviseN + denyN + needsN}, чистый итог ${netN}.`;

  const helper = (value: number, color: string) => ({
    name: '',
    type: 'line' as const,
    data: buckets.map(() => value),
    symbol: 'none',
    silent: true,
    z: 1,
    animation: false,
    emphasis: { disabled: true },
    tooltip: { show: false },
    lineStyle: { color, width: 1, type: [2, 5], opacity: 0.45 },
    endLabel: { show: false },
  });

  const line = (si: number) => {
    const values = si === 0 ? allow : stopped;
    const color = SERIES[si].color;
    const endText = `${SERIES[si].label} ${values[last] ?? 0}`;
    return {
      name: SERIES[si].label,
      type: 'line' as const,
      data: values.map((value, i) => ({
        value,
        symbolSize: value > 0 ? 4 : 0,
        label: maxima[si].index === i && value > 0 ? {
          show: true,
          position: badgePosition(si),
          distance: 7,
          formatter: String(value),
          color: THEME.bg,
          backgroundColor: color,
          borderRadius: 8,
          padding: [2, 6],
          fontSize: 10.5,
          fontWeight: 600,
          fontFamily: CHART.font,
        } : { show: false },
      })),
      symbol: 'circle',
      showSymbol: true,
      smooth: false,
      z: 3,
      lineStyle: { width: 2, color },
      itemStyle: { color },
      emphasis: { focus: 'series' as const },
      endLabel: input.compact ? { show: false } : {
        show: !(sameEnds && si === 1),
        formatter: sameEnds && si === 0 ? `${endText} · барьеры ${stoppedLast}` : endText,
        color,
        fontFamily: FONT_SANS,
        fontSize: 11,
        distance: 6,
        lineHeight: 16,
      },
    };
  };

  const option = {
    animation: !input.reducedMotion,
    animationDuration: 300,
    animationDurationUpdate: 0,
    animationEasing: 'cubicOut',
    aria: { enabled: true, decal: { show: false }, label: { description: ariaLabel } },
    grid: { left: 42, right: input.compact ? 16 : 96, top: 34, bottom: 30 },
    xAxis: {
      type: 'category',
      data: buckets.map(b => b.label),
      axisTick: { show: false },
      axisLabel: { hideOverlap: true, interval: 'auto' },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: scaleMax,
      minInterval: 1,
      name: 'вердиктов',
      nameLocation: 'end',
      nameGap: 10,
      nameTextStyle: { color: CHART.axis, fontFamily: CHART.fontSans, fontSize: 10, align: 'left' },
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: CHART.crosshair } },
      formatter: (raw: unknown) => {
        const params = Array.isArray(raw) ? raw as Array<{ dataIndex: number }> : [];
        const bucket = buckets[params[0]?.dataIndex ?? -1];
        return bucket ? tooltipHtml(bucket) : '';
      },
    },
    labelLayout: { hideOverlap: true },
    series: [line(0), line(1), helper(averages[0], DECISION_COLOR.allow), helper(averages[1], DECISION_COLOR.revise)],
  };
  return option as unknown as EChartsOption;
}
