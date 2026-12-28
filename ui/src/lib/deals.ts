import type { Candle, DecisionKind } from '../types/terminal';
import { fmtNum } from './theme';

/** Сделка по заявке агента с планом выхода. result - доля после комиссии, money - в валюте цены. */
export interface Deal {
  id: string;
  ts: string;
  agent: string;
  side: 'buy' | 'sell';
  decision: DecisionKind;
  quantity: number;
  stop: number | null;
  take: number | null;
  entry: number | null;
  exit: number | null;
  opened_at: string | null;
  closed_at: string | null;
  until: string;
  status: 'open' | 'waiting' | 'stop' | 'take' | 'time' | 'not_filled' | 'bad_levels' | 'no_data' | 'unknown';
  result: number | null;
  money: number | null;
}
export interface DealsView { symbol: string; items: Deal[]; error: string | null }

const STATUS: Record<Deal['status'], string> = {
  open: 'открыта', waiting: 'ждёт входа', stop: 'стоп', take: 'цель', time: 'вышел срок', not_filled: 'не исполнена',
  bad_levels: 'цена ушла за стоп или цель', no_data: 'свечей нет', unknown: '',
};
const BLOCKED: Partial<Record<DecisionKind, string>> = { deny: 'без отказа', revise: 'без доработки', needs_approval: 'без согласования' };

/** Итог словами. Заявка, которую не пропустили, описывается в условном виде. */
export function dealText(d: Pick<Deal, 'status' | 'result' | 'decision'>): string {
  const status = STATUS[d.status];
  if (!status) return '';
  const value = d.result === null || d.status === 'not_filled' ? '' : ` ${d.result > 0 ? '+' : d.result < 0 ? '−' : ''}${fmtNum(Math.abs(d.result) * 100)}%`;
  const prefix = BLOCKED[d.decision];
  return `${prefix ? `${prefix}: ` : ''}${status}${value}`;
}

/** Какие стопы и цели открытых сделок уместить на шкале: далёкие пропускаем, чтобы не сжать свечи. */
export function dealRange(deals: PlacedDeal[], candles: { h: number; l: number }[], from: number, to: number): { minValue: number; maxValue: number } | null {
  const shown = candles.slice(Math.max(0, Math.floor(from)), Math.ceil(to) + 1);
  if (!shown.length) return null;
  const low = Math.min(...shown.map(c => c.l)), high = Math.max(...shown.map(c => c.h)), reach = (high - low) * 0.75;
  const levels = deals.filter(d => d.live && d.passed && d.from <= to && d.to >= from).flatMap(d => [d.deal.stop, d.deal.take])
    .filter((price): price is number => price != null && price >= low - reach && price <= high + reach);
  return levels.length ? { minValue: Math.min(low, ...levels), maxValue: Math.max(high, ...levels) } : null;
}

export interface PlacedDeal { deal: Deal; from: number; to: number; passed: boolean; live: boolean }

/** Место сделки на оси свечей. Дробная часть - доля свечи, чтобы часовая сделка не схлопывалась в точку. */
export function placeDeals(deals: Deal[], candles: Candle[]): PlacedDeal[] {
  if (candles.length < 2) return [];
  const last = candles.length - 1;
  const step = candles[last].t - candles[last - 1].t;
  const at = (iso: string): number => {
    const t = Date.parse(iso) / 1000;
    if (t >= candles[last].t) return last + (t - candles[last].t) / step;
    let bar = last;
    while (bar > 0 && candles[bar].t > t) bar -= 1;
    return bar + Math.min(1, (t - candles[bar].t) / step);
  };
  const out: PlacedDeal[] = [];
  for (const deal of deals) {
    const from = at(deal.opened_at ?? deal.ts);
    if (!Number.isFinite(from) || from < 0 || !deal.entry) continue;
    const live = deal.status === 'open' || deal.status === 'waiting' || deal.status === 'unknown';
    out.push({ deal, from, to: Math.max(from, at(live ? deal.until : deal.closed_at ?? deal.until)), passed: deal.decision === 'allow', live });
  }
  return out;
}
