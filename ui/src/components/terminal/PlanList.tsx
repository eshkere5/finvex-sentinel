import { useState } from 'react';
import type { VenueDesk } from '../../hooks/useVenueDesk';
import { LIVE, movable, nearest, PLAN_LABEL, planState, priceText, qtyText } from '../../lib/pricePlans';
import { fmtNum } from '../../lib/theme';
import { verdictDateTime } from '../../pages/journalUtils';
import type { PricePlan } from '../../types/runtime';
import { Button } from '../ui/Button';

const MONO = 'font-mono tabular-nums';

function Row({ plan, price, desk, confirm, setConfirm, onEdit }: {
  plan: PricePlan; price: number | null; desk: VenueDesk; confirm: boolean; setConfirm: (id: string) => void; onEdit: (p: PricePlan) => void;
}) {
  const state = planState(plan);
  const near = nearest(plan, price);
  const live = LIVE.includes(plan.status);
  const act = (action: string) => void desk.run('План', '/api/plans/state', { id: plan.id, action });
  const levels = plan.kind === 'corridor' ? [plan.entry, plan.take] : plan.kind === 'protect' ? [plan.take] : [plan.entry];
  return (
    <li data-plan={plan.id} data-status={plan.status}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="min-w-[150px] flex-1">
          <p className="text-sm text-ink">{plan.agent ? `Выход: ${plan.agent}` : PLAN_LABEL[plan.kind]} {plan.symbol}{plan.quantity > 0 && <span className={`ml-2 text-muted ${MONO}`}>{qtyText(plan.held ?? plan.quantity)}</span>}</p>
          <p className={`mt-0.5 text-[13px] text-muted ${MONO}`}>
            {levels.filter(Boolean).map(priceText).join(' / ')}
            {plan.kind === 'buy' && plan.take ? ` / ${priceText(plan.take)}` : ''}{plan.stop ? `, стоп ${priceText(plan.stop)}` : ''}
            {plan.until ? ` до ${verdictDateTime(plan.until).date.slice(0, 5)} ${verdictDateTime(plan.until).time.slice(0, 5)}` : ''}</p>
        </div>
        <div className="min-w-[120px] text-[13px]">
          <p className={state.tone}>{state.text}</p>
          {near && <p className={`mt-0.5 text-muted ${MONO}`}>до уровня {near.pct > 0 ? '+' : ''}{fmtNum(near.pct)}%</p>}
          {plan.result !== 0 && <p className={`mt-0.5 ${MONO} ${plan.result > 0 ? 'text-allow' : 'text-deny'}`}>{plan.result > 0 ? '+' : ''}{fmtNum(plan.result)} USDT</p>}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {plan.approval_id && <a className="fx-btn" href={`#approvals/${plan.approval_id}`}>Согласовать</a>}
          {movable(plan) && <Button variant="ghost" disabled={!!desk.busy} onClick={() => onEdit(plan)}>Изменить</Button>}
          {plan.status === 'active' && movable(plan) && <Button variant="ghost" disabled={!!desk.busy} onClick={() => act('pause')}>Пауза</Button>}
          {(plan.status === 'paused' || plan.status === 'failed') && <Button disabled={!!desk.busy} onClick={() => act('resume')}>Продолжить</Button>}
          {(live || plan.status === 'failed') && <Button variant={confirm ? 'danger' : 'ghost'} disabled={!!desk.busy} onBlur={() => setConfirm('')}
            onClick={() => (confirm ? act('cancel') : setConfirm(plan.id))}>{confirm ? 'Подтвердить' : 'Снять'}</Button>}
        </div>
      </div>
      {plan.note && <details className="mt-1.5 text-[13px]"><summary className="cursor-pointer text-muted hover:text-ink">{plan.note}</summary>
        <ul className="mt-2 space-y-1">{[...plan.events].reverse().map((e, i) => (
          <li key={i} className="flex gap-3"><time className={`shrink-0 text-muted ${MONO}`}>{verdictDateTime(e.ts).time}</time>
            <span className={e.level === 'ERROR' ? 'text-deny' : e.level === 'WARNING' ? 'text-revise' : 'text-ink'}>{e.text}</span></li>))}</ul>
      </details>}
    </li>
  );
}

/** Планы с графика по всем инструментам: состояние, расстояние до уровня, пауза, снятие. */
export function PlanList({ plans, desk, symbol, last, onEdit }: {
  plans: PricePlan[]; desk: VenueDesk; symbol: string; last: number | null; onEdit: (p: PricePlan) => void;
}) {
  const [confirm, setConfirm] = useState('');
  if (!plans.length) return null;
  const live = plans.filter(p => LIVE.includes(p.status) || p.status === 'failed');
  const closed = plans.filter(p => !live.includes(p)).slice(0, 20);
  const row = (p: PricePlan) => <Row key={p.id} plan={p} desk={desk} confirm={confirm === p.id} setConfirm={setConfirm} onEdit={onEdit}
    price={p.symbol === symbol && last ? last : p.price} />;
  return (
    <section aria-labelledby="plans-h" className="fx-plans">
      <h2 id="plans-h" className="mb-2 text-sm font-semibold text-ink">Планы на графике</h2>
      {live.length ? <ul>{live.map(row)}</ul> : null}
      {closed.length ? <details className="mt-2"><summary className="cursor-pointer text-[13px] text-muted hover:text-ink">Завершённые, {closed.length}</summary>
        <ul>{closed.map(row)}</ul></details> : null}
    </section>
  );
}
