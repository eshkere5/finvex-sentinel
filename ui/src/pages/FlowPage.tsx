import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import { MONO } from '../components/inspector';
import { Icon } from '../components/ui/Icon';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { useFlow } from '../hooks/useFlow';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { api, apiMessage } from '../lib/api';
import { SIDE_COLOR, SIDE_LABEL, ago, move, priceMove, quoteOf, share, sum, time, windowOf } from '../lib/flow';
import { publicMarket, symbolOnVenue, VENUES } from '../lib/marketVenues';
import { fmtNum, priceDigits } from '../lib/theme';
import { useTerminalStore } from '../store/useTerminalStore';
import type { FlowEvent, FlowSeries, FlowSide, FlowView, FlowWall, FlowWallEnded } from '../types/flow';

const FlowChart = lazy(() => import('../components/charts/echarts/FlowEChart'));
const ROWS = 12;
const PERIODS = [5, 15, 60];
const price = (v: number) => fmtNum(v, priceDigits(v));

function Side({ side, children }: { side: FlowSide; children?: string }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: SIDE_COLOR[side] }} aria-hidden />{children ?? SIDE_LABEL[side]}
    </span>
  );
}

/** Своя сумма или расчёт по последнему часу. */
function Threshold({ d, onSaved }: { d: FlowView; onSaved: () => void }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const quote = quoteOf(d.symbol);
  const save = async (value: number | null) => {
    setBusy(true); setError('');
    try {
      await api('/api/flow/threshold', { method: 'POST', body: { exchange: d.venue, symbol: d.symbol, value } });
      setDraft('');
      onSaved();
    } catch (e) { setError(apiMessage(e, true)); } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = Number(draft.replace(/\s/g, '').replace(',', '.'));
    if (!(value >= 100)) { setError(`Сумма от 100 ${quote}`); return; }
    void save(value);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2" aria-label="Порог крупной сделки">
      <label className="flex items-center gap-2 text-[13px] text-muted">Крупная от
        <input className="fx-field w-32" inputMode="decimal" value={draft} disabled={publicMarket || busy} aria-invalid={!!error}
          onChange={e => { setDraft(e.target.value); setError(''); }} placeholder={d.threshold == null ? 'считается' : fmtNum(d.threshold, 0)} />
      </label>
      <span className="text-[13px] text-muted">{quote}{d.threshold != null ? (d.threshold_user ? ', задано вами' : ', авто') : ''}</span>
      {draft ? <button type="submit" className="fx-btn min-h-8 text-[13px]" disabled={busy}>Сохранить</button>
        : d.threshold_user ? <button type="button" className="fx-btn min-h-8 text-[13px]" disabled={busy || publicMarket} onClick={() => void save(null)}>Вернуть авто</button> : null}
      {error ? <span role="alert" className="text-xs text-deny">{error}</span> : null}
    </form>
  );
}

function Pressure({ d }: { d: FlowView }) {
  const [minutes, setMinutes] = useState(15);
  const w = windowOf(d.windows, minutes);
  const all = w ? share(w.buy, w.sell) : null;
  const big = w ? share(w.big_buy, w.big_sell) : null;
  const small = w ? share(w.small_buy, w.small_sell) : null;
  const line = (label: string, buy: number, sell: number, part: number | null) => (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-[13px]"><span className="text-muted">{label}</span>
        <span className={`text-ink ${MONO}`}>{part === null ? '—' : `${fmtNum(part, 0)}% покупок`}</span></div>
      <div className="mt-1.5 flex h-1.5 gap-0.5" aria-hidden>
        {part === null ? <i className="flex-1 rounded-full bg-raised" /> : <>
          <i className="rounded-full" style={{ width: `${part}%`, background: SIDE_COLOR.buy }} /><i className="flex-1 rounded-full" style={{ background: SIDE_COLOR.sell }} /></>}
      </div>
      <div className={`mt-1 flex justify-between text-xs text-muted ${MONO}`}><span>{sum(buy)}</span><span>{sum(sell)}</span></div>
    </div>
  );
  return (
    <section aria-labelledby="pressure-h" className="fx-panel">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 id="pressure-h" className="text-ink">Кто давит на цену</h2>
        <div className="fx-seg" role="group" aria-label="Период">
          {PERIODS.map(m => <button key={m} type="button" aria-pressed={m === minutes} onClick={() => setMinutes(m)}>{m === 60 ? '1 ч' : `${m} мин`}</button>)}
        </div>
      </div>
      {w ? <div className="grid gap-4">
        {line('Все сделки', w.buy, w.sell, all)}
        {line(d.threshold ? `Крупные, от ${sum(d.threshold)}` : 'Крупные', w.big_buy, w.big_sell, big)}
        {line(d.threshold ? `Мелкие, до ${sum(d.threshold / 100)}` : 'Мелкие', w.small_buy, w.small_sell, small)}
        {w.covered < minutes ? <p className="text-xs text-muted">Собрано {fmtNum(w.covered, 0)} из {minutes} мин</p> : null}
      </div> : null}
    </section>
  );
}

function Effect({ d }: { d: FlowView }) {
  const e = d.effect;
  if (!e) return null;
  return (
    <section aria-labelledby="effect-h" className="fx-panel">
      <h2 id="effect-h" className="mb-3 text-ink">Движение в сторону сделки</h2>
      <dl className="fx-facts">
        <div><dt>В момент сделки</dt><dd className={MONO}>{move(e.move)}</dd></div>
        <div><dt>Через 1 мин</dt><dd className={MONO}>{move(e.after_1m)}</dd></div>
        <div><dt>Через 5 мин</dt><dd className={MONO}>{move(e.after_5m)}</dd></div>
        <div><dt>Цена пошла туда же</dt><dd className={MONO}>{e.enough && e.followed_pct != null ? `${fmtNum(e.followed_pct, 0)}%` : '—'}</dd></div>
      </dl>
      <p className="mt-3 text-xs text-muted">{e.enough ? `Медиана по ${e.n} случаям` : `Случаев ${e.n} из 20, вывод делать рано`}</p>
    </section>
  );
}

function Deals({ events, now }: { events: FlowEvent[]; now: number }) {
  const [side, setSide] = useState<'all' | FlowSide>('all');
  const [limit, setLimit] = useState(ROWS);
  const rows = side === 'all' ? events : events.filter(e => e.side === side);
  const cell = (e: FlowEvent, v: number | null, wait: number) => v === null && now - e.t < wait ? <span className="text-faint">ждём</span> : move(priceMove(e, v));
  return (
    <section aria-labelledby="deals-h" className="fx-panel">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="deals-h" className="text-ink">Сделки</h2>
        <div className="fx-seg" role="group" aria-label="Сторона">
          {(['all', 'buy', 'sell'] as const).map(s => <button key={s} type="button" aria-pressed={side === s} onClick={() => setSide(s)}>{s === 'all' ? 'Все' : s === 'buy' ? 'Покупки' : 'Продажи'}</button>)}
        </div>
      </div>
      {rows.length ? <div className="-mx-3 overflow-x-auto">
        <table className="fx-table w-full text-left text-[13px]">
          <thead><tr><th>Время</th><th>Сторона</th><th className="text-right">Сумма</th><th className="hidden text-right sm:table-cell">Цена</th><th className="text-right" title="Изменение цены через минуту">1 мин</th><th className="text-right" title="Изменение цены через пять минут">5 мин</th></tr></thead>
          <tbody>{rows.slice(0, limit).map(e => (
            <tr key={e.id} data-flow-event={e.id}>
              <td className={`text-muted ${MONO}`}>{time(e.t)}</td>
              <td className="text-ink"><Side side={e.side} /></td>
              <td className={`text-right text-ink ${MONO}`}>{sum(e.value)}</td>
              <td className={`hidden text-right text-muted sm:table-cell ${MONO}`}>{price(e.price)}</td>
              <td className={`text-right text-ink ${MONO}`}>{cell(e, e.after_1m, 60_000)}</td>
              <td className={`text-right text-ink ${MONO}`}>{cell(e, e.after_5m, 300_000)}</td>
            </tr>))}
          </tbody>
        </table>
      </div> : <p className="py-2 text-[13px] text-muted">Крупных сделок пока не было.</p>}
      {rows.length > limit ? <button type="button" className="fx-btn mt-3 min-h-8 text-[13px]" onClick={() => setLimit(n => n + ROWS * 2)}>Ещё {Math.min(ROWS * 2, rows.length - limit)}</button> : null}
    </section>
  );
}

const Line = ({ side, title, value, note, meta }: { side: FlowSide; title: string; value: string; note: string; meta: string }) => (
  <li className="fx-row flex min-h-12 items-center gap-3 px-3 py-2">
    <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: SIDE_COLOR[side] }} aria-hidden />
    <span className="min-w-0 flex-1"><span className="block truncate text-[13px] text-ink">{title}</span><span className="block truncate text-xs text-muted">{note}</span></span>
    <span className={`shrink-0 text-right ${MONO}`}><span className="block text-[13px] text-ink">{value}</span><span className="block text-xs text-muted">{meta}</span></span>
  </li>
);

function Book({ d, now }: { d: FlowView; now: number }) {
  const walls: FlowWall[] = (d.walls ?? []).slice(0, 6), ended: FlowWallEnded[] = (d.walls_ended ?? []).slice(0, 5), series: FlowSeries[] = d.series ?? [];
  return (
    <div className="grid gap-7">
      <section aria-labelledby="walls-h" className="fx-panel">
        <h2 id="walls-h" className="mb-2 text-ink">Крупные заявки</h2>
        {d.book_error ? <p className="text-[13px] text-revise" title={d.book_error}>Биржа не отдала стакан.</p>
          : walls.length ? <ul className="fx-list">{walls.map(w => <Line key={`${w.side}${w.price}`} side={w.side} title={price(w.price)} value={sum(w.value)}
              note={w.side === 'buy' ? 'Ждёт покупки' : 'Ждёт продажи'} meta={`${w.dist == null ? '' : `${fmtNum(Math.abs(w.dist), 2)}% · `}${ago(now - w.since)}`} />)}</ul>
          : <p className="text-[13px] text-muted">Рядом с ценой крупных заявок нет.</p>}
      </section>
      {ended.length ? <section aria-labelledby="ended-h" className="fx-panel">
        <h2 id="ended-h" className="mb-2 text-ink">Чем закончились</h2>
        <ul className="fx-list">{ended.map(w => <Line key={`${w.side}${w.price}${w.ended}`} side={w.side} title={w.outcome === 'filled' ? 'Исполнена' : 'Снята без сделки'}
          value={sum(w.value)} note={price(w.price)} meta={time(w.ended)} />)}</ul>
        {d.walls_outcome && d.walls_outcome.n >= 5 ? <p className="mt-2 text-xs text-muted">Снято {fmtNum(d.walls_outcome.pulled_pct, 0)}% из {d.walls_outcome.n}</p> : null}
      </section> : null}
      {series.length ? <section aria-labelledby="series-h" className="fx-panel">
        <h2 id="series-h" className="mb-2 text-ink">Набор равными частями</h2>
        <ul className="fx-list">{series.map(s => <Line key={`${s.side}${s.qty}${s.since}`} side={s.side} title={`${s.n} × ${fmtNum(s.qty, priceDigits(s.qty))}`}
          value={sum(s.value)} note={`Каждые ${fmtNum(s.interval_ms / 1000, 1)} с`} meta={ago(now - s.since)} />)}</ul>
      </section> : null}
    </div>
  );
}

export default function FlowPage() {
  const openSymbol = useTerminalStore(s => s.setSymbol);
  const [key, setKey] = useState(() => { 
    const { exchange, symbol } = useTerminalStore.getState();
    return exchange === 'moex' ? { exchange: 'bybit', symbol: symbolOnVenue(symbol, 'bybit') } : { exchange, symbol };   // у Мосбиржи открытой ленты нет
  });
  const [typed, setTyped] = useState(key.symbol);
  const compact = useMediaQuery('(max-width: 767px)');
  const { data: d, error, reload, absent } = useFlow(key.exchange, key.symbol);
  useEffect(() => setTyped(key.symbol), [key.symbol]);
  const pick = (exchange: string, symbol: string) => setKey({ exchange, symbol });
  const events = useMemo(() => d?.events ?? [], [d?.events]);
  const minutes = useMemo(() => d?.minutes ?? [], [d?.minutes]);
  const w15 = windowOf(d?.windows, 15);
  const tracked = d?.tracked ?? [];
  const now = d?.now ?? Date.now();
  const priced = minutes.filter(m => m.price !== null).length;

  const forget = async (venue: string, symbol: string) => {
    try { await api('/api/flow/forget', { method: 'POST', body: { exchange: venue, symbol } }); } catch { /* список вернётся при следующем опросе */ }
    const next = tracked.find(t => t.venue !== venue || t.symbol !== symbol);
    if (venue === d?.venue && symbol === d?.symbol && next) pick(next.venue, next.symbol); else reload();
  };

  return (
    <div className="fx-stack" data-flow={d?.state ?? 'loading'}>
      <div className="-mb-3 grid gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select className="fx-pill-select" aria-label="Биржа" value={key.exchange} onChange={e => pick(e.target.value, symbolOnVenue(key.symbol, e.target.value))}>
            {VENUES.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          <form onSubmit={e => { e.preventDefault(); const s = typed.trim().toUpperCase(); if (s) pick(key.exchange, s); }}>
            <input className="fx-field w-36" aria-label="Тикер" value={typed} spellCheck={false} autoComplete="off" onChange={e => setTyped(e.target.value)} />
          </form>
          {d && d.state !== 'unsupported' ? <Threshold key={`${d.venue}${d.symbol}`} d={d} onSaved={reload} /> : null}
          <button type="button" className="fx-btn min-h-8 text-[13px] sm:ml-auto" onClick={() => { openSymbol(key.symbol, key.exchange); location.hash = '#terminal'; }}>
            <Icon name="terminal" size={14} />На графике
          </button>
        </div>
        {tracked.length ? <ul className="flex flex-wrap gap-2" aria-label="Отслеживаются">{tracked.map(t => {
          const name = VENUES.find(v => v.id === t.venue)?.name ?? t.venue, current = t.venue === d?.venue && t.symbol === d?.symbol;
          return <li key={t.venue + t.symbol} className="fx-tag" style={current ? { background: '#22323f', color: '#cdeaff' } : undefined}>
            <button type="button" aria-pressed={current} className="inline-flex min-h-6 items-center gap-1.5" onClick={() => pick(t.venue, t.symbol)}>
              <i className={`h-1.5 w-1.5 rounded-full ${t.state === 'live' ? 'bg-allow' : t.state === 'error' ? 'bg-deny' : 'bg-revise'}`} aria-hidden />{t.symbol} · {name}
            </button>
            {publicMarket || tracked.length < 2 ? null : <button type="button" className="text-muted hover:text-ink" aria-label={`Не отслеживать ${t.symbol} на ${name}`} onClick={() => void forget(t.venue, t.symbol)}><Icon name="close" size={12} /></button>}
          </li>;
        })}</ul> : null}
        {error && d ? <p role="status" className="text-xs text-revise">Обновление не удалось: {error}</p> : null}
        {d?.state === 'stale' ? <p role="status" className="text-xs text-revise">Связь с биржей прервалась, переподключаемся. Последняя сделка {ago(now - (d.last_t ?? now))} назад.</p> : null}
      </div>

      {absent ? <EmptyState icon="activity" title="В демо ленты сделок нет" description="Она читается с биржи в рабочем режиме." />
      : !d ? error ? <ErrorState title="Лента сделок недоступна" description={error} action={<button type="button" className="fx-btn" onClick={reload}>Повторить</button>} />
        : <LoadingState title="Подключаемся к ленте сделок…" />
      : d.state === 'unsupported' ? <EmptyState icon="activity" title="У Мосбиржи нет открытой ленты сделок" description="Она доступна по токену Т-Инвестиций." />
      : d.state === 'error' && !minutes.length ? <ErrorState title={`Биржа не отдала сделки ${d.symbol}`} description={d.error} action={<button type="button" className="fx-btn" onClick={reload}>Повторить</button>} />
      : <>
        <section aria-label="Цена и крупные сделки" className="fx-panel">
          <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
            <div>
              <p className="text-xs text-muted">{d.symbol}</p>
              <p className="mt-1 font-display text-[34px] font-medium leading-none tracking-tight text-ink tabular-nums" data-flow-price>{d.price == null ? '—' : price(d.price)}</p>
            </div>
            <dl className="fx-mod-stats grow sm:max-w-[560px]" data-even>
              <div><dt>Крупные покупки, 15 мин</dt><dd className="tabular-nums">{w15 ? sum(w15.big_buy) : '—'}</dd></div>
              <div><dt>Крупные продажи, 15 мин</dt><dd className="tabular-nums">{w15 ? sum(w15.big_sell) : '—'}</dd></div>
              <div title="Оборот за 15 минут к медиане таких же отрезков за сутки"><dt>Оборот к обычному</dt><dd className="tabular-nums">{d.activity == null ? '—' : `×${fmtNum(d.activity, 1)}`}</dd></div>
            </dl>
          </div>
          <div className="mt-5">
            {priced > 4 ? <Suspense fallback={<div style={{ height: compact ? 300 : 400 }} className="rounded-lg bg-card motion-safe:animate-pulse" />}>
              <FlowChart key={`${d.venue}${d.symbol}`} minutes={minutes} events={events} threshold={d.threshold ?? 1} now={now} height={compact ? 300 : 400} />
            </Suspense> : <EmptyState compact icon="activity" title="Собираем первые минуты" description="График появится через пять минут." />}
          </div>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted"><Side side="buy">Покупки</Side><Side side="sell">Продажи</Side>
            {minutes.some(m => m.buy === null) ? <span className="inline-flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-line-strong" aria-hidden />Сторона неизвестна</span> : null}</div>
        </section>
        <div className="fx-split" data-even>
          <div className="grid gap-9"><Deals events={events} now={now} /><Effect d={d} /></div>
          <div className="grid gap-9"><Pressure d={d} /><Book d={d} now={now} /></div>
        </div>
      </>}
    </div>
  );
}
