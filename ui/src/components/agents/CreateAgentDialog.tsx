import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { errMsg } from '../../lib/timedApi';
import { Field, GhostButton, PrimaryButton, Select, TextInput } from '../ui/form';

type AgentKind = 'external' | 'llm' | 'http';
type AgentMode = 'shadow' | 'enforce';
type Profile = 'minimal' | 'standard' | 'full';

interface CreatedAgent {
  agent: { id: string; name: string };
  key: string | null;
}

export function CreateAgentDialog({
  open, onClose, onCreated,
}: { open: boolean; onClose: () => void; onCreated: (key: string | null) => void }) {
  const [kind, setKind] = useState<AgentKind>('external');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<AgentMode>('shadow');
  const [profile, setProfile] = useState<Profile>('standard');
  const [quota, setQuota] = useState('500');
  const [prompt, setPrompt] = useState('');
  const [symbols, setSymbols] = useState('SBER');
  const [url, setUrl] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedAgent | null>(null);
  const [copied, setCopied] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setCreated(null); setErr(null); setCopied(false);
      requestAnimationFrame(() => firstRef.current?.focus());
    }
  }, [open]);

  if (!open) return null;

  const close = () => { if (!busy) onClose(); };

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const body: Record<string, unknown> = {
        name: name.trim(), kind, mode, context_profile: profile,
        call_quota: Number(quota) || 500,
      };
      if (kind === 'llm') {
        body.api_key = apiKey.trim();
        body.config = {
          system_prompt: prompt.trim(), symbols: symbols.trim(),
          ...(baseUrl.trim() ? { base_url: baseUrl.trim() } : {}),
          ...(model.trim() ? { model: model.trim() } : {}),
        };
      } else if (kind === 'http') {
        body.api_key = apiKey.trim();
        body.config = { url: url.trim(), system_prompt: prompt.trim(), symbols: symbols.trim() };
      }
      const result = await api<CreatedAgent>('/api/agents', { method: 'POST', body });
      setCreated(result);
      onCreated(result.key);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!created?.key) return;
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setErr('Ключ не скопирован, выделите его вручную');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="create-agent-title">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-auto rounded-xl bg-card p-6 shadow-2xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 id="create-agent-title" className="text-[15px] font-semibold text-ink">Подключить агента</h2>
            <p className="mt-1 text-xs text-muted">
              {kind === 'external'
                ? 'Агент работает вне Finvex и получает собственный ключ fvx_ для входа через API.'
                : kind === 'llm'
                  ? 'Finvex будет сам вызывать модель; ключ можно задать здесь или использовать общий LLM из настроек.'
                  : 'Finvex будет вызывать ваш HTTP-сервис и передавать ему проверенный контекст.'}
            </p>
          </div>
          <GhostButton type="button" onClick={close} disabled={busy}>Закрыть</GhostButton>
        </div>

        {created ? (
          <div className="space-y-4">
            <div className="fx-note bg-allow/10 text-sm text-ink">
              Агент <b>{created.agent.name}</b> создан.
            </div>
            {created.key ? (
              <>
                <div>
                  <div className="mb-1 text-xs text-muted">Ключ агента, показывается один раз</div>
                  <div className="flex flex-wrap items-center gap-2 rounded-lg bg-raised p-3">
                    <code className="min-w-0 flex-1 break-all font-mono text-xs text-ink">{created.key}</code>
                    <GhostButton type="button" onClick={() => { void copy(); }}>
                      {copied ? 'Скопировано' : 'Копировать'}
                    </GhostButton>
                  </div>
                  <p className="mt-2 text-xs text-faint">Сохраните его в своём боте. Для замены есть перевыпуск.</p>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted">Finvex будет вызывать этого агента сам; внешний ключ не требуется.</p>
            )}
            <div className="flex justify-end">
              <PrimaryButton type="button" onClick={close}>Готово</PrimaryButton>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Имя агента">
                <TextInput ref={firstRef} value={name} onChange={e => setName(e.target.value)} placeholder="Например, SBER momentum" />
              </Field>
              <Field label="Тип подключения">
                <Select value={kind} onChange={e => setKind(e.target.value as AgentKind)}>
                  <option value="external">Внешний бот (свой процесс)</option>
                  <option value="llm">LLM: Finvex вызывает модель</option>
                  <option value="http">HTTP-агент: Finvex вызывает сервис</option>
                </Select>
              </Field>
              <Field label="Режим">
                <Select value={mode} onChange={e => setMode(e.target.value as AgentMode)}>
                  <option value="shadow">Проверка без отправки</option>
                  <option value="enforce">Разрешённые заявки исполняются</option>
                </Select>
              </Field>
              <Field label="Профиль контекста">
                <Select value={profile} onChange={e => setProfile(e.target.value as Profile)}>
                  <option value="minimal">Минимальный</option>
                  <option value="standard">Обычный</option>
                  <option value="full">Полный</option>
                </Select>
              </Field>
              <Field label="Суточная/общая квота вызовов">
                <TextInput type="number" min={1} value={quota} onChange={e => setQuota(e.target.value)} />
              </Field>
              {kind !== 'external' ? (
                <Field label="Символы" hint="Через запятую; агент будет работать только с ними">
                  <TextInput value={symbols} onChange={e => setSymbols(e.target.value)} placeholder="SBER, GAZP" />
                </Field>
              ) : null}
            </div>

            {kind === 'llm' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Свой base URL модели" hint="Пусто — использовать общий LLM из настроек">
                  <TextInput value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
                </Field>
                <Field label="Модель" hint="Нужна, если указан свой base URL">
                  <TextInput value={model} onChange={e => setModel(e.target.value)} placeholder="model-id" />
                </Field>
              </div>
            ) : null}

            {kind === 'http' ? (
              <Field label="URL агента" hint="Сервис должен принимать JSON и возвращать JSON-решение">
                <TextInput value={url} onChange={e => setUrl(e.target.value)} placeholder="https://bot.example.com/decide" />
              </Field>
            ) : null}

            {kind !== 'external' ? (
              <>
                <Field label={kind === 'llm' ? 'Промпт агента' : 'Инструкция агенту'} hint={kind === 'llm' ? 'Обязательно: роль и рамки' : 'Передаётся в HTTP-сервис как instructions'}>
                  <textarea
                    value={prompt} onChange={e => setPrompt(e.target.value)} rows={4}
                    className="fx-field w-full px-3 py-2 text-sm text-ink outline-none focus-visible:border-steel focus-visible:shadow-focus"
                  />
                </Field>
                <Field label="API-ключ модели/сервиса" hint={kind === 'llm' ? 'Необязательно, если общий LLM уже настроен' : 'Необязательно; уйдёт в заголовке Authorization'}>
                  <TextInput type="password" autoComplete="new-password" value={apiKey} onChange={e => setApiKey(e.target.value)} />
                </Field>
              </>
            ) : null}

            {err ? <p role="alert" className="text-sm text-deny">{err}</p> : null}
            <div className="flex justify-end gap-2">
              <GhostButton type="button" onClick={close} disabled={busy}>Отмена</GhostButton>
              <PrimaryButton type="button" busy={busy} disabled={!name.trim()} onClick={() => { void submit(); }}>
                Создать агента
              </PrimaryButton>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
