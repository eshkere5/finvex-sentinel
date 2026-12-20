import type { ReactNode } from 'react';
import { useApi } from '../../lib/api';
import { useTerminalStore } from '../../store/useTerminalStore';
import { STALE_AFTER_MIN, fmtAge, fmtNum, priceDigits } from '../../lib/theme';
import { sourceLabel } from '../charts/chartTokens';
import { Icon } from '../ui/Icon';
import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';
import type { PublicAssetItem } from '../../types/terminal';

const MONO = 'font-mono tabular-nums';

function Row({ label, children, mono = true }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t border-line py-2 first:border-t-0">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className={`text-right text-[13px] text-ink ${mono ? MONO : ''}`}>{children}</dd>
    </div>
  );
}

export function ContextSidebar() {
  const symbol = useTerminalStore(s => s.symbol);
  const exchange = useTerminalStore(s => s.exchange);
  const range = useTerminalStore(s => s.range);
  const asset = useTerminalStore(s => s.asset);
  const tick = useTerminalStore(s => s.tick);
  const context = useTerminalStore(s => s.context);
  const setSymbol = useTerminalStore(s => s.setSymbol);

  const exQuery = exchange ? `?exchange=${encodeURIComponent(exchange)}` : '';
  const screener = useApi<{ items?: PublicAssetItem[] } | PublicAssetItem[]>(`/api/assets${exQuery}`, 60_000);
  const items: PublicAssetItem[] = Array.isArray(screener.data) ? screener.data : (screener.data?.items ?? []);

  const age = tick?.data_age_min ?? context?.data_age_min ?? null;
  const stale = tick?.stale ?? (age !== null && age > STALE_AFTER_MIN);
  const session = tick?.session;
  // Режим рынка показывается только если его вернул backend; подстановок «обычный» нет.
  const regime = (typeof context?.regime === 'string' && context.regime) || (typeof context?.trend === 'string' && context.trend) || null;
  const price = tick?.price ?? (asset && asset.candles.length ? asset.last : context?.price ?? null);
  const hasCandles = Boolean(asset?.candles.length);

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="ctx-h">
        <div className="mb-2 flex items-baseline justify-between">
          <h2 id="ctx-h" className="text-section text-ink">Контекст актива</h2>
          <span className={`text-[13px] text-muted ${MONO}`}>{symbol}</span>
        </div>
        <dl>
          <Row label="Режим рынка" mono={false}>{regime ?? <span className="text-muted">не передан</span>}</Row>
          <Row label="Последняя цена">{fmtNum(price, priceDigits(price))}</Row>
          <Row label="Возраст цены">
            <span className={stale ? 'inline-flex items-center gap-1 text-revise' : undefined}>
              {stale ? <Icon name="alert" size={11} /> : null}
              {fmtAge(age)}
              {session === 'closed' ? <span className="ml-1 font-sans text-muted">· сессия закрыта</span> : null}
            </span>
          </Row>
          <Row label={`Мин / макс за ${range}`}>{hasCandles && asset ? `${fmtNum(asset.low, priceDigits(asset.low))} / ${fmtNum(asset.high, priceDigits(asset.high))}` : '—'}</Row>
          <Row label={`Объём за ${range}`}>{hasCandles && asset ? fmtNum(asset.volume, 0) : '—'}</Row>
          {typeof context?.volatility === 'number' ? <Row label="Волатильность">{fmtNum(context.volatility * 100, 2)}%</Row> : null}
          {typeof context?.rsi === 'number' ? <Row label="RSI (14)">{fmtNum(context.rsi, 1)}</Row> : null}
          {asset ? <Row label="Источник свечей" mono={false}>{sourceLabel(asset.source)}</Row> : null}
        </dl>
      </section>

      <section aria-labelledby="scr-h">
        <div className="mb-2 flex items-baseline justify-between">
          <h2 id="scr-h" className="text-section text-ink">Скринер</h2>
          <span className={`text-xs text-muted ${MONO}`}>{items.length ? `${Math.min(items.length, 24)} из ${items.length}` : ''}</span>
        </div>
        {screener.error && !items.length ? (
          <ErrorState compact title="Список тикеров недоступен" description={screener.error} />
        ) : !items.length ? (
          screener.loading ? (
            <LoadingState compact title="Загрузка тикеров…" />
          ) : (
            <EmptyState compact icon="search" title="Список тикеров пуст" description="Источник не вернул инструменты для выбранной биржи." />
          )
        ) : (
          <ul className="max-h-[340px] overflow-y-auto border-y border-line">
            {items.slice(0, 24).map(item => {
              const active = item.symbol.toUpperCase() === symbol;
              const pct = item.change_1d_pct ?? item.change_pct;
              return (
                <li key={`${item.exchange ?? ''}-${item.symbol}`}>
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => setSymbol(item.symbol)}
                    className="fx-row flex min-h-[36px] w-full items-center gap-3 px-2.5 text-left text-[13px] first:border-t-0"
                  >
                    <span className={`w-[64px] shrink-0 font-semibold ${MONO} ${active ? 'text-ink' : 'text-ink'}`}>{item.symbol}</span>
                    <span className="min-w-0 flex-1 truncate text-muted">{item.name ?? item.exchange ?? ''}</span>
                    <span className={`inline-flex shrink-0 items-center justify-end gap-1 text-right text-xs ${MONO} text-muted`}>
                      {pct != null ? (
                        <>
                          <Icon name={pct >= 0 ? 'arrow-up' : 'arrow-down'} size={10} />
                          {fmtNum(Math.abs(pct), 2)}%
                        </>
                      ) : item.price != null ? (
                        fmtNum(item.price, priceDigits(item.price))
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
