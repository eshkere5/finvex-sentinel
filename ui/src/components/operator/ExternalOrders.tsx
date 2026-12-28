import { useState } from 'react';
import type { ExternalAccount, ExternalOrder } from '../../types/runtime';
import { verdictDateTime } from '../../pages/journalUtils';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/StateBlock';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../ui/Table';

export const ORDER_LABEL: Record<ExternalOrder['status'], string> = {
  sending: 'отправляется', accepted: 'ждёт исполнения', partially_filled: 'исполнена частично', filled: 'исполнена',
  cancelled: 'снята', rejected: 'отклонена биржей', not_sent: 'не отправлена', unknown: 'исход неизвестен',
};
const TONE: Partial<Record<ExternalOrder['status'], string>> = {
  filled: 'text-allow', rejected: 'text-deny', not_sent: 'text-deny', unknown: 'text-revise',
};
const OPEN = ['accepted', 'partially_filled'];
const money = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 8 });

function Account({ a }: { a: ExternalAccount }) {
  const held = (a.positions ?? []).filter(p => p.quantity !== 0);
  return (
    <section aria-label={a.title} className="min-w-0">
      <h2 className="text-sm font-semibold text-ink">{a.title}</h2>
      {a.error ? <p className="mt-2 break-words text-sm text-deny">{a.error}</p> : (
        <dl className="mt-3 grid grid-cols-2 gap-4 text-xs text-muted">
          <div><dt>Капитал</dt><dd className="mt-1 font-mono text-base text-ink">{money.format(a.equity ?? 0)} {a.currency}</dd></div>
          <div><dt>Свободно</dt><dd className="mt-1 font-mono text-base text-ink">{money.format(a.cash ?? 0)} {a.currency}</dd></div>
          {held.length ? <div className="col-span-2"><dt>Позиции</dt>
            <dd className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[13px] text-ink">
              {held.map(p => <span key={p.symbol}>{p.symbol} {amount.format(p.quantity)}</span>)}
            </dd></div> : null}
        </dl>
      )}
    </section>
  );
}

/** Счета и заявки тестовых бирж: показывается, когда бумажный контур выключен. */
export function ExternalOrders({ accounts, orders, busy, disabled, onRun }: {
  accounts: ExternalAccount[]; orders: ExternalOrder[]; busy: string; disabled: boolean;
  onRun: (name: string, path: string, body?: unknown) => void;
}) {
  const [confirm, setConfirm] = useState('');
  if (!accounts.length && !orders.length) {
    return <EmptyState title="Биржа не подключена" description="Нужны ключи Bybit Testnet или токен песочницы Т-Инвест."
      action={<a className="fx-btn" href="#settings">Подключить</a>} />;
  }
  return <>
    <div className="grid gap-9 lg:grid-cols-2">{accounts.map(a => <Account key={a.venue} a={a} />)}</div>
    <section aria-labelledby="external-orders">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="external-orders" className="text-sm font-semibold text-ink">Заявки</h2>
        <Button variant="secondary" disabled={disabled || !orders.length} loading={busy === 'Сверка заявок'}
          onClick={() => onRun('Сверка заявок', '/api/execution-orders/reconcile')}>Сверить с биржей</Button>
      </div>
      {orders.length ? <Table ariaLabel="Заявки на тестовых биржах" minWidth={680}>
        <TableHead><tr>{['Время', 'Инструмент', 'Исполнено', 'Цена', 'Статус', ''].map((h, i) => <TableHeaderCell key={i}>{h}</TableHeaderCell>)}</tr></TableHead>
        <TableBody>{orders.map(o => (
          <TableRow key={o.client_order_id} data-order={o.client_order_id}>
            <TableCell className="whitespace-nowrap font-mono text-xs text-muted">{verdictDateTime(o.ts).date} {verdictDateTime(o.ts).time}</TableCell>
            <TableCell><a className="text-ink hover:underline" href={'#journal/operation/' + encodeURIComponent(o.verdict_id)}>{o.symbol}</a>
              <span className="ml-2 text-xs text-muted">{o.side === 'buy' ? 'покупка' : 'продажа'}</span></TableCell>
            <TableCell className="font-mono">{amount.format(o.filled_qty)} из {amount.format(o.quantity)}</TableCell>
            <TableCell className="font-mono">{o.filled_price ? money.format(o.filled_price) : '—'}</TableCell>
            <TableCell><span className={TONE[o.status] ?? 'text-ink'}>{ORDER_LABEL[o.status] ?? o.status}</span>
              {o.note ? <span className="block max-w-[320px] break-words text-xs text-muted">{o.note}</span> : null}</TableCell>
            <TableCell className="text-right">{OPEN.includes(o.status) ? (
              <Button variant={confirm === o.client_order_id ? 'danger' : 'secondary'} disabled={disabled}
                loading={busy === 'Снятие заявки' && confirm === o.client_order_id}
                onBlur={() => setConfirm('')}
                onClick={() => confirm === o.client_order_id
                  ? onRun('Снятие заявки', '/api/execution-orders/cancel', { client_order_id: o.client_order_id })
                  : setConfirm(o.client_order_id)}>{confirm === o.client_order_id ? 'Подтвердить' : 'Снять'}</Button>) : null}</TableCell>
          </TableRow>))}</TableBody>
      </Table> : <p className="text-sm text-muted">Заявок ещё не было.</p>}
    </section>
  </>;
}
