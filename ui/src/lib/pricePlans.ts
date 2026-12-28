import type { PlanKind, PricePlan } from '../types/runtime';
import { fmtNum, priceDigits } from './theme';

export type Level = 'entry' | 'take' | 'stop';
export type Role = 'buy' | 'sell' | 'stop' | 'alert';
export const LEVELS: Level[] = ['entry', 'take', 'stop'];

/** Черновик на графике: новый план (id = null) или перенос линий существующего. */
export interface PlanDraft {
  id: string | null;
  kind: PlanKind;
  entry: number | null;
  take: number | null;
  stop: number | null;
  form: boolean;
}

export const PLAN_LABEL: Record<PlanKind, string> = {
  buy: 'Покупка', sell: 'Продажа', corridor: 'Коридор', protect: 'Защита позиции', alert: 'Сигнал',
};
export const LIVE = ['active', 'paused'];
const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 8 });
export const qtyText = (n: number) => amount.format(n);
export const priceText = (n: number | null | undefined) => fmtNum(n, priceDigits(n));
export const roundPrice = (n: number) => Number(n.toFixed(priceDigits(n)));

/** Заявка плана в пути или план закрыт: линии двигать нельзя. */
export const movable = (p: PricePlan) => LIVE.includes(p.status) && (p.phase === 'wait' || p.phase === 'hold');

/** Переносит цену со старого вида плана на новый и подставляет недостающую границу рядом. */
export function reshape(d: PlanDraft, kind: PlanKind, last: number): PlanDraft {
  const p = d.entry ?? d.take ?? d.stop ?? last;
  const next: PlanDraft = { ...d, kind, entry: null, take: null, stop: null };
  if (kind === 'buy') return { ...next, entry: d.entry ?? p, take: d.take && d.take > (d.entry ?? p) ? d.take : null, stop: d.stop };
  if (kind === 'sell' || kind === 'alert') return { ...next, entry: p };
  if (kind === 'corridor') {
    const low = p < last ? p : roundPrice(last * 0.995);
    const high = d.take && d.take > low ? d.take : p > last ? p : roundPrice(Math.max(last, low) * 1.005);
    return { ...next, entry: low, take: high, stop: d.stop && d.stop < low ? d.stop : null };
  }
  const take = d.take && d.take > last ? d.take : p > last ? p : null;
  const stop = d.stop && d.stop < last ? d.stop : p < last ? p : null;
  return { ...next, take, stop };
}

/** Что неверно в черновике, пока его не отправили. Сервер проверяет то же и правила сверх этого. */
export function draftProblem(d: PlanDraft, holding: boolean): string {
  const { kind, entry, take, stop } = d;
  if (kind !== 'protect' && !holding && !entry) return 'Укажите цену';
  if (kind === 'corridor' && !take) return 'Укажите верхнюю цену';
  if ((kind === 'protect' || holding) && !take && !stop) return 'Нужна верхняя цена или стоп';
  if (entry && take && take <= entry) return 'Верхняя цена должна быть выше цены покупки';
  if (entry && stop && stop >= entry && !holding) return 'Стоп должен быть ниже цены покупки';
  if (take && stop && stop >= take) return 'Стоп должен быть ниже верхней цены';
  return '';
}

/** Одно предложение: что произойдёт. */
export function outcome(d: PlanDraft, qty: number, symbol: string, last: number | null, repeat: boolean, holding = false): string {
  const p = priceText;
  const what = `${qty > 0 ? qtyText(qty) + ' ' : ''}${symbol}`;
  const way = (level: number | null) => (last !== null && level !== null && level < last ? 'опустится до' : 'поднимется до');
  const exits = [d.take ? `по ${p(d.take)}` : '', d.stop ? `по стопу ${p(d.stop)}` : ''].filter(Boolean).join(' или ');
  if (d.kind === 'alert') return `Сообщит, когда цена ${way(d.entry)} ${p(d.entry)}.`;
  if (d.kind === 'sell') return `Продаст ${what}, когда цена ${way(d.entry)} ${p(d.entry)}.`;
  if (d.kind === 'protect' || holding) return `Продаст ${what} ${exits || 'по одной из цен'}.`;
  return `Купит ${what}, когда цена ${way(d.entry)} ${p(d.entry)}.` +
    (exits ? ` Затем продаст ${exits}${repeat && d.kind === 'corridor' ? ' и после верхней цены начнёт заново' : ''}.` : '');
}

/** Состояние плана словами. */
export function planState(p: PricePlan): { text: string; tone: string } {
  if (p.status === 'done') return { text: 'выполнен', tone: 'text-allow' };
  if (p.status === 'cancelled') return { text: 'снят', tone: 'text-muted' };
  if (p.status === 'expired') return { text: 'срок вышел', tone: 'text-muted' };
  if (p.status === 'failed') return { text: 'не прошёл', tone: 'text-deny' };
  if (p.status === 'paused') return { text: 'на паузе', tone: 'text-revise' };
  if (p.approval_id) return { text: 'ждёт согласования', tone: 'text-revise' };
  if (p.phase === 'sending' || p.phase === 'sent') return { text: 'заявка на бирже', tone: 'text-steel-200' };
  if (p.blocked) return { text: 'ждёт возобновления', tone: 'text-revise' };
  if (p.phase === 'hold') return { text: p.kind === 'protect' ? 'следит за позицией' : 'куплено, ждёт продажи', tone: 'text-ink' };
  return { text: 'ждёт цену', tone: 'text-ink' };
}

/** Ближайший уровень, до которого осталось дойти, и расстояние в процентах от текущей цены. */
export function nearest(p: PricePlan, price: number | null): { level: number; pct: number } | null {
  if (!price || !movable(p)) return null;
  const levels = (p.phase === 'hold' ? [p.take, p.stop] : [p.entry]).filter((x): x is number => !!x);
  if (!levels.length) return null;
  const level = levels.reduce((a, b) => (Math.abs(b - price) < Math.abs(a - price) ? b : a));
  return { level, pct: (level / price - 1) * 100 };
}
