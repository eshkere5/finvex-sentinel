import type { Candle, DecisionKind, TerminalMarker } from '../types/terminal';

export interface Outcome {
  decision: DecisionKind;
  count: number;
  /** Среднее изменение цены в сторону сделки, %, на каждом баре после решения. Нулевая точка: момент решения. */
  path: number[];
}

const ORDER: DecisionKind[] = ['allow', 'revise', 'deny', 'needs_approval'];

/** Берутся только решения, после которых прошёл весь отрезок: иначе состав меняется по ходу линии и она скачет.
 * Точка h: закрытие последней свечи, закрытой к часу h. Пока биржа не торгует, цена стоит на месте. */
export function decisionOutcomes(markers: Pick<TerminalMarker, 'ts' | 'side' | 'decision'>[], bars: Candle[], horizon: number, now = Date.now() / 1000, barSec = 3600): Outcome[] {
  const closed = bars.filter(b => b.t + barSec <= now);
  const end = closed.length ? closed[closed.length - 1].t + barSec : -Infinity;
  const paths = new Map<DecisionKind, number[][]>();
  for (const m of markers) {
    const at = Date.parse(m.ts) / 1000;
    if (!closed.length || closed[0].t + barSec > at || !(end > at + (horizon - 1) * barSec)) continue;
    const dir = m.side === 'buy' ? 1 : -1;
    const path: number[] = [];
    let k = 0, base = 0;
    for (let h = 0; h <= horizon; h += 1) {
      while (k + 1 < closed.length && closed[k + 1].t + barSec <= at + h * barSec) k += 1;
      if (h === 0) base = closed[k].c;
      path.push(dir * (closed[k].c / base - 1) * 100);
    }
    paths.set(m.decision, [...(paths.get(m.decision) ?? []), path]);
  }
  return ORDER.flatMap(decision => {
    const list = paths.get(decision);
    if (!list) return [];
    return [{ decision, count: list.length, path: list[0].map((_, h) => list.reduce((sum, p) => sum + p[h], 0) / list.length) }];
  });
}

/** Круглые деления шкалы, ноль всегда среди них. */
export function percentTicks(values: number[], target = 4): number[] {
  const lo = Math.min(0, ...values), hi = Math.max(0, ...values);
  const raw = Math.max(hi - lo, 0.2) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(k => k >= raw - 1e-12) ?? 10 * mag;
  const from = Math.floor(lo / step + 1e-9), to = Math.max(from + 1, Math.ceil(hi / step - 1e-9));
  return Array.from({ length: to - from + 1 }, (_, i) => Number(((from + i) * step).toFixed(6)));
}
