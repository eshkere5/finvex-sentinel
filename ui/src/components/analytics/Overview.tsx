import { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../lib/api';
import { THEME } from '../../lib/theme';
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

interface AnalyticsItem { news?: NewsRow[]; kronos?: { score: number; valid_until: string; tightness?: number | null } }
export interface AnalyticsResp { items: Record<string, AnalyticsItem> }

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

export interface SymbolRow {
  symbol: string;
  news: NewsRow[];
  score: number;
  latest: string;
  negative: number;
}

const CATEGORY: Record<string, string> = { rumor: 'слух', company: 'компания', earnings: 'отчётность', macro: 'макро', other: 'прочее' };
const TSFM_STATE: Record<string, string> = { not_loaded: 'не загружена', unavailable: 'недоступна', ready: 'готова', loading: 'загрузка', disabled: 'выключена' };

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
        <span className="text-faint">размер — значимость</span>
        {picked ? (
          <span className={`ml-auto truncate text-ink ${MONO}`} title={picked.title}>
            {picked.symbol} · {signed(picked.score)} · {picked.materiality.toFixed(2)} · {CATEGORY[picked.category] ?? picked.category}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function TsfmCard() {
  const tsfm = useApi<TsfmStatus>('/api/tsfm', 20_000);
  const d = tsfm.data;
  const notLoaded = !d || !d.active || d.state !== 'ready';
  const unavailable = Boolean(d && (d.available === false || d.state === 'unavailable'));
  return (
    <section aria-labelledby="tsfm-h" className="border border-line bg-card p-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 id="tsfm-h" className="text-sm font-semibold text-ink">TSFM / Kronos</h3>
        <span className={`text-xs ${notLoaded ? 'text-revise' : 'text-allow'}`}>
          {d?.enabled === false ? 'выключена' : unavailable ? 'TSFM недоступна' : notLoaded ? 'модель не загружена' : 'модель активна'}
        </span>
      </div>
      {tsfm.error && !d ? <ErrorState compact title="Статус модели недоступен" description={tsfm.error} /> : null}
      {!d && !tsfm.error ? <LoadingState compact title="Проверка модели…" /> : null}
      {d ? (
        <dl className="space-y-1.5 text-xs">
          <div className="flex justify-between gap-3 border-t border-line pt-1.5"><dt className="text-muted">Состояние</dt><dd className="text-ink">{TSFM_STATE[d.state] ?? d.state}</dd></div>
          <div className="flex justify-between gap-3 border-t border-line pt-1.5"><dt className="text-muted">Включена</dt><dd className="text-ink">{d.enabled ? 'да' : 'нет'}</dd></div>
          <div className="flex justify-between gap-3 border-t border-line pt-1.5"><dt className="text-muted">Модель</dt><dd className={`max-w-[190px] truncate text-right text-ink ${MONO}`} title={d.model}>{d.model || '—'}</dd></div>
          <div className="flex justify-between gap-3 border-t border-line pt-1.5"><dt className="text-muted">Версия</dt><dd className={`max-w-[190px] truncate text-right text-ink ${MONO}`} title={d.model_version}>{d.model_version || '—'}</dd></div>
          <div className="flex justify-between gap-3 border-t border-line pt-1.5"><dt className="text-muted">Устройство</dt><dd className={`text-ink ${MONO}`}>{d.device || '—'}</dd></div>
          {d.available === false && d.missing_dependencies?.length ? (
            <p className="border-t border-line pt-1.5 text-revise">▲ Нет зависимостей: {d.missing_dependencies.join(', ')}</p>
          ) : null}
          {d.error ? <p className="border-t border-line pt-1.5 text-revise">▲ {d.error}</p> : null}
        </dl>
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
    <section aria-labelledby="leader-h" className="rounded-lg border border-line bg-card p-2">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <h3 id="leader-h" className="text-xs font-semibold text-ink">Лидерборд бумаг</h3>
        <span className="text-[11px] text-faint">Цена · 1 день</span>
      </div>
      <ul className="divide-y divide-line">
        {sorted.map(r => {
          const quote = quotes.get(r.symbol);
          const change = quote?.change ?? null;
          const color = change == null ? THEME.ink3 : change < 0 ? THEME.deny : THEME.allow;
          const active = r.symbol === selected;
          const priceLabel = quote?.price != null ? `, цена ${fmtPrice(quote.price)}` : '';
          return (
            <li key={r.symbol}>
              <button type="button" aria-pressed={active} onClick={() => onPick(active ? '' : r.symbol)}
                className={`fx-row grid w-full grid-cols-[minmax(0,1fr)_72px_58px] items-center gap-2 px-1 py-1.5 text-left first:border-t-0 ${active ? 'bg-steel-soft' : ''}`}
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

export function AnalyticsOverview() {
  const analytics = useApi<AnalyticsResp>('/api/analytics', 20_000);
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

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-5">
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <Stat label="оценок новостей" value={total} mono />
            <Stat label="бумаг" value={rows.length} mono />
            <Stat label="негативных" value={negatives} mono />
            <Stat label="средний тон" value={avg == null ? '—' : signed(avg)} mono />
          </div>
          <section aria-labelledby="sent-h">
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
          <TsfmCard />
        </div>
      </div>

      <section aria-labelledby="sum-h">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h2 id="sum-h" className="text-[15px] font-semibold text-ink">Сводка по бумагам</h2>
          <span className="text-xs text-faint">выбор строки фильтрует график</span>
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
                  <TableCell className={`py-1.5 text-muted ${MONO}`}>{new Date(r.latest).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</TableCell>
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

