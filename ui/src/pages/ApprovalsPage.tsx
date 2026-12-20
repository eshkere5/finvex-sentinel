import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useApi } from '../lib/api';
import { Button } from '../components/ui/Button';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Icon } from '../components/ui/Icon';
import { LabConfirmDialog, type LabConfirmSpec } from '../components/lab/LabConfirmDialog';
import type { AgentLite, Approval, ApprovalStatus, ApprovalsResp, StateResp } from '../types/gateway';

const MONO = 'font-mono tabular-nums';

const STATUS_META: Record<ApprovalStatus, { label: string; cls: string }> = {
  awaiting_approval: { label: 'Ждёт решения', cls: 'border-revise/40 text-revise' },
  approved: { label: 'Согласовано', cls: 'border-steel/50 text-steel-300' },
  executing: { label: 'Исполняется', cls: 'border-steel/50 text-steel-300' },
  executed: { label: 'Исполнено', cls: 'border-allow/40 text-allow' },
  failed: { label: 'Брокер отказал', cls: 'border-deny/40 text-deny' },
  unknown: { label: 'Исход неизвестен', cls: 'border-revise/50 text-revise' },
  denied: { label: 'Отклонено', cls: 'border-deny/40 text-deny' },
  expired: { label: 'Истекло', cls: 'border-line text-faint' },
  cancelled: { label: 'Отменено', cls: 'border-line text-muted' },
};

const SNAPSHOT_LABEL: Record<string, string> = {
  ok: 'актуален',
  missing: 'недоступен',
  expired: 'истёк',
  none: 'не указан',
};

type FilterId = 'awaiting' | 'work' | 'unknown' | 'done' | 'all';
const FILTERS: Array<{ id: FilterId; label: string }> = [
  { id: 'awaiting', label: 'Ждут решения' },
  { id: 'work', label: 'В работе' },
  { id: 'unknown', label: 'Исход неизвестен' },
  { id: 'done', label: 'Завершены' },
  { id: 'all', label: 'Все' },
];
const FILTER_MATCH: Record<FilterId, (s: ApprovalStatus) => boolean> = {
  awaiting: s => s === 'awaiting_approval',
  work: s => s === 'approved' || s === 'executing',
  unknown: s => s === 'unknown',
  done: s => s === 'executed' || s === 'failed' || s === 'denied' || s === 'expired' || s === 'cancelled',
  all: () => true,
};

const STEP_TEXT: Record<string, string> = {
  pending: 'ждёт решения оператора',
  approved: 'решение получено',
  denied: 'оператор отклонил',
  expired: 'срок истёк',
  cancelled: 'отменено',
  blocked: 'заблокировано до решения',
  ready: 'готово к отправке',
  executing: 'идёт отправка брокеру',
  executed: 'заявка принята брокером',
  failed: 'брокер отказал',
  unknown: 'брокер не дал однозначного ответа',
};
const STEP_TONE: Record<string, string> = {
  pending: 'text-revise', approved: 'text-allow', denied: 'text-deny', expired: 'text-faint',
  cancelled: 'text-muted', blocked: 'text-faint', ready: 'text-steel-300', executing: 'text-steel-300',
  executed: 'text-allow', failed: 'text-deny', unknown: 'text-revise',
};
const LOG_STEP: Record<string, string> = {
  create: 'Задача создана', approval: 'Решение', execution: 'Исполнение', reconcile: 'Сверка',
};

const fmtDate = (v: string | null | undefined): string => v
  ? new Date(v).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '—';
const fmtNum = (v: number | null | undefined): string => v == null ? '—' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 }).format(v);
const shortHash = (v: string | null | undefined): string => v ? `${v.slice(0, 10)}…${v.slice(-4)}` : '—';
const statusLabel = (v: string | null | undefined): string => STATUS_META[v as ApprovalStatus]?.label ?? (v ?? '—');
const actorLabel = (actor: string): string =>
  actor.startsWith('runtime:demo') ? 'система, демо'
    : actor.startsWith('runtime') ? 'система'
      : actor === 'время' ? 'срок'
        : actor === 'автосогласование' ? 'автоматически'
          : actor;
const plural = (n: number, one: string, few: string, many: string): string => {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
};
const fmtRemaining = (ms: number): string => {
  if (ms <= 0) return 'исчерпано';
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60), s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};

function StatusPill({ status }: { status: ApprovalStatus }) {
  const meta = STATUS_META[status] ?? { label: status, cls: 'border-line text-muted' };
  return <span data-approval-status={status} className={`shrink-0 rounded-sm border px-1.5 py-0.5 text-[10px] ${meta.cls}`}>{meta.label}</span>;
}

function StepRow({ n, title, step }: { n: string; title: string; step: string }) {
  return (
    <li className="flex items-start gap-2.5 text-xs">
      <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border border-line text-[10px] text-steel-300 ${MONO}`}>{n}</span>
      <span className="min-w-0">
        <span className="text-ink">{title}</span>
        <span className={`mt-0.5 block ${STEP_TONE[step] ?? 'text-muted'}`}>{STEP_TEXT[step] ?? step}</span>
      </span>
    </li>
  );
}

type PendingKind = 'approve' | 'deny' | 'cancel' | 'reconcile_executed' | 'reconcile_failed';

export default function ApprovalsPage() {
  const [filter, setFilter] = useState<FilterId>('awaiting');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pending, setPending] = useState<{ kind: PendingKind; card: Approval } | null>(null);
  const [reason, setReason] = useState('');
  const [brokerRef, setBrokerRef] = useState('');
  const [noBroker, setNoBroker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const cancelRef = useRef<HTMLButtonElement>(null);
  /** Демо-часы сервера могут отличаться от настенных: остаток считаем от времени сервера. */
  const skewRef = useRef(0);

  const list = useApi<ApprovalsResp>('/api/approvals?limit=200', 5000);
  const agents = useApi<{ items: AgentLite[] }>('/api/agents');
  const state = useApi<StateResp>('/api/state');
  const detail = useApi<Approval>(selectedId ? `/api/approvals/${encodeURIComponent(selectedId)}` : null, 5000);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const at = list.data?.now ? Date.parse(list.data.now) : Number.NaN;
    if (Number.isFinite(at)) skewRef.current = Date.now() - at;
  }, [list.data?.now]);

  const serverNow = () => now - skewRef.current;

  const items = list.data?.items ?? [];
  const visible = useMemo(() => items.filter(i => FILTER_MATCH[filter](i.status)), [items, filter]);
  const agentName = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents.data?.items ?? []) map.set(a.id, a.name);
    return (id: string) => map.get(id) ?? id.slice(0, 10);
  }, [agents.data]);

  useEffect(() => {
    if (!items.length) { if (selectedId) setSelectedId(null); return; }
    if (selectedId && items.some(i => i.approval_id === selectedId)) return;
    const first = items.find(i => i.status === 'awaiting_approval') ?? items[0];
    setSelectedId(first.approval_id);
  }, [items, selectedId]);

  useEffect(() => {
    if (pending) window.setTimeout(() => cancelRef.current?.focus(), 0);
  }, [pending]);

  const startAction = (kind: PendingKind, card: Approval) => {
    setError(null);
    setNotice(null);
    setReason('');
    setPending({ kind, card });
    setBrokerRef('');
    setNoBroker(false);
  };

  const confirmAction = async () => {
    if (!pending || busy) return;
    const needsReason = pending.kind === 'deny' || pending.kind.startsWith('reconcile');
    if (needsReason && !reason.trim()) {
      setError(pending.kind === 'deny'
        ? 'Для отказа нужна причина: она попадёт в журнал.'
        : 'Для сверки нужна причина: откуда известен исход.');
      return;
    }
    const reconcile = pending.kind.startsWith('reconcile');
    if (reconcile && pending.kind === 'reconcile_executed' && !brokerRef.trim() && !noBroker) {
      setError('Укажите номер заявки брокера или отметьте «без подтверждения брокера».');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = pending.kind === 'deny'
        ? { reason: reason.trim() }
        : reconcile
          ? { to: pending.kind === 'reconcile_executed' ? 'executed' : 'failed', reason: reason.trim(),
              broker_ref: brokerRef.trim(), without_broker_confirmation: noBroker }
          : {};
      const action = reconcile ? 'reconcile' : pending.kind;
      const res = await api<Approval>(`/api/approvals/${encodeURIComponent(pending.card.approval_id)}/${action}`, { method: 'POST', body });
      setNotice(reconcile
        ? (res.status === 'executed' ? 'Сверка: исполнение подтверждено, задача закрыта.' : 'Сверка: брокер не исполнил, задача закрыта.')
        : pending.kind === 'approve'
          ? (res.status === 'executed' ? 'Согласование получено; заявка исполнена.' : 'Согласование получено; заявка пока не отправлена.')
          : pending.kind === 'deny' ? 'Задача отклонена; решение записано в журнал.' : 'Задача отменена.');
      setPending(null);
      list.reload();
      detail.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const card = detail.data;
  const selected = card && card.approval_id === selectedId ? card : null;
  const remaining = selected ? new Date(selected.expires_at).getTime() - serverNow() : 0;

  if (list.error && !list.data) {
    return <ErrorState title="Согласования не загружены" description={list.error} action={<Button onClick={list.reload}>Повторить</Button>} />;
  }
  if (list.loading && !list.data) return <LoadingState compact title="Загрузка согласований…" />;

  const spec: Record<PendingKind, LabConfirmSpec> | null = pending ? {
    approve: {
      title: 'Согласовать действие?',
      body: <><span className="text-ink">{pending.card.intent.symbol} · {pending.card.intent.side === 'buy' ? 'покупка' : 'продажа'} {fmtNum(pending.card.intent.quantity)}</span> по мандату от {fmtDate(pending.card.created_at)}. Решение одноразовое и привязано к этому действию.</>,
      cost: state.data?.demo
        ? 'Демо-режим: заявка брокеру не отправляется, решение фиксируется в журнале.'
        : 'После подтверждения заявка сразу уходит брокеру; отменить её после отправки нельзя.',
      confirmLabel: 'Согласовать',
    },
    deny: {
      title: 'Отклонить действие?',
      body: <><span className="text-ink">{pending.card.intent.symbol} · {pending.card.intent.side === 'buy' ? 'покупка' : 'продажа'} {fmtNum(pending.card.intent.quantity)}</span>. Агент получит отказ; повтор потребует новой задачи и нового решения.</>,
      cost: 'Причина отказа сохранится в журнале согласований.',
      confirmLabel: 'Отклонить',
    },
    cancel: {
      title: 'Отменить задачу?',
      body: <>Задача <span className={`text-ink ${MONO}`}>{pending.card.task_id}</span> больше не будет исполнена.</>,
      cost: 'Отмена возможна только до отправки брокеру.',
      confirmLabel: 'Отменить задачу',
    },
    reconcile_executed: {
      title: 'Подтвердить исполнение?',
      body: <>Задача <span className={`text-ink ${MONO}`}>{pending.card.task_id}</span> перейдёт в «Исполнено» по данным брокера. Автоматического повтора не было.</>,
      cost: 'Сверка закрывает задачу; причина и автор попадут в журнал согласований.',
      confirmLabel: 'Подтвердить исполнение',
    },
    reconcile_failed: {
      title: 'Подтвердить отказ брокера?',
      body: <>Задача <span className={`text-ink ${MONO}`}>{pending.card.task_id}</span> перейдёт в «Брокер отказал». Повтор потребует новой задачи.</>,
      cost: 'Сверка закрывает задачу; причина и автор попадут в журнал согласований.',
      confirmLabel: 'Отметить неисполненной',
    },
  } : null;

  return (
    <div className="space-y-5" data-approvals>
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div className="min-w-0 space-y-4">
          <section aria-labelledby="approvals-h" className="min-w-0 overflow-hidden rounded-lg border border-line bg-card">
            <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
              <div>
                <h2 id="approvals-h" className="text-sm font-semibold text-ink">Согласования</h2>
                <p className="mt-0.5 text-xs text-muted">Действия агентов, которым нужно решение оператора.</p>
              </div>
              <span className="shrink-0 text-[11px] text-faint">{Math.round((list.data?.ttl_s ?? 900) / 60)} мин на решение</span>
            </header>
            <div className="flex gap-1 overflow-x-auto border-b border-line px-2 py-2" role="group" aria-label="Фильтр согласований">
              {FILTERS.map(f => {
                const n = items.filter(i => FILTER_MATCH[f.id](i.status)).length;
                return (
                  <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}
                    className={`min-h-[28px] shrink-0 rounded-sm border px-2 text-[11px] ${filter === f.id ? 'border-steel bg-steel-soft text-ink' : 'border-transparent text-muted hover:bg-raised hover:text-ink'}`}>
                    {f.label}<span className={`ml-1.5 text-faint ${MONO}`}>{n}</span>
                  </button>
                );
              })}
            </div>
            {!items.length ? (
              <div className="p-4">
                <EmptyState compact icon="check" title="Согласований пока нет"
                  description="Задачи появляются здесь, когда мандат требует решения оператора перед отправкой заявки." />
              </div>
            ) : !visible.length ? (
              <p className="p-4 text-sm text-muted">В этом состоянии задач нет.</p>
            ) : (
              <ul className="max-h-[calc(100vh-260px)] overflow-y-auto" aria-label="Очередь согласований">
                {visible.map(c => {
                  const active = c.approval_id === selectedId;
                  const left = new Date(c.expires_at).getTime() - serverNow();
                  return (
                    <li key={c.approval_id}>
                      <button type="button" data-approval-id={c.approval_id} aria-current={active ? 'true' : undefined}
                        onClick={() => { setSelectedId(c.approval_id); setNotice(null); setError(null); }}
                        className={`fx-row block w-full px-3 py-3 text-left ${active ? 'bg-steel-soft' : ''}`}>
                        <span className="flex items-start justify-between gap-2">
                          <span className="min-w-0 truncate text-sm text-ink">
                            {c.intent.symbol} · {c.intent.side === 'buy' ? 'покупка' : 'продажа'} {fmtNum(c.intent.quantity)}
                          </span>
                          <StatusPill status={c.status} />
                        </span>
                        <span className="mt-1 block truncate text-[11px] text-muted">{agentName(c.agent_id)} · {fmtDate(c.created_at)}</span>
                        <span className={`mt-0.5 block text-[11px] ${c.status === 'awaiting_approval' ? (left < 5 * 60_000 ? 'text-deny' : 'text-faint') : 'text-faint'} ${MONO}`}>
                          {c.status === 'awaiting_approval'
                            ? `решение до ${fmtDate(c.expires_at)} · ${left > 0 ? `осталось ${fmtRemaining(left)}` : 'срок истёк'}`
                            : `обновлено ${fmtDate(c.approved_at ?? c.unknown_since ?? c.created_at)}`}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {list.error ? <p className="border-t border-line p-3 text-xs text-revise" role="alert">▲ {list.error}</p> : null}
          </section>

          <p className="px-1 text-[11px] leading-relaxed text-faint">
            Согласование привязано к действию, правилам и версии мандата на момент решения. Если мандат, правила или снимок данных изменились, задача не исполняется.
          </p>
        </div>

        <section aria-labelledby="approval-detail-h" data-approval-detail className="min-w-0 rounded-lg border border-line bg-card">
          {!selected ? (
            <div className="p-4">
              <EmptyState compact icon="shield" title="Выберите задачу" description="Слева — очередь. В карточке видны параметры действия, шаги и журнал переходов." />
            </div>
          ) : (
            <div className="min-w-0">
              <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <h2 id="approval-detail-h" className="truncate text-sm font-semibold text-ink">
                    {selected.intent.symbol} · {selected.intent.side === 'buy' ? 'покупка' : 'продажа'} {fmtNum(selected.intent.quantity)}
                  </h2>
                  <p className="mt-0.5 truncate text-xs text-muted">{agentName(selected.agent_id)} · {fmtDate(selected.created_at)}</p>
                </div>
                <StatusPill status={selected.status} />
              </header>

              <div className="space-y-4 p-4">
                {error ? <p role="alert" className="rounded-sm border border-deny/40 bg-deny/10 px-3 py-2 text-xs text-deny">{error}</p> : null}
                {notice ? <p role="status" className="rounded-sm border border-allow/40 bg-allow/10 px-3 py-2 text-xs text-allow">{notice}</p> : null}

                {selected.approved_by === 'автосогласование' ? (
                  <p className="rounded-sm border border-steel/40 bg-steel-soft px-3 py-2 text-xs text-steel-300">
                    Решение принято автоматически по мандату; оператор не участвовал.
                  </p>
                ) : null}

                {selected.status === 'awaiting_approval' ? (
                  <div className="flex items-center justify-between gap-3 rounded-sm border border-line bg-raised px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted"><Icon name="clock" size={13} />Решение оператора</span>
                    <span className={`${MONO} text-sm ${remaining < 5 * 60_000 ? 'text-deny' : 'text-ink'}`}>{fmtRemaining(remaining)}</span>
                  </div>
                ) : null}

                {selected.status === 'unknown' ? (
                  <div className="rounded-sm border border-revise/50 bg-revise/10 px-3 py-2 text-xs text-revise">
                    Исход неизвестен: проверьте заявку у брокера. Автоматического повтора не будет.
                    {selected.reason ? <span className="mt-0.5 block text-muted">{selected.reason}</span> : null}
                    {selected.unknown_since ? <span className="mt-0.5 block text-faint">с {fmtDate(selected.unknown_since)}</span> : null}
                    <span className="mt-2 flex flex-wrap gap-2">
                      <Button data-approval-action="reconcile-executed" onClick={() => startAction('reconcile_executed', selected)}>
                        Сверить: исполнено
                      </Button>
                      <Button variant="secondary" data-approval-action="reconcile-failed" onClick={() => startAction('reconcile_failed', selected)}>
                        Сверить: не исполнено
                      </Button>
                    </span>
                  </div>
                ) : selected.status === 'approved' ? (
                  <p className="rounded-sm border border-steel/40 bg-steel-soft px-3 py-2 text-xs text-steel-300">
                    Одобрено, но не исполнено: {selected.execution_note || 'ожидает исполнения'}.
                  </p>
                ) : selected.execution_note || ((selected.status === 'executed' || selected.status === 'failed') && selected.reason) ? (
                  <p className={`rounded-sm border px-3 py-2 text-xs ${selected.status === 'executed' ? 'border-allow/40 bg-allow/10 text-allow' : 'border-line bg-raised text-muted'}`}>
                    {selected.execution_note ?? selected.reason}
                    {selected.demo ? <span className="mt-0.5 block text-faint">Демо-исполнение: заявка брокеру не отправлялась.</span> : null}
                    {selected.reconciled_manual ? <span className="mt-0.5 block text-faint">Сверено вручную оператором.</span> : null}
                  </p>
                ) : null}

                {selected.price_at_check != null ? (
                  <p className="rounded-sm border border-line bg-raised px-3 py-2 text-xs text-muted">
                    Цена с момента проверки: <span className={MONO}>{fmtNum(selected.price_at_check)}</span>
                    {selected.price_now != null ? <> → <span className={MONO}>{fmtNum(selected.price_now)}</span></> : null}
                    {selected.price_shift_pct != null ? <> · <span className={MONO}>{selected.price_shift_pct > 0 ? '+' : ''}{selected.price_shift_pct.toFixed(2)}%</span></> : null}
                    {selected.price_tolerance_pct != null ? <span className="text-faint"> · допуск {selected.price_tolerance_pct}%</span> : null}
                    {selected.price_drift_applies === false ? <span className="text-faint"> · лимитная: допуск не применяется</span> : null}
                  </p>
                ) : null}

                {selected.invalid_reason ? (
                  <p role="alert" className="rounded-sm border border-deny/40 bg-deny/10 px-3 py-2 text-xs text-deny">
                    Согласование уже недействительно: {selected.invalid_reason}
                  </p>
                ) : null}

                <ol className="space-y-2.5" aria-label="Шаги задачи">
                  <StepRow n="1" title="Согласование" step={selected.steps.approval} />
                  <StepRow n="2" title="Исполнение" step={selected.steps.execution} />
                </ol>

                {(selected.status === 'awaiting_approval' || selected.status === 'approved') ? (
                  <div className="flex flex-wrap gap-2 border-t border-line pt-3">
                    {selected.status === 'awaiting_approval' ? (
                      <>
                        <Button variant="primary" data-approval-action="approve" onClick={() => startAction('approve', selected)}>
                          <Icon name="check" size={13} />Согласовать
                        </Button>
                        <Button variant="danger" data-approval-action="deny" onClick={() => startAction('deny', selected)}>Отклонить</Button>
                      </>
                    ) : null}
                    <Button variant="ghost" data-approval-action="cancel" onClick={() => startAction('cancel', selected)}>Отменить задачу</Button>
                  </div>
                ) : null}

                {pending && spec ? (
                  <LabConfirmDialog
                    action={`approval-${pending.kind}`}
                    spec={(pending.kind === 'deny' || pending.kind.startsWith('reconcile')) ? {
                      ...spec[pending.kind],
                      body: (
                        <>
                          {spec[pending.kind].body}
                          <label className="mt-2 block">
                            <span className="text-[11px] text-muted">
                              {pending.kind === 'deny' ? 'Причина отказа' : 'Причина сверки: что показал брокер'}
                            </span>
                            <textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} maxLength={400}
                              className="mt-1 w-full rounded-sm border border-control bg-canvas px-2 py-1.5 text-[13px] text-ink" />
                          </label>
                          {pending.kind === 'reconcile_executed' ? (
                            <div className="mt-2 space-y-2">
                              <label className="block">
                                <span className="text-[11px] text-muted">Номер заявки у брокера</span>
                                <input value={brokerRef} onChange={e => setBrokerRef(e.target.value)} maxLength={120}
                                  className="mt-1 w-full rounded-sm border border-control bg-canvas px-2 py-1.5 text-[13px] text-ink" />
                              </label>
                              <label className="flex items-center gap-2 text-[11px] text-muted">
                                <input type="checkbox" checked={noBroker} onChange={e => setNoBroker(e.target.checked)} />
                                Без подтверждения брокера
                              </label>
                            </div>
                          ) : null}
                        </>
                      ),
                    } : spec[pending.kind]}
                    busy={busy}
                    cancelRef={cancelRef}
                    onCancel={() => { if (!busy) { setPending(null); setError(null); } }}
                    onConfirm={() => void confirmAction()}
                  />
                ) : null}

                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-xs sm:grid-cols-3">
                  {[
                    ['Тикер', selected.intent.symbol],
                    ['Сторона', selected.intent.side === 'buy' ? 'Покупка' : 'Продажа'],
                    ['Количество', fmtNum(selected.intent.quantity)],
                    ['Тип заявки', selected.intent.order_type === 'limit' ? 'Лимитная' : 'По рынку'],
                    ['Лимитная цена', selected.intent.limit_price != null ? fmtNum(selected.intent.limit_price) : '—'],
                    ['Мандат', selected.mandate_id ? `v${selected.mandate_version ?? 1}` : 'не указан'],
                    ['Снимок', SNAPSHOT_LABEL[selected.snapshot_state ?? 'none'] ?? 'не указан'],
                  ].map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-[11px] text-faint">{k}</dt>
                      <dd className="truncate text-ink">{v}</dd>
                    </div>
                  ))}
                </dl>

                <details className="border-t border-line pt-3">
                  <summary className="cursor-pointer text-xs font-semibold text-ink">Доказательства и идентификаторы</summary>
                  <p className="mt-2 text-[11px] text-faint">
                    Согласование привязано к снимку на момент создания. Новый снимок рынка не меняет замороженное действие;
                    недействительным его делает истечение снимка, смена мандата или правил шлюза.
                  </p>
                  <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-2 text-[11px] sm:grid-cols-2">
                    {[
                      ['Задача', selected.task_id],
                      ['Согласование', selected.approval_id],
                      ['Действие', selected.action_id],
                      ['Вердикт', selected.verdict_id ?? '—'],
                      ['Снимок данных', selected.data_snapshot_id || '—'],
                      ['Правила', shortHash(selected.policy_hash)],
                      ['Структура мандата', shortHash(selected.mandate_structure_hash)],
                      ['Директива', shortHash(selected.directive_hash)],
                      ['Параметры', shortHash(selected.params_hash)],
                      ['Отпечаток', shortHash(selected.action_fingerprint)],
                      ['Ключ брокера', selected.broker_idempotency_key],
                      ['Попытка исполнения', `№${selected.fencing_token}${selected.lease_until ? `, до ${fmtDate(selected.lease_until)}` : ''}`],
                    ].map(([k, v]) => (
                      <div key={k} className="min-w-0">
                        <dt className="text-[11px] text-faint">{k}</dt>
                        <dd className={`truncate text-muted ${MONO}`} title={v}>{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-2 flex items-center gap-1.5 text-[11px] text-faint">
                    <Icon name="shield" size={12} />
                    Журнал согласований: {(list.data?.journal.checked ?? 0)} {plural(list.data?.journal.checked ?? 0, 'запись', 'записи', 'записей')}, цепочка {list.data?.journal.ok ? 'цела' : 'нарушена'}
                  </p>
                </details>

                <details className="border-t border-line pt-3">
                  <summary className="cursor-pointer text-xs font-semibold text-ink">Журнал переходов</summary>
                  <ol className="mt-2 space-y-2">
                    {[...selected.log].reverse().map((entry, i) => (
                      <li key={`${entry.ts}-${i}`} className="text-[11px] leading-relaxed">
                        <span className={`text-faint ${MONO}`}>{fmtDate(entry.ts)}</span>{' '}
                        <span className="text-muted">{LOG_STEP[entry.step] ?? entry.step}</span>{' '}
                        {entry.step !== 'create' ? (
                          <span className="text-ink">{entry.from ? `${statusLabel(entry.from)} → ` : ''}{statusLabel(entry.to)}</span>
                        ) : null}{' '}
                        <span className="text-faint">· {actorLabel(entry.actor)}</span>
                        {entry.reason ? <span className="mt-0.5 block text-muted">{entry.reason}</span> : null}
                      </li>
                    ))}
                  </ol>
                </details>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
