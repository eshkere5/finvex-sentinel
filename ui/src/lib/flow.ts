import type { FlowEvent, FlowSide, FlowWindow } from '../types/flow';

/** Стороны сделки не красим в цвета решений: зелёный и красный означают допуск и отказ. */
export const SIDE_COLOR: Record<FlowSide, string> = { buy: '#79CBFF', sell: '#B7A0F2' };
export const SIDE_LABEL: Record<FlowSide, string> = { buy: 'Покупка', sell: 'Продажа' };

const short = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const clock = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const sum = (v: number | null | undefined) => v == null ? '—' : short.format(v);
export const move = (v: number | null | undefined) => v == null ? '—' : `${signed.format(Math.abs(v) < 0.005 ? 0 : v)}%`;
export const time = (t: number) => clock.format(t);
export const quoteOf = (symbol: string) => symbol.match(/(USDT|USDC|USD|EUR)$/)?.[0] ?? '';

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} с`;
  if (s < 3600) return `${Math.floor(s / 60)} мин`;
  return `${Math.floor(s / 3600)} ч ${Math.floor(s % 3600 / 60)} мин`;
}

/** Радиус по площади: сделка вчетверо больше порога вдвое шире. */
export const bubble = (value: number, threshold: number, max = 18) => Math.min(max, 5 * Math.sqrt(Math.max(1, value / Math.max(threshold, 1))));

export const share = (buy: number, sell: number) => buy + sell > 0 ? buy / (buy + sell) * 100 : null;
export const windowOf = (rows: FlowWindow[] | undefined, minutes: number) => rows?.find(w => w.minutes === minutes);
/** Изменение цены на графике, а не «в сторону сделки». */
export const priceMove = (e: FlowEvent, v: number | null) => v === null ? null : e.side === 'buy' ? v : -v;
