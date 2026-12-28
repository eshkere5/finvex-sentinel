import { useApi } from '../../lib/api';
import type { Verdict } from '../inspector/types';
import type { Approval } from '../../types/gateway';
import type { AssetRuntime, RuntimeStatus } from '../../types/runtime';

const fmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 8 });
const rank = (c: Approval) => c.status === 'unknown' ? 0
  : c.status === 'awaiting_approval' ? 1 : c.status === 'approved' ? 2 : c.status === 'executing' ? 3 : 4;

export function priority(a: Approval, b: Approval) {
  return rank(a) - rank(b) || (rank(a) === 1
    ? Date.parse(a.expires_at) - Date.parse(b.expires_at)
    : Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function OperatorStrip({ items, runtime, stale, demo, updated, onUnknown }: {
  items: Approval[]; runtime: RuntimeStatus | null; stale: boolean; demo: boolean; updated: string; onUnknown: () => void;
}) {
  const unknown = items.filter(x => x.status === 'unknown').length;
  const open = items.filter(x => x.status === 'awaiting_approval').length;
  const hold = runtime?.latch.find(l => l.latched);
  const blocked = runtime?.gate.kill_switch ? 'Аварийная остановка' : hold ? 'Автостоп'
    : runtime?.gate.agents_stopped ? 'Агенты остановлены' : runtime?.gate.paused ? 'Пауза' : null;
  const title = stale ? 'Нет актуальных данных' : blocked ?? (runtime?.enabled ? 'Тестовые счета' : 'Контур выключен');
  return (
    <section aria-label="Сводка оператора" className="fx-stats">
      <button type="button" onClick={onUnknown} className="group text-left">
        <span className="block text-xs text-muted group-hover:text-ink">Нужна сверка</span>
        <span className={`mt-1 block text-2xl tabular-nums ${unknown ? 'text-revise' : 'text-ink'}`}>{unknown}</span>
      </button>
      <div>
        <span className="block text-xs text-muted">Ждут решения</span>
        <span className="mt-1 block text-2xl tabular-nums text-ink">{open}</span>
      </div>
      <a href="#runtime" className="group">
        <span className="block text-xs text-muted">Очередь · {updated}</span>
        <span className={`mt-1 block text-lg group-hover:underline ${demo ? 'text-steel-300' : blocked || stale ? 'text-revise' : 'text-ink'}`}>
          {demo ? 'Учебная очередь' : title} ↗
        </span>
      </a>
      {hold && !stale && <p className="fx-note col-span-full bg-deny/10 text-sm text-deny">
        {hold.account_id} · {hold.reason || 'Автостоп сработал без пояснения'}
      </p>}
    </section>
  );
}

export function ApprovalFacts({ card, asset, stale, demo, shadow }: {
  card: Approval; asset?: AssetRuntime; stale: boolean; demo: boolean; shadow: boolean;
}) {
  const i = card.intent;
  const decisions = useApi<{ items: Verdict[] }>(card.verdict_id ? `/api/verdicts?agent=${encodeURIComponent(card.agent_id)}&limit=200` : null);
  const verdict = decisions.data?.items?.find(v => v.id === card.verdict_id && v.approval_id === card.approval_id);
  const position = verdict?.context?.position_qty;
  const age = verdict?.context?.data_age_min;
  const threshold = verdict?.checks?.find(c => c.rule_id === 'approval_above_notional' && c.status === 'fail');
  const price = i.order_type === 'limit' ? i.limit_price : card.price_at_check;
  const amount = price == null ? null : price * i.quantity;
  const money = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: Math.abs(amount ?? 0) < 1 ? 8 : 2 });
  const reserve = asset?.reservations.find(r => r.approval_id === card.approval_id);
  const order = asset?.orders.find(o => o.order_id === 'ord:' + card.approval_id);
  const ccy = asset?.currency ?? '';
  const mode = demo ? 'Демо · без отправки' : shadow ? 'Только проверка' : asset ? asset.account_id : 'Счёт не указан';
  const reason = threshold?.message || (card.mandate_id
    ? 'Согласование по мандату v' + (card.mandate_version ?? '—') : 'Решение оператора');
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-steel-300">{reason}</span>
        {card.verdict_id && <a href={`#journal/operation/${encodeURIComponent(card.verdict_id)}`} className="text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">История операции ↗</a>}
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-muted">{i.order_type === 'limit' ? 'По лимитной цене' : 'Оценка при проверке'}</dt>
          <dd className="mt-1 break-words font-mono text-base text-ink">{amount == null ? '—' : `${money.format(amount)} ${ccy}`}</dd>
        </div>
        <div><dt className="text-muted">Режим / счёт</dt><dd className="mt-1 break-words text-sm text-ink">{mode}</dd></div>
        {typeof position === 'number' && <div><dt className="text-muted">Позиция при проверке</dt>
          <dd className="mt-1 font-mono text-ink">{fmt.format(position)}
            {card.status === 'awaiting_approval' && <span className="text-steel-300"> → {fmt.format(position + (i.side === 'buy' ? 1 : -1) * i.quantity)} при сделке</span>}
          </dd></div>}
        {typeof age === 'number' && <div><dt className="text-muted">Возраст цены при проверке</dt>
          <dd className="mt-1 font-mono text-ink">{fmt.format(age)} мин</dd></div>}
        {reserve && <div><dt className="text-muted">{reserve.status === 'held' ? 'В резерве' : 'Сумма резерва'}</dt>
          <dd className="mt-1 font-mono text-ink">{fmt.format(Number(reserve.notional))} {ccy}</dd></div>}
        {order && <div><dt className="text-muted">Фактически исполнено</dt>
          <dd className="mt-1 font-mono text-ink">{order.filled_qty} из {order.quantity}</dd></div>}
        {asset && stale && <div className="col-span-full text-revise">Состояние счёта устарело</div>}
      </dl>
      {i.rationale && <p className="break-words text-sm leading-relaxed text-muted"><span className="text-ink">Обоснование агента. </span>{i.rationale}</p>}
    </div>
  );
}
