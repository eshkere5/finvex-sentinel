import type { AssetResp, Candle } from '../types/terminal';

/** Legacy ISS timestamps are Moscow wall time. The crypto adapters drop the UTC
 * offset. Never let Date.parse infer the timezone of the viewer's computer. */
export function parseIsoSec(iso: string, source?: string): number | null {
  const zoned = /(?:Z|[+-]\d\d:?\d\d)$/i.test(iso);
  const zone = source === 'moex_iss' ? '+03:00' : 'Z';
  const t = Date.parse(zoned ? iso : iso + zone);
  return Number.isFinite(t) ? t / 1000 : null;
}

export function normalizeBars(asset: AssetResp): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const [iso, o, h, l, c] of asset.candles) {
    const t = parseIsoSec(iso, asset.source);
    if (t === null || ![o, h, l, c].every(Number.isFinite)) continue;
    if (l > Math.min(o, c) || h < Math.max(o, c)) continue;
    byTime.set(t, { t, o, h, l, c });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/** Right-aligned, complete windows only. Index i never depends on future closes. */
export function simpleAverage(bars: Candle[], period: number): (number | null)[] {
  if (!Number.isInteger(period) || period < 1) throw new RangeError('Invalid SMA period');
  let sum = 0;
  return bars.map(({ c }, i) => {
    sum += c;
    if (i >= period) sum -= bars[i - period].c;
    return i + 1 >= period ? sum / period : null;
  });
}

export function percentChange(first: number, last: number): number | null {
  return first > 0 ? (last - first) / first * 100 : null;
}

/** Logical coordinates may be fractional or extend into blank margins. */
export function barStats(bars: Candle[], from = 0, to = bars.length - 1) {
  const start = Math.max(0, Math.ceil(from));
  const end = Math.min(bars.length - 1, Math.floor(to));
  if (start > end || !bars[start] || !bars[end]) return null;
  let low = bars[start].l;
  let high = bars[start].h;
  for (let i = start + 1; i <= end; i++) {
    low = Math.min(low, bars[i].l);
    high = Math.max(high, bars[i].h);
  }
  const last = bars[end].c;
  const first = bars[start].c;
  return {
    start, end, count: end - start + 1, low, high, first, last,
    firstTime: bars[start].t, lastTime: bars[end].t,
    change: percentChange(first, last),
    position: high === low ? null : (last - low) / (high - low) * 100,
  };
}
