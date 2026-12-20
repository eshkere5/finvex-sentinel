import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api, useApi } from '../lib/api';
import type { Approval } from '../types/gateway';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useInspectorDrawer } from '../store/useInspectorStore';
import { MONO, type RuleMeta, type RuleValue, type Verdict } from '../components/inspector';
import { THEME } from '../lib/theme';

import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { StatusChip } from '../components/ui/StatusChip';
import { DecisionIcon } from '../components/ui/DecisionMark';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../components/ui/Table';

interface RuleMetaView extends RuleMeta {
  effect?: string;
}

interface RulesData {
  meta: RuleMetaView[];
  rules: Record<string, RuleValue>;
  audit?: { ts: string; actor: string; rule: string; from: boolean; to: boolean }[];
}

interface PendingSave {
  change: string;
}

const EFFECT_LABEL: Record<string, string> = {
  deny: 'запрет',
  revise: 'доработка',
  warn: 'предупреждение',
  mixed: 'смешанный',
  bands: 'диапазоны',
};

const effectLabel = (effect?: string): string => (effect ? EFFECT_LABEL[effect] ?? effect : 'не указана');

/** Текстовое представление значения правила. Объекты не превращаются в [object Object]. */
function formatRuleValue(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (Array.isArray(v)) return v.length ? v.map(x => formatRuleValue(x)).join(', ') : '—';
  if (typeof v === 'boolean') return v ? 'да' : 'нет';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('min' in o && 'max' in o) return `${formatRuleValue(o.min)} – ${formatRuleValue(o.max)}`;
    const e = Object.entries(o);
    return e.length ? e.map(([k, x]) => `${k}: ${formatRuleValue(x)}`).join(', ') : '—';
  }
  return String(v);
}

function ValueView({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    return value.length ? (
      <ul className="flex flex-wrap gap-1.5">
        {value.map((x, i) => (
          <li key={`${formatRuleValue(x)}-${i}`} className={`border border-line-strong bg-raised px-1.5 py-0.5 text-xs text-ink ${MONO}`}>
            {formatRuleValue(x)}
          </li>
        ))}
      </ul>
    ) : (
      <span className="text-muted">Список пуст</span>
    );
  }
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if ('min' in o && 'max' in o) return <span className={`text-ink ${MONO}`}>{formatRuleValue(o.min)} – {formatRuleValue(o.max)}</span>;
    return (
      <dl className="space-y-1 text-xs">
        {Object.entries(o).map(([k, x]) => (
          <div key={k} className="flex justify-between gap-3 border-t border-line pt-1 first:border-t-0 first:pt-0">
            <dt className="text-muted">{k}</dt>
            <dd className={`break-all text-right text-ink ${MONO}`}>{formatRuleValue(x)}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span className={`break-words text-ink ${MONO}`}>{formatRuleValue(value)}</span>;
}

interface Trigger {
  key: string;
  label: string;
  fail: number;
  warn: number;
}

/** «Круглый» максимум шкалы: 1, 2, 5 × 10^k. */
function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

const parseNum = (s: string): number | null => {
  const t = s.trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const parseList = (s: string): string[] =>
  s
    .split(',')
    .map(x => x.trim().toUpperCase())
    .filter(Boolean);

function nextRuleIndex(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown') return Math.min(index + 1, count - 1);
  if (key === 'ArrowUp') return Math.max(index - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export default function RulesPage() {
  const rules = useApi<RulesData>('/api/rules');
  const verdicts = useApi<{ items: Verdict[] }>('/api/verdicts?limit=200', 15_000);
  const approvals = useApi<{ items: Approval[] }>('/api/approvals?status=approved', 10_000);
  const { openRule } = useInspectorDrawer();
  const narrow = useMediaQuery('(max-width: 480px)');

  const [sel, setSel] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [numText, setNumText] = useState('');
  const [listText, setListText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null);
  const saveTrigger = useRef<HTMLButtonElement | null>(null);
  const cancelSaveRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLSpanElement>(null);
  const ruleRefs = useRef(new Map<string, HTMLElement>());

  const data = rules.data;
  const lastKillAudit = data?.audit?.filter(a => a.rule === 'kill_switch').slice(-1)[0];
  const deferredCount = (approvals.data?.items ?? []).filter(
    a => (a.execution_note ?? '').includes('аварийная остановка'),
  ).length;
  const resolveDeferred = async (execute: boolean) => {
    const text = execute
      ? `Исполнить отложенные заявки (${deferredCount}) после аварийной остановки?`
      : `Отменить отложенные заявки (${deferredCount}) после аварийной остановки?`;
    if (!window.confirm(text)) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ executed: unknown[]; cancelled: string[]; errors: unknown[] }>('/api/approvals/deferred', {
        method: 'POST',
        body: { execute },
      });
      setMsg({ ok: true, text: execute
        ? `Исполнено: ${res.executed.length}, ошибок: ${res.errors.length}.`
        : `Отменено: ${res.cancelled.length}.` });
      rules.reload();
      approvals.reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const selId = sel && data?.rules[sel] ? sel : (data?.meta[0]?.id ?? null);
  const meta: RuleMetaView | undefined = data?.meta.find(m => m.id === selId);
  const cur = selId && data ? data.rules[selId] : undefined;
  const kind: 'number' | 'list' | 'flag' | 'other' =
    meta && cur ? (meta.kind === 'number' && typeof cur.value === 'number' ? 'number' : meta.kind === 'list' && Array.isArray(cur.value) ? 'list' : typeof cur.value === 'boolean' || meta.kind === 'flag' ? 'flag' : 'other') : 'other';

  // Черновик сбрасывается только при смене правила или после загрузки сохранённого значения.
  useEffect(() => {
    if (!cur) return;
    setEnabled(Boolean(cur.enabled));
    setNumText(typeof cur.value === 'number' ? String(cur.value) : '');
    setListText(Array.isArray(cur.value) ? cur.value.map(x => String(x)).join(', ') : '');
  }, [selId, cur]);
  useEffect(() => {
    setMsg(null);
    setPendingSave(null);
  }, [selId]);

  const triggers: Trigger[] = useMemo(() => {
    const map = new Map<string, Trigger>();
    for (const v of verdicts.data?.items ?? []) {
      for (const c of v.checks ?? []) {
        if (c.status !== 'fail' && c.status !== 'warn') continue;
        const key = c.rule_id ?? c.name ?? 'правило';
        const label = c.name ?? c.rule_id ?? 'правило';
        const t = map.get(key) ?? { key, label, fail: 0, warn: 0 };
        if (c.status === 'fail') t.fail += 1;
        else t.warn += 1;
        map.set(key, t);
      }
    }
    return [...map.values()].sort((a, b) => b.fail + b.warn - (a.fail + a.warn)).slice(0, 7);
  }, [verdicts.data]);
  const trigMax = Math.max(1, ...triggers.map(t => t.fail + t.warn));

  // Шкала ползунка зависит только от значения по умолчанию и СОХРАНЁННОГО значения, не от черновика.
  const def = meta && typeof meta.default === 'number' ? meta.default : 0;
  const saved = cur && typeof cur.value === 'number' ? cur.value : 0;
  const sliderMax = useMemo(() => niceCeil(Math.max(def, saved, 1) * 2), [def, saved]);
  const fractional = !Number.isInteger(def) || !Number.isInteger(saved);
  const step = fractional || sliderMax <= 2 ? 0.01 : sliderMax <= 20 ? 0.1 : 1;

  const numParsed = parseNum(numText);
  const numInvalid = kind === 'number' && numParsed === null;
  const dirty =
    Boolean(cur) &&
    (enabled !== Boolean(cur?.enabled) ||
      (kind === 'number' && numParsed !== null && numParsed !== cur?.value) ||
      (kind === 'list' && JSON.stringify(parseList(listText)) !== JSON.stringify(cur?.value)));

  const cancelSave = useCallback(() => {
    setPendingSave(null);
    setMsg(null);
    requestAnimationFrame(() => saveTrigger.current?.focus());
  }, []);

  useEffect(() => {
    if (pendingSave) cancelSaveRef.current?.focus();
  }, [pendingSave]);

  useEffect(() => {
    if (msg && !msg.ok) errorRef.current?.focus();
  }, [msg]);

  useEffect(() => {
    if (!pendingSave) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingSave, cancelSave]);

  const focusRule = (idx: number) => {
    const target = data?.meta[idx];
    if (!target) return;
    setSel(target.id);
    ruleRefs.current.get(target.id)?.focus();
  };

  const handleRuleKey = (e: KeyboardEvent<HTMLElement>, idx: number, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSel(id);
      return;
    }
    const next = nextRuleIndex(e.key, idx, data?.meta.length ?? 0);
    if (next !== null) {
      e.preventDefault();
      focusRule(next);
    }
  };

  const openSave = (trigger: HTMLButtonElement) => {
    if (!dirty || busy || numInvalid) return;
    const changes: string[] = [];
    if (enabled !== Boolean(cur?.enabled)) changes.push(`Статус: ${cur?.enabled ? 'включено' : 'выключено'} → ${enabled ? 'включено' : 'выключено'}`);
    if (kind === 'number' && numParsed !== null && numParsed !== cur?.value) changes.push(`Порог: ${formatRuleValue(cur?.value)} → ${formatRuleValue(numParsed)}`);
    if (kind === 'list' && JSON.stringify(parseList(listText)) !== JSON.stringify(cur?.value)) {
      changes.push(`Значения: ${formatRuleValue(cur?.value)} → ${formatRuleValue(parseList(listText))}`);
    }
    if (!changes.length) return;
    saveTrigger.current = trigger;
    setPendingSave({ change: changes.join('; ') });
  };

  const save = async () => {
    if (!data || !selId || !cur || numInvalid) return;
    const value: unknown = kind === 'number' ? numParsed : kind === 'list' ? parseList(listText) : cur.value;
    setBusy(true);
    setMsg(null);
    try {
      await api('/api/rules', { method: 'PUT', body: { rules: { ...data.rules, [selId]: { ...cur, enabled, value } } } });
      setMsg({ ok: true, text: 'Сохранено. Новое значение действует на следующие намерения.' });
      setPendingSave(null);
      rules.reload();
      approvals.reload();
      requestAnimationFrame(() => saveTrigger.current?.focus());
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_400px]">
      <section aria-labelledby="rl-h" className="min-w-0">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-3">
          <h2 id="rl-h" className="text-[15px] font-semibold text-ink">Правила защитного слоя</h2>
          <span className={`text-xs text-muted ${MONO}`}>{data ? `${data.meta.length} правил` : ''}</span>
        </div>
        {lastKillAudit && (
          <p className="mb-2 text-xs text-muted">
            Аварийная остановка: {lastKillAudit.to ? 'включена' : 'выключена'} · {lastKillAudit.actor} ·{' '}
            {new Date(lastKillAudit.ts).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}
          </p>
        )}
        {lastKillAudit && !lastKillAudit.to && deferredCount > 0 && (
          <div role="alertdialog" aria-labelledby="kill-deferred-title" data-kill-deferred
            className="mb-2 border border-revise bg-revise/5 p-3">
            <div id="kill-deferred-title" className="text-sm font-semibold text-ink">
              Отложено заявок после остановки: {deferredCount}
            </div>
            <p className="mt-1 text-xs text-muted">
              Автоматически они не исполняются. Выберите действие; при исполнении правила и срок согласования проверяются заново.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" data-kill-deferred-action="execute" disabled={busy} className="fx-btn min-h-[34px]"
                onClick={() => void resolveDeferred(true)}>
                Исполнить {deferredCount}
              </button>
              <button type="button" data-kill-deferred-action="cancel" disabled={busy} className="fx-btn min-h-[34px]"
                onClick={() => void resolveDeferred(false)}>
                Отменить {deferredCount}
              </button>
            </div>
          </div>
        )}
        {rules.error && !data ? (
          <ErrorState compact title="Не удалось загрузить правила" description={rules.error} />
        ) : rules.loading && !data ? (
          <LoadingState compact title="Загрузка правил…" />
        ) : !data?.meta.length ? (
          <EmptyState compact icon="rules" title="Правил нет" description="Backend не вернул ни одного правила." />
        ) : narrow ? (
          <ul className="space-y-2" aria-label="Правила защитного слоя. Стрелки вверх и вниз перемещают фокус, Enter или пробел выбирают правило.">
            {data.meta.map((m, idx) => {
              const r = data.rules[m.id];
              const selectedRow = m.id === selId;
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    ref={el => {
                      if (el) ruleRefs.current.set(m.id, el);
                      else ruleRefs.current.delete(m.id);
                    }}
                    tabIndex={selectedRow ? 0 : -1}
                    aria-current={selectedRow ? 'true' : undefined}
                    data-rule-id={m.id}
                    data-rule-effect={m.effect ?? ''}
                    onClick={() => setSel(m.id)}
                    onFocus={() => setSel(m.id)}
                    onKeyDown={e => handleRuleKey(e, idx, m.id)}
                    className={`w-full rounded-md border p-3 text-left transition-colors duration-hover ease-out ${selectedRow ? 'border-steel bg-steel-soft' : 'border-line bg-card hover:border-line-strong'}`}
                  >
                    <span className="flex items-start justify-between gap-3">
                      <span className="min-w-0 text-sm font-medium text-ink">{m.title}</span>
                      <span className={`shrink-0 text-xs ${r?.enabled ? 'text-ink' : 'text-faint'}`}>
                        <span aria-hidden>{r?.enabled ? '● ' : '○ '}</span>{r?.enabled ? 'включено' : 'выключено'}
                      </span>
                    </span>
                    <span className="mt-2 flex items-baseline justify-between gap-3 text-xs">
                      <span className="text-muted">{effectLabel(m.effect)}</span>
                      <span className={`text-right text-ink ${MONO}`}>
                        {formatRuleValue(r?.value)}
                        {m.unit ? <span className="ml-1 text-muted">{m.unit}</span> : null}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <Table
            maxHeight="clamp(504px,64vh,640px)"
            minWidth={520}
            className="table-fixed"
            ariaLabel="Правила защитного слоя. Стрелки вверх и вниз перемещают фокус, Enter или пробел выбирают правило."
            caption="Правила: статус, область действия и порог."
          >
            <colgroup>
              <col className="w-[36%]" />
              <col className="w-[108px]" />
              <col className="w-[120px]" />
              <col />
            </colgroup>
            <TableHead>
              <tr>
                <TableHeaderCell className="pl-2">Правило</TableHeaderCell>
                <TableHeaderCell>Статус</TableHeaderCell>
                <TableHeaderCell>Область</TableHeaderCell>
                <TableHeaderCell className="pr-2 text-right">Порог / значение</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {data.meta.map((m, idx) => {
                const r = data.rules[m.id];
                const selectedRow = m.id === selId;
                return (
                  <TableRow
                    key={m.id}
                    ref={el => {
                      if (el) ruleRefs.current.set(m.id, el);
                      else ruleRefs.current.delete(m.id);
                    }}
                    selected={selectedRow}
                    tabIndex={selectedRow ? 0 : -1}
                    aria-current={selectedRow ? 'true' : undefined}
                    data-rule-id={m.id}
                    data-rule-effect={m.effect ?? ''}
                    onClick={() => setSel(m.id)}
                    onFocus={() => setSel(m.id)}
                    onKeyDown={e => handleRuleKey(e, idx, m.id)}
                    className="cursor-pointer"
                  >
                    <TableCell className="truncate py-1.5 pl-2 font-medium text-ink">{m.title}</TableCell>
                    <TableCell className="whitespace-nowrap py-1.5">
                      <span className={r?.enabled ? 'text-ink' : 'text-faint'}>
                        <span aria-hidden>{r?.enabled ? '● ' : '○ '}</span>
                        {r?.enabled ? 'включено' : 'выключено'}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap py-1.5 text-muted" title={`effect: ${m.effect ?? 'не указан'}`}>{effectLabel(m.effect)}</TableCell>
                    <TableCell className={`truncate py-1.5 pr-2 text-right text-ink ${MONO}`} title={formatRuleValue(r?.value)}>
                      {formatRuleValue(r?.value)}
                      {m.unit ? <span className="ml-1 text-muted">{m.unit}</span> : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      <aside className="space-y-8 xl:border-l xl:border-line xl:pl-8">
        <section aria-labelledby="set-h">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 id="set-h" className="truncate text-[15px] font-semibold text-ink">{meta ? meta.title : 'Правило не выбрано'}</h2>
            {meta ? (
              <button type="button" onClick={() => openRule(meta.id)} className="shrink-0 text-xs text-ink underline decoration-line-strong underline-offset-2">
                Подробная карточка
              </button>
            ) : null}
          </div>

          {!meta || !cur ? (
            <p className="text-sm text-muted">Выберите правило в списке.</p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-1.5">
                <StatusChip tone={enabled ? 'ok' : 'neutral'} label="Статус" value={enabled ? 'включено' : 'выключено'} />
                <StatusChip tone="steel" label="Область" value={effectLabel(meta.effect)} title={`effect из /api/rules: ${meta.effect ?? 'не указан'}`} />
              </div>
              <p className="text-[13px] text-muted">{meta.desc}</p>
              {dirty ? <p data-rule-dirty className="text-xs text-revise">Есть несохранённые изменения</p> : null}

              <label className="flex min-h-[40px] items-center justify-between border-y border-line text-sm text-ink">
                Правило включено
                <input
                  type="checkbox"
                  role="switch"
                  data-rule-switch
                  checked={enabled}
                  onChange={e => setEnabled(e.target.checked)}
                  className="h-4 w-4 accent-steel"
                />
              </label>

              {kind === 'number' ? (
                <div className="space-y-2">
                  <label className="block text-xs text-muted" htmlFor="rule-num">
                    Порог{meta.unit ? `, ${meta.unit}` : ''}
                  </label>
                  <input
                    id="rule-num"
                    data-rule-input="number"
                    inputMode="decimal"
                    value={numText}
                    disabled={!enabled}
                    onChange={e => setNumText(e.target.value)}
                    aria-invalid={numInvalid}
                    className={`fx-field w-full text-base ${MONO} ${numInvalid ? '!border-deny' : ''} disabled:opacity-50`}
                  />
                  {numInvalid ? <p className="text-xs text-deny">✕ Введите неотрицательное число, например 12 или 0,55.</p> : null}
                  <div className="relative pt-2">
                    <input
                      type="range"
                      data-rule-range
                      min={0}
                      max={sliderMax}
                      step={step}
                      value={Math.min(numParsed ?? 0, sliderMax)}
                      disabled={!enabled}
                      onChange={e => setNumText(String(Number(e.target.value)))}
                      aria-label="Порог правила, ползунок"
                      className="w-full accent-steel disabled:opacity-40"
                    />
                    {def > 0 && def <= sliderMax ? <span className="pointer-events-none absolute top-0 h-2 w-px bg-muted" style={{ left: `${(def / sliderMax) * 100}%` }} aria-hidden /> : null}
                  </div>
                  <div className={`flex justify-between text-xs text-muted ${MONO}`}>
                    <span>0</span>
                    <span>по умолчанию {formatRuleValue(def)}</span>
                    <span>{formatRuleValue(sliderMax)}</span>
                  </div>
                  <p className="text-xs text-faint">Шкала 0–{formatRuleValue(sliderMax)} — только удобство ввода; значение применяется после подтверждения.</p>
                </div>
              ) : kind === 'list' ? (
                <div className="space-y-2">
                  <label className="block text-xs text-muted" htmlFor="rule-list">
                    Значения через запятую{meta.unit ? ` · ${meta.unit}` : ''}
                  </label>
                  <textarea
                    id="rule-list"
                    data-rule-input="list"
                    rows={3}
                    value={listText}
                    disabled={!enabled}
                    onChange={e => setListText(e.target.value)}
                    className={`fx-field w-full py-2 ${MONO} disabled:opacity-50`}
                  />
                  <ValueView value={parseList(listText)} />
                </div>
              ) : kind === 'flag' ? (
                <div className="text-sm">
                  <div className="mb-1 text-xs text-muted">Значение</div>
                  <ValueView value={cur.value} />
                  <p className="mt-1 text-xs text-faint">Это правило-переключатель: меняется только включением выше.</p>
                </div>
              ) : (
                <div>
                  <div className="mb-1 text-xs text-muted">Текущее значение (только просмотр)</div>
                  <ValueView value={cur.value} />
                  <p className="mt-2 text-xs text-faint">Для составных значений и диапазонов редактора нет ни здесь, ни в подробной карточке. Значение можно изменить только в конфигурации шлюза.</p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-rule-save
                  disabled={!dirty || busy || numInvalid}
                  onClick={e => openSave(e.currentTarget)}
                  className="min-h-[34px] rounded-sm border border-steel bg-steel px-4 text-sm font-semibold text-canvas hover:bg-steel-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {busy ? 'Сохраняю…' : 'Сохранить'}
                </button>
                {dirty ? (
                  <button
                    type="button"
                    data-rule-reset
                    className="fx-btn"
                    onClick={() => {
                      setEnabled(Boolean(cur.enabled));
                      setNumText(typeof cur.value === 'number' ? String(cur.value) : '');
                      setListText(Array.isArray(cur.value) ? cur.value.map(x => String(x)).join(', ') : '');
                    }}
                  >
                    Отменить правки
                  </button>
                ) : null}
                {msg ? (
                  <span
                    ref={msg.ok ? null : errorRef}
                    tabIndex={msg.ok ? undefined : -1}
                    role={msg.ok ? 'status' : 'alert'}
                    data-rule-msg
                    className={`text-xs outline-none ${msg.ok ? 'text-allow' : 'text-deny'}`}
                  >
                    {msg.ok ? '✓ ' : '✕ '}
                    {msg.text}
                  </span>
                ) : null}
              </div>

              {pendingSave ? (
                <div role="alertdialog" aria-labelledby="save-t" aria-describedby="save-b save-c" data-rule-confirm className="border border-revise bg-revise/5 p-3">
                  <div id="save-t" className="text-sm font-semibold text-ink">Сохранить изменения правила?</div>
                  <p id="save-b" className="mt-1 text-[13px] text-muted">Правило «{meta.title}» изменится для следующих намерений защитного слоя.</p>
                  <p id="save-c" className="mt-1 text-xs text-muted"><span className="text-faint">Изменение</span> <span className={MONO}>{pendingSave.change}</span></p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button ref={cancelSaveRef} type="button" data-rule-confirm-action="cancel" className="fx-btn" onClick={cancelSave} disabled={busy}>
                      Отмена
                    </button>
                    <button
                      type="button"
                      data-rule-confirm-action="save"
                      disabled={busy}
                      onClick={() => void save()}
                      className="min-h-[30px] rounded-sm border border-revise bg-revise px-3 text-[13px] font-semibold text-canvas disabled:opacity-50"
                    >
                      {busy ? 'Сохраняю…' : 'Сохранить'}
                    </button>
                  </div>
                </div>
              ) : null}

              <p className="text-xs text-faint">Эффект нарушения задан кодом шлюза; удаление правила API не предоставляет.</p>
            </div>
          )}
        </section>

        <section aria-labelledby="top-h" className="border-t border-line pt-6">
          <div className="mb-1 flex items-baseline justify-between">
            <h2 id="top-h" className="text-[15px] font-semibold text-ink">Срабатывания проверок</h2>
            <span className={`text-xs text-muted ${MONO}`}>выборка {verdicts.data?.items.length ?? 0}</span>
          </div>
          <div className="mb-2 flex gap-4 text-xs text-ink">
            <span className="inline-flex items-center gap-1.5" style={{ color: THEME.deny }}><DecisionIcon d="deny" size={9} /> fail</span>
            <span className="inline-flex items-center gap-1.5" style={{ color: THEME.revise }}><DecisionIcon d="revise" size={9} /> warn</span>
          </div>
          {verdicts.error && !verdicts.data ? (
            <ErrorState compact title="Вердикты не загружены" description={verdicts.error} />
          ) : !verdicts.data ? (
            <LoadingState compact title="Загрузка проверок…" />
          ) : !triggers.length ? (
            <EmptyState compact icon="rules" title="Срабатываний нет" description="В загруженной выборке нет проверок со статусом fail или warn." />
          ) : (
            <ul className="overflow-y-auto border-y border-line" style={{ maxHeight: 'clamp(140px,17vh,240px)' }}>
              {triggers.map(t => (
                <li key={t.key}>
                  <button
                    type="button"
                    onClick={() => data?.rules[t.key] && setSel(t.key)}
                    className="fx-row block w-full px-2 py-2 text-left first:border-t-0"
                    title={`fail: ${t.fail}, warn: ${t.warn}`}
                  >
                    <div className="mb-1 flex justify-between text-[13px]">
                      <span className="truncate pr-2 text-ink">{t.label}</span>
                      <span className={`text-ink ${MONO}`}>
                        {t.fail}/{t.warn}
                      </span>
                    </div>
                    <div className="flex h-2 bg-raised" aria-hidden>
                      <span style={{ width: `${(t.fail / trigMax) * 100}%`, background: THEME.deny }} />
                      <span style={{ width: `${(t.warn / trigMax) * 100}%`, background: THEME.revise }} />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
}
