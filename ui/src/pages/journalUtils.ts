export type JournalScale = '10m' | '1h' | '24h' | '7d';

/** Ledger timestamps are stored with +03:00; the journal always renders in this zone. */
export const JOURNAL_TZ = 'Europe/Moscow';
export const JOURNAL_TZ_LABEL = 'MSK (UTC+3)';

export const JOURNAL_SCALES: Record<JournalScale, { label: string; n: number; size: number; human: string }> = {
  '10m': { label: '10 мин', n: 10, size: 60_000, human: '1 мин' },
  '1h': { label: '1 час', n: 12, size: 300_000, human: '5 мин' },
  '24h': { label: '24 часа', n: 24, size: 3_600_000, human: '1 час' },
  '7d': { label: '7 дней', n: 28, size: 21_600_000, human: '6 часов' },
};

export interface JournalWindow {
  startKey: number | null;
  endKey: number | null;
  start: number | null;
  end: number | null;
  label: string;
}

const dateFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: JOURNAL_TZ, day: '2-digit', month: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat('ru-RU', {
  timeZone: JOURNAL_TZ,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const timeFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: JOURNAL_TZ, hour: '2-digit', minute: '2-digit' });
const clockFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: JOURNAL_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dayKeyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: JOURNAL_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

const dayKey = (ms: number): string => dayKeyFmt.format(ms);
const sameDay = (a: number, b: number): boolean => dayKey(a) === dayKey(b);

/** ISO timestamp → ms. Timestamps without an offset are treated as MSK, never as browser-local. */
export function parseVerdictMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso);
  const t = Date.parse(hasOffset ? iso : `${iso}+03:00`);
  return Number.isFinite(t) ? t : null;
}

/** Latest timestamp in the loaded selection, with the ledger last_ts as a fallback. */
export function latestDataMs(items: { ts: string }[], fallbackIso?: string | null): number | null {
  let latest = parseVerdictMs(fallbackIso);
  for (const item of items) {
    const t = parseVerdictMs(item.ts);
    if (t !== null && (latest === null || t > latest)) latest = t;
  }
  return latest;
}

/** Самое короткое окно, в котором уже видна картина; если решений мало везде, берём самое длинное. */
export function defaultScale(items: { ts: string }[], anchorMs: number | null, enough = 8): JournalScale {
  const scales = Object.keys(JOURNAL_SCALES) as JournalScale[];
  const times = items.map(item => parseVerdictMs(item.ts)).filter((t): t is number => t !== null);
  return scales.find(scale => {
    const { start, end } = timelineWindow(anchorMs, scale);
    return start !== null && end !== null && times.filter(t => t >= start && t < end).length >= enough;
  }) ?? scales[scales.length - 1];
}

/** Fixed-length window ending at the latest data point, not at the wall clock. */
export function timelineWindow(anchorMs: number | null, scale: JournalScale): JournalWindow {
  if (anchorMs === null) return { startKey: null, endKey: null, start: null, end: null, label: 'нет данных' };
  const { n, size } = JOURNAL_SCALES[scale];
  const endKey = Math.floor(anchorMs / size);
  const startKey = endKey - (n - 1);
  const start = startKey * size;
  const end = (endKey + 1) * size;
  return { startKey, endKey, start, end, label: formatWindow(start, end) };
}

export function formatWindow(start: number, end: number): string {
  if (sameDay(start, end)) return `${dateFmt.format(start)}, ${timeFmt.format(start)}–${timeFmt.format(end)} MSK`;
  return `${dateFmt.format(start)} ${timeFmt.format(start)} – ${dateFmt.format(end)} ${timeFmt.format(end)} MSK`;
}

/** Full date and time for the verdict table; year and zone are always present. */
export function verdictDateTime(iso: string): { date: string; time: string; full: string } {
  const t = parseVerdictMs(iso);
  if (t === null) return { date: '—', time: '—', full: '—' };
  const parts = dateTimeFmt.formatToParts(t);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
  return {
    date: `${pick('day')}.${pick('month')}.${pick('year')}`,
    time: `${pick('hour')}:${pick('minute')}:${pick('second')}`,
    full: `${dateTimeFmt.format(t)} ${JOURNAL_TZ_LABEL}`,
  };
}

export function clockText(ms: number): string {
  return `${clockFmt.format(ms)} MSK`;
}

/** Roving row focus: arrows clamp at the edges, Home/End jump to the first/last row. */
export function nextRowIndex(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return Math.min(index + 1, count - 1);
  if (key === 'ArrowUp') return Math.max(index - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export function isRowActivationKey(key: string): boolean {
  return key === 'Enter' || key === ' ';
}
