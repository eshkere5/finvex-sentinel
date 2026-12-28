import { useMemo } from 'react';
import { useApi } from '../lib/api';
import type { Deal, DealsView } from '../lib/deals';
import type { TerminalMarker } from '../types/terminal';

const NONE: Deal[] = [];

/** Сделки по видимым маркерам. Исход меняется не чаще раза в минуту: свечи минутные. */
export function useDeals(symbol: string, markers: TerminalMarker[]): Deal[] {
  const items = useApi<DealsView>(symbol && markers.length ? `/api/deals?symbol=${encodeURIComponent(symbol)}` : null, 20_000).data?.items;
  return useMemo(() => {
    if (!items?.length) return NONE;
    const shown = new Set(markers.map(m => m.id));
    return items.filter(d => shown.has(d.id));
  }, [items, markers]);
}
