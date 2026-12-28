import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { EChart } from './EChart';
import { CHART } from '../chartTokens';
import { THEME, fmtNum, priceDigits } from '../../../lib/theme';
import { SIDE_COLOR, SIDE_LABEL, bubble, move, priceMove, sum, time } from '../../../lib/flow';
import type { FlowEvent, FlowMinute } from '../../../types/flow';
import { fmtMskTime } from './format';

const MINUTE = 60_000;
const row = (name: string, value: string) => `<div style="display:flex;gap:18px;justify-content:space-between;line-height:1.6">`
  + `<span style="color:${CHART.axis}">${name}</span><span style="font-variant-numeric:tabular-nums">${value}</span></div>`;

/** Цена с отметками крупных сделок, под ней покупки вверх и продажи вниз по минутам. */
export default function FlowEChart({ minutes, events, threshold, now, height }: {
  minutes: FlowMinute[]; events: FlowEvent[]; threshold: number; now: number; height: number;
}) {
  const option = useMemo<EChartsOption>(() => {
    const from = minutes[0].t, to = minutes[minutes.length - 1].t + MINUTE;
    const inside = events.filter(e => e.t >= from && e.t <= to);
    const priced = minutes.filter(m => m.price !== null);
    const values = [...priced.map(m => m.price as number), ...inside.map(e => e.price)];
    const low = Math.min(...values), high = Math.max(...values), pad = (high - low || high * 0.001) * 0.14;
    const digits = priceDigits(high) > 2 ? priceDigits(high) : high - low > 20 ? 0 : 2;
    const axis = (v: number) => fmtNum(v, digits);
    const left = axis(high).length * 7 + 14;
    const max = Math.max(1, ...minutes.map(m => m.buy === null ? m.total / 2 : Math.max(m.buy, m.total - m.buy)));
    const byTime = new Map(minutes.map(m => [m.t + MINUTE / 2, m]));
    const mid = (m: FlowMinute) => m.t + MINUTE / 2;
    const bar = (name: string, color: string, value: (m: FlowMinute) => number | null) => ({
      name, type: 'bar', stack: 'flow', xAxisIndex: 1, yAxisIndex: 1, barWidth: '72%', barMaxWidth: 6, itemStyle: { color },
      data: minutes.map(m => [mid(m), value(m)]),
    });
    return {
      grid: [{ left, right: 14, top: 10, bottom: '38%' }, { left, right: 14, top: '68%', bottom: 26 }],
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      xAxis: [
        { type: 'time', min: from, max: to, axisLabel: { show: false }, axisLine: { show: false }, splitLine: { show: false } },
        { type: 'time', gridIndex: 1, min: from, max: to, axisLabel: { hideOverlap: true, formatter: (v: number) => fmtMskTime(v) }, splitLine: { show: false } },
      ],
      yAxis: [
        { type: 'value', min: low - pad, max: high + pad, splitNumber: 4, axisLabel: { showMinLabel: false, showMaxLabel: false, formatter: axis } },
        { type: 'value', gridIndex: 1, min: -max, max, interval: max, axisLabel: { formatter: (v: number) => v ? sum(Math.abs(v)) : '' }, splitLine: { show: false } },
      ],
      tooltip: {
        trigger: 'item',
        formatter: (raw: unknown) => {
          const p = raw as { data?: { event?: FlowEvent }; value?: [number, number] };
          const e = p.data?.event;
          if (e) {
            return `<div style="color:${THEME.ink}"><div style="color:${SIDE_COLOR[e.side]};margin-bottom:4px">${SIDE_LABEL[e.side]} ${sum(e.value)}</div>`
              + row('Время', time(e.t)) + row('Цена', fmtNum(e.price, priceDigits(e.price)))
              + row('Через 1 мин', move(priceMove(e, e.after_1m))) + row('Через 5 мин', move(priceMove(e, e.after_5m))) + '</div>';
          }
          const m = p.value ? byTime.get(p.value[0]) : undefined;
          if (!m) return '';
          return `<div style="color:${THEME.ink}"><div style="color:${CHART.axis};margin-bottom:4px">${fmtMskTime(m.t)}</div>`
            + (m.buy === null ? row('Оборот', sum(m.total)) : row('Покупки', sum(m.buy)) + row('Продажи', sum(m.total - m.buy))) + '</div>';
        },
      },
      series: [
        { name: 'Цена', type: 'line', data: priced.map(m => [Math.min(m.t + MINUTE, Math.max(now, m.t)), m.price]), showSymbol: false, silent: true, z: 2,
          lineStyle: { width: 1.5, color: CHART.price }, itemStyle: { color: CHART.price } },
        { name: 'Крупные сделки', type: 'scatter', z: 4, data: inside.map(e => ({
          value: [e.t, e.price], event: e, symbolSize: bubble(e.value, threshold, 22) * 2,
          itemStyle: { color: SIDE_COLOR[e.side] + '59', borderColor: SIDE_COLOR[e.side], borderWidth: 1.5 } })) },
        bar('Покупки', SIDE_COLOR.buy, m => m.buy),
        bar('Продажи', SIDE_COLOR.sell, m => m.buy === null ? null : m.buy - m.total),
        bar('Оборот', '#33424F', m => m.buy === null ? m.total / 2 : null),
        bar('Оборот вниз', '#33424F', m => m.buy === null ? -m.total / 2 : null),
      ],
    } as EChartsOption;
  }, [minutes, events, threshold, now]);
  return (
    <div data-chart="flow" data-chart-points={events.length}>
      <EChart option={option} height={height} ariaLabel={`Цена за ${minutes.length} минут и крупные сделки, отмечено ${events.length}. Ниже покупки и продажи по минутам.`} />
    </div>
  );
}
