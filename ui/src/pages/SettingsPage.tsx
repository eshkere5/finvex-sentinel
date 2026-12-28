import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, useApi } from '../lib/api';
import { checkAll, checkOne } from '../lib/diagnostics';
import { errMsg } from '../lib/timedApi';
import { useDiagStore, type DiagId, type DiagStatus } from '../store/useDiagStore';
import type { ExecutionConnectionsResp, LlmPublic, SettingsResp, StateResp } from '../types/gateway';
import { Card, Field, GhostButton, PrimaryButton, Select, TextInput } from '../components/ui/form';
import { NoticeCard, PassportCard } from '../components/settings/OwnerCards';
import { Icon } from '../components/ui/Icon';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { readDensity, saveDensity, type Density } from '../lib/density';
import { publicMarket, VENUES, symbolOnVenue } from '../lib/marketVenues';
import { useTerminalStore } from '../store/useTerminalStore';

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
        {err ? <p ref={errorRef} tabIndex={-1} role="alert" className="fx-note bg-deny/10 text-sm text-deny outline-none">✕ {err}</p> : null}
        {ok ? <p role="status" className="text-sm text-allow">{ok}</p> : null}
        <PrimaryButton type="submit" busy={busy}>Сохранить</PrimaryButton>
      </form>
    </Card>
  );
}

function GatewayCard() {
  const st = useApi<StateResp>('/api/state');
  const rows: [string, string, boolean][] = [
    ['Режим данных', publicMarket ? 'публичные данные' : st.data ? (st.data.demo ? 'демо (синтетические данные)' : 'рабочие источники') : '—', false],
    ['Передача заявок брокеру', st.data ? (st.data.execution.enabled ? 'включена' : 'выключена') : '—', false],
    ...(publicMarket ? [['Ввод ключей', 'песочница, порт 8781', false] as [string, string, boolean]] : []),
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
              <li key={d.id} className="flex items-start gap-3 py-1.5">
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
          <div role="log" aria-label="Диагностический лог" className="fx-note h-56 overflow-y-auto text-xs leading-relaxed">
            {log.length ? log.map(l => (
              <div key={l.id} className="flex gap-2"><time className={`shrink-0 text-faint ${MONO}`}>{new Date(l.ts).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour12: false })}</time><span className={`w-9 shrink-0 ${LVL[l.level]}`}>{l.level}</span><span className="min-w-0 break-words text-ink">{l.text}</span></div>
            )) : <p className="text-muted">Проверок ещё не было.</p>}
          </div>
        </div>
      </div>
    </Card>
  );
}

function ExecutionConnectionsCard() {
  const conns = useApi<ExecutionConnectionsResp>('/api/execution-connections', 5000);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [bybit, setBybit] = useState({ api_key: '', api_secret: '', category: 'spot' });
  const [tinkoff, setTinkoff] = useState({ token: '' });

  const save = async (provider: string) => {
    setBusy(provider); setErr(null); setMsg(null);
    try {
      const body = provider === 'bybit_testnet'
        ? { provider, ...bybit, enabled: true }
        : { provider, ...tinkoff, enabled: true };
      await api('/api/execution-connections', { method: 'PUT', body });
      if (provider === 'bybit_testnet') setBybit({ api_key: '', api_secret: '', category: bybit.category });
      else setTinkoff({ token: '' });
      setMsg(`${nameOf(provider)}: сохранено`);
      conns.reload();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(null); }
  };

  const test = async (provider: string) => {
    setBusy(`test:${provider}`); setErr(null); setMsg(null);
    try {
      const res = await api<{ ok: boolean; message: string }>('/api/execution-connections/test', {
        method: 'POST', body: { provider },
      });
      setMsg(`${nameOf(provider)}: ${res.message}`);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(null); }
  };

  const toggle = async (provider: string, enabled: boolean) => {
    setBusy(`${enabled ? 'on' : 'off'}:${provider}`); setErr(null); setMsg(null);
    try {
      await api('/api/execution-connections', { method: 'PUT', body: { provider, enabled } });
      setMsg(enabled ? 'Подключение включено' : 'Подключение отключено');
      conns.reload();
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(null); }
  };

  const rows = conns.data?.items ?? [];
  const nameOf = (provider: string) => rows.find(r => r.provider === provider)?.label ?? provider;
  const ex = conns.data?.execution;
  return (
    <Card title="Биржи исполнения">
      <div className="mb-5 flex flex-wrap items-center gap-2 text-[13px]">
        <span className="text-muted">Отправка заявок:</span>
        <span className="text-ink">{ex?.enabled ? 'включена' : 'выключена'}</span>
        {ex?.stage5_active ? (
          <span className="fx-tag bg-revise/15 text-revise">
            Работает бумажный контур. Для тестовых бирж запустите Finvex с флагом --sandbox
          </span>
        ) : null}
      </div>
      {conns.error ? <p className="mb-3 text-sm text-deny">{conns.error}</p> : null}
      {conns.loading && !conns.data ? <p className="text-sm text-muted">Загрузка подключений…</p> : null}
      {err ? <p role="alert" className="mb-3 text-sm text-deny">{err}</p> : null}
      {msg ? <p role="status" className="mb-3 text-sm text-muted">{msg}</p> : null}
      <div className="space-y-9">
        {rows.map(row => {
          const isBybit = row.provider === 'bybit_testnet';
          const paper = row.provider === 'paper';
          const configured = row.configured;
          return (
            <section key={row.provider} data-connection={row.provider}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3.5">
                  <span className="fx-mod-icon" data-state={row.enabled ? undefined : 'off'}><Icon name="link" size={16} /></span>
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-ink">{row.label}</div>
                    <div className="text-xs text-muted">
                      {paper ? 'Имитация по реальным ценам, без ключа' : isBybit ? 'Тестовая сеть, без реальных денег' : 'Песочница, без реальных денег'}{configured && row.key_hint ? ` · ключ ${row.key_hint}` : ''}
                    </div>
                  </div>
                </div>
                <span className={`fx-tag ${row.enabled ? 'bg-allow/15 text-allow' : 'text-muted'}`}>
                  {row.enabled ? 'подключено' : paper ? 'выключен' : configured ? 'ключ сохранён' : 'нет ключа'}
                </span>
              </div>
              {paper ? null : <div className="grid gap-3 sm:grid-cols-2">
                {isBybit ? (
                  <>
                    <Field label="API key" hint={configured ? 'Оставьте пустым, чтобы не менять' : 'Ключ создаётся на testnet.bybit.com'}>
                      <TextInput type="password" autoComplete="new-password" value={bybit.api_key}
                        onChange={e => setBybit(f => ({ ...f, api_key: e.target.value }))} />
                    </Field>
                    <Field label="API secret">
                      <TextInput type="password" autoComplete="new-password" value={bybit.api_secret}
                        onChange={e => setBybit(f => ({ ...f, api_secret: e.target.value }))} />
                    </Field>
                    <Field label="Категория">
                      <Select value={bybit.category} onChange={e => setBybit(f => ({ ...f, category: e.target.value }))}>
                        <option value="spot">spot</option>
                        <option value="linear">linear</option>
                      </Select>
                    </Field>
                  </>
                ) : (
                  <Field label="Sandbox token" hint={configured ? 'Оставьте пустым, чтобы не менять' : 'Токен песочницы, не боевой'}>
                    <TextInput type="password" autoComplete="new-password" value={tinkoff.token}
                      onChange={e => setTinkoff({ token: e.target.value })} />
                  </Field>
                )}
              </div>}
              <div className="mt-3 flex flex-wrap gap-2">
                {paper ? null : <PrimaryButton type="button" busy={busy === row.provider} onClick={() => { void save(row.provider); }}>
                  Сохранить
                </PrimaryButton>}
                <GhostButton type="button" disabled={!configured || busy === `test:${row.provider}`}
                  onClick={() => { void test(row.provider); }}>
                  Проверить
                </GhostButton>
                {row.enabled ? (
                  <GhostButton type="button" disabled={busy === `off:${row.provider}`}
                    onClick={() => { void toggle(row.provider, false); }}>
                    Отключить
                  </GhostButton>
                ) : configured ? (
                  <GhostButton type="button" disabled={busy === `on:${row.provider}`}
                    onClick={() => { void toggle(row.provider, true); }}>
                    Включить
                  </GhostButton>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-faint">
        Ключи вводятся только здесь, хранятся зашифрованными на этом компьютере и обратно в браузер не попадают.
      </p>
    </Card>
  );
}

function DensityCard() {
  const [density, setDensity] = useState<Density>(() => readDensity());
  return (
    <Card title="Плотность интерфейса">
      <SegmentedControl<Density>
        label="Плотность интерфейса"
        value={density}
        options={[
          { value: 'compact', label: 'Компактно' },
          { value: 'comfortable', label: 'Обычно' },
          { value: 'terminal', label: 'Терминал' },
        ]}
        onChange={value => { setDensity(value); saveDensity(value); }}
      />
    </Card>
  );
}

/** Указание автора и ссылка обязательны по условиям Lightweight Charts, раз логотип на графике выключен. */
function ChartCredit() {
  return (
    <p className="text-xs text-faint">
      Графики: <a className="underline underline-offset-2 hover:text-ink" href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts</a>, © 2026 TradingView, Inc.
    </p>
  );
}

export default function SettingsPage() {
  const { data, error, loading, reload } = useApi<SettingsResp>(publicMarket ? null : '/api/settings');
  if (publicMarket) return <div className="fx-split" data-even>
    <Card title="Биржевые данные">
      {VENUES.map(v => <a key={v.id} href="#terminal" className="fx-row -mx-3 flex min-h-14 items-center gap-3.5 px-3" onClick={() => {
        const store = useTerminalStore.getState();
        store.setSymbol(symbolOnVenue(store.symbol,v.id),v.id);
      }}>
        <span className="fx-mod-icon"><Icon name="activity" size={16} /></span>
        <span className="flex-1 text-sm font-medium text-ink">{v.name}</span>
        <span className="text-right text-sm text-muted">{v.id === 'moex' ? 'ISS · задержка 15 мин' : 'Спот · WebSocket и REST'}</span>
      </a>)}
    </Card>
    <div className="min-w-0 space-y-9"><GatewayCard /><DensityCard /><ChartCredit /></div>
  </div>;
  return (
    <div className="fx-split" data-even>
      <div className="min-w-0 space-y-11">
        {error ? <p role="alert" className="fx-note bg-deny/10 text-sm text-deny">{error}</p> : null}
        <ExecutionConnectionsCard />
        {data ? <LlmForm data={data} onSaved={reload} /> : loading ? <p className="text-sm text-muted">Загрузка настроек…</p> : null}
      </div>
      <div className="min-w-0 space-y-11"><Diagnostics /><NoticeCard /><PassportCard /><GatewayCard /><DensityCard /><ChartCredit /></div>
    </div>
  );
}
