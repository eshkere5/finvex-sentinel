import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { getToken, useApi } from '../../lib/api';
import { errMsg, timedApi } from '../../lib/timedApi';
import { useLabStore } from '../../store/useLabStore';
import type { AgentLite, ChatResp, StateResp } from '../../types/gateway';
import { LabConfirmDialog, type LabConfirmSpec } from './LabConfirmDialog';
import { GhostButton, Select } from '../ui/form';
import { Icon, type IconName } from '../ui/Icon';

const MONO = 'font-mono tabular-nums';

const SUGGESTIONS: { id: string; title: string; text: string; icon: IconName }[] = [
  { id: 'facts', title: 'Проверить факты', icon: 'shield',
    text: 'Проверь факты по SBER: цена, изменение за день, RSI и волатильность. Скажи, чему можно верить.' },
  { id: 'sandbox', title: 'Прогнать в песочнице', icon: 'play',
    text: 'Прогони GAZP через песочницу Finvex Sentinel в режиме analyst и покажи вердикт с причинами.' },
  { id: 'system', title: 'Состояние системы', icon: 'modules',
    text: 'Покажи состояние Finvex Sentinel: включённые модули, агентов и последние вердикты.' },
];

const TOOL_META: Record<string, { label: string; icon: IconName }> = {
  finvex_snapshot: { label: 'Состояние Finvex Sentinel', icon: 'modules' },
  finvex_simulate: { label: 'Песочница', icon: 'play' },
  finvex_verify: { label: 'Проверка фактов', icon: 'shield' },
};

const CAPABILITIES: { icon: IconName; title: string; text: string }[] = [
  { icon: 'modules', title: 'Видит систему', text: 'Модули, агенты, журнал вердиктов и монитор.' },
  { icon: 'play', title: 'Проводит прогон', text: 'Запускает решение через защитный слой в песочнице.' },
  { icon: 'shield', title: 'Проверяет факты', text: 'Сверяет цену, RSI и волатильность с рынком.' },
];

export default function ChatTab() {
  const form = useLabStore(s => s.chatForm);
  const patch = useLabStore(s => s.patchChat);
  const log = useLabStore(s => s.chatLog);
  const push = useLabStore(s => s.pushChat);
  const busy = useLabStore(s => s.chatBusy);
  const setBusy = useLabStore(s => s.setChatBusy);
  const error = useLabStore(s => s.chatError);
  const setError = useLabStore(s => s.setChatError);
  const last = useLabStore(s => s.chatLast);
  const setLast = useLabStore(s => s.setChatLast);
  const sid = useLabStore(s => s.chatSid);
  const clear = useLabStore(s => s.clearChat);
  const agents = useApi<{ items: AgentLite[] }>('/api/agents');
  const state = useApi<StateResp>('/api/state');
  const endRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const sendTrigger = useRef<HTMLElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [pending, setPending] = useState<{ body: { text: string; sid: string; agent?: string }; spec: LabConfirmSpec } | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [log.length, busy]);

  useEffect(() => {
    if (pending) cancelRef.current?.focus();
  }, [pending]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pending]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const cancel = () => {
    setPending(null);
    requestAnimationFrame(() => sendTrigger.current?.focus());
  };

  const prepare = (trigger: HTMLElement | null) => {
    const text = form.text.trim();
    if (!text || busy) return;
    sendTrigger.current = trigger;
    const target = (agents.data?.items ?? []).find(a => a.id === form.agent);
    const model = state.data?.llm.model;
    setPending({
      body: { text, sid, ...(form.agent ? { agent: form.agent } : {}) },
      spec: {
        title: target ? `Отправить вопрос агенту «${target.name}»?` : 'Отправить вопрос аналитику?',
        body: text.length > 180 ? `${text.slice(0, 180)}…` : text,
        cost: target
          ? `Вызов агента «${target.name}» (${target.kind}); расход и лимиты — на стороне агента.`
          : `LLM-запрос к модели ${model ?? 'из Настроек'}; стоимость по тарифу провайдера, точная цена API не отдаёт.`,
        confirmLabel: 'Отправить',
      },
    });
  };

  const execute = async () => {
    if (!pending || busy) return;
    const { body, text } = { body: pending.body, text: pending.body.text };
    setError(null);
    setBusy(true);
    push({ role: 'user', text, images: [] });
    patch({ text: '' });
    try {
      const r = await timedApi<ChatResp>('/api/chat', { method: 'POST', body });
      push({ role: 'bot', text: r.data.answer, images: r.data.images, via: r.data.via, note: r.data.note, tools: r.data.tools });
      setLast({ resp: r.data, ms: r.ms });
      setPending(null);
    } catch (err) {
      setError(errMsg(err));
      setPending(null);
    } finally {
      setBusy(false);
      areaRef.current?.focus();
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    prepare((e.nativeEvent as SubmitEvent).submitter as HTMLElement | null);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      prepare(areaRef.current);
    }
  };

  const token = encodeURIComponent(getToken());
  const chosen = (agents.data?.items ?? []).find(a => a.id === form.agent);
  const partner = chosen ? chosen.name : 'Аналитик Finvex Sentinel';
  const online = !!state.data?.chat && !chosen;
  const unavailable = state.data && !state.data.chat ? `Чат недоступен: ${state.data.chat_note || 'не настроен'}.` : null;
  const needKey = state.data && state.data.chat && !state.data.llm.has_key && !form.agent;
  const canSend = !!form.text.trim() && !busy && !unavailable;

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
      <section aria-label="Диалог с аналитиком" className="flex min-h-[560px] flex-col overflow-hidden rounded-lg border border-line bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3.5 md:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line bg-raised text-steel">
              <Icon name={chosen ? 'agents' : 'chat'} size={18} />
              <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-card ${online ? 'bg-allow' : 'bg-faint'}`} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-ink">{partner}</h2>
                {!chosen ? <span className="rounded-sm border border-line px-1.5 py-0.5 text-[10px] text-faint">{state.data?.demo ? 'демо' : 'Finvex Sentinel'}</span> : null}
              </div>
              <p className="truncate text-xs text-muted">
                {chosen ? `Агент · ${chosen.kind}` : online ? 'Подключён к системе · песочница и проверка фактов' : 'Подключение к аналитику недоступно'}
              </p>
            </div>
          </div>
          <GhostButton type="button" onClick={clear} disabled={busy || !log.length} className="inline-flex shrink-0 items-center gap-1.5">
            <Icon name="plus" size={13} />Новый диалог
          </GhostButton>
        </header>

        <div className="h-[min(58vh,620px)] min-h-[360px] flex-1 overflow-y-auto px-4 py-5 md:px-6" role="log" aria-live="polite" aria-label="Сообщения">
          {!log.length ? (
            <div className="mx-auto flex min-h-[320px] max-w-[600px] flex-col justify-center py-4">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-full border border-line bg-raised text-steel">
                <Icon name="chat" size={21} />
              </div>
              <h2 className="mt-4 text-center text-lg font-semibold text-ink">Чем помочь?</h2>
              <p className="mx-auto mt-1 max-w-[460px] text-center text-sm leading-relaxed text-muted">
                Спросите про рынок, проверьте числовые факты или прогоните решение через песочницу — без записи в рабочий журнал.
              </p>
              <div className="mt-5 grid gap-2 sm:grid-cols-3">
                {SUGGESTIONS.map(s => (
                  <button key={s.id} type="button" data-analyst-prompt={s.id}
                    onClick={() => { patch({ text: s.text }); requestAnimationFrame(() => areaRef.current?.focus()); }}
                    className="group rounded-lg border border-line bg-raised/40 p-3 text-left transition-colors hover:border-steel-600 hover:bg-raised">
                    <span className="flex items-center gap-2 text-[11px] font-semibold text-ink">
                      <span className="grid h-6 w-6 place-items-center rounded-sm border border-line bg-card text-steel"><Icon name={s.icon} size={12} /></span>
                      {s.title}
                    </span>
                    <span className="mt-2 block text-[11px] leading-relaxed text-muted">{s.text}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {log.map(m => (
                <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  {m.role === 'user' ? (
                    <div className="max-w-[82%] rounded-lg rounded-br-sm bg-steel-soft px-4 py-3 text-sm leading-relaxed text-ink">
                      <p className="whitespace-pre-wrap break-words">{m.text}</p>
                    </div>
                  ) : (
                    <div className="flex max-w-[88%] gap-3">
                      <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line bg-raised text-steel">
                        <Icon name={m.via === 'agent' ? 'agents' : 'chat'} size={14} />
                      </div>
                      <div className="min-w-0">
                        <div className="mb-1 flex items-center gap-2 text-[11px] text-faint">
                          <span className="font-medium text-muted">{m.via === 'agent' ? 'Агент' : 'Аналитик Finvex Sentinel'}</span>
                          <span>·</span>
                          <span>{m.via === 'agent' ? 'внешний ответ' : 'Finvex Sentinel'}</span>
                        </div>
                        <div className="rounded-lg rounded-tl-sm border border-line bg-raised px-4 py-3 text-sm leading-relaxed text-ink">
                          <p className="whitespace-pre-wrap break-words">{m.text}</p>
                          {m.images.map(name => (
                            <img key={name} className="mt-3 max-w-full rounded-md border border-line" alt="График из ответа аналитика" src={`/api/chart?sid=${encodeURIComponent(sid)}&name=${encodeURIComponent(name)}&t=${token}`} />
                          ))}
                          {m.note ? <p className="mt-2 text-xs text-muted">{m.note}</p> : null}
                          {m.tools?.length ? (
                            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-line pt-3">
                              {m.tools.map((t, i) => {
                                const meta = TOOL_META[t.name] ?? { label: t.name, icon: 'code' as IconName };
                                return (
                                  <span key={`${m.id}-${t.name}-${i}`} data-chat-tool={t.name}
                                    className={`inline-flex max-w-full items-center gap-1.5 rounded-sm border px-2 py-1 text-[11px] ${t.ok ? 'border-line text-muted' : 'border-deny/40 text-deny'}`}>
                                    <Icon name={meta.icon} size={11} className="shrink-0" />
                                    <span className="shrink-0 text-ink">{meta.label}</span>
                                    {t.detail ? <span className="truncate text-faint">{t.detail}</span> : null}
                                  </span>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {busy ? (
                <div className="flex justify-start" role="status">
                  <div className="flex gap-3">
                    <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line bg-raised text-steel">
                      <Icon name="chat" size={14} />
                    </div>
                    <div className="rounded-lg rounded-tl-sm border border-line bg-raised px-4 py-3 text-sm text-muted">
                      {partner} готовит ответ…
                    </div>
                  </div>
                </div>
              ) : null}
              <div ref={endRef} />
            </div>
          )}
        </div>

        <form onSubmit={onSubmit} autoComplete="off" className="border-t border-line bg-card p-3 md:p-4">
          {error ? (
            <p ref={errorRef} tabIndex={-1} role="alert" data-lab-error className="mb-3 rounded-md border border-deny bg-deny/10 px-3 py-2 text-sm text-deny outline-none">
              ✕ Ответ не получен: {error}
            </p>
          ) : null}
          {unavailable ? <p className="mb-3 rounded-md border border-revise/40 bg-revise/10 px-3 py-2 text-sm text-revise">▲ {unavailable}</p> : null}
          {needKey ? (
            <p className="mb-3 rounded-md border border-revise/40 bg-revise/10 px-3 py-2 text-sm text-revise">
              ▲ Нужен ключ LLM: добавьте его в разделе <a className="underline" href="#settings">«Настройки»</a>.
            </p>
          ) : null}
          <div className="rounded-lg border border-control bg-raised transition-colors focus-within:border-steel focus-within:shadow-focus">
            <label>
              <span className="sr-only">Сообщение аналитику</span>
              <textarea
                ref={areaRef}
                rows={2}
                maxLength={2000}
                value={form.text}
                onKeyDown={onKey}
                onChange={e => patch({ text: e.target.value })}
                placeholder="Спросите аналитика…"
                className="block min-h-[66px] w-full resize-none bg-transparent px-3.5 py-3 text-sm text-ink outline-none placeholder:text-ink0"
              />
            </label>
            <div className="flex items-center justify-between gap-3 border-t border-line px-3 py-2">
              <span className="text-[11px] text-faint">Enter — отправить · Shift+Enter — новая строка</span>
              <button type="submit" disabled={!canSend}
                className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-sm border border-steel bg-steel px-3.5 text-[13px] font-semibold text-canvas hover:bg-steel-300 disabled:cursor-not-allowed disabled:opacity-40">
                {busy ? 'Отправляю…' : 'Отправить'}<Icon name="arrow-up" size={13} />
              </button>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-faint">
            <span>{state.data?.llm.model ? `Модель: ${state.data.llm.model}` : 'Модель из «Настроек»'}</span>
            <span>Перед отправкой — подтверждение запроса</span>
          </div>
          {pending ? (
            <div className="mt-3">
              <LabConfirmDialog action="chat" spec={pending.spec} busy={busy} cancelRef={cancelRef} onCancel={cancel} onConfirm={() => void execute()} />
            </div>
          ) : null}
        </form>
      </section>

      <aside className="space-y-4">
        <section className="rounded-lg border border-line bg-card p-4">
          <h3 className="text-xs font-semibold text-ink">Аналитик умеет</h3>
          <ul className="mt-3 space-y-3">
            {CAPABILITIES.map(c => (
              <li key={c.title} className="flex gap-2.5">
                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-sm border border-line bg-raised text-steel"><Icon name={c.icon} size={12} /></span>
                <span className="min-w-0">
                  <span className="block text-xs text-ink">{c.title}</span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-muted">{c.text}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-lg border border-line bg-card p-4">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-ink">Собеседник</span>
            <Select value={form.agent} onChange={e => patch({ agent: e.target.value })} disabled={busy}>
              <option value="">Аналитик Finvex Sentinel</option>
              {(agents.data?.items ?? []).filter(a => !a.revoked).map(a => (
                <option key={a.id} value={a.id}>{a.name} ({a.kind})</option>
              ))}
            </Select>
          </label>
          <p className="mt-2 text-[11px] leading-relaxed text-muted">
            Агент-нейросеть отвечает сам; остальные обсуждения ведёт аналитик Finvex Sentinel. Выбор действует со следующего сообщения.
          </p>
          {agents.error && !agents.data ? <p className="mt-2 text-xs text-revise">▲ Список агентов не загружен: {agents.error}</p> : null}
        </section>

        {last ? (
          <section className="rounded-lg border border-line bg-card p-4">
            <h3 className="text-xs font-semibold text-ink">Последний запрос</h3>
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex items-baseline justify-between gap-2"><dt className="text-muted">Ответ</dt><dd className={`text-ink ${MONO}`}>{last.ms.toFixed(0)} мс</dd></div>
              <div className="flex items-baseline justify-between gap-2"><dt className="text-muted">Источник</dt><dd className="text-ink">{last.resp.via === 'agent' ? 'агент' : last.resp.via === 'analyst' ? 'аналитик' : '—'}</dd></div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="shrink-0 text-muted">Инструменты</dt>
                <dd className="text-right text-ink">{last.resp.tools?.length ? last.resp.tools.map(t => TOOL_META[t.name]?.label ?? t.name).join(' · ') : '—'}</dd>
              </div>
            </dl>
          </section>
        ) : null}
      </aside>
    </div>
  );
}
