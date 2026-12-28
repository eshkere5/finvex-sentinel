import { useMemo, useState, type ReactNode } from 'react';
import type { barStats } from '../../lib/terminalSeries';
import { useApi } from '../../lib/api';
import { useTerminalStore } from '../../store/useTerminalStore';
import { REGIMES, STALE_AFTER_MIN, fmtAge, fmtNum, priceDigits } from '../../lib/theme';
import { chartOnly, VENUES } from '../../lib/marketVenues';
import { sourceLabel } from '../charts/chartTokens';
import { Icon } from '../ui/Icon';
import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';
import { SIDE_COLOR, SIDE_LABEL, share, sum, time, windowOf } from '../../lib/flow';
import type { FlowView } from '../../types/flow';
import type { PublicAssetItem } from '../../types/terminal';

const PAGE_SIZE = 40;
const MONO = 'font-mono tabular-nums';

function Row({ label, children, mono = true }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className={`text-right text-[13px] text-ink ${mono ? MONO : ''}`}>{children}</dd>
    </div>
  );
}

const barTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit',
});

interface Depth {
  venue: string;
  book: { spread_pct: number; turnover_24h: number | null; depth_bid?: number; depth_ask?: number; depth_band_pct?: number } | null;
}
const compact = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });

/** Спред и сумма заявок рядом с ценой: по ним видно, во что обойдётся быстрая сделка. */
function Liquidity({ symbol, exchange }: { symbol: string; exchange: string }) {
  const { data, error } = useApi<Depth>(`/api/market-depth?symbol=${encodeURIComponent(symbol)}&exchange=${exchange}`, 10_000);
  const book = data?.book;
  const bid = book?.depth_bid ?? 0;
  const ask = book?.depth_ask ?? 0;
  const share = bid + ask > 0 ? bid / (bid + ask) * 100 : null;
  return (
    <div data-liquidity={book ? 'ready' : 'empty'}>
      <h3 className="mb-1 mt-4 text-sm font-semibold text-ink">Спред и ликвидность</h3>
      {!book ? <p className="py-1 text-[13px] text-muted">{data || error ? 'Биржа не отдала стакан.' : 'Читаем стакан…'}</p> : <>
        <dl>
          <Row label="Спред">{fmtNum(book.spread_pct, book.spread_pct < 0.01 ? 5 : 3)}%</Row>
          <Row label="Оборот за сутки">{book.turnover_24h == null ? '—' : compact.format(book.turnover_24h)}</Row>
        </dl>
        {share !== null && <div className="mt-1.5" title={`Сумма заявок не дальше ${fmtNum(book.depth_band_pct, 2)}% от середины спреда`}>
          <div className="flex h-1 gap-0.5" aria-hidden="true">
            <span className="rounded-full bg-steel" style={{ width: `${share}%` }} /><span className="flex-1 rounded-full bg-line-strong" />
          </div>
          <dl className={`mt-1.5 flex justify-between text-[13px] text-ink ${MONO}`}>
            <div><dt className="font-sans text-xs text-muted">Покупают</dt><dd>{compact.format(bid)}</dd></div>
            <div className="text-center"><dt className="font-sans text-xs text-muted">В пределах</dt><dd>{fmtNum(book.depth_band_pct, 2)}%</dd></div>
            <div className="text-right"><dt className="font-sans text-xs text-muted">Продают</dt><dd>{compact.format(ask)}</dd></div>
          </dl>
        </div>}
      </>}
    </div>
  );
}

/** Кто сейчас активнее: доля покупок среди крупных сделок и последняя из них. */
function LargeTrades({ flow }: { flow: FlowView }) {
  const w = windowOf(flow.windows, 15), last = flow.events?.[0];
  const part = w ? share(w.big_buy, w.big_sell) : null;
  return (
    <div data-flow-brief={flow.state}>
      <div className="mb-1 mt-4 flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold text-ink">Крупные сделки</h3>
        <a href="#flow" className="text-xs text-steel-200 hover:underline">Подробнее</a>
      </div>
      <dl>
        <Row label="Покупают, 15 мин">{sum(w?.big_buy)}</Row>
        <Row label="Продают, 15 мин">{sum(w?.big_sell)}</Row>
        {last ? <Row label={`В ${time(last.t)}`}><span className="font-sans" style={{ color: SIDE_COLOR[last.side] }}>{SIDE_LABEL[last.side].toLowerCase()}</span> {sum(last.value)}</Row> : null}
      </dl>
      {part !== null && <div className="mt-1.5 flex h-1 gap-0.5" aria-hidden="true">
        <span className="rounded-full" style={{ width: `${part}%`, background: SIDE_COLOR.buy }} /><span className="flex-1 rounded-full" style={{ background: SIDE_COLOR.sell }} />
      </div>}
    </div>
  );
}

export function ContextSidebar({ summary, ticket, flow }: { summary: ReturnType<typeof barStats>; ticket: ReactNode; flow: FlowView | null }) {
  const symbol = useTerminalStore(s => s.symbol);
  const exchange = useTerminalStore(s => s.exchange);
  const asset = useTerminalStore(s => s.asset);
  const tick = useTerminalStore(s => s.tick?.symbol === symbol ? s.tick : null);
  const context = useTerminalStore(s => s.context);
  const setSymbol = useTerminalStore(s => s.setSymbol);

  const [venue, setVenue] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const marketOnly = chartOnly(exchange);
  const [query, setQuery] = useState('');
  const screener = useApi<{ items?: PublicAssetItem[] } | PublicAssetItem[]>('/api/assets', 60_000);
  const items = Array.isArray(screener.data) ? screener.data : (screener.data?.items ?? []);
  const needle = query.toLowerCase().replace(/[\s/]+/g, '');
  const matches = useMemo(() => items.filter(item => {
    if (venue && venue !== item.exchange) return false;
    return !needle || item.symbol.toLowerCase().includes(needle) ||
      item.name?.toLowerCase().replace(/[\s/]+/g, '').includes(needle) ||
      (item.symbol === 'XBTUSD' && 'btcusd'.includes(needle));
  }), [items, venue, needle]);
  const unavailable = venue && !items.some(item => item.exchange === venue);
  const age = tick?.data_age_min ?? context?.data_age_min ?? null;
  const stale = tick?.stale ?? (age !== null && age > STALE_AFTER_MIN);
  const session = tick?.session;
  // Режим рынка показывается только если его вернул backend; подстановок «обычный» нет.
  const regime = (typeof context?.regime === 'string' && context.regime) || (typeof context?.trend === 'string' && context.trend) || null;
  const price = tick ? tick.price : context?.price ?? null;
  const digits = priceDigits(summary?.last);

  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-1">
      {ticket}
      <section aria-labelledby="ctx-h" className="fx-pane min-w-0">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 id="ctx-h" className="text-section text-ink">Диапазон цены</h2>
          <span className={`text-sm text-steel-200 ${MONO}`}>{symbol}</span>
        </div>
        <p className={`-mt-1 mb-3 text-xs text-muted ${MONO}`} title="Время первой и последней загруженной свечи">
          {summary ? `${barTime.format(summary.firstTime * 1000)} - ${barTime.format(summary.lastTime * 1000)} МСК` : '—'}
        </p>
        <div className="rounded-sm bg-raised px-3 py-3">
          <div className="flex items-baseline justify-between text-xs text-muted">
            <span>Минимум</span>
            <span title="Положение последнего закрытия между минимумом и максимумом" className="text-steel-200">
              {summary?.position == null ? '—' : `${fmtNum(summary.position, 0)}% диапазона`}
            </span>
            <span>Максимум</span>
          </div>
          <div className="relative my-3 h-1 rounded-full bg-line-strong" aria-hidden="true">
            {summary?.position != null && <>
              <div className="h-full rounded-full bg-steel" style={{ width: `${summary.position}%` }} />
              <div className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-raised bg-steel-200"
                style={{ left: `${summary.position}%` }} />
            </>}
          </div>
          <div className={`flex justify-between text-sm text-ink ${MONO}`}>
            <span>{fmtNum(summary?.low, digits)}</span>
            <span>{fmtNum(summary?.high, digits)}</span>
          </div>
        </div>
        <dl className="mt-1">
          <Row label="Объём за период">{summary && asset ? fmtNum(asset.volume, Number.isInteger(asset.volume) ? 0 : priceDigits(asset.volume)) : '—'}</Row>
          <Row label="Первое закрытие">{fmtNum(summary?.first, digits)}</Row>
        </dl>
        {marketOnly ? (
          <dl>
            <Row label="Источник" mono={false}>{asset ? sourceLabel(asset.source) : '—'}</Row>
            <Row label="Интервал свечи">{asset?.timeframe ?? '—'}</Row>
            <Row label="Валюта котировки">{exchange === 'moex' ? (['IMOEX','RTSI','MOEXBC'].includes(symbol) ? 'пт.' : 'RUB') : symbol.match(/(USDT|USDC|USD)$/)?.[0] ?? '—'}</Row>
          </dl>
        ) : (
          <>
            <h3 className="mb-1 mt-4 text-sm font-semibold text-ink">Срез шлюза</h3>
            <dl>
              <Row label="Режим рынка" mono={false}>{regime ? REGIMES[regime] ?? regime : '—'}</Row>
              <Row label="Цена шлюза">{fmtNum(price, priceDigits(price))}</Row>
              <Row label="Возраст цены">
                <span className={stale ? 'inline-flex items-center gap-1 text-revise' : undefined}>
                  {stale ? <Icon name="alert" size={11} /> : null}
                  {fmtAge(age)}
                  {session === 'closed' ? <span className="ml-1 font-sans text-muted">· сессия закрыта</span> : null}
                </span>
              </Row>
            </dl>
            {context && [context.rsi14, context.volatility_20d_pct, context.drawdown_60d_pct].some(Number.isFinite) && (
              <dl className="mt-1 grid grid-cols-3 rounded-lg bg-raised py-2 text-center text-xs text-muted">
                <div>
                  <dt>RSI 14</dt>
                  <dd className={`mt-1 text-sm text-ink ${MONO}`}>{fmtNum(context.rsi14, 1)}</dd>
                </div>
                <div title="Стандартное отклонение дневной доходности за 20 дней">
                  <dt>Волат. 20д</dt>
                  <dd className={`mt-1 text-sm text-ink ${MONO}`}>{typeof context.volatility_20d_pct === 'number' ? `${fmtNum(context.volatility_20d_pct)}%` : '—'}</dd>
                </div>
                <div title="Изменение от максимума закрытий за 60 дней">
                  <dt>Просадка 60д</dt>
                  <dd className={`mt-1 text-sm text-ink ${MONO}`}>{typeof context.drawdown_60d_pct === 'number' ? `${fmtNum(context.drawdown_60d_pct)}%` : '—'}</dd>
                </div>
              </dl>
            )}
          </>
        )}
        <Liquidity symbol={symbol} exchange={exchange} />
        {flow?.windows ? <LargeTrades flow={flow} /> : null}
      </section>

      <section aria-labelledby="scr-h" className="fx-pane min-w-0">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-1">
          <h2 id="scr-h" className="text-section text-ink">Скринер</h2>
          <select className="fx-field" aria-label="Биржа скринера" value={venue}
            onChange={e => { setVenue(e.target.value); setLimit(PAGE_SIZE); }}>
            <option value="">Все площадки</option>
            {VENUES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </div>
        <label className="relative mb-2 block">
          <input type="search" aria-label="Поиск инструментов" placeholder="Тикер или название"
            className="fx-field w-full" value={query} onChange={e => { setQuery(e.target.value); setLimit(PAGE_SIZE); }} />
        </label>
        {items.length > 0 && (
          <div className="mb-2 flex justify-between text-xs text-muted">
            <span role="status">Найдено {matches.length} из {items.length}</span>
            <span>Цена / за день</span>
          </div>
        )}
        {screener.error && items.length > 0 && (
          <p role="status" className="mb-2 text-xs text-revise">Список не обновился. Показаны предыдущие данные.</p>
        )}
        {screener.error && !items.length ? (
          <ErrorState compact title="Список тикеров недоступен" description={screener.error} />
        ) : !items.length ? (
          screener.loading ? (
            <LoadingState compact title="Загрузка тикеров…" />
          ) : (
            <EmptyState compact icon="search" title="Список тикеров пуст" description="Источник не вернул инструменты для выбранной биржи." />
          )
        ) : (
          matches.length ? <ul key={`${venue}:${needle}`} className="max-h-[300px] overflow-y-auto">
            {matches.slice(0, limit).map(item => {
              const active = item.symbol.toUpperCase() === symbol &&
                item.exchange === (exchange || (symbol.endsWith('USDT') || symbol.endsWith('USDC') ? 'bybit' : 'moex'));
              const pct = item.change_1d_pct ?? item.change_pct;
              return (
                <li key={`${item.exchange ?? ''}-${item.symbol}`}>
                  <button
                    type="button"
                    data-market={item.exchange}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => {
                      setSymbol(item.symbol, item.exchange);
                      if (window.matchMedia('(max-width: 1279px)').matches) {
                        document.querySelector('[aria-label="Инструмент"]')?.scrollIntoView({ block: 'center' });
                      }
                    }}
                    className="fx-row flex min-h-[48px] w-full items-center justify-between gap-2 px-2 py-1.5 text-left"
                  >
                    <span className="min-w-0">
                      <span className={`text-sm font-semibold text-ink ${MONO}`}>{item.symbol}</span>
                      <span className="ml-2 text-xs text-muted">{item.exchange?.toUpperCase()}</span>
                      <span className="block truncate text-xs text-muted">{item.name}</span>
                    </span>
                    <span className={`shrink-0 text-right text-xs text-muted ${MONO}`}>
                      <span className="block text-[13px] text-ink">{fmtNum(item.price, priceDigits(item.price))}</span>
                      {pct != null && <span>{pct > 0 ? '+' : ''}{fmtNum(pct, 2)}%</span>}
                    </span>
                  </button>
                </li>
              );
            })}
            {matches.length > limit && (
              <li>
                <button type="button" className="fx-btn mt-2 w-full" onClick={() => setLimit(n => n + PAGE_SIZE)}>
                  Показать ещё {Math.min(matches.length - limit, PAGE_SIZE)}
                </button>
              </li>
            )}
          </ul> : <p role="status" className="py-3 text-sm text-muted">
            {unavailable ? 'Каталог площадки недоступен. Можно ввести тикер над графиком.' : 'Совпадений нет. Проверьте название или выберите другую биржу.'}
          </p>
        )}
      </section>
    </div>
  );
}
