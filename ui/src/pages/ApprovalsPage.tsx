import { useEffect, useMemo, useRef, useState } from 'react';
import { api, apiMessage, useApi } from '../lib/api';
import { isAgents, isOperatorState, isApproval, isQueue, isRuntime, isStale, updateTime, useOperatorClock } from '../lib/operator';
import type { RuntimeStatus } from '../types/runtime';
import { ApprovalFacts, OperatorStrip, priority } from '../components/operator/ApprovalFacts';
import { Button } from '../components/ui/Button';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Icon } from '../components/ui/Icon';
import { LabConfirmDialog, type LabConfirmSpec } from '../components/lab/LabConfirmDialog';
import type { AgentLite, Approval, ApprovalStatus, ApprovalsResp, StateResp } from '../types/gateway';

const MONO = 'font-mono tabular-nums';

const STATUS_META: Record<ApprovalStatus, { label: string; cls: string }> = {
  awaiting_approval: { label: 'Ждёт решения', cls: 'bg-revise/15 text-revise' },
  approved: { label: 'Согласовано', cls: 'bg-steel-soft text-steel-300' },
  executing: { label: 'Исполняется', cls: 'bg-steel-soft text-steel-300' },
  executed: { label: 'Исполнено', cls: 'bg-allow/15 text-allow' },
  failed: { label: 'Не исполнено полностью', cls: 'bg-deny/15 text-deny' },
  unknown: { label: 'Исход неизвестен', cls: 'bg-revise/15 text-revise' },
  denied: { label: 'Отклонено', cls: 'bg-deny/15 text-deny' },
  expired: { label: 'Истекло', cls: 'text-muted' },
  cancelled: { label: 'Отменено', cls: 'text-muted' },
};

const SNAPSHOT_LABEL: Record<string, string> = {
  ok: 'актуален',
  missing: 'недоступен',
  expired: 'истёк',
  none: 'не указан',
};

type FilterId = 'awaiting' | 'work' | 'unknown' | 'done' | 'all';
const FILTERS: Array<{ id: FilterId; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'awaiting', label: 'Ожидают' },
  { id: 'work', label: 'В работе' },
  { id: 'unknown', label: 'Сверка' },
  { id: 'done', label: 'Итог' },
];
const FILTER_MATCH: Record<FilterId, (s: ApprovalStatus) => boolean> = {
  awaiting: s => s === 'awaiting_approval',
  work: s => s === 'approved' || s === 'executing',
  unknown: s => s === 'unknown',
  done: s => s === 'executed' || s === 'failed' || s === 'denied' || s === 'expired' || s === 'cancelled',
  all: () => true,
};

const APPROVAL_NOTICE: Partial<Record<ApprovalStatus, string>> = {
  approved: 'Согласование получено. Заявка пока не отправлена.',
  executing: 'Брокер принял заявку. Ожидается полное исполнение.',
  executed: 'Согласование получено, заявка исполнена.',
  failed: 'Брокер не исполнил заявку полностью. Проверьте детали.',
  unknown: 'Исход заявки неизвестен. Нужна сверка с брокером.',
};

const STEP_TEXT: Record<string, string> = {
  pending: 'ждёт решения оператора',
  approved: 'решение получено',
  denied: 'оператор отклонил',
  expired: 'срок истёк',
  cancelled: 'отменено',
  blocked: 'заблокировано до решения',
  ready: 'готово к отправке',
  executing: 'ожидается полное исполнение',
  executed: 'исполнение подтверждено',
  failed: 'исполнение не завершено',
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
  ? new Date(v).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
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
  const meta = STATUS_META[status] ?? { label: status, cls: 'text-muted' };
  return <span data-approval-status={status} className={`fx-tag shrink-0 ${meta.cls}`}>{meta.label}</span>;
}

function StepRow({ n, title, step }: { n: string; title: string; step: string }) {
  return (
    <li className="flex items-start gap-2.5 text-xs">
      <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full bg-raised text-[11px] text-steel-300 ${MONO}`}>{n}</span>
      <span className="min-w-0">
        <span className="text-ink">{title}</span>
        <span className={`mt-0.5 block ${STEP_TONE[step] ?? 'text-muted'}`}>{STEP_TEXT[step] ?? step}</span>
      </span>
    </li>
  );
}

type PendingKind = 'approve' | 'deny' | 'cancel' | 'reconcile_executed' | 'reconcile_failed';

export default function ApprovalsPage() {
  const [filter, setFilter] = useState<FilterId>('all');
  const detailPanel = useRef<HTMLElement>(null);
  const showDetails = () => {
    if (window.matchMedia('(max-width: 1023px)').matches) {
      detailPanel.current?.scrollIntoView({ block: 'start' });
      detailPanel.current?.focus({ preventScroll: true });
    }
  };
  const [linked, setLinked] = useState(() => location.hash.split('/')[1] || null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    const follow = () => { setLinked(location.hash.split('/')[1] || null); setFilter('all'); };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  const unlink = () => {
    if (linked) window.history.replaceState(null, '', '#approvals');
    setLinked(null);
  };
  const [pending, setPending] = useState<{ kind: PendingKind; card: Approval; demo: boolean; mode?: string } | null>(null);
  const [reason, setReason] = useState('');
  const [brokerRef, setBrokerRef] = useState('');
  const [noBroker, setNoBroker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const now = useOperatorClock();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const list = useApi<ApprovalsResp>('/api/approvals?limit=500', 5000, isQueue);
  const agents = useApi<{ items: AgentLite[] }>('/api/agents', 10_000, isAgents);
  const state = useApi<StateResp>('/api/state', 10_000, isOperatorState);
  const runtime = useApi<RuntimeStatus>('/api/runtime', 5000, isRuntime);
  const demo = state.data?.demo === true;
  const serverNow = Date.parse(list.data?.now ?? '') + (demo ? 0 : Math.max(0, now - (list.updatedAt ?? now)));
  const items = useMemo(() => [...(list.data?.items ?? [])].sort(priority), [list.data]);
  const visible = useMemo(() => items.filter(i => FILTER_MATCH[filter](i.status)), [items, filter]);
  const selected = linked ? visible.find(i => i.approval_id === linked) ?? null
    : visible.find(i => i.approval_id === selectedId) ?? visible[0] ?? null;
  const remaining = selected ? Date.parse(selected.expires_at) - serverNow : 0;
  const stale = isStale(list, now);
  useEffect(() => {
    if (linked && selected) showDetails();
  }, [linked, selected?.approval_id]);
  const locked = stale || list.loading || busy;
  const activeAgent = agents.data?.items.find(agent => agent.id === selected?.agent_id);
  const modeMissing = isStale(state, now) || (!demo && (isStale(runtime, now) || isStale(agents, now) || !activeAgent));

  const agentName = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents.data?.items ?? []) map.set(a.id, a.name);
    return (id: string) => map.get(id) ?? id.slice(0, 10);
  }, [agents.data]);

  useEffect(() => {
    if (pending && !busy && (selected?.approval_id !== pending.card.approval_id ||
        selected.status !== pending.card.status || selected.action_fingerprint !== pending.card.action_fingerprint)) {
      setPending(null);
      setError('Задача изменилась. Проверьте её статус перед новым решением.');
    }
  }, [pending, selected, busy]);

  useEffect(() => {
    if (pending) window.setTimeout(() => cancelRef.current?.focus(), 0);
  }, [pending]);

  const startAction = (kind: PendingKind, card: Approval) => {
    setSelectedId(card.approval_id);
    setError(null);
    setNotice(null);
    setReason('');
    setPending({ kind, card, demo, mode: activeAgent?.mode });
    setBrokerRef('');
    setNoBroker(false);
  };

  const confirmAction = async () => {
    if (!pending || busy || !selected) return;
    if (list.loading || isStale(list) || selected.approval_id !== pending.card.approval_id ||
        selected.status !== pending.card.status || selected.action_fingerprint !== pending.card.action_fingerprint ||
        (pending.kind === 'approve' && (selected.invalid_reason || remaining <= 0 || modeMissing ||
          pending.demo !== demo || pending.mode !== activeAgent?.mode))) {
      setError('Подтверждение приостановлено. Обновите данные и проверьте задачу.');
      setPending(null);
      list.reload();
      return;
    }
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
      if (!isApproval(res) || res.approval_id !== pending.card.approval_id) throw new Error();
      setNotice(reconcile
        ? (res.status === 'executed' ? 'Сверка: исполнение подтверждено, задача закрыта.' : 'Сверка: брокер не исполнил, задача закрыта.')
        : pending.kind === 'approve'
          ? (res.demo && res.status === 'executed' ? 'Демо-режим. Учебная заявка исполнена без отправки брокеру.'
              : APPROVAL_NOTICE[res.status] ?? STATUS_META[res.status].label)
          : pending.kind === 'deny' ? 'Задача отклонена; решение записано в журнал.' : 'Задача отменена.');
      setPending(null);
      list.reload();
      runtime.reload();
    } catch (e) {
      setPending(null);
      setError(apiMessage(e, true));
      list.reload();
    } finally {
      setBusy(false);
    }
  };

  if (list.error && !list.data) {
    return <ErrorState title="Согласования не загружены" description={list.error} action={<Button onClick={list.reload}>Повторить</Button>} />;
  }
  if (list.loading && !list.data) return <LoadingState compact title="Загрузка согласований…" />;

  const account = runtime.data?.assets.find(asset => asset.symbol === selected?.intent.symbol);
  const spec: Record<PendingKind, LabConfirmSpec> | null = pending ? {
    approve: {
      title: 'Согласовать действие?',
      body: <><span className="text-ink">{pending.card.intent.symbol} · {pending.card.intent.side === 'buy' ? 'покупка' : 'продажа'} {fmtNum(pending.card.intent.quantity)}</span> по мандату от {fmtDate(pending.card.created_at)}. Решение одноразовое и привязано к этому действию.</>,
      cost: state.data?.demo
        ? 'Демо-режим: заявка брокеру не отправляется, решение фиксируется в журнале.'
        : activeAgent?.mode === 'shadow' ? 'Агент работает в режиме проверки. Заявка не отправится.'
        : account ? 'Согласование разрешит отправку на тестовый счёт ' + account.account_id + '.'
        : state.data?.execution.enabled ? 'Заявка может быть отправлена подключённому исполнителю.'
        : 'Исполнитель не подключён. Решение останется в журнале.',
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
    <div className="fx-stack" data-approvals>
      <OperatorStrip items={items} runtime={runtime.data} stale={isStale(runtime, now)} demo={demo}
        updated={updateTime(list.updatedAt)} onUnknown={() => { unlink(); setFilter('unknown'); setSelectedId(null); }} />
      {stale && <div className="flex flex-wrap items-center justify-between gap-3 fx-note bg-revise/10 text-sm text-revise" role="alert">
        <span>Очередь устарела. {list.error} Решения приостановлены.</span>
        <Button variant="secondary" onClick={list.reload}>Обновить</Button>
      </div>}
      {error && <p role="alert" className="fx-note bg-deny/10 text-sm text-deny">{error}</p>}
      {notice && <p role="status" className="fx-note bg-allow/10 text-sm text-allow">{notice}</p>}
      <div className="fx-split" data-list="wide">
          <section aria-labelledby="approvals-h" className="min-w-0">
            <header className="flex items-baseline justify-between gap-3">
              <h2 id="approvals-h" className="text-ink">Очередь</h2>
              <span className="shrink-0 text-xs text-muted">{Math.round((list.data?.ttl_s ?? 900) / 60)} мин на решение</span>
            </header>
            <div className="mb-2 mt-3 flex flex-wrap gap-1" role="group" aria-label="Фильтр согласований">
              {FILTERS.map(f => {
                const n = items.filter(i => FILTER_MATCH[f.id](i.status)).length;
                return (
                  <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => { unlink(); setFilter(f.id); setSelectedId(null); setNotice(null); setError(null); }}
                    className="fx-choice">
                    {f.label}<span className={`ml-1.5 text-faint ${MONO}`}>{n}</span>
                  </button>
                );
              })}
            </div>
            {!items.length ? (
              <EmptyState compact icon="check" title="Согласований пока нет"
                description="Задача появится, когда заявке понадобится решение оператора." />
            ) : !visible.length ? (
              <p className="py-3 text-sm text-muted">В этом состоянии задач нет.</p>
            ) : (
              <ul className="fx-list max-h-72 overflow-y-auto lg:max-h-[calc(100vh-280px)]" aria-label="Очередь согласований">
                {visible.map(c => {
                  const active = c.approval_id === selected?.approval_id;
                  const left = new Date(c.expires_at).getTime() - serverNow;
                  return (
                    <li key={c.approval_id}>
                      <button type="button" data-approval-id={c.approval_id} aria-current={active ? 'true' : undefined}
                        onClick={() => { unlink(); setSelectedId(c.approval_id); setNotice(null); setError(null); requestAnimationFrame(showDetails); }}
                        className="fx-row flex w-full items-center gap-3.5 py-2.5 text-left">
                        <span className={`fx-mod-icon text-[11px] font-medium ${MONO}`} data-state={c.status === 'awaiting_approval' || c.status === 'unknown' ? undefined : 'off'} aria-hidden>{c.intent.symbol.slice(0, 3)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-ink">
                            {c.intent.symbol} · {c.intent.side === 'buy' ? 'покупка' : 'продажа'} {fmtNum(c.intent.quantity)}
                          </span>
                          <span className={`mt-0.5 block truncate text-xs ${c.status === 'awaiting_approval' && left < 5 * 60_000 ? 'text-deny' : 'text-muted'}`}>
                            {agentName(c.agent_id)} · {c.status === 'awaiting_approval'
                              ? left > 0 ? `осталось ${fmtRemaining(left)}` : 'срок истёк'
                              : fmtDate(c.created_at)}
                          </span>
                        </span>
                        <StatusPill status={c.status} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {(list.data?.stats.total ?? 0) > items.length && <p className="mt-3 text-xs text-revise">Показаны последние {items.length} из {list.data?.stats.total} задач.</p>}
          </section>

        <section ref={detailPanel} tabIndex={-1} aria-label="Карточка согласования" data-approval-detail className="scroll-mt-52 min-w-0 outline-none">
          {!selected ? (
            <div>
              <EmptyState compact icon="shield" title={linked ? 'Задача недоступна' : 'Выберите задачу'} description={linked
                ? 'Запрошенной задачи нет в загруженной очереди.' : 'В этом фильтре задач нет. Выберите другой статус в очереди.'} />
            </div>
          ) : (
            <div className="min-w-0">
              <header className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="approval-detail-h" className="truncate text-base font-semibold text-ink">
                    {selected.intent.symbol} · {selected.intent.side === 'buy' ? 'покупка' : 'продажа'} {fmtNum(selected.intent.quantity)}
                  </h2>
                  <p className="mt-0.5 truncate text-xs text-muted">{agentName(selected.agent_id)} · {fmtDate(selected.created_at)}</p>
                </div>
                <StatusPill status={selected.status} />
              </header>

              <div className="mt-4 space-y-5">
                <ApprovalFacts key={selected.approval_id} card={selected} asset={account} stale={isStale(runtime, now)}
                  demo={demo} shadow={activeAgent?.mode === 'shadow'} />
                {modeMissing && selected.status === 'awaiting_approval' && <p className="text-xs text-revise" role="alert">
                  Не удалось подтвердить режим исполнения. Согласование приостановлено.</p>}
                {selected.approved_by === 'автосогласование' ? (
                  <p className="fx-note bg-steel-soft text-[13px] text-steel-300">
                    Решение принято автоматически по мандату; оператор не участвовал.
                  </p>
                ) : null}

                {selected.status === 'awaiting_approval' ? (
                  <div className="flex items-center justify-between gap-3 fx-note">
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted"><Icon name="clock" size={13} />Решение оператора</span>
                    <span className={`${MONO} text-sm ${remaining < 5 * 60_000 ? 'text-deny' : 'text-ink'}`}>{fmtRemaining(remaining)}</span>
                  </div>
                ) : null}

                {selected.status === 'unknown' ? (
                  <div className="fx-note bg-revise/10 text-[13px] text-revise">
                    Исход неизвестен: проверьте заявку у брокера. Автоматического повтора не будет.
                    {selected.reason ? <span className="mt-0.5 block text-muted">{selected.reason}</span> : null}
                    {selected.unknown_since ? <span className="mt-0.5 block text-faint">с {fmtDate(selected.unknown_since)}</span> : null}
                    <span className="mt-2 flex flex-wrap gap-2">
                      <Button data-approval-action="reconcile-executed" disabled={locked} className="min-h-10" onClick={() => startAction('reconcile_executed', selected)}>
                        Сверить: исполнено
                      </Button>
                      <Button variant="secondary" data-approval-action="reconcile-failed" disabled={locked} className="min-h-10" onClick={() => startAction('reconcile_failed', selected)}>
                        Сверить: не исполнено
                      </Button>
                    </span>
                  </div>
                ) : selected.status === 'approved' ? (
                  <p className="fx-note bg-steel-soft text-[13px] text-steel-300">
                    Одобрено, но не исполнено: {selected.execution_note || 'ожидает исполнения'}.
                  </p>
                ) : selected.execution_note || ((selected.status === 'executed' || selected.status === 'failed') && selected.reason) ? (
                  <p className={`fx-note text-[13px] ${selected.status === 'executed' ? 'bg-allow/10 text-allow' : 'text-muted'}`}>
                    {selected.execution_note || selected.reason}
                    {selected.demo ? <span className="mt-0.5 block text-faint">Демо-исполнение: заявка брокеру не отправлялась.</span> : null}
                    {selected.reconciled_manual ? <span className="mt-0.5 block text-faint">Сверено вручную оператором.</span> : null}
                  </p>
                ) : null}

                {selected.price_at_check != null ? (
                  <p className="text-[13px] text-muted">
                    Цена с момента проверки: <span className={MONO}>{fmtNum(selected.price_at_check)}</span>
                    {selected.price_now != null ? <> → <span className={MONO}>{fmtNum(selected.price_now)}</span></> : null}
                    {selected.price_shift_pct != null ? <> · <span className={MONO}>{selected.price_shift_pct > 0 ? '+' : ''}{selected.price_shift_pct.toFixed(2)}%</span></> : null}
                    {selected.price_tolerance_pct != null ? <span className="text-faint"> · допуск {selected.price_tolerance_pct}%</span> : null}
                    {selected.price_drift_applies === false ? <span className="text-faint"> · лимитная: допуск не применяется</span> : null}
                  </p>
                ) : null}

                {selected.invalid_reason ? (
                  <p role="alert" className="fx-note bg-deny/10 text-[13px] text-deny">
                    Согласование уже недействительно: {selected.invalid_reason}
                  </p>
                ) : null}

                <ol className="space-y-2.5" aria-label="Шаги задачи">
                  <StepRow n="1" title="Согласование" step={selected.steps.approval} />
                  {selected.demo ? <li className="text-xs text-steel-300">2 · Демо-исполнение без отправки брокеру</li>
                    : <StepRow n="2" title="Исполнение" step={selected.steps.execution} />}
                </ol>

                {(selected.status === 'awaiting_approval' || selected.status === 'approved') ? (
                  <div className="flex flex-wrap gap-2">
                    {selected.status === 'awaiting_approval' ? (
                      <>
                        <Button variant="primary" data-approval-action="approve" disabled={locked || modeMissing || !!selected.invalid_reason || remaining <= 0} className="min-h-10" onClick={() => startAction('approve', selected)}>
                          <Icon name="check" size={13} />Согласовать
                        </Button>
                        <Button variant="danger" data-approval-action="deny" disabled={locked} className="min-h-10" onClick={() => startAction('deny', selected)}>Отклонить</Button>
                      </>
                    ) : null}
                    <Button variant="ghost" data-approval-action="cancel" disabled={locked} className="min-h-10" onClick={() => startAction('cancel', selected)}>Отменить задачу</Button>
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
                              className="fx-field mt-1 w-full py-1.5 text-[13px]" />
                          </label>
                          {pending.kind === 'reconcile_executed' ? (
                            <div className="mt-2 space-y-2">
                              <label className="block">
                                <span className="text-[11px] text-muted">Номер заявки у брокера</span>
                                <input value={brokerRef} onChange={e => setBrokerRef(e.target.value)} maxLength={120}
                                  className="fx-field mt-1 w-full py-1.5 text-[13px]" />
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

                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13px] sm:grid-cols-4">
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
                      <dt className="text-xs text-muted">{k}</dt>
                      <dd className="truncate text-ink">{v}</dd>
                    </div>
                  ))}
                </dl>

                <details>
                  <summary className="cursor-pointer text-[13px] font-medium text-ink">Доказательства и идентификаторы</summary>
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

                <details>
                  <summary className="cursor-pointer text-[13px] font-medium text-ink">Журнал переходов</summary>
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
