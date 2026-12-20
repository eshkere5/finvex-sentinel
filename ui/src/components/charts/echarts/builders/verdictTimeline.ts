import type { EChartsOption } from 'echarts';
import { CHART } from '../../chartTokens';
import { DECISION_COLOR, THEME } from '../../../../lib/theme';
import { escapeHtml, fmtMskTime } from '../format';

export interface VerdictBucket {
  minKey: number;
  label: string;
  allow: number;
  revise: number;
  deny: number;
  needs: number;
}

export type VerdictKey = 'allow' | 'revise' | 'deny' | 'needs';

export interface VerdictTimelineInput {
  buckets: VerdictBucket[];
  /** full — inside + slider (десктоп), inside — только колесо/жест (390 px). */
  zoom: 'full' | 'inside';
  compact: boolean;
  reducedMotion?: boolean;
}

const SERIES: Array<{ key: VerdictKey; label: string; color: string }> = [
  { key: 'allow', label: 'Разрешено', color: DECISION_COLOR.allow },
  { key: 'revise', label: 'Доработать', color: DECISION_COLOR.revise },
  { key: 'deny', label: 'Отклонено', color: DECISION_COLOR.deny },
  { key: 'needs', label: 'Нужно согласование', color: DECISION_COLOR.needs_approval },
];

const valueOf = (bucket: VerdictBucket, key: VerdictKey): number => {
  const raw = key === 'needs' ? (bucket as VerdictBucket & { needs_approval?: number }).needs : bucket[key];
  return Number.isFinite(raw) ? Number(raw) : 0;
};

/** Верхняя ненулевая серия получает скругление: столбик выглядит как один цельный. */
function topSeriesKey(bucket: VerdictBucket): VerdictKey | null {
  for (let i = SERIES.length - 1; i >= 0; i--) {
    if (valueOf(bucket, SERIES[i].key) > 0) return SERIES[i].key;
  }
  return null;
}

export function buildVerdictTimelineOption(input: VerdictTimelineInput): EChartsOption {
  const buckets = input.buckets;
  const present = SERIES.filter(s => buckets.some(b => valueOf(b, s.key) > 0));
  const totals = buckets.map(b => SERIES.reduce((n, s) => n + valueOf(b, s.key), 0));
  const allowN = buckets.reduce((n, b) => n + b.allow, 0);
  const reviseN = buckets.reduce((n, b) => n + b.revise, 0);
  const denyN = buckets.reduce((n, b) => n + b.deny, 0);
  const needsN = buckets.reduce((n, b) => n + valueOf(b, 'needs'), 0);
  const slider = input.zoom === 'full' && !input.compact && buckets.length >= 30;
  const ariaLabel = `Решения во времени: ${buckets.length} интервалов, разрешено ${allowN}, доработать ${reviseN}, отклонено ${denyN}`
    + `${needsN ? `, нужно согласование ${needsN}` : ''}.`;

  const dataZoom = [{
    type: 'inside' as const,
    xAxisIndex: 0,
    filterMode: 'none' as const,
    zoomOnMouseWheel: true,
    moveOnMouseMove: true,
  }];
  if (slider) {
    dataZoom.push({
      type: 'slider' as never,
      xAxisIndex: 0,
      height: 16,
      bottom: 6,
      borderColor: CHART.grid,
      backgroundColor: 'transparent',
      fillerColor: CHART.band,
      handleStyle: { color: CHART.focus, borderColor: CHART.focus },
      moveHandleStyle: { color: CHART.focus },
      dataBackground: { lineStyle: { color: CHART.seriesMuted }, areaStyle: { color: CHART.track } },
      textStyle: { color: CHART.axis, fontFamily: CHART.font, fontSize: 10 },
      brushSelect: false,
      filterMode: 'none' as const,
    } as never);
  }

  const option = {
    animation: !input.reducedMotion,
    animationDuration: 300,
    animationDurationUpdate: 0,
    animationEasing: 'cubicOut',
    aria: { enabled: true, decal: { show: false }, label: { description: ariaLabel } },
    grid: { left: 44, right: 16, top: 34, bottom: slider ? 58 : 30 },
    xAxis: {
      type: 'category',
      data: buckets.map(b => b.label),
      axisTick: { show: false },
      axisLabel: { hideOverlap: true, interval: 'auto' },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      name: 'вердиктов',
      nameLocation: 'end',
      nameGap: 10,
      minInterval: 1,
      nameTextStyle: { color: CHART.axis, fontFamily: CHART.fontSans, fontSize: 10, align: 'left' },
    },
    dataZoom,
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: CHART.hover } },
      formatter: (raw: unknown) => {
        const params = Array.isArray(raw) ? raw as Array<{ dataIndex: number }> : [];
        if (!params.length) return '';
        const index = params[0].dataIndex;
        const bucket = buckets[index];
        if (!bucket) return '';
        const rows = SERIES
          .map(s => ({ color: s.color, name: s.label, value: valueOf(bucket, s.key) }))
          .filter(row => row.value > 0)
          .sort((a, b) => b.value - a.value);
        const total = totals[index] ?? 0;
        const body = rows.map(row => `<div style="display:flex;gap:16px;justify-content:space-between;line-height:1.5">`
          + `<span style="color:${row.color}">${escapeHtml(row.name)}</span>`
          + `<span style="font-variant-numeric:tabular-nums;color:${THEME.ink}">${row.value}</span></div>`).join('');
        return `<div style="max-width:280px;color:${THEME.ink}">`
          + `<div style="color:${CHART.axis};margin-bottom:4px">${escapeHtml(bucket.label)} · всего ${total}</div>${body}</div>`;
      },
    },
    series: present.map(s => ({
      name: s.label,
      type: 'bar' as const,
      stack: 'verdicts',
      barMaxWidth: 18,
      itemStyle: { color: s.color },
      emphasis: { focus: 'series' as const },
      data: buckets.map(b => ({
        value: valueOf(b, s.key),
        itemStyle: topSeriesKey(b) === s.key ? { borderRadius: [3, 3, 0, 0] } : undefined,
      })),
    })),
  };
  return option as unknown as EChartsOption;
}
