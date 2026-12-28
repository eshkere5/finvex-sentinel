/** Модель маркеров терминала: группировка по бару и стороне, вид стрелки, худший статус. */
import type { DecisionKind } from '../../types/terminal';

export const signalInk: Record<DecisionKind, string> = {
  allow: '#56e5b6', revise: '#ffca61', deny: '#ff797e', needs_approval: '#91bbff',
};

// One silhouette for the chart and its direction key, centred on (0, 0).
export const arrowPath = 'M0 -7 L7 1 H3 V7 H-3 V1 H-7 Z';

export interface MarkerLike {
  bar: number;
  side: 'buy' | 'sell';
  decision: DecisionKind;
}

export interface MarkerGroupModel<T extends MarkerLike = MarkerLike> {
  key: string;
  bar: number;
  side: 'buy' | 'sell';
  items: T[];
  worst: DecisionKind;
}

const SEVERITY: Record<DecisionKind, number> = { allow: 0, revise: 1, needs_approval: 2, deny: 3 };

export function worstDecision(items: Array<{ decision: DecisionKind }>): DecisionKind {
  let worst: DecisionKind = 'allow';
  for (const item of items) {
    if (SEVERITY[item.decision] > SEVERITY[worst]) worst = item.decision;
  }
  return worst;
}

/** Покупка — стрелка вверх под баром, продажа — вниз над баром: маркеры не перекрываются. */
export function markerShape(side: 'buy' | 'sell'): { shape: 'arrowUp' | 'arrowDown'; position: 'belowBar' | 'aboveBar' } {
  return side === 'buy'
    ? { shape: 'arrowUp', position: 'belowBar' }
    : { shape: 'arrowDown', position: 'aboveBar' };
}

/** Один бар и одна сторона — одна группа, чтобы подписи не накладывались. */
export function groupMarkers<T extends MarkerLike>(items: T[]): MarkerGroupModel<T>[] {
  const map = new Map<string, MarkerGroupModel<T>>();
  for (const item of items) {
    const key = `${item.bar}:${item.side}`;
    const group = map.get(key) ?? { key, bar: item.bar, side: item.side, items: [], worst: 'allow' as DecisionKind };
    group.items.push(item);
    map.set(key, group);
  }
  return [...map.values()]
    .map(group => ({ ...group, worst: worstDecision(group.items) }))
    .sort((a, b) => a.bar - b.bar || a.side.localeCompare(b.side));
}

/**
 * Кластеризация для плотного масштаба: соседние бары, расстояние между которыми
 * меньше `windowBars`, склеиваются в один маркер со счётчиком — стрелки не наезжают.
 */
export function clusterMarkers<T extends MarkerLike>(items: T[], windowBars: number): MarkerGroupModel<T>[] {
  const window = Math.max(1, Math.floor(windowBars));
  const groups: MarkerGroupModel<T>[] = [];
  for (const side of ['buy', 'sell'] as const) {
    const list = items.filter(item => item.side === side).sort((a, b) => a.bar - b.bar);
    let current: T[] = [];
    const flush = () => {
      if (!current.length) return;
      const first = current[0].bar;
      const last = current[current.length - 1].bar;
      groups.push({ key: `${first}:${last}:${side}`, bar: last, side, items: current, worst: worstDecision(current) });
      current = [];
    };
    for (const item of list) {
      if (current.length && item.bar - current[current.length - 1].bar >= window) flush();
      current.push(item);
    }
    flush();
  }
  return groups.sort((a, b) => a.bar - b.bar || a.side.localeCompare(b.side));
}

export function countByDecision(items: Array<{ decision: DecisionKind }>): Record<DecisionKind, number> {
  const counts: Record<DecisionKind, number> = { allow: 0, revise: 0, deny: 0, needs_approval: 0 };
  for (const item of items) counts[item.decision] += 1;
  return counts;
}
