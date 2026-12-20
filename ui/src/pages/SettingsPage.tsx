import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, useApi } from '../lib/api';
import { checkAll, checkOne } from '../lib/diagnostics';
import { errMsg } from '../lib/timedApi';
import { useDiagStore, type DiagId, type DiagStatus } from '../store/useDiagStore';
import type { LlmPublic, SettingsResp, StateResp } from '../types/gateway';
import { Card, Field, GhostButton, PrimaryButton, Select, TextInput } from '../components/ui/form';

interface LlmFormState { provider: string; base_url: string; model: string; api_key: string; clear: boolean }
const MONO = 'font-mono tabular-nums';
const SOURCE_RU: Record<LlmPublic['source'], string> = { env: 'переменная окружения', file: 'файл настроек', none: 'не задан' };

function LlmForm({ data, onSaved }: { data: SettingsResp; onSaved: () => void }) {
  const [form, setForm] = useState<LlmFormState>({ provider: data.provider, base_url: data.base_url, model: data.model, api_key: '', clear: false });
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null), [ok, setOk] = useState<string | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const preset = data.providers.find(p => p.id === form.provider);

  useEffect(() => {
    if (err) errorRef.current?.focus();
  }, [err]);

  const pickProvider = (id: string) => {
    const p = data.providers.find(x => x.id === id);
    setForm(f => ({ ...f, provider: id, base_url: p && p.id !== 'custom' ? p.base_url : f.base_url, model: p ? (p.model_hint || (p.id === 'custom' ? f.model : '')) : f.model }));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null); setOk(null);
    if (!form.base_url.trim() || !form.model.trim()) { setErr('Укажите адрес API и модель.'); return; }
    setBusy(true);
    try {
      await api<LlmPublic>('/api/settings', { method: 'PUT', body: { provider: form.provider, base_url: form.base_url, model: form.model, api_key: form.api_key, clear: form.clear } });
      setOk('Сохранено. Проверьте связь справа.');
      setForm(f => ({ ...f, api_key: '', clear: false }));
      onSaved();
    } catch (e2) {
      setErr(errMsg(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Провайдер LLM">
      <form onSubmit={e => { void submit(e); }} className="space-y-3" autoComplete="off">
        <Field label="Провайдер" hint={preset?.note}>
          <Select value={form.provider} onChange={e => pickProvider(e.target.value)}>
            {data.providers.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
          </Select>
        </Field>
        <Field label="Базовый URL"><TextInput value={form.base_url} onChange={e => setForm(f => ({ ...f, base_url: e.target.value }))} placeholder="https://api.example.com/v1" spellCheck={false} /></Field>
        <Field label="Модель" hint="Точное название берите в кабинете провайдера."><TextInput value={form.model} onChange={e => setForm(f => ({ ...f, model: e.target.value }))} spellCheck={false} /></Field>
        <Field label="API-ключ" hint={preset && !preset.needs_key ? 'Для локальной модели ключ не нужен.' : data.has_key ? `Сохранён ${data.key_hint} (${SOURCE_RU[data.source]}). Оставьте пустым, чтобы не менять.` : 'Ключ не задан. В браузер он не возвращается.'}>
          <TextInput type="password" value={form.api_key} onChange={e => setForm(f => ({ ...f, api_key: e.target.value }))} autoComplete="new-password" disabled={form.clear} />
        </Field>
        <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={form.clear} onChange={e => setForm(f => ({ ...f, clear: e.target.checked }))} className="accent-deny" />Удалить сохранённый ключ</label>
        {err ? <p ref={errorRef} tabIndex={-1} role="alert" className="rounded-md border border-deny/50 bg-deny/10 px-3 py-2 text-sm text-deny outline-none">✕ {err}</p> : null}
        {ok ? <p role="status" className="text-sm text-allow">{ok}</p> : null}
        <PrimaryButton type="submit" busy={busy}>Сохранить</PrimaryButton>
      </form>
    </Card>
  );
}

function GatewayCard() {
  const st = useApi<StateResp>('/api/state');
  const rows: [string, string, boolean][] = [
    ['Режим данных', st.data ? (st.data.demo ? 'демо (синтетические данные)' : 'рабочие источники') : '—', false],
    ['Передача заявок брокеру', st.data ? (st.data.execution.enabled ? 'включена' : 'выключена') : '—', false],
    ['Таймаут проверки ключа LLM', '10 с', true],
    ['Таймаут запроса модели в Lab', '60 с', true],
    ['Пауза между запросами к модели в Lab', '2 с', true],
  ];
  return (
    <Card title="Параметры шлюза">
      {st.error ? <p className="mb-2 text-sm text-deny">{st.error}</p> : null}
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm">
        {rows.map(([k, v, mono]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className={`text-right text-ink ${mono ? MONO : ''}`}>{v}</dd></div>)}
      </dl>
      <p className="mt-3 text-xs text-faint">Таймауты бэкенд не принимает из интерфейса. Лимиты и пороги торговых правил настраиваются в разделе «Правила».</p>
    </Card>
  );
}

const DOT: Record<DiagStatus, string> = { idle: 'bg-line-strong', running: 'animate-pulse bg-steel', ok: 'bg-allow', fail: 'bg-deny' };
const DIAG: { id: DiagId; label: string }[] = [{ id: 'llm', label: 'LLM' }, { id: 'data', label: 'Биржа / источники данных' }, { id: 'ledger', label: 'БД (журнал решений)' }];
const LVL: Record<'INFO' | 'OK' | 'FAIL', string> = { INFO: 'text-muted', OK: 'text-allow', FAIL: 'text-deny' };

function Diagnostics() {
  const results = useDiagStore(s => s.results), log = useDiagStore(s => s.log), busy = useDiagStore(s => s.busy), clearLog = useDiagStore(s => s.clearLog);
  return (
    <Card title="Диагностика подключений">
      <div className="space-y-3">
        <PrimaryButton type="button" busy={busy} onClick={() => { void checkAll(); }}>Проверить связь: LLM / Биржа / БД</PrimaryButton>
        <ul className="space-y-2">
          {DIAG.map(d => {
            const r = results[d.id];
            return (
              <li key={d.id} className="flex items-start gap-3 rounded-md border border-line bg-card p-2.5">
                <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${DOT[r.status]}`} aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2 text-sm"><span className="font-medium text-ink">{d.label}</span><span className={`text-xs text-muted ${MONO}`}>{r.ms === null ? '— мс' : `${r.ms.toFixed(r.ms < 10 ? 1 : 0).replace('.', ',')} мс`}</span></div>
                  <p className="break-words text-xs text-muted"><span className="sr-only">{r.status}: </span>{r.message}</p>
                </div>
                <GhostButton type="button" disabled={busy} onClick={() => { void checkOne(d.id); }}>Проверить</GhostButton>
              </li>
            );
          })}
        </ul>
        <div>
          <div className="mb-1 flex items-center justify-between"><h3 className="text-xs font-medium text-muted">Диагностический лог</h3><GhostButton type="button" onClick={clearLog} disabled={!log.length}>Очистить</GhostButton></div>
          <div role="log" aria-label="Диагностический лог" className="h-56 overflow-y-auto rounded-md border border-line bg-card p-2 text-xs leading-relaxed">
            {log.length ? log.map(l => (
              <div key={l.id} className="flex gap-2"><time className={`shrink-0 text-faint ${MONO}`}>{new Date(l.ts).toLocaleTimeString('ru-RU', { hour12: false })}</time><span className={`w-9 shrink-0 ${LVL[l.level]}`}>{l.level}</span><span className="min-w-0 break-words text-ink">{l.text}</span></div>
            )) : <p className="text-muted">Запустите проверку: здесь появятся статус, задержка и сообщения каждого этапа.</p>}
          </div>
        </div>
      </div>
    </Card>
  );
}

export default function SettingsPage() {
  const { data, error, loading, reload } = useApi<SettingsResp>('/api/settings');
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <div className="space-y-4 lg:col-span-7">
        {error ? <p role="alert" className="rounded-md border border-deny/40 bg-deny/10 p-3 text-sm text-deny">{error}</p> : null}
        {data ? <LlmForm data={data} onSaved={reload} /> : loading ? <p className="text-sm text-muted">Загрузка настроек…</p> : null}
        <GatewayCard />
      </div>
      <div className="lg:col-span-5"><Diagnostics /></div>
    </div>
  );
}
