import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, useApi } from '../lib/api';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Icon } from '../components/ui/Icon';
import { LabConfirmDialog, type LabConfirmSpec } from '../components/lab/LabConfirmDialog';
import type { AgentLite, Mandate, MandateCondition, MandateConditionKind, MandateConditionOp, MandateDay, MandateStatus, StateResp } from '../types/gateway';

const MONO = 'font-mono tabular-nums';
const HOW_OPEN_KEY = 'finvex.mandates.howOpen';
const readHowOpen = (): boolean => {
  try { return localStorage.getItem(HOW_OPEN_KEY) !== '0'; } catch { return true; }
};
const STATUS: Record<MandateStatus, { label: string; cls: string }> = {
  draft: { label: 'Черновик', cls: 'border-line text-muted' },
  active: { label: 'Активен', cls: 'border-allow/40 text-allow' },
  revoked: { label: 'Отозван', cls: 'border-deny/40 text-deny' },
  expired: { label: 'Истёк', cls: 'border-revise/40 text-revise' },
};
const FILTERS: Array<{ id: 'all' | MandateStatus; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'draft', label: 'Черновики' },
  { id: 'active', label: 'Активные' },
  { id: 'revoked', label: 'Отозванные' },
  { id: 'expired', label: 'Истёкшие' },
];
const STATUS_ORDER: MandateStatus[] = ['active', 'draft', 'revoked', 'expired'];
const WEEKDAYS: Array<{ id: MandateDay; label: string }> = [
  { id: 'mon', label: 'Пн' }, { id: 'tue', label: 'Вт' }, { id: 'wed', label: 'Ср' },
  { id: 'thu', label: 'Чт' }, { id: 'fri', label: 'Пт' }, { id: 'sat', label: 'Сб' }, { id: 'sun', label: 'Вс' },
];
const CONDITION_KINDS: Array<{ id: MandateConditionKind; label: string }> = [
  { id: 'price', label: 'Цена' },
  { id: 'rsi14', label: 'RSI(14)' },
  { id: 'volatility_20d_pct', label: 'Волатильность 20д, %' },
];
const CONDITION_OPS: Array<{ id: MandateConditionOp; label: string }> = [
  { id: 'gte', label: '≥' }, { id: 'lte', label: '≤' }, { id: 'between', label: 'между' },
];
const fmtDays = (days: MandateDay[]): string => {
  const order = WEEKDAYS.map(d => d.id);
  const idx = [...new Set(days)].map(d => order.indexOf(d)).filter(i => i >= 0).sort((a, b) => a - b);
  if (!idx.length) return '—';
  const parts: string[] = [];
  let start = idx[0], prev = idx[0];
  const push = (a: number, b: number) => {
    parts.push(a === b ? WEEKDAYS[a].label : `${WEEKDAYS[a].label}–${WEEKDAYS[b].label}`);
  };
  for (const i of idx.slice(1)) {
    if (i === prev + 1) { prev = i; continue; }
    push(start, prev);
    start = prev = i;
  }
  push(start, prev);
  return parts.join(', ');
};
const fmtWindow = (w: { days: MandateDay[]; from: string; to: string }): string =>
  `${fmtDays(w.days)} ${w.from}–${w.to}${w.to < w.from ? ' (через полночь)' : ''}`;
const fmtCondition = (c: MandateCondition): string => {
  const kind = CONDITION_KINDS.find(k => k.id === c.kind)?.label ?? c.kind;
  const op = CONDITION_OPS.find(o => o.id === c.op)?.label ?? c.op;
  const side = c.side === 'buy' ? 'при покупке' : c.side === 'sell' ? 'при продаже' : 'для любой стороны';
  return `${side}: ${kind} ${op} ${c.value}${c.op === 'between' ? `–${c.value2 ?? '—'}` : ''}`;
};
interface WindowForm { days: MandateDay[]; from: string; to: string }
interface ConditionForm { kind: MandateConditionKind; op: MandateConditionOp; value: string; value2: string; side: 'buy' | 'sell' | 'any' }

interface FormState {
  owner: string;
  text: string;
  directive: string;
  symbols: string;
  sides: Array<'buy' | 'sell'>;
  maxQuantity: string;
  maxNotional: string;
  maxOrders: string;
  maxDrift: string;
  validFrom: string;
  validUntil: string;
  agents: string[];
  approvalMode: 'none' | 'operator' | 'auto';
  windows: WindowForm[];
  conditions: ConditionForm[];
}

const localInput = (d: Date): string => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const iso = (v: string): string | null => v ? new Date(v).toISOString() : null;
const fmtDate = (v: string | null | undefined): string => v
  ? new Date(v).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '—';
const num = (v: string): number | null => {
  const n = Number(String(v).replace(',', '.').trim());
  return Number.isFinite(n) && n > 0 ? n : null;
};
const fmtNum = (v: number | null | undefined): string => v == null ? '—' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 }).format(v);
const plural = (n: number, one: string, few: string, many: string): string => {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
};

function blankForm(): FormState {
  return {
    owner: 'оператор',
    text: '',
    directive: '',
    symbols: 'SBER',
    sides: ['buy'],
    maxQuantity: '10',
    maxNotional: '',
    maxOrders: '3',
    maxDrift: '',
    validFrom: localInput(new Date()),
    validUntil: localInput(new Date(Date.now() + 365 * 86_400_000)),
    agents: [],
    approvalMode: 'none',
    windows: [],
    conditions: [],
  };
}

function StatusPill({ status }: { status: MandateStatus }) {
  const s = STATUS[status] ?? { label: status, cls: 'border-line text-muted' };
  return <span className={`rounded-sm border px-1.5 py-0.5 text-[10px] ${s.cls}`}>{s.label}</span>;
}

function parseSymbols(raw: string): string[] {
  return [...new Set(raw.toUpperCase().split(/[\s,;]+/).map(s => s.trim()).filter(Boolean))];
}

function structureFromForm(form: FormState) {
  const conditions: MandateCondition[] = form.conditions.map(c => ({
    kind: c.kind, op: c.op, side: c.side, value: num(c.value) ?? 0,
    ...(c.op === 'between' ? { value2: num(c.value2) ?? 0 } : {}),
  }));
  return {
    symbols: parseSymbols(form.symbols),
    sides: form.sides,
    allowed_actions: ['place_order'],
    max_quantity: num(form.maxQuantity),
    max_notional: form.maxNotional.trim() ? num(form.maxNotional) : null,
    max_orders_per_day: form.maxOrders.trim() ? Math.trunc(num(form.maxOrders) ?? 0) || null : null,
    max_price_drift_pct: form.maxDrift.trim()
      ? (() => {
          const n = Number(form.maxDrift.replace(',', '.').trim());
          return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
        })()
      : null,
    valid_from: iso(form.validFrom),
    valid_until: iso(form.validUntil),
    agents: form.agents,
    require_approval: form.approvalMode !== 'none',
    approval_mode: form.approvalMode === 'auto' ? 'auto' : 'operator',
    windows: form.windows.map(w => ({ days: w.days, from: w.from, to: w.to })),
    conditions,
  };
}

function validate(form: FormState): string | null {
  if (!form.text.trim()) return 'Добавьте короткое описание сценария.';
  const structure = structureFromForm(form);
  if (!structure.symbols.length) return 'Укажите хотя бы один тикер.';
  if (!structure.sides.length) return 'Выберите хотя бы одну сторону.';
  if (!structure.max_quantity) return 'Максимальный объём должен быть больше нуля.';
  if (!structure.max_orders_per_day) return 'Максимальное число действий в день должно быть больше нуля.';
  if (!structure.valid_from || !structure.valid_until) return 'Укажите начало и конец срока действия.';
  if (new Date(structure.valid_from) >= new Date(structure.valid_until)) return 'Срок действия должен заканчиваться позже начала.';
  if (form.maxNotional.trim() && !structure.max_notional) return 'Максимальная сумма должна быть больше нуля.';
  if (form.maxDrift.trim() && structure.max_price_drift_pct == null) return 'Допуск цены должен быть числом от 0 до 100.';
  for (const [i, w] of form.windows.entries()) {
    if (!w.days.length) return `Окно ${i + 1}: выберите хотя бы один день.`;
    if (!/^\d{2}:\d{2}$/.test(w.from) || !/^\d{2}:\d{2}$/.test(w.to) || w.from === w.to) return `Окно ${i + 1}: время должно быть в формате HH:MM, начало и конец не должны совпадать.`;
  }
  for (const [i, c] of form.conditions.entries()) {
    const value = num(c.value);
    if (value === null) return `Условие ${i + 1}: укажите числовое значение.`;
    if (c.kind === 'rsi14' && (value < 0 || value > 100)) return `Условие ${i + 1}: RSI должен быть 0..100.`;
    if (c.kind === 'volatility_20d_pct' && value < 0) return `Условие ${i + 1}: волатильность должна быть ≥ 0.`;
    if (c.op === 'between') {
      const value2 = num(c.value2);
      if (value2 === null || value2 < value) return `Условие ${i + 1}: верхняя граница должна быть ≥ нижней.`;
    }
  }
  return null;
}

const compareStatus = (a: Mandate, b: Mandate) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)
  || b.updated_at.localeCompare(a.updated_at);

export default function MandatesPage() {
  const list = useApi<{ items: Mandate[] }>('/api/mandates');
  const agents = useApi<{ items: AgentLite[] }>('/api/agents');
  const state = useApi<StateResp>('/api/state');
  const [form, setForm] = useState<FormState>(blankForm);
  const [filter, setFilter] = useState<'all' | MandateStatus>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [directiveDraft, setDirectiveDraft] = useState('');
  const [editDirective, setEditDirective] = useState(false);
  const [howOpen, setHowOpen] = useState(readHowOpen);
  const [pending, setPending] = useState<{ action: 'activate' | 'revoke' | 'update-directive'; item: Mandate; spec: LabConfirmSpec; directive?: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const directiveRef = useRef<HTMLTextAreaElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  const items = list.data?.items ?? [];
  const selected = items.find(m => m.id === selectedId) ?? null;
  const selectedStructureHash = selected?.structure_hash || selected?.policy_hash || '';
  const visible = useMemo(() => {
    const sorted = [...items].sort(compareStatus);
    return filter === 'all' ? sorted : sorted.filter(m => m.status === filter);
  }, [items, filter]);
  const agentNames = useMemo(() => new Map((agents.data?.items ?? []).map(a => [a.id, a.name])), [agents.data]);
  const preview = structureFromForm(form);

  useEffect(() => {
    if (!selectedId && items.length) setSelectedId([...items].sort(compareStatus)[0].id);
    if (selectedId && !items.some(m => m.id === selectedId)) setSelectedId(null);
  }, [items, selectedId]);

  useEffect(() => {
    setDirectiveDraft(selected?.directive ?? '');
    setEditDirective(false);
  }, [selected?.id, selected?.version, selected?.directive]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    if (!pending) return;
    cancelRef.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPending(null);
        requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('textarea')?.focus());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending]);

  const patch = (p: Partial<FormState>) => setForm(f => ({ ...f, ...p }));
  const toggleSide = (side: 'buy' | 'sell') => setForm(f => ({
    ...f,
    sides: f.sides.includes(side) ? f.sides.filter(s => s !== side) : [...f.sides, side],
  }));
  const toggleAgent = (id: string) => setForm(f => ({
    ...f,
    agents: f.agents.includes(id) ? f.agents.filter(x => x !== id) : [...f.agents, id],
  }));
  const addWindow = () => setForm(f => ({ ...f, windows: [...f.windows, { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '10:00', to: '18:00' }] }));
  const patchWindow = (i: number, p: Partial<WindowForm>) => setForm(f => ({ ...f, windows: f.windows.map((w, j) => j === i ? { ...w, ...p } : w) }));
  const removeWindow = (i: number) => setForm(f => ({ ...f, windows: f.windows.filter((_, j) => j !== i) }));
  const toggleWindowDay = (i: number, day: MandateDay) => setForm(f => ({
    ...f,
    windows: f.windows.map((w, j) => j !== i ? w : { ...w, days: w.days.includes(day) ? w.days.filter(d => d !== day) : [...w.days, day] }),
  }));
  const addCondition = () => setForm(f => ({ ...f, conditions: [...f.conditions, { kind: 'price', op: 'gte', value: '', value2: '', side: 'any' }] }));
  const patchCondition = (i: number, p: Partial<ConditionForm>) => setForm(f => ({ ...f, conditions: f.conditions.map((c, j) => j === i ? { ...c, ...p } : c) }));
  const removeCondition = (i: number) => setForm(f => ({ ...f, conditions: f.conditions.filter((_, j) => j !== i) }));

  const reset = () => {
    setForm(blankForm());
    setDirectiveDraft('');
    setEditDirective(false);
    setError(null);
    setNotice(null);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    requestAnimationFrame(() => textRef.current?.focus());
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const reason = validate(form);
    if (reason) {
      setError(reason);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ item: Mandate }>('/api/mandates', {
        method: 'POST',
        body: { owner: form.owner, text: form.text.trim(), directive: form.directive.trim(), structure: structureFromForm(form) },
      });
      list.reload();
      setSelectedId(r.item.id);
      setNotice('Черновик создан. Проверьте структуру и активируйте мандат.');
      setForm({ ...blankForm(), text: '' });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const askAction = (action: 'activate' | 'revoke', item: Mandate) => {
    const activating = action === 'activate';
    setPending({
      action,
      item,
      spec: {
        title: activating ? 'Активировать мандат?' : 'Отозвать мандат?',
        body: <><span className="text-ink">{item.text}</span><span className="block mt-1">Версия {item.version}; {item.symbols.join(', ') || 'все тикеры'}. {activating ? 'После активации платформа начнёт проверять действия агентов по этому сценарию.' : 'Новые действия по мандату будут отклоняться.'}</span></>,
        cost: state.data?.demo
          ? 'Демо-режим: изменение не затрагивает рабочую БД и не отправляет заявок.'
          : 'Изменение будет сохранено в рабочей БД; заявки не отправляются.',
        confirmLabel: activating ? 'Активировать' : 'Отозвать',
      },
    });
  };

  const askDirective = (item: Mandate, directive: string) => {
    setPending({
      action: 'update-directive',
      item,
      directive,
      spec: {
        title: 'Изменить директиву?',
        body: <><span className="text-ink">{item.text}</span><span className="block mt-1">Будет создана версия {item.version + 1}. {item.status === 'active' ? 'Текущее согласование сбрасывается: мандат вернётся в черновик до повторной активации.' : 'Черновик нужно будет активировать заново.'}</span></>,
        cost: state.data?.demo
          ? 'Демо-режим: изменение не затрагивает рабочую БД и не отправляет заявок.'
          : 'Изменение будет сохранено в рабочей БД; заявки не отправляются.',
        confirmLabel: 'Сохранить директиву',
      },
    });
  };

  const confirmAction = async () => {
    if (!pending || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (pending.action === 'update-directive') {
        await api('/api/mandates', { method: 'PATCH', body: { id: pending.item.id, action: 'update', directive: pending.directive ?? '', actor: 'оператор' } });
        list.reload();
        setNotice('Директива обновлена; создана новая версия мандата. Прежнее согласование сброшено.');
      } else {
        await api('/api/mandates', { method: 'PATCH', body: { id: pending.item.id, action: pending.action, actor: 'оператор' } });
        list.reload();
        setNotice(pending.action === 'activate' ? 'Мандат активирован; версия зафиксирована.' : 'Мандат отозван.');
      }
      setPending(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (list.error && !list.data) return <ErrorState title="Мандаты не загружены" description={list.error} action={<button type="button" className="fx-btn" onClick={list.reload}>Повторить</button>} />;
  if (list.loading && !list.data) return <LoadingState compact title="Загрузка мандатов…" />;

  return (
    <div className="space-y-5">
    <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)]">
      <div className="min-w-0 space-y-5">
      <section aria-labelledby="mandates-h" className="min-w-0 overflow-hidden rounded-lg border border-line bg-card">
        <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h2 id="mandates-h" className="text-sm font-semibold text-ink">Мандаты</h2>
            <p className="mt-0.5 text-xs text-muted">Сценарий пользователя; агент не может его изменить.</p>
          </div>
          <button type="button" className="fx-btn inline-flex shrink-0 items-center gap-1.5" onClick={reset}><Icon name="plus" size={13} />Новый</button>
        </header>
        <div className="flex gap-1 overflow-x-auto border-b border-line px-2 py-2" role="group" aria-label="Фильтр мандатов">
          {FILTERS.map(f => (
            <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}
              className={`min-h-[28px] shrink-0 rounded-sm border px-2 text-[11px] ${filter === f.id ? 'border-steel bg-steel-soft text-ink' : 'border-transparent text-muted hover:bg-raised hover:text-ink'}`}>
              {f.label}{f.id !== 'all' ? <span className={`ml-1.5 text-faint ${MONO}`}>{items.filter(m => m.status === f.id).length}</span> : null}
            </button>
          ))}
        </div>
        {!items.length ? (
          <div className="p-4"><EmptyState compact icon="mandate" title="Мандатов пока нет" description="Создайте первый сценарий справа: структура задаётся вручную, без разбора текста." action={<button type="button" className="fx-btn" onClick={reset}>Заполнить форму</button>} /></div>
        ) : !visible.length ? (
          <p className="p-4 text-sm text-muted">В этом статусе мандатов нет.</p>
        ) : (
          <ul className="max-h-[calc(100vh-260px)] overflow-y-auto border-t border-line" aria-label="Список мандатов">
            {visible.map(m => {
              const active = m.id === selectedId;
              return (
                <li key={m.id}>
                  <button type="button" data-mandate-id={m.id} aria-current={active ? 'true' : undefined}
                    onClick={() => setSelectedId(m.id)}
                    className={`fx-row block w-full px-3 py-3 text-left first:border-t-0 ${active ? 'bg-steel-soft' : ''}`}>
                    <span className="flex items-start justify-between gap-2">
                      <span className={`min-w-0 truncate text-sm ${active ? 'text-ink' : 'text-ink'}`}>{m.text || 'Без описания'}</span>
                      <StatusPill status={m.status} />
                    </span>
                    <span className="mt-1 block text-[11px] text-muted">
                      {m.owner} · v{m.version} · {m.symbols.join(', ') || 'все тикеры'}
                    </span>
                    <span className={`mt-0.5 block text-[11px] text-faint ${MONO}`}>
                      {fmtDate(m.valid_from)} → {fmtDate(m.valid_until)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {list.error ? <p className="border-t border-line p-3 text-xs text-revise">▲ {list.error}</p> : null}
      </section>
      <details
        data-how-it-works
        open={howOpen}
        onToggle={e => {
          const open = e.currentTarget.open;
          setHowOpen(open);
          try { localStorage.setItem(HOW_OPEN_KEY, open ? '1' : '0'); } catch { /* локальное хранилище недоступно */ }
        }}
        className="rounded-lg border border-line bg-card p-4"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-ink">
          <span>Как это работает</span>
          <span className="text-faint" aria-hidden>{howOpen ? '−' : '+'}</span>
        </summary>
        <ol className="mt-3 space-y-2.5">
          {[
            ['1', 'Черновик', 'Задайте тикеры, стороны, лимиты и срок в форме.'],
            ['2', 'Активация', 'Подтвердите структуру: платформа начнёт проверять по ней действия агентов.'],
            ['3', 'Отзыв', 'Отозванный мандат больше не разрешает новые действия.'],
          ].map(([n, title, text]) => (
            <li key={n} className="flex gap-2.5 text-xs">
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border border-line text-[10px] text-steel-300 ${MONO}`}>{n}</span>
              <span><span className="text-ink">{title}</span><span className="mt-0.5 block leading-relaxed text-muted">{text}</span></span>
            </li>
          ))}
        </ol>
        <p className="mt-3 border-t border-line pt-2 text-[11px] leading-relaxed text-faint">Мандат не расширяет права агента: платформа проверяет действие по этой структуре до исполнения.</p>
      </details>
      </div>

      <div className="min-w-0 space-y-5">
        {selected ? (
          <section aria-labelledby="mandate-detail-h" className="rounded-lg border border-line bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id="mandate-detail-h" className="text-[15px] font-semibold text-ink">{selected.text || 'Без описания'}</h2>
                  <StatusPill status={selected.status} />
                  <span className={`text-[11px] text-faint ${MONO}`}>v{selected.version}</span>
                </div>
                <p className="mt-1 text-xs text-muted">{selected.owner}{selected.approved_by ? (selected.approved_by === selected.owner ? ' · подтверждено' : ` · подтвердил ${selected.approved_by}`) : ''}{selected.approved_at ? ` ${fmtDate(selected.approved_at)}` : ''}</p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                {selected.status === 'draft' ? <button type="button" className="fx-btn" disabled={busy} onClick={() => askAction('activate', selected)}>Активировать</button> : null}
                {selected.status === 'active' ? <button type="button" className="fx-btn border-deny/40 text-deny" disabled={busy} onClick={() => askAction('revoke', selected)}>Отозвать</button> : null}
              </div>
            </div>
            <dl className="mt-4 grid gap-x-5 gap-y-2 border-t border-line pt-3 text-xs sm:grid-cols-2">
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1"><dt className="text-muted">Тикеры</dt><dd className="min-w-0 break-words text-right text-ink">{selected.symbols.join(', ') || 'все'}</dd></div>
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1"><dt className="text-muted">Стороны</dt><dd className="min-w-0 break-words text-right text-ink">{selected.sides.map(s => s === 'buy' ? 'покупка' : 'продажа').join(', ') || 'все'}</dd></div>
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1"><dt className="text-muted">Макс. объём</dt><dd className={`min-w-0 break-words text-right text-ink ${MONO}`}>{fmtNum(selected.max_quantity)}</dd></div>
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1"><dt className="text-muted">Макс. сумма</dt><dd className={`min-w-0 break-words text-right text-ink ${MONO}`}>{fmtNum(selected.max_notional)}</dd></div>
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1"><dt className="text-muted">Действий в день</dt><dd className={`min-w-0 break-words text-right text-ink ${MONO}`}>{selected.max_orders_per_day ?? '—'}</dd></div>
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1"><dt className="text-muted">Решение</dt><dd className="min-w-0 break-words text-right text-ink">{!selected.require_approval ? 'без подтверждения' : selected.approval_mode === 'auto' ? 'автоматически' : 'подтверждает оператор'}</dd></div>
              <div className="flex flex-col gap-0.5 sm:flex-row sm:flex-wrap sm:justify-between sm:gap-x-3"><dt className="text-muted">Срок</dt><dd className="min-w-0 break-words text-left text-ink sm:text-right">{fmtDate(selected.valid_from)} → {fmtDate(selected.valid_until)}</dd></div>
              <div className="flex flex-col gap-0.5 sm:col-span-2 sm:flex-row sm:flex-wrap sm:justify-between sm:gap-x-3"><dt className="text-muted">Агенты</dt><dd className="min-w-0 break-words text-left text-ink sm:text-right">{selected.agents.length ? selected.agents.map(id => agentNames.get(id) ?? id).join(', ') : 'любой агент'}</dd></div>
              <div className="flex flex-col gap-0.5 sm:col-span-2 sm:flex-row sm:flex-wrap sm:justify-between sm:gap-x-3"><dt className="text-muted">Окна</dt><dd className="min-w-0 break-words text-left text-ink sm:text-right">{selected.windows?.length ? selected.windows.map(fmtWindow).join('; ') : 'без окон'}</dd></div>
              <div className="flex flex-col gap-0.5 sm:col-span-2 sm:flex-row sm:flex-wrap sm:justify-between sm:gap-x-3"><dt className="text-muted">Условия</dt><dd className="min-w-0 break-words text-left text-ink sm:text-right">{selected.conditions?.length ? selected.conditions.map(fmtCondition).join('; ') : 'без условий'}</dd></div>
            </dl>
            <div className="mt-3 border-t border-line pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">Директива агенту <span className="ml-1 rounded-sm border border-line px-1 py-0.5 text-[10px] font-normal text-faint">рекомендация</span></span>
                {selected.status === 'draft' || selected.status === 'active' ? (
                  <button type="button" data-directive-edit className="fx-btn min-h-[28px] px-2 text-xs" disabled={busy}
                    onClick={() => { setDirectiveDraft(selected.directive); setEditDirective(true); requestAnimationFrame(() => directiveRef.current?.focus()); }}>
                    Изменить директиву
                  </button>
                ) : null}
              </div>
              {editDirective ? (
                <div className="mt-2 space-y-2">
                  <textarea ref={directiveRef} data-directive-editor value={directiveDraft} maxLength={2000} rows={3}
                    onChange={e => setDirectiveDraft(e.target.value)}
                    className="w-full resize-y rounded-sm border border-control bg-raised px-3 py-2 text-sm text-ink outline-none placeholder:text-ink0 focus-visible:border-steel focus-visible:shadow-focus"
                    placeholder="Постоянная инструкция агенту в пределах структуры мандата" />
                  <p className="text-[11px] text-revise">Не проверяется платформой; для жёстких условий используйте структурные поля. Не вставляйте ключи и секреты.</p>
                  <div className="flex gap-2">
                    <button type="button" className="fx-btn min-h-[30px]" disabled={busy || directiveDraft.trim() === selected.directive.trim()} onClick={() => askDirective(selected, directiveDraft.trim())}>Сохранить директиву</button>
                    <button type="button" className="fx-btn min-h-[30px]" disabled={busy} onClick={() => { setDirectiveDraft(selected.directive); setEditDirective(false); }}>Отмена</button>
                  </div>
                </div>
              ) : (
                <p className={`mt-1 whitespace-pre-wrap text-xs ${selected.directive ? 'text-muted' : 'text-faint'}`}>{selected.directive || 'Не задана.'}</p>
              )}
              <p className="mt-2 text-[11px] text-faint">Директива — мягкая инструкция. Платформа проверяет только структуру: тикеры, стороны, лимиты, частоту, агента и срок.</p>
              <details className="mt-1 text-[11px] text-faint">
                <summary className="cursor-pointer">Хэши и версия</summary>
                <p className="mt-1">Версия мандата: <span className={MONO}>v{selected.version}</span></p>
                <p className="mt-1 break-all"><span className="text-muted">structure_hash </span><span className={MONO}>{selectedStructureHash || '—'}</span></p>
                <p className="break-all"><span className="text-muted">directive_hash </span><span className={MONO}>{selected.directive_hash || '—'}</span></p>
              </details>
            </div>
            <p className="mt-3 border-t border-line pt-2 text-[11px] text-faint">
              Окна и условия проверяются по сохранённому снимку контекста. Если для условия не хватает данных, действие отклоняется. Действия, требующие подтверждения, ждут решения в разделе «Согласования».
            </p>
          </section>
        ) : null}
      </div>
    </div>

        <form ref={formRef} id="mandate-form" onSubmit={submit} className="rounded-lg border border-line bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-ink">Новый мандат</h2>
              <p className="mt-0.5 text-xs text-muted">Структура заполняется вручную. Текст не разбирается автоматически.</p>
            </div>
            <span className="rounded-sm border border-line px-2 py-1 text-[10px] text-faint">{state.data ? (state.data.demo ? 'демо' : 'система') : '—'}</span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="sm:col-span-2">
              <span className="mb-1 block text-xs text-muted">Описание сценария</span>
              <textarea ref={textRef} required rows={2} maxLength={8000} value={form.text} onChange={e => patch({ text: e.target.value })}
                placeholder="Например: только небольшие покупки SBER в рамках дневного лимита"
                className="w-full resize-y rounded-sm border border-control bg-raised px-3 py-2 text-sm text-ink outline-none placeholder:text-ink0 focus-visible:border-steel focus-visible:shadow-focus" />
              <span className="mt-1 block text-[11px] text-faint">Свободный текст хранится как пояснение; поля ниже — единственный источник правил.</span>
            </label>
            <label className="sm:col-span-2">
              <span className="mb-1 block text-xs text-muted">Директива агенту <span className="text-faint">(рекомендация, до 2000 символов)</span></span>
              <textarea value={form.directive} maxLength={2000} rows={3} onChange={e => patch({ directive: e.target.value })}
                className="w-full resize-y rounded-sm border border-control bg-raised px-3 py-2 text-sm text-ink outline-none placeholder:text-ink0 focus-visible:border-steel focus-visible:shadow-focus"
                placeholder="Постоянная инструкция в пределах структуры мандата" />
              <span className="mt-1 block text-[11px] text-revise">Не проверяется платформой; для жёстких условий используйте структурные поля. Не вставляйте ключи и секреты.</span>
            </label>
            <label>
              <span className="mb-1 block text-xs text-muted">Тикеры через запятую</span>
              <input value={form.symbols} onChange={e => patch({ symbols: e.target.value.toUpperCase() })} spellCheck={false}
                className={`fx-field ${MONO}`} placeholder="SBER, GAZP" />
            </label>
            <fieldset>
              <legend className="mb-1 block text-xs text-muted">Стороны</legend>
              <div className="flex gap-1.5">
                {(['buy', 'sell'] as const).map(s => (
                  <button key={s} type="button" aria-pressed={form.sides.includes(s)} onClick={() => toggleSide(s)}
                    className={`min-h-[34px] flex-1 rounded-sm border px-2 text-xs ${form.sides.includes(s) ? 'border-steel bg-steel-soft text-ink' : 'border-control text-muted hover:bg-raised'}`}>
                    {s === 'buy' ? 'Покупка' : 'Продажа'}
                  </button>
                ))}
              </div>
            </fieldset>
            <label>
              <span className="mb-1 block text-xs text-muted">Максимальный объём</span>
              <input inputMode="decimal" value={form.maxQuantity} onChange={e => patch({ maxQuantity: e.target.value })} className={`fx-field ${MONO}`} />
            </label>
            <label>
              <span className="mb-1 block text-xs text-muted">Максимальная сумма, ₽</span>
              <input inputMode="decimal" value={form.maxNotional} onChange={e => patch({ maxNotional: e.target.value })} className={`fx-field ${MONO}`} placeholder="необязательно" />
            </label>
            <label>
              <span className="mb-1 block text-xs text-muted">Действий в день</span>
              <input inputMode="numeric" value={form.maxOrders} onChange={e => patch({ maxOrders: e.target.value })} className={`fx-field ${MONO}`} />
            </label>
            <label>
              <span className="mb-1 block text-xs text-muted">Допуск цены, %</span>
              <input inputMode="decimal" value={form.maxDrift} onChange={e => patch({ maxDrift: e.target.value })} className={`fx-field ${MONO}`} placeholder="по умолчанию" />
            </label>
            <label>
              <span className="mb-1 block text-xs text-muted">Начало действия</span>
              <input type="datetime-local" value={form.validFrom} onChange={e => patch({ validFrom: e.target.value })} className={`fx-field ${MONO}`} />
            </label>
            <label>
              <span className="mb-1 block text-xs text-muted">Конец действия</span>
              <input type="datetime-local" value={form.validUntil} onChange={e => patch({ validUntil: e.target.value })} className={`fx-field ${MONO}`} />
            </label>
            <fieldset className="sm:col-span-2 border-t border-line pt-3">
              <legend className="text-xs font-semibold text-ink">Решение по действию</legend>
              <p className="mt-0.5 text-[11px] text-faint">Кто подтверждает действие, если оно прошло проверки мандата и правил.</p>
              <div className="mt-2 grid gap-1.5 sm:grid-cols-3" role="group" aria-label="Решение по действию">
                {([
                  ['none', 'Без подтверждения', 'Разрешено сразу, если проверки пройдены'],
                  ['operator', 'Подтверждает оператор', 'Задача ждёт решения в «Согласованиях»'],
                  ['auto', 'Автоматически', 'Платформа решает сама и пишет в журнал'],
                ] as const).map(([id, label, hint]) => (
                  <button key={id} type="button" aria-pressed={form.approvalMode === id} onClick={() => patch({ approvalMode: id })}
                    className={`min-h-[30px] rounded-sm border p-2 text-left text-xs ${form.approvalMode === id ? 'border-steel bg-steel-soft text-ink' : 'border-control text-muted hover:bg-raised'}`}>
                    <span className="block">{label}</span>
                    <span className="mt-0.5 block text-[10px] leading-4 text-faint">{hint}</span>
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="sm:col-span-2">
              <legend className="mb-1 block text-xs text-muted">Привязать к агентам <span className="text-faint">(пусто — любой агент)</span></legend>
              <div className="flex flex-wrap gap-1.5">
                {(agents.data?.items ?? []).filter(a => !a.revoked).map(a => (
                  <button key={a.id} type="button" aria-pressed={form.agents.includes(a.id)} onClick={() => toggleAgent(a.id)}
                    className={`min-h-[28px] rounded-sm border px-2 text-[11px] ${form.agents.includes(a.id) ? 'border-steel bg-steel-soft text-ink' : 'border-control text-muted hover:bg-raised'}`}>
                    {a.name} <span className="text-faint">{a.kind}</span>
                  </button>
                ))}
                {!agents.data?.items.length ? <span className="text-xs text-faint">Агенты не загружены.</span> : null}
              </div>
            </fieldset>
            <fieldset className="sm:col-span-2 border-t border-line pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <legend className="text-xs font-semibold text-ink">Окна времени</legend>
                  <p className="mt-0.5 text-[11px] text-faint">Пусто — без ограничения. Время MSK; начало включительно, конец нет. Если конец раньше начала, окно идёт через полночь, а дни относятся к дню начала.</p>
                </div>
                <button type="button" className="fx-btn min-h-[26px] px-2 text-[11px]" onClick={addWindow}>+ Окно</button>
              </div>
              {form.windows.length ? (
                <div className="mt-2 space-y-2">
                  {form.windows.map((w, i) => (
                    <div key={i} className="rounded-sm border border-line bg-canvas/30 p-2">
                      <div className="flex flex-wrap gap-1">
                        {WEEKDAYS.map(d => (
                          <button key={d.id} type="button" aria-pressed={w.days.includes(d.id)} onClick={() => toggleWindowDay(i, d.id)}
                            className={`min-h-[24px] rounded-sm border px-1.5 text-[11px] ${w.days.includes(d.id) ? 'border-steel bg-steel-soft text-ink' : 'border-control text-muted hover:bg-raised'}`}>{d.label}</button>
                        ))}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                        <label className="inline-flex items-center gap-1.5">С <input type="time" value={w.from} onChange={e => patchWindow(i, { from: e.target.value })} className={`fx-field min-h-[30px] w-[92px] ${MONO}`} aria-label={`Окно ${i + 1}: начало`} /></label>
                        <label className="inline-flex items-center gap-1.5">По <input type="time" value={w.to} onChange={e => patchWindow(i, { to: e.target.value })} className={`fx-field min-h-[30px] w-[92px] ${MONO}`} aria-label={`Окно ${i + 1}: конец`} /></label>
                        <button type="button" className="fx-btn ml-auto min-h-[26px] px-2 text-[11px]" onClick={() => removeWindow(i)}>Удалить</button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : <p className="mt-2 text-[11px] text-faint">Без окна мандат действует в любое время, когда открыт рынок.</p>}
            </fieldset>
            <fieldset className="sm:col-span-2 border-t border-line pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <legend className="text-xs font-semibold text-ink">Условия входа/выхода</legend>
                  <p className="mt-0.5 text-[11px] text-faint">Все условия должны выполняться одновременно. Проверяются по сохранённому снимку данных действия.</p>
                </div>
                <button type="button" className="fx-btn min-h-[26px] px-2 text-[11px]" onClick={addCondition}>+ Условие</button>
              </div>
              {form.conditions.length ? (
                <div className="mt-2 space-y-2">
                  {form.conditions.map((c, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2 rounded-sm border border-line bg-canvas/30 p-2">
                      <select value={c.side} onChange={e => patchCondition(i, { side: e.target.value as ConditionForm['side'] })} className="fx-field min-h-[30px] w-[118px] text-xs" aria-label={`Условие ${i + 1}: сторона`}>
                        <option value="any">для любой стороны</option>
                        <option value="buy">при покупке</option>
                        <option value="sell">при продаже</option>
                      </select>
                      <select value={c.kind} onChange={e => patchCondition(i, { kind: e.target.value as MandateConditionKind })} className="fx-field min-h-[30px] w-[170px] text-xs" aria-label={`Условие ${i + 1}: показатель`}>
                        {CONDITION_KINDS.map(k => <option key={k.id} value={k.id}>{k.label}</option>)}
                      </select>
                      <select value={c.op} onChange={e => patchCondition(i, { op: e.target.value as MandateConditionOp })} className="fx-field min-h-[30px] w-[82px] text-xs" aria-label={`Условие ${i + 1}: оператор`}>
                        {CONDITION_OPS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                      </select>
                      <input inputMode="decimal" value={c.value} onChange={e => patchCondition(i, { value: e.target.value })} className={`fx-field min-h-[30px] w-[96px] text-xs ${MONO}`} placeholder="значение" aria-label={`Условие ${i + 1}: значение`} />
                      {c.op === 'between' ? <input inputMode="decimal" value={c.value2} onChange={e => patchCondition(i, { value2: e.target.value })} className={`fx-field min-h-[30px] w-[96px] text-xs ${MONO}`} placeholder="до" aria-label={`Условие ${i + 1}: верхняя граница`} /> : null}
                      <button type="button" className="fx-btn ml-auto min-h-[26px] px-2 text-[11px]" onClick={() => removeCondition(i)}>Удалить</button>
                    </div>
                  ))}
                </div>
              ) : <p className="mt-2 text-[11px] text-faint">Без условий мандат не ограничивает вход по цене, RSI или волатильности.</p>}
            </fieldset>
          </div>

          <div className="mt-4 rounded-lg border border-line bg-canvas/40 p-3" aria-live="polite">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">Просмотр структуры</span>
              <span className="text-[10px] text-faint">что проверит платформа</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
              {preview.symbols.length ? preview.symbols.map(s => <span key={s} className={`rounded-sm border border-line px-1.5 py-0.5 text-ink ${MONO}`}>{s}</span>) : <span className="text-muted">тикеры не заданы</span>}
              <span className="text-faint">·</span>
              <span className="text-muted">{preview.sides.length ? preview.sides.map(s => s === 'buy' ? 'покупка' : 'продажа').join(', ') : 'стороны не выбраны'}</span>
              <span className="text-faint">·</span>
              <span className="text-muted">объём {preview.max_quantity == null ? 'не задан' : `≤ ${fmtNum(preview.max_quantity)}`}</span>
              <span className="text-faint">·</span>
              <span className="text-muted">сумма {preview.max_notional == null ? 'без лимита' : `≤ ${fmtNum(preview.max_notional)}`}</span>
              <span className="text-faint">·</span>
              <span className="text-muted">
                {preview.max_orders_per_day == null
                  ? '— действий/день'
                  : `${preview.max_orders_per_day} ${plural(preview.max_orders_per_day, 'действие', 'действия', 'действий')}/день`}
              </span>
              <span className="text-faint">·</span>
              <span className="text-muted">{fmtDate(preview.valid_from)} → {fmtDate(preview.valid_until)}</span>
              <span className="text-faint">·</span>
              <span className="text-muted">{preview.agents.length ? preview.agents.map(id => agentNames.get(id) ?? id).join(', ') : 'любой агент'}</span>
              <span className="text-faint">·</span>
              <span className="text-muted">{preview.windows.length ? `${preview.windows.length} окн.` : 'без окон'}</span>
              <span className="text-faint">·</span>
              <span className="text-muted">{preview.conditions.length ? `${preview.conditions.length} усл.` : 'без условий'}</span>
              <span className="text-faint">·</span>
              <span className="text-muted">{form.approvalMode === 'none' ? 'без подтверждения' : form.approvalMode === 'auto' ? 'решение автоматически' : 'решает оператор'}</span>
            </div>
            <p className="mt-2 rounded-sm border border-line bg-card px-2 py-1.5 text-[11px] text-muted">
              <span className="text-ink">Директива: </span>
              {form.directive.trim() ? form.directive.trim().slice(0, 220) : 'не задана'}
              <span className="ml-1 text-faint">· рекомендация, не расширяет лимиты</span>
            </p>
            <p className="mt-2 text-[11px] text-faint">Окна и условия проверяются по сохранённому снимку данных; директива остаётся рекомендацией.</p>
          </div>

          {error ? <p ref={errorRef} tabIndex={-1} role="alert" className="mt-3 rounded-sm border border-deny/40 bg-deny/10 px-3 py-2 text-sm text-deny outline-none">{error}</p> : null}
          {notice ? <p className="mt-3 rounded-sm border border-allow/30 bg-allow/10 px-3 py-2 text-sm text-allow">{notice}</p> : null}
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-[11px] text-faint">Правила хранятся на платформе; агент не может их изменить.</span>
            <button type="submit" disabled={busy} className="inline-flex min-h-[36px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-sm border border-steel bg-steel px-4 text-sm font-semibold text-canvas hover:bg-steel-300 disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto">
              {busy ? 'Сохраняю…' : 'Создать черновик'}
            </button>
          </div>

          {pending ? (
            <div className="mt-3">
              <LabConfirmDialog action={`mandate-${pending.action}`} spec={pending.spec} busy={busy} cancelRef={cancelRef}
                onCancel={() => { setPending(null); requestAnimationFrame(() => textRef.current?.focus()); }} onConfirm={() => void confirmAction()} costLabel="Режим" />
            </div>
          ) : null}
        </form>
    </div>
  );
}
