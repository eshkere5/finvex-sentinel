import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { VenueDesk } from '../../hooks/useVenueDesk';
import { fmtNum, priceDigits } from '../../lib/theme';
import { useDeskAccess, venueName } from './deskAccess';
import type { Verdict } from '../inspector';
import { DecisionBadge } from '../ui/DecisionMark';
import { Button } from '../ui/Button';
import { parseNum } from '../ui/form';
import { SegmentedControl } from '../ui/SegmentedControl';

const MONO = 'font-mono tabular-nums';
const PARTS = [25, 50, 100];
const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 8 });
/** Восемь значащих знаков вниз, чтобы объём от доли счёта не превысил остаток. */
const floor8 = (n: number) => Math.floor(n * 1e6) / 1e6;

interface Draft { side: 'buy' | 'sell'; type: 'market' | 'limit'; quantity: number; price: number | null; key: string }

/** Цена, выбранная щелчком на графике: форма открывается лимитной заявкой по ней. */
export interface TicketPreset { side: 'buy' | 'sell'; price: number; at: number }

export function OrderTicket({ desk, last, preset }: { desk: VenueDesk; last: number | null; preset: TicketPreset | null }) {
  const { symbol, exchange, account, held, canTrade, block } = useDeskAccess(desk);
  const formRef = useRef<HTMLElement>(null);
  const [side, setSide] = useState<Draft['side']>('buy');
  const [type, setType] = useState<Draft['type']>('market');
  const [qty, setQty] = useState('');
  const [limit, setLimit] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  useEffect(() => { setQty(''); setLimit(''); setDraft(null); setVerdict(null); }, [symbol, exchange]);

  useEffect(() => {
    if (!preset) return;
    setSide(preset.side); setType('limit'); setLimit(String(preset.price).replace('.', ',')); setDraft(null); setVerdict(null);
    formRef.current?.scrollIntoView({ block: 'nearest' });
    formRef.current?.querySelector<HTMLInputElement>('[data-ticket-qty]')?.focus({ preventScroll: true });
  }, [preset]);

  const quantity = parseNum(qty);
  const price = type === 'limit' ? parseNum(limit) : last;
  const total = quantity && price ? quantity * price : null;
  const ready = canTrade && !!quantity && quantity > 0 && (type === 'market' || (!!price && price > 0));
  const sending = desk.busy === 'Заявка';
  const word = side === 'buy' ? 'Купить' : 'Продать';

  const fill = (part: number) => {
    const all = side === 'sell' ? held : price && account?.cash ? account.cash / price : 0;
    const value = floor8(all * part / 100);
    setQty(value > 0 ? String(value).replace('.', ',') : '');
  };
  const review = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setVerdict(null);
    setDraft({ side, type, quantity: quantity!, price: type === 'limit' ? price : null, key: crypto.randomUUID() });
  };
  const send = async () => {
    if (!draft) return;
    const result = await desk.run<Verdict>('Заявка', '/api/orders/place', {
      symbol, side: draft.side, quantity: draft.quantity, order_type: draft.type, limit_price: draft.price, idempotency_key: draft.key,
    });
    if (result) { setVerdict(result); setDraft(null); setQty(''); }
  };

  return (
    <section ref={formRef} aria-labelledby="ticket-h" className="fx-pane fx-ticket min-w-0" data-ticket={canTrade ? 'ready' : 'blocked'}>
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 id="ticket-h" className="text-section text-ink">Заявка</h2>
        <span className="truncate text-xs text-muted">{account?.title ?? venueName(exchange)}</span>
      </div>
      <form onSubmit={review} className="space-y-3">
        <div className="fx-side" role="group" aria-label="Направление">
          {(['buy', 'sell'] as const).map(s => (
            <button key={s} type="button" data-side={s} aria-pressed={side === s} disabled={!!draft}
              onClick={() => setSide(s)}>{s === 'buy' ? 'Покупка' : 'Продажа'}</button>
          ))}
        </div>
        <SegmentedControl className="flex w-full" label="Тип заявки" value={type}
          onChange={v => { if (draft) return; setType(v); if (v === 'limit' && !limit && last) setLimit(String(last).replace('.', ',')); }}
          options={[{ value: 'market', label: 'Рыночная' }, { value: 'limit', label: 'Лимитная' }]} />
        {type === 'limit' && (
          <label className="fx-input"><span>Цена</span>
            <input inputMode="decimal" autoComplete="off" value={limit} disabled={!!draft} onChange={e => setLimit(e.target.value)} /></label>
        )}
        <label className="fx-input"><span>Объём</span>
          <input inputMode="decimal" autoComplete="off" data-ticket-qty value={qty} placeholder="0" disabled={!!draft} onChange={e => setQty(e.target.value)} /></label>
        {canTrade && !draft && (
          <div className="flex gap-1.5" role="group" aria-label={side === 'buy' ? 'Доля свободных денег' : 'Доля позиции'}>
            {PARTS.map(p => <button key={p} type="button" className="fx-part" disabled={side === 'sell' ? held <= 0 : !account?.cash || !price}
              onClick={() => fill(p)}>{p}%</button>)}
          </div>
        )}
        <dl className="space-y-1.5 text-[13px]">
          <div className="flex justify-between gap-3"><dt className="text-muted">Сумма</dt>
            <dd className={`text-ink ${MONO}`}>{total ? `${fmtNum(total)} ${account?.currency ?? ''}` : '—'}</dd></div>
          {canTrade && <div className="flex justify-between gap-3"><dt className="text-muted">{side === 'buy' ? 'Свободно' : 'В позиции'}</dt>
            <dd className={`text-ink ${MONO}`}>{side === 'buy' ? `${fmtNum(account?.cash)} ${account?.currency ?? ''}` : amount.format(held)}</dd></div>}
        </dl>
        {draft ? (
          <div className="fx-note space-y-3" role="alertdialog" aria-label="Подтверждение заявки">
            <p className="text-sm text-ink">{draft.side === 'buy' ? 'Купить' : 'Продать'} <span className={MONO}>{amount.format(draft.quantity)}</span> {symbol}{' '}
              {draft.price ? <>по <span className={MONO}>{fmtNum(draft.price, priceDigits(draft.price))}</span></> : 'по рынку'}?</p>
            <div className="flex gap-2">
              <Button autoFocus variant="primary" onClick={() => void send()} loading={sending}>Отправить</Button>
              <Button variant="ghost" onClick={() => setDraft(null)} disabled={sending}>Назад</Button>
            </div>
          </div>
        ) : (
          <button type="submit" className="fx-submit" data-side={side} disabled={!ready || !!desk.busy}>{word} {symbol}</button>
        )}
      </form>
      {block && <div className="mt-3 text-[13px] leading-relaxed text-muted">{block}</div>}
      {verdict && (
        <div role="status" className="fx-note mt-3 text-[13px]" data-ticket-result={verdict.decision}>
          <DecisionBadge d={verdict.decision} />
          <p className="mt-1.5 break-words text-ink">{(verdict.decision === 'revise' || verdict.decision === 'deny' ? verdict.reasons?.[0] : verdict.execution_note) || 'Решение записано в журнал.'}</p>
          <a className="mt-1.5 inline-block text-steel-300 hover:underline"
            href={verdict.approval_id ? `#approvals/${verdict.approval_id}` : `#journal/operation/${encodeURIComponent(verdict.id)}`}>
            {verdict.approval_id ? 'Открыть согласование' : 'Подробности'}</a>
        </div>
      )}
      {desk.error && !/^План|^Снятие/.test(desk.error) && <p role="alert" className="mt-3 text-[13px] text-deny">{desk.error}</p>}
    </section>
  );
}
