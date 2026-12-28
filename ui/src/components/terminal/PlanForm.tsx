import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { VenueDesk } from '../../hooks/useVenueDesk';
import { fmtNum } from '../../lib/theme';
import { draftProblem, LEVELS, outcome, PLAN_LABEL, reshape, type Level, type PlanDraft } from '../../lib/pricePlans';
import type { PlanKind, PricePlan } from '../../types/runtime';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { parseNum } from '../ui/form';
import { SegmentedControl } from '../ui/SegmentedControl';
import { useDeskAccess } from './deskAccess';

const MONO = 'font-mono tabular-nums';
const KINDS: { id: PlanKind; label: string }[] = [
  { id: 'buy', label: 'Купить' }, { id: 'sell', label: 'Продать' }, { id: 'corridor', label: 'Коридор' },
  { id: 'protect', label: 'Защита' }, { id: 'alert', label: 'Сигнал' },
];
const FIELDS: Record<PlanKind, Partial<Record<Level, string>>> = {
  buy: { entry: 'Купить по', take: 'Продать по', stop: 'Стоп' },
  sell: { entry: 'Продать по' },
  corridor: { entry: 'Купить по', take: 'Продать по', stop: 'Стоп' },
  protect: { take: 'Продать по', stop: 'Стоп' },
  alert: { entry: 'Цена' },
};
const TERMS = [{ value: '', label: 'Без срока' }, { value: '24', label: 'День' }, { value: '168', label: 'Неделя' }];
const PARTS = [25, 50, 100];
const text = (n: number | null) => (n === null ? '' : String(n).replace('.', ','));
const floor6 = (n: number) => Math.floor(n * 1e6) / 1e6;

/** Поле цены живёт вместе с линией: ввод двигает линию, линия меняет число. */
function PriceField({ label, value, base, optional, disabled, onChange }: {
  label: string; value: number | null; base: number | null; optional: boolean; disabled: boolean; onChange: (v: number | null) => void;
}) {
  const [raw, setRaw] = useState(text(value));
  useEffect(() => setRaw(prev => (parseNum(prev) === value ? prev : text(value))), [value]);
  const shift = value && base ? (value / base - 1) * 100 : null;
  return (
    <label className="fx-input"><span>{label}</span>
      <input inputMode="decimal" autoComplete="off" value={raw} disabled={disabled} placeholder={optional ? 'нет' : ''}
        onChange={e => { setRaw(e.target.value); const n = parseNum(e.target.value); onChange(n && n > 0 ? n : null); }} />
      <span className={`w-[62px] shrink-0 pr-3 text-right ${MONO}`}>{shift === null ? '' : `${shift > 0 ? '+' : ''}${fmtNum(shift)}%`}</span>
    </label>
  );
}

export function PlanForm({ draft, plan, desk, last, onDraft, onClose, onSaved }: {
  draft: PlanDraft; plan: PricePlan | null; desk: VenueDesk; last: number | null;
  onDraft: (d: PlanDraft) => void; onClose: () => void; onSaved: (warnings: string[]) => void;
}) {
  const { symbol, exchange, account, held, connected, block } = useDeskAccess(desk);
  const [qty, setQty] = useState(plan ? text(plan.quantity) : '');
  const [repeat, setRepeat] = useState(plan?.repeat ?? false);
  const [term, setTerm] = useState('');
  const heading = useId();
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => { void box.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const kind = draft.kind;
  const holding = plan?.phase === 'hold' && kind !== 'protect';
  const sells = kind === 'sell' || kind === 'protect';
  const fields = FIELDS[kind];
  const quantity = kind === 'alert' ? 0 : parseNum(qty) ?? 0;
  const locked = plan?.phase === 'hold';
  const sending = desk.busy === 'План';
  const stopper = block ?? (connected ? null : 'Планам нужен счёт тестовой биржи, сейчас заявки идут через «Контур».');
  const problem = draftProblem(draft, holding) || (kind !== 'alert' && !(quantity > 0) ? 'Укажите объём' : '');
  const buyAt = holding ? plan?.entry_price ?? null : kind === 'protect' ? null : draft.entry;
  const money = (to: number | null) => (buyAt && to && quantity ? (to - buyAt) * quantity : null);
  const gain = sells ? null : money(draft.take);
  const loss = sells ? null : money(draft.stop);
  const signed = (n: number) => `${n > 0 ? '+' : ''}${fmtNum(n)} ${account?.currency ?? ''}`;

  const part = (share: number) => {
    const all = sells ? held : draft.entry && account?.cash ? account.cash / draft.entry * 0.998 : 0;
    setQty(all > 0 ? text(floor6(all * share / 100)) : '');
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem || stopper || desk.busy) return;
    const prices = Object.fromEntries(LEVELS.map(k => [k, fields[k] ? draft[k] : null]));
    const body = plan ? { id: plan.id, ...prices, repeat, ...(locked ? {} : { quantity }) }
      : { kind, symbol, venue: exchange, quantity, ...prices, repeat, hours: term || null };
    const done = await desk.run<{ plan: PricePlan; warnings?: string[] }>('План', plan ? '/api/plans/update' : '/api/plans', body);
    if (done) onSaved(done.warnings ?? []);
  };

  return (
    <form ref={box} className="fx-plan fx-ticket" aria-labelledby={heading} data-plan-form={kind} onSubmit={submit}>
      <div className="flex items-center justify-between gap-2">
        <h2 id={heading} className="text-section text-ink">{plan ? PLAN_LABEL[kind] : 'План по цене'}</h2>
        <button type="button" className="fx-close" aria-label="Закрыть план" onClick={onClose}><Icon name="x" size={15} /></button>
      </div>
      {!plan && (
        <div className="fx-kinds" role="group" aria-label="Что сделать">
          {KINDS.map(k => {
            const empty = (k.id === 'sell' || k.id === 'protect') && held <= 0;
            return <button key={k.id} type="button" aria-pressed={kind === k.id} data-kind={k.id} disabled={empty || !last}
              title={empty ? `Позиции ${symbol} нет` : undefined}
              onClick={() => onDraft(reshape(draft, k.id, last!))}>{k.label}</button>;
          })}
        </div>
      )}
      {LEVELS.filter(k => fields[k] && !(holding && k === 'entry' && kind !== 'corridor')).map(k => (
        <PriceField key={k} label={fields[k]!} value={draft[k]} base={k === 'entry' || !buyAt ? last : buyAt}
          optional={k !== 'entry' && !(kind === 'corridor' && k === 'take')} disabled={sending} onChange={v => onDraft({ ...draft, [k]: v })} />
      ))}
      {kind !== 'alert' && <>
        <label className="fx-input"><span>Объём</span>
          <input inputMode="decimal" autoComplete="off" data-plan-qty value={qty} placeholder="0" disabled={sending || locked}
            onChange={e => setQty(e.target.value)} /></label>
        {!stopper && !locked && (
          <div className="flex gap-1.5" role="group" aria-label={sells ? 'Доля позиции' : 'Доля свободных денег'}>
            {PARTS.map(p => <button key={p} type="button" className="fx-part" disabled={sells ? held <= 0 : !account?.cash || !draft.entry}
              onClick={() => part(p)}>{p}%</button>)}
          </div>
        )}
      </>}
      {kind === 'corridor' && (
        <label className="flex min-h-8 items-center gap-2.5 text-[13px] text-ink">
          <input type="checkbox" className="fx-check" checked={repeat} onChange={e => setRepeat(e.target.checked)} />Повторять после продажи
        </label>
      )}
      {!plan && <SegmentedControl className="flex w-full" label="Срок ожидания" options={TERMS} value={term} onChange={setTerm} />}
      {(gain !== null || loss !== null) && (
        <dl className="space-y-1.5 text-[13px]">
          {gain !== null && <div className="flex justify-between gap-3"><dt className="text-muted">По верхней цене</dt><dd className={`${gain > 0 ? 'text-allow' : 'text-deny'} ${MONO}`}>{signed(gain)}</dd></div>}
          {loss !== null && <div className="flex justify-between gap-3"><dt className="text-muted">По стопу</dt><dd className={`${loss < 0 ? 'text-deny' : 'text-allow'} ${MONO}`}>{signed(loss)}</dd></div>}
        </dl>
      )}
      {!(stopper && problem) && <p className="text-[13px] leading-relaxed text-ink" data-plan-outcome>{problem || outcome(draft, quantity, symbol, last, repeat, holding)}</p>}
      <div className="fx-plan-foot">
        {stopper ? <div className="text-[13px] leading-relaxed text-muted" data-plan-block>{stopper}</div>
          : <Button type="submit" variant="primary" size="lg" className="w-full" disabled={!!problem || !!desk.busy} loading={sending}>{plan ? 'Сохранить' : 'Включить'}</Button>}
        {desk.error.startsWith('План') && <p role="alert" className="text-[13px] text-deny">{desk.error.replace(/^План: /, '')}</p>}
      </div>
    </form>
  );
}
