import { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../lib/api';
import { THEME, fmtNum, priceDigits } from '../../lib/theme';
import { publicMarket, replay } from '../../lib/marketVenues';
import { useTerminalStore } from '../../store/useTerminalStore';
import { CHART } from '../charts/chartTokens';

import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';
import { Stat } from '../ui/Stat';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../ui/Table';
import type { AssetResp } from '../../types/terminal';

const MONO = 'font-mono tabular-nums';
const W = 760;
const H = 252;
const P = { l: 40, r: 12, t: 14, b: 28 };

export interface NewsRow {
  id: string;
  score: number;
  materiality: number;
  category: string;
  title: string;
  published_at: string;
  valid_until: string;
  ttl_hours: number;
}

interface AnalyticsItem { news?: NewsRow[]; kronos?: { score?: number; valid_until: string; tightness?: number | null } }
interface Projection {
  exchange: string; symbol: string; timeframe: string; last: number; target: number;
  horizon: number; samples: number; change: number | null; low?: number | null; high?: number | null; valid_until: string; as_of: string;
}
export interface AnalyticsResp { items: Record<string, AnalyticsItem>; market?: Projection[] }

export interface TsfmStatus {
  enabled: boolean;
  state: string;
  active: boolean;
  available?: boolean;
  missing_dependencies?: string[];
  error?: string | null;
  model?: string;
  model_version?: string;
  device?: string;
  cached_forecasts?: number;
}

export interface TsfmCalibration {
  status: string;
  error?: string;
  summary?: { count: number; direction_accuracy?: number | null; interval_hit_rate?: number | null; median_abs_error?: number | null;
    brier_score?: number | null; brier_count?: number; reliability?: { bin: string; count: number; predicted: number; observed: number }[] };
}

export interface TsfmForecast {
  status: string;
  error?: string;
  symbol?: string;
  horizon?: number;
  last?: number;
  target?: number;
  change?: number | null;
  expected_return?: number;
  confidence?: number;
  volatility_norm?: number;
  direction?: number | null;
  samples?: number;
  cached?: boolean;
  generated_at?: string;
  model_version?: string;
  stale?: boolean;
  timeframe?: string;
  as_of?: string;
  valid_until?: string;
  model?: string;
  source?: string;
  quantiles?: { close?: { q10: number[]; q50: number[]; q90: number[] } };
  future_timestamps?: string[];
}

export interface SymbolRow {
  symbol: string;
  news: NewsRow[];
  score: number;
  latest: string;
  negative: number;
}

const CATEGORY: Record<string, string> = { rumor: 'слух', company: 'компания', earnings: 'отчётность', macro: 'макро', other: 'прочее' };
const TSFM_STATE: Record<string, string> = { not_loaded: 'не загружен', unavailable: 'недоступен', ready: 'готов', loading: 'загрузка', disabled: 'выключен' };

export const signed = (v: number | null | undefined, digits = 2): string => (v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`);

export function buildRows(items: Record<string, AnalyticsItem> | undefined): SymbolRow[] {
  return Object.entries(items ?? {}).flatMap(([symbol, item]) => {
    const news = (item.news ?? []).filter(n => Number.isFinite(Date.parse(n.published_at)));
    if (!news.length) return [];
    const weights = news.map(n => Math.max(Number(n.materiality) || 0, 0.05));
    const score = news.reduce((sum, n, i) => sum + n.score * weights[i], 0) / weights.reduce((a, b) => a + b, 0);
    return [{
      symbol,
      news,
      score,
      latest: news.reduce((max, n) => (Date.parse(n.published_at) > Date.parse(max) ? n.published_at : max), news[0].published_at),
      negative: news.filter(n => n.score < -0.05).length,
    }];
  }).sort((a, b) => Date.parse(b.latest) - Date.parse(a.latest) || a.symbol.localeCompare(b.symbol));
}

const fmtTick = (ms: number, sameDay: boolean): string =>
  new Date(ms).toLocaleString('ru-RU', sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function SentimentChart({ rows, filter, onPick }: { rows: SymbolRow[]; filter: string; onPick: (symbol: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const events = useMemo(
    () => rows.filter(r => !filter || r.symbol === filter).flatMap(r => r.news.map(n => ({ ...n, symbol: r.symbol }))),
    [rows, filter],
  );
  if (!events.length) {
    return <EmptyState compact icon="analytics" title="Нет оценок новостей" description="В /api/analytics нет актуальных записей. Это не ноль новостей: оценки ещё не поступали." />;
  }
  const times = events.map(e => Date.parse(e.published_at));
  const t0raw = Math.min(...times), t1raw = Math.max(...times);
  const pad = t0raw === t1raw ? 3_600_000 : Math.max(60_000, (t1raw - t0raw) * 0.04);
  const t0 = t0raw - pad, t1 = t1raw + pad;
  const sameDay = new Date(t0raw).toDateString() === new Date(t1raw).toDateString();
  const X = (t: number) => P.l + ((t - t0) / (t1 - t0 || 1)) * (W - P.l - P.r);
  const Y = (v: number) => P.t + (1 - (v + 1) / 2) * (H - P.t - P.b);
  const ticks = Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * i) / 4);
  const picked = hover ? events.find(e => `${e.symbol}:${e.id}` === hover) : null;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="group" aria-label={`Тон новостей по времени. ${events.length} оценок, ${rows.length} бумаг. Шкала от минус одного до плюс одного.`}>
        <line x1={P.l} x2={W - P.r} y1={Y(0)} y2={Y(0)} stroke={CHART.baseline} />
        <line x1={P.l} x2={W - P.r} y1={Y(1)} y2={Y(1)} stroke={CHART.gridFaint} strokeDasharray="2 4" />
        <line x1={P.l} x2={W - P.r} y1={Y(-1)} y2={Y(-1)} stroke={CHART.gridFaint} strokeDasharray="2 4" />
        <text x={P.l - 7} y={Y(1) + 4} textAnchor="end" fill={CHART.axis} fontSize="10" fontFamily={CHART.font}>+1</text>
        <text x={P.l - 7} y={Y(0) + 4} textAnchor="end" fill={CHART.axis} fontSize="10" fontFamily={CHART.font}>0</text>
        <text x={P.l - 7} y={Y(-1) + 4} textAnchor="end" fill={CHART.axis} fontSize="10" fontFamily={CHART.font}>−1</text>
        {ticks.map((t, i) => (
          <g key={t}>
            <line x1={X(t)} x2={X(t)} y1={H - P.b} y2={H - P.b + 4} stroke={CHART.baseline} />
            <text x={X(t)} y={H - 8} textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'} fill={CHART.axis} fontSize="10" fontFamily={CHART.font}>{fmtTick(t, sameDay)}</text>
          </g>
        ))}
        {events.map(e => {
          const r = 3 + Math.max(0, Math.min(1, e.materiality)) * 4.5;
          const neg = e.score < -0.05;
          const key = `${e.symbol}:${e.id}`;
          const active = hover === key;
          return (
            <g
              key={key}
              tabIndex={0}
              role="button"
              aria-label={`${e.symbol}: ${e.title || 'оценка новости'}, тон ${signed(e.score)}, значимость ${e.materiality.toFixed(2)}. Нажмите, чтобы отфильтровать график по бумаге.`}
              onMouseEnter={() => setHover(key)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(key)}
              onBlur={() => setHover(null)}
              onClick={() => onPick(e.symbol)}
              onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onPick(e.symbol); } }}
            >
              {/* Прозрачная зона не меньше 24 CSS px: сама точка слишком мала для указателя. */}
              <circle cx={X(Date.parse(e.published_at))} cy={Y(e.score)} r={12} fill="transparent" />
              <circle
                cx={X(Date.parse(e.published_at))}
                cy={Y(e.score)}
                r={active ? r + 2 : r}
                fill={neg ? THEME.deny : THEME.accent}
                fillOpacity={active ? 1 : 0.78}
                stroke={active ? THEME.ink : THEME.s1}
                strokeWidth={active ? 1.5 : 1}
                pointerEvents="none"
              />
              <title>{`${e.symbol} · ${signed(e.score)} · ${CATEGORY[e.category] ?? e.category}\n${e.title}`}</title>
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex min-h-5 flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
        <span className="text-muted">Тон</span>
        <span className="inline-flex items-center gap-1 text-muted"><i className="h-2 w-2 rounded-full" style={{ background: THEME.accent }} />нейтрально / позитивно</span>
        <span className="inline-flex items-center gap-1 text-muted"><i className="h-2 w-2 rounded-full" style={{ background: THEME.deny }} />негативно</span>
        {picked ? (
          <span className={`ml-auto truncate text-ink ${MONO}`} title={picked.title}>
            {picked.symbol} · {signed(picked.score)} · {picked.materiality.toFixed(2)} · {CATEGORY[picked.category] ?? picked.category}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function ForecastBand({ forecast }: { forecast: TsfmForecast }) {
  const q = forecast.quantiles?.close;
  const q10 = q?.q10 ?? [];
  const q50 = q?.q50 ?? [];
  const q90 = q?.q90 ?? [];
  const n = Math.min(q10.length, q50.length, q90.length);
  if (n < 2) return null;
  const min = Math.min(...q10.slice(0, n), ...q50.slice(0, n));
  const max = Math.max(...q90.slice(0, n), ...q50.slice(0, n));
  const span = max - min || 1;
  const x = (i: number) => 6 + (i * 248) / (n - 1);
  const y = (v: number) => 76 - ((v - min) / span) * 62;
  const path = (values: number[]) => values.slice(0, n).map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const band = [...q10.slice(0, n).map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`),
    ...q90.slice(0, n).reverse().map((v, i) => `${x(n - 1 - i).toFixed(1)},${y(v).toFixed(1)}`)].join(' ');
  return (
    <svg viewBox="0 0 260 84" role="img" aria-label="Диапазон, в котором цена остаётся в 80 % случаев" className="mt-2 h-[84px] w-full">
      <polygon points={band} fill={THEME.accent} fillOpacity="0.12" />
      <path d={path(q10)} fill="none" stroke={THEME.ink3} strokeWidth="1" strokeDasharray="3 3" />
      <path d={path(q90)} fill="none" stroke={THEME.ink3} strokeWidth="1" strokeDasharray="3 3" />
      <path d={path(q50)} fill="none" stroke={THEME.averageFast} strokeWidth="1.7" />
    </svg>
  );
}

function TsfmCard({ symbol }: { symbol: string }) {
  const tsfm = useApi<TsfmStatus>('/api/tsfm', 20_000);
  const d = tsfm.data;
  const active = Boolean(d?.active && d.state === 'ready');
  const forecast = useApi<TsfmForecast>(active && symbol ? `/api/tsfm/forecast?symbol=${encodeURIComponent(symbol)}&tf=1d` : null, 60_000);
  const calibration = useApi<TsfmCalibration>(active && symbol ? `/api/tsfm/calibration?symbol=${encodeURIComponent(symbol)}` : null, 60_000);
  const f = forecast.data;
  const notLoaded = !d || !d.active || d.state !== 'ready';
  const unavailable = Boolean(d && (d.available === false || d.state === 'unavailable'));
  const q = f?.status === 'ok' ? f.quantiles?.close : undefined;
  const q10End = q ? q.q10[q.q10.length - 1] : undefined;
  const q90End = q ? q.q90[q.q90.length - 1] : undefined;
  const widthPct = q10End != null && q90End != null && f?.target ? ((q90End - q10End) / f.target) * 100 : null;
  const price = (v: number | undefined) => v == null ? '—' : v.toLocaleString('ru-RU', { maximumFractionDigits: v < 10 ? 4 : 2 });
  return (
    <section aria-labelledby="tsfm-h">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 id="tsfm-h" className="text-sm font-semibold text-ink">Прогноз</h3>
        <span className={`text-xs ${notLoaded ? 'text-revise' : 'text-allow'}`}>
          {d?.enabled === false ? 'выключен' : unavailable ? 'недоступен' : notLoaded ? 'не загружен' : 'готов'}
        </span>
      </div>
      {tsfm.error && !d ? <ErrorState compact title="Статус прогноза недоступен" description={tsfm.error} /> : null}
      {!d && !tsfm.error ? <LoadingState compact title="Проверка прогноза…" /> : null}
      {d ? (
        <dl className="space-y-1.5 text-xs">
          <div className="flex justify-between gap-3"><dt className="text-muted">Модель</dt><dd className={`max-w-[190px] truncate text-right text-ink ${MONO}`} title={d.model}>{d.model || '—'}</dd></div>
          {d.device ? <><div className="flex justify-between gap-3"><dt className="text-muted">Версия</dt><dd className={`max-w-[190px] truncate text-right text-ink ${MONO}`} title={d.model_version}>{d.model_version || '—'}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted">Устройство</dt><dd className={`text-ink ${MONO}`}>{d.device}</dd></div></> : null}
          {d.available === false && d.missing_dependencies?.length ? (
            <p className="text-revise">▲ Нет зависимостей: {d.missing_dependencies.join(', ')}</p>
          ) : null}
          {d.error ? <p className="text-revise">▲ {d.error}</p> : null}
        </dl>
      ) : null}
      {active && symbol ? (
        <div className="mt-5">
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <h4 className="text-xs font-semibold text-ink">Прогноз {symbol} · 1 д</h4>
            {forecast.loading ? <span className="text-[11px] text-muted">расчёт…</span> : null}
          </div>
          {forecast.error && !f ? <p className="text-[11px] text-revise">▲ {forecast.error}</p> : null}
          {f && f.status !== 'ok' ? <p className="text-[11px] text-revise">▲ {f.error || f.status}</p> : null}
          {f?.status === 'ok' ? (
            <>
              <ForecastBand forecast={f} />
              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between gap-3"><dt className="text-muted">Текущая цена</dt><dd className={`text-ink ${MONO}`}>{price(f.last)}</dd></div>
                {f.change != null ? <><div className="flex justify-between gap-3"><dt className="text-muted">Медиана</dt><dd className={`text-ink ${MONO}`}>{price(f.target)}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted">Изменение</dt><dd className={`${f.change >= 0 ? 'text-allow' : 'text-deny'} ${MONO}`}>{signed(f.change * 100)}%</dd></div></> : null}
                <div className="flex justify-between gap-3"><dt className="text-muted">Диапазон 80 %</dt><dd className={`text-ink ${MONO}`}>{price(q10End)} - {price(q90End)}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted">Горизонт</dt><dd className={`text-ink ${MONO}`}>{f.horizon ? `${f.horizon} свечей` : '—'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted">Ширина канала</dt><dd className={`text-ink ${MONO}`}>{widthPct == null ? '—' : `${widthPct.toFixed(1)}%`}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted">Состояние</dt><dd className={`${f.stale ? 'text-revise' : 'text-allow'} ${MONO}`}>{f.stale ? 'устарел' : 'актуален'}</dd></div>
              </dl>
            </>
          ) : null}
          {calibration.data ? (
            <p className="mt-3 text-xs text-muted">
              {calibration.data.summary?.count
                ? `Калибровка: ${calibration.data.summary.count} прогнозов${calibration.data.summary.direction_accuracy == null ? '' : ` · направление ${Math.round(calibration.data.summary.direction_accuracy * 100)}%`} · попадание ${Math.round((calibration.data.summary.interval_hit_rate ?? 0) * 100)}%${calibration.data.summary.brier_score != null ? ` · Brier ${calibration.data.summary.brier_score.toFixed(3)} (n=${calibration.data.summary.brier_count ?? 0})` : ''}`
                : 'Калибровка: история пополнится после завершения прогнозов.'}
            </p>
          ) : null}
        </div>
      ) : active ? (
        <p className="mt-3 text-xs text-muted">Выберите бумагу, чтобы увидеть прогноз.</p>
      ) : null}
    </section>
  );
}

const NAMES: Record<string, string> = {
  SBER: 'Сбербанк', GAZP: 'Газпром', LKOH: 'ЛУКОЙЛ', ROSN: 'Роснефть', VTBR: 'ВТБ',
  BTCUSDT: 'Биткоин', ETHUSDT: 'Эфириум', MOEX: 'Московская биржа',
};

interface Quote {
  price: number | null;
  change: number | null;
  points: [string, number][];
}

const fmtPrice = (v: number): string => v.toLocaleString('ru-RU', { maximumFractionDigits: v < 10 ? 4 : 2 });

/** Цена бумаги за день: один запрос на бумагу, зато лидерборд не зависит от новостного тона. */
function useQuotes(symbols: string[]): Map<string, Quote> {
  const [quotes, setQuotes] = useState<Map<string, Quote>>(() => new Map());
  const symbolKey = symbols.join('|');
  useEffect(() => {
    const syms = symbolKey ? symbolKey.split('|') : [];
    if (!syms.length) { setQuotes(new Map()); return; }
    const ac = new AbortController();
    let alive = true;
    void Promise.all(syms.map(async symbol => {
      try {
        const data = await api<AssetResp>(`/api/asset?symbol=${encodeURIComponent(symbol)}&range=1d`, { signal: ac.signal });
        const points = (data.points ?? []).filter(p => Array.isArray(p) && Number.isFinite(p[1]));
        const values = points.map(p => p[1]);
        const price = values.length ? values[values.length - 1] : null;
        const change = values.length > 1 && values[0] !== 0 ? (values[values.length - 1] / values[0] - 1) * 100 : null;
        return [symbol, { price, change, points }] as const;
      } catch {
        return [symbol, null] as const;
      }
    })).then(results => {
      if (!alive) return;
      setQuotes(new Map(results.filter((r): r is readonly [string, Quote] => r[1] !== null)));
    });
    return () => { alive = false; ac.abort(); };
  }, [symbolKey]);
  return quotes;
}

function PriceSpark({ symbol, quote }: { symbol: string; quote?: Quote }) {
  const values = (quote?.points ?? []).map(p => p[1]);
  if (!values.length) {
    return <span className="inline-block h-5 w-[72px] text-center text-[11px] text-faint" aria-hidden>—</span>;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const step = Math.max(1, Math.ceil(values.length / 24));
  const sampled = values.filter((_, i) => i % step === 0 || i === values.length - 1);
  const xy = sampled.map((v, i) => {
    const x = sampled.length <= 1 ? 35 : 4 + (i / (sampled.length - 1)) * 62;
    const y = span > 0 ? 17 - ((v - min) / span) * 14 : 10;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const change = quote?.change ?? null;
  const color = change != null && change < 0 ? THEME.deny : THEME.accent;
  return (
    <svg viewBox="0 0 70 20" className="h-5 w-[72px]" role="img"
      aria-label={`${symbol}: цена ${fmtPrice(values[values.length - 1])}, изменение за день ${change == null ? '—' : `${signed(change)}%`}`}>
      {sampled.length > 1
        ? <polyline points={xy} fill="none" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        : <circle cx="35" cy="10" r="2.2" fill={color} />}
    </svg>
  );
}

function SymbolLeaderboard({ rows, quotes, selected, onPick }: {
  rows: SymbolRow[];
  quotes: Map<string, Quote>;
  selected: string;
  onPick: (symbol: string) => void;
}) {
  const sorted = [...rows].sort((a, b) => {
    const ca = quotes.get(a.symbol)?.change ?? null;
    const cb = quotes.get(b.symbol)?.change ?? null;
    if (ca == null && cb == null) return b.score - a.score;
    if (ca == null) return 1;
    if (cb == null) return -1;
    return cb - ca;
  });
  return (
    <section aria-labelledby="leader-h">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h3 id="leader-h" className="text-xs font-semibold text-ink">Лидерборд бумаг</h3>
        <span className="text-[11px] text-faint">Цена · 1 день</span>
      </div>
      <ul className="fx-list">
        {sorted.map(r => {
          const quote = quotes.get(r.symbol);
          const change = quote?.change ?? null;
          const color = change == null ? THEME.ink3 : change < 0 ? THEME.deny : THEME.allow;
          const active = r.symbol === selected;
          const priceLabel = quote?.price != null ? `, цена ${fmtPrice(quote.price)}` : '';
          return (
            <li key={r.symbol}>
              <button type="button" aria-pressed={active} onClick={() => onPick(active ? '' : r.symbol)}
                className={`fx-row grid w-full grid-cols-[minmax(0,1fr)_72px_58px] items-center gap-2 py-1.5 text-left`}
                title={`${r.symbol}${priceLabel}: изменение за день ${change == null ? '—' : `${signed(change)}%`}`}>
                <span className="min-w-0">
                  <span className={`block truncate text-[13px] font-semibold text-ink ${MONO}`}>{r.symbol}</span>
                  <span className="block truncate text-[11px] text-faint">
                    {NAMES[r.symbol] ?? `${r.news.length} оценок`}{quote?.price != null ? ` · ${fmtPrice(quote.price)}` : ''}
                  </span>
                </span>
                <PriceSpark symbol={r.symbol} quote={quote} />
                <span className={`text-right text-xs font-semibold ${MONO}`} style={{ color }}>{change == null ? '—' : `${signed(change)}%`}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const LINES = [THEME.accent, THEME.averageSlow, THEME.averageFast, THEME.revise, THEME.ink2];

/** Изменение цены каждого инструмента от первого закрытия недели, %. */
function ReturnsChart() {
  const [series, setSeries] = useState<{ symbol: string; points: [number, number][] }[] | null>(null);
  const [error, setError] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void Promise.allSettled([...replay].map(async ([symbol, venue]) => {
      const r = await api<AssetResp>(`/api/asset?symbol=${symbol}&range=1w&exchange=${venue}`);
      return { symbol, points: r.points.map(([t, c]): [number, number] => [Date.parse(t), (c / r.points[0][1] - 1) * 100]) };
    })).then(all => {
      if (!alive) return;
      const ok = all.flatMap(x => (x.status === 'fulfilled' && x.value.points.length > 1 ? [x.value] : []));
      if (ok.length) setSeries(ok);
      setError(!ok.length);
    });
    load();
    const t = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  if (!series) return error ? <ErrorState compact title="Свечи не загружены" /> : <LoadingState compact title="Загрузка свечей…" />;

  const all = series.flatMap(s => s.points);
  const t0 = Math.min(...all.map(p => p[0])), t1 = Math.max(...all.map(p => p[0]));
  const lo = Math.min(0, ...all.map(p => p[1])), hi = Math.max(0, ...all.map(p => p[1]));
  const step = [0.5, 1, 2, 5, 10, 20, 50].find(s => (hi - lo) / s <= 6) ?? 100;
  const y0 = Math.floor(lo / step) * step, y1 = Math.ceil(hi / step) * step;
  const X = (t: number) => ((t - t0) / (t1 - t0)) * 100, Y = (v: number) => ((y1 - v) / (y1 - y0)) * 100;
  const ticks = Array.from({ length: Math.round((y1 - y0) / step) + 1 }, (_, i) => y0 + i * step);
  const days: number[] = [];
  for (let d = Math.ceil((t0 + 10_800_000) / 86_400_000) * 86_400_000 - 10_800_000; d < t1; d += 86_400_000) days.push(d);
  const nearest = (points: [number, number][]) => at === null ? points[points.length - 1]
    : points.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a));
  const stamp = (t: number) => new Date(t).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return <section className="fx-panel" aria-labelledby="ret-h">
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
      <h2 id="ret-h" className="text-section text-ink">Изменение цены за неделю</h2>
      <span className={`text-xs text-muted ${MONO}`}>{stamp(at ?? t1)} МСК</span>
    </div>
    <ul className="mb-4 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
      {series.map((s, i) => <li key={s.symbol} className="flex items-center gap-2">
        <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: LINES[i % LINES.length] }} />
        <span className="text-muted">{s.symbol.replace('USDT', '')}</span>
        <span className={`text-ink ${MONO}`}>{signed(nearest(s.points)[1])}%</span>
      </li>)}
    </ul>
    <div className="relative mb-6 ml-11 h-60" onPointerLeave={() => setAt(null)} onPointerMove={e => {
      const box = e.currentTarget.getBoundingClientRect();
      setAt(t0 + Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (t1 - t0));
    }}>
      {ticks.map(v => <span key={v} className={`absolute right-full mr-2 -translate-y-1/2 text-xs text-muted ${MONO}`} style={{ top: `${Y(v)}%` }}>{v}%</span>)}
      {days.map(d => <span key={d} className={`absolute top-full mt-2 -translate-x-1/2 text-xs text-muted ${MONO}`} style={{ left: `${X(d)}%` }}>{stamp(d).slice(0, 5)}</span>)}
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" role="img"
        aria-label={series.map(s => `${s.symbol} ${signed(s.points[s.points.length - 1][1])}%`).join(', ')}>
        {ticks.map(v => <path key={v} d={`M0 ${Y(v)}H100`} stroke={v === 0 ? THEME.lineStrong : THEME.line} vectorEffect="non-scaling-stroke" />)}
        {at !== null ? <path d={`M${X(at)} 0V100`} stroke={THEME.ink4} vectorEffect="non-scaling-stroke" /> : null}
        {series.map((s, i) => <path key={s.symbol} d={`M${s.points.map(p => `${X(p[0]).toFixed(2)} ${Y(p[1]).toFixed(2)}`).join('L')}`}
          fill="none" stroke={LINES[i % LINES.length]} strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
      </svg>
    </div>
  </section>;
}

function MarketOverview({ market }: { market: Projection[] }) {
  const state = useApi<TsfmStatus>('/api/tsfm', 10000);
  const feeds = useApi<{settings:{enabled:boolean}; counts:Record<string, number>; last_run?:{at?:string; sources_ok?:number; errors?:string[]}}>('/api/news/status', 10000);
  const active = market.filter(p => Date.parse(p.valid_until) > Date.now());
  const news = feeds.data;
  const last = news?.last_run;
  const status = state.data?.state;
  const format = (iso: string) => new Date(iso).toLocaleString('ru-RU', {timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  return <div className="space-y-9">
    <div className="fx-metrics grid grid-cols-2 gap-4 lg:grid-cols-4">
      <Stat label="Прогноз" value={status ? TSFM_STATE[status] ?? status : 'Проверка'} hint={state.data?.model ?? ''} />
      <Stat label="Активные прогнозы" value={active.length} mono hint="По бирже и интервалу" />
      <Stat label="Заголовки RSS" value={news && last?.at ? Object.values(news.counts).reduce((a,b)=>a+b,0) : '…'} mono hint={last?.at ? 'Цикл ' + format(last.at) + ' МСК' : 'Ожидание цикла'} />
      <Stat label="Источники ответили" value={last?.sources_ok ?? '…'} mono hint={last?.errors?.length ? 'С ошибкой: ' + last.errors.length : news?.settings.enabled ? 'Опрос каждые 5 минут' : 'Сбор выключен'} />
    </div>
    {replay.size ? <ReturnsChart /> : null}
    <section className="space-y-3" aria-label="Прогнозы рынка">
      <h2 className="text-section text-ink">Прогнозы по закрытым свечам</h2>
      {active.length ? <Table minWidth={770} ariaLabel="Актуальные прогнозы">
        <TableHead><tr>{['Инструмент','Биржа','Шаг','Закрытие','Нижняя граница','Верхняя граница','Горизонт','Действует до · МСК'].map(t=><TableHeaderCell key={t}>{t}</TableHeaderCell>)}</tr></TableHead>
        <TableBody>{active.map(p => <TableRow key={[p.exchange,p.symbol,p.timeframe].join(':')}>
          <TableCell><a className="text-steel-200" href="#terminal" onClick={() => {
            const store = useTerminalStore.getState();
            store.setSymbol(p.symbol,p.exchange);
            store.setRange(p.timeframe === '15m' ? '1d' : p.timeframe === '4h' ? '1m' : p.timeframe === '1h' ? '1w' : '1y');
          }}>{p.symbol}</a></TableCell>
          <TableCell>{p.exchange.toUpperCase()}</TableCell><TableCell>{p.timeframe}</TableCell>
          <TableCell className={MONO}>{fmtNum(p.last,priceDigits(p.last))}</TableCell>
          {[p.low, p.high].map((v, i) => <TableCell key={i} className={MONO}>{v == null ? '—' : fmtNum(v,priceDigits(p.last))}</TableCell>)}
          <TableCell>{p.horizon} св.</TableCell><TableCell className={MONO}>{format(p.valid_until)}</TableCell>
        </TableRow>)}</TableBody>
      </Table> : <div className="fx-note text-sm text-muted">
        {status === 'unavailable' ? 'Прогноз недоступен.' : 'Нет действующего прогноза.'} <a className="text-steel-200" href="#terminal">Открыть инструмент в терминале</a>
      </div>}
    </section>
  </div>;
}

export function AnalyticsOverview() {
  const analytics = useApi<AnalyticsResp>('/api/analytics', publicMarket ? 5000 : 20_000);
  const [symbol, setSymbol] = useState('');
  const rows = useMemo(() => buildRows(analytics.data?.items), [analytics.data]);
  const quotes = useQuotes(rows.map(r => r.symbol));
  const events = rows.flatMap(r => r.news);
  const total = events.length;
  const negatives = events.filter(n => n.score < -0.05).length;
  const weight = events.reduce((s, n) => s + Math.max(n.materiality, 0.05), 0);
  const avg = weight ? events.reduce((s, n) => s + n.score * Math.max(n.materiality, 0.05), 0) / weight : null;

  if (analytics.error && !analytics.data) {
    return <ErrorState compact title="Аналитика не загружена" description={analytics.error} />;
  }
  if (!analytics.data) return <LoadingState compact title="Загрузка оценок аналитики…" />;
  if (publicMarket) return <MarketOverview market={analytics.data.market ?? []} />;

  return (
    <div className="space-y-9">
      <div className="grid grid-cols-1 gap-10 min-[900px]:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-5">
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <Stat label="оценок новостей" value={total} mono />
            <Stat label="бумаг" value={rows.length} mono />
            <Stat label="негативных" value={negatives} mono />
            <Stat label="средний тон" value={avg == null ? '—' : signed(avg)} mono />
          </div>
          <section className="fx-panel" aria-labelledby="sent-h">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <h2 id="sent-h" className="text-[15px] font-semibold text-ink">Тон новостей во времени</h2>
              <div className="flex items-center gap-2">
                <span className={`text-xs text-muted ${MONO}`}>{filteredCount(rows, symbol)} записей</span>
                <select aria-label="Фильтр аналитики по бумаге" className="fx-field h-7 py-0 text-xs" value={symbol} onChange={e => setSymbol(e.target.value)}>
                  <option value="">Все бумаги</option>
                  {rows.map(r => <option key={r.symbol} value={r.symbol}>{r.symbol}</option>)}
                </select>
              </div>
            </div>
            <SentimentChart rows={rows} filter={symbol} onPick={setSymbol} />
          </section>
        </div>
        <div className="min-w-0 space-y-4">
          <SymbolLeaderboard rows={rows} quotes={quotes} selected={symbol} onPick={setSymbol} />
          <TsfmCard symbol={symbol} />
        </div>
      </div>

      <section className="fx-panel" aria-labelledby="sum-h">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h2 id="sum-h" className="text-[15px] font-semibold text-ink">Сводка по бумагам</h2>
        </div>
        <Table maxHeight={300} minWidth={560} ariaLabel="Сводка оценок новостей по бумагам">
          <TableHead>
            <tr>
              <TableHeaderCell className="pl-2">Бумага</TableHeaderCell>
              <TableHeaderCell className="text-right">Оценок</TableHeaderCell>
              <TableHeaderCell className="text-right">Тон</TableHeaderCell>
              <TableHeaderCell className="text-right">Негативных</TableHeaderCell>
              <TableHeaderCell>Последняя</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {rows.map(r => {
              const active = r.symbol === symbol;
              return (
                <TableRow key={r.symbol} selected={active} tabIndex={0} aria-current={active ? 'true' : undefined}
                  onClick={() => setSymbol(active ? '' : r.symbol)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSymbol(active ? '' : r.symbol); } }}
                  className="cursor-pointer">
                  <TableCell className={`py-1.5 pl-2 font-medium text-ink ${MONO}`}>{r.symbol}</TableCell>
                  <TableCell className={`py-1.5 text-right text-muted ${MONO}`}>{r.news.length}</TableCell>
                  <TableCell className={`py-1.5 text-right ${MONO} ${r.score < -0.05 ? 'text-deny' : 'text-ink'}`}>{signed(r.score)}</TableCell>
                  <TableCell className={`py-1.5 text-right text-muted ${MONO}`}>{r.negative}</TableCell>
                  <TableCell className={`py-1.5 text-muted ${MONO}`}>{new Date(r.latest).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}

const filteredCount = (rows: SymbolRow[], symbol: string): number =>
  (symbol ? rows.filter(r => r.symbol === symbol) : rows).reduce((n, r) => n + r.news.length, 0);
