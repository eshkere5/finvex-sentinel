import { lazy, Suspense, useMemo, useState } from 'react';
import { MONO } from '../components/inspector';
import { Icon } from '../components/ui/Icon';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useApi } from '../lib/api';
import { publicMarket } from '../lib/marketVenues';
import { AgentMoney, JumpNotice } from '../components/balance/AgentMoney';
import { exact, money, percent, signed, tone } from '../lib/money';
import type { AgentResult, BalanceAccount, BalancePosition, BalanceResp } from '../types/balance';

const EquityChart = lazy(() => import('../components/charts/echarts/EquityEChart'));

const bets = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 });
const NOTE: Partial<Record<BalanceResp['source'], string>> = {
  replay: 'Расчёт по тестовому прогону: свечи биржи настоящие, заявок не было, комиссия 0,1%',
  paper: 'Учебный портфель, заявки на биржу не уходят',
};

function drawdown(values: number[]) {
  let peak = -Infinity, worst = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    if (peak > 0) worst = Math.min(worst, v / peak - 1);
  }
  return worst * 100;
}

function Position({ p, equity, currency }: { p: BalancePosition; equity: number; currency: string }) {
  const share = p.value !== null && equity > 0 ? (p.value / equity) * 100 : null;
  const result = p.value !== null && p.cost ? p.value - p.cost : null;
  return (
    <li className="fx-row flex min-h-14 items-center gap-3.5 px-3 py-2" data-position={p.symbol}>
      <span className={`fx-mod-icon text-[11px] font-medium ${MONO}`} aria-hidden>{p.symbol.slice(0, 3)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{p.symbol}</span>
        <span className={`block truncate text-xs text-muted ${MONO}`}>{amount.format(p.quantity)}{p.price ? ` × ${amount.format(p.price)}` : ''}</span>
      </span>
      {share !== null ? <span className="hidden w-24 sm:block" title={`${exact.format(share)}% капитала`}>
        <span className="block h-1 rounded-full bg-raised"><i className="block h-full rounded-full bg-steel" style={{ width: `${Math.min(100, share)}%` }} /></span>
        <span className="mt-1 block text-right text-xs tabular-nums text-muted">{exact.format(share)}%</span>
      </span> : null}
      {p.value !== null ? <span className={`w-28 shrink-0 text-right ${MONO}`}>
        <span className="block text-sm text-ink">{money(p.value, currency)}</span>
        {result !== null ? <span className={`block text-xs ${tone(result)}`}>{signed(result, currency)}</span> : null}
      </span> : null}
    </li>
  );
}

function Agent({ a, max }: { a: AgentResult; max: number }) {
  const total = a.realized + (a.open_result ?? 0) - (a.fees ?? 0);
  return (
    <li className="fx-row flex min-h-14 items-center gap-3.5 px-3 py-2" data-agent-result={a.agent_id}>
      <span className="fx-mod-icon"><Icon name="agents" size={16} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="truncate text-sm font-medium text-ink">{a.name}</span>
          <span className={`shrink-0 text-sm ${MONO} ${tone(total)}`}>{signed(total, a.currency)}</span>
        </span>
        <span className="mt-1.5 block h-1 rounded-full bg-raised" aria-hidden>
          <i className={`block h-full rounded-full ${total < 0 ? 'bg-deny' : 'bg-allow'}`} style={{ width: `${max ? (Math.abs(total) / max) * 100 : 0}%` }} />
        </span>
        <span className="mt-1.5 block text-xs text-muted">
          Сделок {a.trades}{a.closed ? `, продаж в плюс ${a.wins} из ${a.closed}` : ''}{a.open_result === null ? `, открытые позиции (${a.open}) не оценены` : ''}
        </span>
      </span>
    </li>
  );
}

function Account({ account }: { account: BalanceAccount }) {
  const compact = useMediaQuery('(max-width: 767px)');
  const currency = account.currency ?? '';
  const points = useMemo(() => account.history.map(h => ({ t: Date.parse(h.ts), equity: h.equity, cash: h.cash })), [account.history]);
  const format = useMemo(() => (v: number) => money(v, currency), [currency]);
  if (account.error) return <ErrorState title="Счёт не прочитан" description={account.error} />;
  const equity = account.equity ?? 0, cash = account.cash ?? 0;
  const start = points[0]?.equity;
  const change = start === undefined ? null : equity - start;
  return (
    <section aria-label={account.title} className="fx-panel">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
        <div>
          <p className="text-xs text-muted">Капитал</p>
          <p className="mt-1 font-display text-[34px] font-medium leading-none tracking-tight text-ink tabular-nums" data-equity>{money(equity, currency)}</p>
          {change !== null && start && points.length > 1 ? <p className={`mt-2 text-sm tabular-nums ${tone(change)}`}>{signed(change, currency)} · {percent.format((change / start) * 100)}%</p> : null}
        </div>
        <dl className="fx-mod-stats grow sm:max-w-[640px]" data-even={account.bets ? 4 : 3}>
          <div><dt>Свободно</dt><dd className="tabular-nums">{money(cash, currency)}</dd></div>
          <div><dt>В позициях</dt><dd className="tabular-nums">{money(equity - cash, currency)}</dd></div>
          <div><dt>Просадка</dt><dd className="tabular-nums">{points.length > 1 ? `${exact.format(drawdown(points.map(p => p.equity)))}%` : '—'}</dd></div>
          {account.bets ? <div title="По дневным ценам за 60 дней: бумаги, которые ходят вместе, считаются одной ставкой."><dt>Независимых ставок</dt><dd className="tabular-nums">{bets.format(account.bets.count)} из {account.bets.of}</dd></div> : null}
        </dl>
      </div>
      <div className="mt-5">
        {points.length > 1 ? (
          <Suspense fallback={<div style={{ height: compact ? 220 : 320 }} className="rounded-lg bg-card motion-safe:animate-pulse" />}>
            <EquityChart points={points} money={format} height={compact ? 220 : 320} gapMs={account.id === 'replay' ? 3 * 3_600_000 : 20 * 60_000} />
          </Suspense>
        ) : <EmptyState compact icon="activity" title="Истории пока нет" description="Счёт читается каждые пять минут, линия появится после второй точки." />}
      </div>
    </section>
  );
}

export default function BalancePage() {
  const { data: d, error, reload } = useApi<BalanceResp>('/api/balance', 15000);
  const [selected, setSelected] = useState('');
  if (!d) {
    return error ? <ErrorState title="Баланс недоступен" description={error} action={<button type="button" className="fx-btn" onClick={reload}>Повторить</button>} />
      : <LoadingState title="Загрузка баланса…" />;
  }
  if (!d.accounts.length) {
    return <EmptyState icon="wallet" title="Счёт не подключён" description={publicMarket ? 'В этой сессии только котировки.' : 'Нужен ключ Bybit Testnet или токен песочницы Т-Инвест.'}
      action={publicMarket ? undefined : <a className="fx-btn" href="#settings">Подключить</a>} />;
  }
  const account = d.accounts.find(a => a.id === selected) ?? d.accounts[0];
  const positions = [...(account.positions ?? [])].filter(p => p.quantity).sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const agents = d.agents.filter(a => a.currency === account.currency);
  const wallets = d.wallets?.supported ? d.wallets : null;
  const venue = wallets?.venues.find(v => v.id === account.id) ?? null;
  const max = Math.max(0, ...agents.map(a => Math.abs(a.realized + (a.open_result ?? 0) - (a.fees ?? 0))));
  return (
    <div className="fx-stack" data-balance={d.source}>
      {d.accounts.length > 1 || NOTE[d.source] ? <div className="-mb-3 flex flex-wrap items-center gap-3">
        {d.accounts.length > 1 ? <div className="fx-seg" role="group" aria-label="Счёт">
          {d.accounts.map(a => <button key={a.id} type="button" aria-pressed={a.id === account.id} onClick={() => setSelected(a.id)}>{a.title}</button>)}
        </div> : null}
        {NOTE[d.source] ? <p className="text-xs text-muted">{NOTE[d.source]}</p> : null}
        {error ? <p className="text-xs text-revise" role="status">Обновление не удалось: {error}</p> : null}
      </div> : null}
      {venue?.jump ? <JumpNotice key={`${account.id}:${venue.jump.at}`} venue={venue} reload={reload} /> : null}
      <Account key={account.id} account={account} />
      {wallets && venue ? <AgentMoney key={`money:${account.id}`} wallets={wallets} venue={venue} reload={reload} /> : null}
      {account.error ? null : <div className={wallets ? undefined : 'fx-split'} data-even>
        <section aria-labelledby="positions-h" className="fx-panel">
          <h2 id="positions-h" className="mb-2 text-ink">Позиции</h2>
          {positions.length ? <ul className="fx-list">{positions.map(p => <Position key={p.symbol} p={p} equity={account.equity ?? 0} currency={account.currency ?? ''} />)}</ul>
            : <p className="text-sm text-muted">Открытых позиций нет.</p>}
        </section>
        {wallets ? null : <section aria-labelledby="results-h" className="fx-panel">
          <h2 id="results-h" className="mb-2 text-ink">Результат агентов</h2>
          {agents.length ? <ul className="fx-list">{agents.map(a => <Agent key={a.agent_id} a={a} max={max} />)}</ul>
            : <p className="text-sm text-muted">Исполненных сделок ещё нет.</p>}
        </section>}
      </div>}
    </div>
  );
}
