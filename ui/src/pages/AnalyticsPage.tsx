import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useApi, type ApiState } from '../lib/api';
import { Stat } from '../components/ui/Stat';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../components/ui/Table';
import { AnalyticsOverview } from '../components/analytics/Overview';
import { publicMarket } from '../lib/marketVenues';

const MONO = 'font-mono tabular-nums';

interface WatchItem { symbol: string; exchange: string; names: string[] }
interface Settings {
  enabled: boolean; interval_sec: number; batch_size: number; max_small_calls: number; max_large_calls: number;
  relevance_threshold: number; max_age_hours: number; small_model: string; large_model: string; watchlist: WatchItem[];
}
interface RunReport { new?: number; duplicates?: number; too_old?: number; gated?: number; filtered?: number; analyzed?: number; pushed?: number; errors?: string[]; notes?: string[]; ms?: number; at?: string; skipped?: string }
interface Status { settings: Settings; counts: Record<string, number>; last_run: RunReport; ready?: boolean; llm: { has_key: boolean; model: string }; demo: boolean; db: { ok: boolean; schema: number } }
interface Source {
  id: string; title: string; url: string; kind: string; enabled: number; poll_sec: number; builtin: number;
  last_fetch_at: string | null; last_status: string | null; last_error: string | null; last_count: number; total_items: number;
  license?: string | null; terms_url?: string | null;
}
interface Analyst { sentiment: number; materiality: number; category: string; ttl_hours: number; summary: string; suggested_action: string }
interface BoardItem {
  id: number; source_id: string; title: string; url: string | null; published_at: string | null; fetched_at: string; stage: string;
  ticker: string | null; relevance: number | null; event_type: string | null; sentiment: number | null; facts: string[] | null;
  analyst: Analyst | null; pushed: number; error: string | null; gate_model?: string | null; analyst_model?: string | null;
}
interface BoardResp { items: BoardItem[]; counts?: Record<string, number> }

type Tab = 'overview' | 'board' | 'sources' | 'pipeline';
type View = 'large' | 'gated' | 'all' | 'dup';
type NewsKind = 'data' | 'loading' | 'outdated' | 'unavailable' | 'no-data' | 'zero';

const STAGE: Record<string, { label: string; glyph: string; cls: string }> = {
  new: { label: 'Ждёт малую модель', glyph: '○', cls: 'text-muted' },
  filtered: { label: 'Отсеяна', glyph: '○', cls: 'text-faint' },
  gated: { label: 'Прошла малую модель', glyph: '●', cls: 'text-steel-300' },
  analyzed: { label: 'Разобрана основной', glyph: '✓', cls: 'text-allow' },
  unsafe: { label: 'Команда в тексте', glyph: '✕', cls: 'text-deny' },
  dup: { label: 'Дубль', glyph: '○', cls: 'text-faint' },
  error: { label: 'Ошибка', glyph: '✕', cls: 'text-deny' },
};
const ACTION: Record<string, string> = { none: '—', watch: 'наблюдать', review_long: 'пересмотреть лонг', review_short: 'пересмотреть шорт' };
const CATEGORY: Record<string, string> = { rumor: 'слух', company: 'компания', earnings: 'отчётность', macro: 'макро', other: 'прочее' };

const fmtTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const fmtShort = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

const stampsOf = (values: (string | null | undefined)[]): number[] =>
  values.map(v => (v ? Date.parse(v) : NaN)).filter(Number.isFinite);

const rangeOf = (values: (string | null | undefined)[]): string => {
  const ts = stampsOf(values);
  if (!ts.length) return 'нет данных';
  const start = Math.min(...ts);
  const end = Math.max(...ts);
  const a = new Date(start);
  const b = new Date(end);
  const startText = a.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const endText = b.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return startText === endText ? startText : `${startText} – ${endText}`;
};

const latestOf = (values: (string | null | undefined)[]): string => {
  const ts = stampsOf(values);
  return ts.length ? new Date(Math.max(...ts)).toISOString() : '—';
};

const sumCounts = (counts: Record<string, number> | undefined): number =>
  Object.values(counts ?? {}).reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0);

const signed = (v: number | null): string => (v === null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}`);

function BlockMeta({ window, records, updated }: { window: string; records: number; updated: string }) {
  return (
    <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs leading-5">
      <div className="flex min-w-0 items-baseline gap-1.5"><dd className="min-w-0 text-muted">{window}</dd></div>
      <div className="flex items-baseline gap-1.5"><dt className="shrink-0 text-faint">Записей</dt><dd className={`text-muted ${MONO}`}>{records}</dd></div>
      <div className="flex items-baseline gap-1.5"><dt className="shrink-0 text-faint">Обновлено</dt><dd className="text-muted">{updated}</dd></div>
    </dl>
  );
}

function NewsNotice({ kind, error }: { kind: Exclude<NewsKind, 'data'>; error?: string | null }) {
  if (kind === 'loading') return <LoadingState compact title="Загрузка новостного контура…" />;
  if (kind === 'outdated') {
    return (
      <div data-news-state="outdated">
        <ErrorState compact title="Новостной API недоступен" description="Маршрут отсутствует; данные не запрашивались." />
      </div>
    );
  }
  if (kind === 'unavailable') {
    return (
      <div data-news-state="unavailable">
        <ErrorState compact title="Источник недоступен" description={error ?? 'Новостной контур не ответил.'} />
      </div>
    );
  }
  if (kind === 'no-data') {
    return (
      <div data-news-state="no-data">
        <EmptyState compact icon="database" title="Нет данных" description="Источники ещё не опрашивались." />
      </div>
    );
  }
  return (
    <div data-news-state="zero">
      <EmptyState compact icon="analytics" title="0 новостей" description="Источники ответили, новых записей нет." />
    </div>
  );
}

function FullNewsState({ kind, error }: { kind: 'outdated' | 'unavailable'; error?: string | null }) {
  return (
    <div className="mx-auto max-w-[900px] space-y-4 py-8">
      <h2 className="text-[15px] font-semibold text-ink">Аналитика новостей</h2>
      <NewsNotice kind={kind} error={error} />
    </div>
  );
}

function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-10 shrink-0 border transition-colors disabled:opacity-40 ${on ? 'border-steel bg-steel/25' : 'border-control bg-raised'}`}
    >
      <span className={`absolute top-[2px] h-3 w-3 transition-[left,background-color] duration-hover ease-out ${on ? 'left-[22px] bg-steel' : 'left-[3px] bg-muted'}`} />
    </button>
  );
}

export default function AnalyticsPage() {
  const [tab, setTab] = useState<Tab>('overview');
  const newsOn = tab !== 'overview';
  const status = useApi<Status>(newsOn ? '/api/news/status' : null, 5000);
  const sources = useApi<{ items: Source[] }>(newsOn ? '/api/news/sources' : null, 10000);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [pendingRun, setPendingRun] = useState(false);
  const runTrigger = useRef<HTMLButtonElement | null>(null);
  const runCancel = useRef<HTMLButtonElement>(null);
  const runError = useRef<HTMLParagraphElement>(null);

  const st = status.data;
  const sourceItems = sources.data?.items ?? [];

  const run = async (fn: () => Promise<unknown>, ok: string): Promise<boolean> => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ kind: 'ok', text: ok });
      status.reload();
      sources.reload();
      return true;
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const toggle = (enabled: boolean) => run(() => api('/api/news/settings', { method: 'PUT', body: { enabled } }), enabled ? 'Конвейер включён' : 'Конвейер выключен');
  const runNow = () => run(async () => {
    const r = await api<RunReport>('/api/news/run', { method: 'POST', body: {} });
    if (r.skipped) throw new Error(r.skipped);
  }, 'Цикл выполнен');
  const confirmRun = async () => {
    const ok = await runNow();
    if (ok) setPendingRun(false);
  };
  const cancelRun = () => {
    setPendingRun(false);
    requestAnimationFrame(() => runTrigger.current?.focus());
  };

  useEffect(() => {
    if (pendingRun) runCancel.current?.focus();
  }, [pendingRun]);

  useEffect(() => {
    if (!pendingRun) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelRun();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingRun]);

  useEffect(() => {
    if (msg?.kind === 'err') runError.current?.focus();
  }, [msg]);

  if (publicMarket) return (
    <div className="space-y-5">
      <div className="fx-seg" role="group" aria-label="Раздел аналитики">
        {([['overview','Рынок'],['board','Заголовки'],['sources','Источники'],['pipeline','Конвейер']] as [Tab,string][]).map(([id,label]) =>
          <button key={id} data-analytics-tab={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      {tab === 'overview' ? <AnalyticsOverview /> : status.error || sources.error ?
        <FullNewsState kind="unavailable" error={status.error ?? sources.error} /> :
        !st || !sources.data ? <LoadingState compact title="Загрузка ленты…" /> :
        tab === 'board' ? <Board symbols={[]} threshold={st.settings.relevance_threshold} sources={sourceItems} /> :
        tab === 'sources' ? <Table minWidth={620} ariaLabel="Источники RSS"><TableHead><tr>
          {['Источник','Статус','Новых','Последний опрос','Ошибка'].map(s => <TableHeaderCell key={s}>{s}</TableHeaderCell>)}
        </tr></TableHead><TableBody>{sourceItems.map(s => <TableRow key={s.id}>
          <TableCell>{s.title}</TableCell><TableCell>{!s.enabled ? 'Выключен' : s.last_status === 'ok' ? 'Доступен' : s.last_error ? 'Нет ответа' : 'Ожидание'}</TableCell>
          <TableCell>{s.last_status === 'ok' ? s.last_count : '·'}</TableCell><TableCell>{s.last_fetch_at ? fmtTime(s.last_fetch_at) : '·'}</TableCell>
          <TableCell className="max-w-64 break-words text-revise">{s.last_error}</TableCell>
        </TableRow>)}</TableBody></Table> :
        <section className="space-y-2 text-sm text-muted">
          <h2 className="text-section text-ink">Обработка новостей</h2>
          <p>{st.settings.enabled ? 'Сбор RSS каждые 5 минут' : 'Сбор выключен'} · {st.last_run.at ? fmtTime(st.last_run.at) : 'Ещё не запускался'}</p>
          <p>Новых: {st.last_run.new ?? 0} · Повторов: {st.last_run.duplicates ?? 0} · Пропущено по возрасту: {st.last_run.too_old ?? 0}</p>
          <p>Оценка языковой моделью отключена</p>
          {st.last_run.errors?.map(e => <p className="text-revise" key={e}>{e}</p>)}
        </section>}
    </div>
  );
  if (tab === 'overview') {
    return (
      <div className="space-y-5">
        <div className="fx-seg" role="group" aria-label="Раздел аналитики">
          {([['overview', 'Оценки'], ['board', 'Борд заголовков'], ['sources', 'Источники'], ['pipeline', 'Конвейер']] as [Tab, string][]).map(([id, label]) => (
            <button key={id} type="button" data-analytics-tab={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
        <AnalyticsOverview />
      </div>
    );
  }
  if (status.errorStatus === 404 || sources.errorStatus === 404) {
    return <FullNewsState kind="outdated" error={status.error ?? sources.error} />;
  }
  if (status.error && !st) {
    return <FullNewsState kind="unavailable" error={status.error} />;
  }
  if (!st) return <div data-news-state="loading"><LoadingState compact title="Загрузка новостей…" /></div>;

  const c = st.counts;
  const total = sumCounts(c);
  const waiting = c.new ?? 0;
  const last = st.last_run;
  const polled = sourceItems.filter(s => s.last_fetch_at);
  const anyOk = sourceItems.some(s => s.last_status === 'ok');
  const allError = sourceItems.length > 0 && sourceItems.every(s => s.last_status === 'error');
  const availability: NewsKind =
    sources.error && !sources.data ? 'unavailable'
      : !sources.data ? 'loading'
        : !sourceItems.length || !polled.length ? 'no-data'
          : total === 0 && anyOk ? 'zero'
            : total === 0 && allError ? 'unavailable'
              : 'data';
  const statusWindow = last.at ? `цикл ${fmtTime(last.at)}` : 'нет запуска';

  return (
    <div className="space-y-6">
      {st.ready === false && !st.demo ? <p data-news-needs-key className="fx-note text-sm text-ink">Новости не собираются: нужен ключ языковой модели. <a className="text-steel-200 underline underline-offset-4" href="#settings">Подключить</a></p> : null}
      {tab === 'pipeline' ? <section aria-label="Состояние конвейера" className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex items-center gap-3">
            <Switch on={st.settings.enabled} onChange={v => void toggle(v)} label="Новостной конвейер" disabled={busy || st.demo} />
            <div>
              <div className="text-[15px] font-semibold text-ink">Новостной конвейер</div>
              <div className="text-xs text-muted">
                {st.demo ? 'Демо: лента из памяти, без сети и моделей' : st.settings.enabled ? `Включён, цикл каждые ${st.settings.interval_sec} с` : 'Выключен: сеть и модели не используются'}
              </div>
            </div>
          </div>
          <button
            type="button"
            data-network-action="run-news"
            className="fx-btn"
            disabled={busy || st.demo}
            onClick={e => {
              runTrigger.current = e.currentTarget;
              setPendingRun(true);
            }}
          >
            {busy ? 'Выполняю…' : 'Запустить цикл сейчас'}
          </button>
          <span className={`text-xs ${st.db.ok ? 'text-muted' : 'text-deny'}`}>{st.demo ? '● Данные в памяти, без SQLite' : st.db.ok ? `● База данных в порядке (схема ${st.db.schema})` : '✕ Проверка базы данных не пройдена'}</span>
          <span className="text-xs text-faint">LLM: {st.llm.has_key ? st.llm.model : 'ключ не задан'}</span>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-3">
          <Stat label="ждут малую модель" value={waiting} />
          <Stat label="отсеяны" value={c.filtered ?? 0} />
          <Stat label="прошли малую модель" value={(c.gated ?? 0) + (c.analyzed ?? 0)} />
          <Stat label="разобраны основной" value={c.analyzed ?? 0} />
          <Stat label="дубли" value={c.dup ?? 0} hint="Отсечены по хэшу текста и SimHash" />
          <Stat label="ошибки" value={c.error ?? 0} />
        </div>
        <BlockMeta window={statusWindow} records={total} updated={fmtTime(last.at)} />
        {availability !== 'data' ? <NewsNotice kind={availability} error={sources.error ?? status.error} /> : null}
        {!st.demo && !st.llm.has_key ? <p className="text-sm text-revise">▲ Ключ LLM не задан: ступени 1 и 2 не смогут отвечать. Добавьте его в «Настройках».</p> : null}
        {waiting > 0 && !st.settings.enabled ? <p className="text-xs text-muted">Есть {waiting} необработанных заголовков: они ждут включения конвейера.</p> : null}
        {last.at ? (
          <p className="text-xs text-muted">
            Последний цикл {fmtTime(last.at)}: новых {last.new ?? 0}, дублей {last.duplicates ?? 0}, прошли малую модель {last.gated ?? 0}, разобрано основной {last.analyzed ?? 0}, передано в правила {last.pushed ?? 0}
            {last.ms !== undefined ? `, ${last.ms} мс` : ''}.
          </p>
        ) : null}
        {(last.notes ?? []).map(n => <p key={n} className="text-xs text-revise">▲ {n}</p>)}
        {(last.errors ?? []).slice(0, 3).map(n => <p key={n} className="text-xs text-deny">✕ {n}</p>)}
        {msg ? (
          <p
            ref={msg.kind === 'err' ? runError : null}
            tabIndex={msg.kind === 'err' ? -1 : undefined}
            role={msg.kind === 'err' ? 'alert' : 'status'}
            data-news-error={msg.kind === 'err' ? 'run' : undefined}
            className={`text-sm outline-none ${msg.kind === 'err' ? 'text-deny' : 'text-allow'}`}
          >
            {msg.kind === 'err' ? '✕ ' : '✓ '}{msg.text}
          </p>
        ) : null}
      </section> : null}

      {pendingRun ? (
        <div role="alertdialog" aria-labelledby="run-t" aria-describedby="run-b run-c" data-news-confirm="run" className="fx-note bg-revise/10">
          <div id="run-t" className="text-sm font-semibold text-ink">Запустить цикл новостей?</div>
          <p id="run-b" className="mt-1 text-[13px] text-muted">
            Шлюз опросит включённые RSS-ленты и запустит малую и основную модели по настроенным лимитам. Это действие не создаёт заявок, но расходует сеть и LLM.
          </p>
          <p id="run-c" className="mt-1 text-xs text-muted">
            <span className="text-faint">Стоимость</span> сеть + до {st.settings.max_small_calls} вызовов малой модели
            {st.settings.max_large_calls > 0 ? ` и до ${st.settings.max_large_calls} вызовов основной` : '; основная модель отключена'}.
            Точная цена зависит от провайдера.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button ref={runCancel} type="button" data-news-confirm-action="cancel" className="fx-btn" onClick={cancelRun} disabled={busy}>Отмена</button>
            <button type="button" data-news-confirm-action="confirm" onClick={() => void confirmRun()} disabled={busy} className="min-h-[32px] rounded-full border border-revise bg-revise px-3 text-[13px] font-semibold text-canvas disabled:opacity-50">
              {busy ? 'Выполняю…' : 'Запустить цикл'}
            </button>
          </div>
        </div>
      ) : null}

      <div className="fx-seg" role="group" aria-label="Раздел аналитики">
        {([['overview', 'Оценки'], ['board', 'Борд заголовков'], ['sources', 'Источники'], ['pipeline', 'Конвейер']] as [Tab, string][]).map(([id, label]) => (
          <button key={id} type="button" data-analytics-tab={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>

      {tab === 'board' ? <Board symbols={st.settings.watchlist.map(w => w.symbol)} threshold={st.settings.relevance_threshold} sources={sourceItems} /> : null}
      {tab === 'sources' ? <Sources list={sources} /> : null}
      {tab === 'pipeline' ? <Pipeline settings={st.settings} lastRun={last} total={total} onSaved={() => { status.reload(); sources.reload(); }} /> : null}
    </div>
  );
}

function Board({ symbols, threshold, sources }: { symbols: string[]; threshold: number; sources: Source[] }) {
  const [view, setView] = useState<View>('all');
  const [symbol, setSymbol] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);
  const titleRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const board = useApi<BoardResp>(`/api/news/board?view=${view}&limit=150${symbol ? `&symbol=${symbol}` : ''}`, 5000);
  const items = board.data?.items ?? [];
  const sourceMap = useMemo(() => new Map(sources.map(s => [s.id, s.title])), [sources]);

  useEffect(() => setFocusIdx(0), [view, symbol]);
  useEffect(() => {
    if (focusIdx >= items.length) setFocusIdx(0);
  }, [items.length, focusIdx]);
  const views: [View, string][] = [['large', 'Прошли к основной модели'], ['gated', 'Прошли малую модель'], ['all', 'Все заголовки'], ['dup', 'Дубли']];
  const polled = sources.some(s => s.last_fetch_at);
  const anyOk = sources.some(s => s.last_status === 'ok');
  const boardTotal = sumCounts(board.data?.counts);
  const times = items.map(it => it.published_at ?? it.fetched_at);

  return (
    <section aria-label="Борд заголовков" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="fx-seg" role="group" aria-label="Выборка">
          {views.map(([id, label]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
        </div>
        <select aria-label="Тикер" className="fx-field" value={symbol} onChange={e => setSymbol(e.target.value)}>
          <option value="">Все тикеры</option>
          {symbols.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <BlockMeta window={rangeOf(times)} records={items.length} updated={items.length ? fmtTime(latestOf(items.map(it => it.fetched_at))) : '—'} />

      {board.errorStatus === 404 ? <NewsNotice kind="outdated" error={board.error} /> : null}
      {board.errorStatus !== 404 && board.error && !board.data ? <NewsNotice kind="unavailable" error={board.error} /> : null}
      {board.loading && !board.data ? <LoadingState compact title="Загрузка борда заголовков…" /> : null}
      {board.data && !items.length ? (
        boardTotal > 0 ? (
          <EmptyState compact icon="analytics" title="0 новостей в этой выборке" description="В других выборках записи есть." />
        ) : !polled ? (
          <EmptyState compact icon="database" title="Нет данных" description="Источники ещё не опрашивались." />
        ) : anyOk ? (
          <EmptyState compact icon="analytics" title="0 новостей" description="Источники ответили, записей нет." />
        ) : (
          <ErrorState compact title="Источник недоступен" description="Ни один источник не ответил." />
        )
      ) : null}
      {items.length ? (
        <Table
          maxHeight="clamp(420px,60vh,640px)"
          minWidth={980}
          className="table-fixed"
          ariaLabel="Борд новостей. Заголовок раскрывается клавишей Enter или пробелом."
          caption="Заголовки, источник, модель отбора, релевантность, тон и статус конвейера."
        >
          <colgroup>
            <col className="w-[104px]" />
            <col className="w-[142px]" />
            <col />
            <col className="w-[64px]" />
            <col className="w-[94px]" />
            <col className="w-[64px]" />
            <col className="w-[160px]" />
          </colgroup>
          <TableHead>
            <tr>
              <TableHeaderCell className="pl-2">Время</TableHeaderCell>
              <TableHeaderCell>Источник / модель</TableHeaderCell>
              <TableHeaderCell>Заголовок</TableHeaderCell>
              <TableHeaderCell>Тикер</TableHeaderCell>
              <TableHeaderCell className="text-right">Релевантность</TableHeaderCell>
              <TableHeaderCell className="text-right">Тон</TableHeaderCell>
              <TableHeaderCell className="pl-4">Статус</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {items.map((it, idx) => {
              const s = STAGE[it.stage] ?? STAGE.new;
              const sourceTitle = sourceMap.get(it.source_id) ?? it.source_id;
              const gateModel = it.gate_model || 'не указана';
              const analystModel = it.analyst_model || 'не указана';
              return (
                <TableRow key={it.id} className="align-top">
                  <TableCell className={`whitespace-nowrap py-2 pl-2 text-muted ${MONO}`}>{fmtShort(it.published_at ?? it.fetched_at)}</TableCell>
                  <TableCell className="py-2 pr-2">
                    <div className="truncate text-ink" title={it.source_id}>{sourceTitle}</div>
                    <div className={`truncate text-[11px] text-faint ${MONO}`} title={`малая модель: ${gateModel}`}>{gateModel}</div>
                  </TableCell>
                  <TableCell className="py-2 pr-3">
                    <button
                      type="button"
                      data-board-title
                      ref={el => { titleRefs.current[idx] = el; }}
                      tabIndex={idx === focusIdx ? 0 : -1}
                      aria-expanded={open === it.id}
                      onClick={() => setOpen(open === it.id ? null : it.id)}
                      onFocus={() => setFocusIdx(idx)}
                      onKeyDown={e => {
                        const next = e.key === 'ArrowDown' ? Math.min(idx + 1, items.length - 1)
                          : e.key === 'ArrowUp' ? Math.max(idx - 1, 0)
                            : e.key === 'Home' ? 0
                              : e.key === 'End' ? items.length - 1
                                : null;
                        if (next !== null) {
                          e.preventDefault();
                          setFocusIdx(next);
                          titleRefs.current[next]?.focus();
                        }
                      }}
                      className="text-left text-ink hover:text-white"
                    >
                      {it.title}
                    </button>
                    {open === it.id ? (
                      <div className="mt-2 space-y-1.5 text-xs text-muted">
                        <p><span className="text-faint">Источник: </span>{sourceTitle} <span className={MONO}>{it.source_id}</span></p>
                        <p><span className="text-faint">Малая модель: </span>{gateModel} · <span className="text-faint">Основная модель: </span>{analystModel}</p>
                        {it.facts?.length ? <p><span className="text-faint">Факты: </span>{it.facts.join('; ')}</p> : null}
                        {it.event_type ? <p><span className="text-faint">Тип события: </span>{it.event_type}</p> : null}
                        {it.analyst ? (
                          <p>
                            <span className="text-faint">Оценка основной модели: </span>
                            {CATEGORY[it.analyst.category] ?? it.analyst.category}, значимость {it.analyst.materiality.toFixed(2)}, действует {it.analyst.ttl_hours.toFixed(1)} ч, пометка: {ACTION[it.analyst.suggested_action] ?? it.analyst.suggested_action}.
                            {it.analyst.summary ? ` ${it.analyst.summary}` : ''}
                          </p>
                        ) : null}
                        {it.pushed ? <p className="text-allow">✓ Оценка передана в правила шлюза (новостной фон по активу).</p> : null}
                        {it.error ? <p className="text-deny">✕ {it.error}</p> : null}
                        {it.url ? <a className="text-steel-300 underline" href={it.url} target="_blank" rel="noreferrer noopener">Открыть источник</a> : null}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className={`${MONO} text-ink`}>{it.ticker ?? '—'}</TableCell>
                  <TableCell className={`text-right ${MONO} ${it.relevance !== null && it.relevance > threshold ? 'text-ink' : 'text-muted'}`}>{it.relevance === null ? '—' : it.relevance.toFixed(2)}</TableCell>
                  <TableCell className={`text-right ${MONO} text-muted`}>{signed(it.analyst ? it.analyst.sentiment : it.sentiment)}</TableCell>
                  <TableCell className={`pl-4 ${s.cls}`}><span aria-hidden>{s.glyph} </span>{s.label}{it.pushed ? <span className="text-muted"> · в правилах</span> : null}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : null}
    </section>
  );
}

function Sources({ list }: { list: ApiState<{ items: Source[] }> }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({ title: '', url: '' });
  const [test, setTest] = useState<Record<string, string>>({});
  const [pendingTest, setPendingTest] = useState<Source | null>(null);
  const [busyTest, setBusyTest] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const testTrigger = useRef<HTMLButtonElement | null>(null);
  const testCancel = useRef<HTMLButtonElement>(null);
  const testErrorRef = useRef<HTMLParagraphElement>(null);
  const items = (list.data?.items ?? []).filter(s => s.kind === 'rss');
  const times = items.map(s => s.last_fetch_at);

  const cancelTest = () => {
    setPendingTest(null);
    setTestError(null);
    requestAnimationFrame(() => testTrigger.current?.focus());
  };

  useEffect(() => {
    if (pendingTest) testCancel.current?.focus();
  }, [pendingTest]);

  useEffect(() => {
    if (!pendingTest) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelTest();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingTest]);

  useEffect(() => {
    if (testError) testErrorRef.current?.focus();
  }, [testError]);

  const act = async (fn: () => Promise<unknown>) => {
    setMsg(null);
    try {
      await fn();
      list.reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const check = async (id: string) => {
    setTest(t => ({ ...t, [id]: 'Проверяю…' }));
    setBusyTest(id);
    setTestError(null);
    try {
      const r = await api<{ ok: boolean; count?: number; sample?: string[]; error?: string; note?: string }>('/api/news/sources/test', { method: 'POST', body: { id } });
      setTest(t => ({ ...t, [id]: r.ok ? `✓ Лента читается: ${r.count} записей. «${(r.sample ?? [])[0] ?? ''}»${r.note ? ` · ${r.note}` : ''}` : `✕ ${r.error ?? 'ошибка'}` }));
      if (r.ok) setPendingTest(null);
    } catch (e) {
      setTest(t => ({ ...t, [id]: `✕ ${(e as Error).message}` }));
      setTestError((e as Error).message);
    } finally {
      setBusyTest(null);
    }
  };

  return (
    <section aria-label="Источники новостей" className="space-y-4">
      <p className="text-xs text-faint">RSS · только https</p>
      <BlockMeta window={rangeOf(times)} records={items.length} updated={items.length ? fmtTime(latestOf(times)) : '—'} />
      {list.errorStatus === 404 ? <NewsNotice kind="outdated" error={list.error} /> : null}
      {list.errorStatus !== 404 && list.error && !list.data ? <NewsNotice kind="unavailable" error={list.error} /> : null}
      {list.loading && !list.data ? <LoadingState compact title="Загрузка источников…" /> : null}
      {list.data && !items.length ? <EmptyState compact icon="analytics" title="Нет данных" description="Сервер не вернул ни одного RSS-источника. Это не 0 новостей." /> : null}
      {items.length ? (
        <Table maxHeight={460} minWidth={900} ariaLabel="Источники новостей: состояние, интервал и полученные записи" caption="Источники новостей и их последнее обновление.">
          <TableHead>
            <tr>
              <TableHeaderCell className="w-[70px] pl-2">Вкл.</TableHeaderCell>
              <TableHeaderCell>Источник</TableHeaderCell>
              <TableHeaderCell className="w-[130px]">Опрос</TableHeaderCell>
              <TableHeaderCell className="w-[270px]">Состояние</TableHeaderCell>
              <TableHeaderCell className="w-[80px] text-right">Записей</TableHeaderCell>
              <TableHeaderCell className="w-[170px] pr-2 text-right">Действия</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {items.map(s => (
              <TableRow key={s.id} className="align-top">
                <TableCell className="py-2 pl-2"><Switch on={!!s.enabled} label={`Источник ${s.title}`} onChange={v => void act(() => api('/api/news/sources', { method: 'PATCH', body: { id: s.id, enabled: v } }))} /></TableCell>
                <TableCell className="py-2 pr-3">
                  <div className="text-ink">{s.title}</div>
                  <div className={`max-w-[360px] truncate text-xs text-muted ${MONO}`} title={s.url}>{s.url}</div>
                  {s.license && s.terms_url ? <a data-news-license className="text-xs text-steel-300 underline underline-offset-4" href={s.terms_url} target="_blank" rel="noreferrer noopener">{s.license}</a> : !s.builtin ? <span className="text-xs text-faint">Добавлен вами</span> : null}
                  {test[s.id] ? <div className="mt-1 text-xs text-muted">{test[s.id]}</div> : null}
                </TableCell>
                <TableCell className="py-2">
                  <select aria-label={`Интервал опроса ${s.title}`} className="fx-field" value={s.poll_sec} onChange={e => void act(() => api('/api/news/sources', { method: 'PATCH', body: { id: s.id, poll_sec: Number(e.target.value) } }))}>
                    {[60, 300, 900, 3600].map(v => <option key={v} value={v}>{v < 3600 ? `${v / 60} мин` : '1 ч'}</option>)}
                  </select>
                </TableCell>
                <TableCell className={`py-2 ${s.last_status === 'error' ? 'text-deny' : 'text-muted'}`}>
                  {s.last_status === 'error' ? `✕ Источник недоступен: ${s.last_error ?? 'ошибка'}` : s.last_status === 'ok' ? `● Получено ${s.last_count}, ${fmtTime(s.last_fetch_at)}` : s.last_fetch_at ? `○ Нет данных, ${fmtTime(s.last_fetch_at)}` : '○ Нет данных: ещё не опрашивался'}
                </TableCell>
                <TableCell className={`py-2 text-right text-muted ${MONO}`}>{s.total_items}</TableCell>
                <TableCell className="py-2 pr-2 text-right">
                  <button
                    type="button"
                    data-network-action="news-source-test"
                    data-source-id={s.id}
                    className="fx-btn mr-2"
                    disabled={busyTest === s.id}
                    onClick={e => {
                      testTrigger.current = e.currentTarget;
                      setPendingTest(s);
                    }}
                  >
                    {busyTest === s.id ? 'Проверяю…' : 'Проверить'}
                  </button>
                  {!s.builtin ? <button type="button" data-network-action="news-source-delete" className="fx-btn" onClick={() => void act(() => api(`/api/news/sources?id=${encodeURIComponent(s.id)}`, { method: 'DELETE' }))}>Удалить</button> : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      {pendingTest ? (
        <div role="alertdialog" aria-labelledby="test-t" aria-describedby="test-b test-c" data-news-confirm="source-test" className="fx-note bg-revise/10">
          <div id="test-t" className="text-sm font-semibold text-ink">Проверить ленту «{pendingTest.title}»?</div>
          <p id="test-b" className="mt-1 text-[13px] text-muted">Будет выполнен один сетевой GET к RSS-адресу и прочитаны заголовки. Это не запускает малую или основную модель.</p>
          <p id="test-c" className="mt-1 text-xs text-muted"><span className="text-faint">Стоимость</span> только сеть/трафик источника; LLM не вызывается.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button ref={testCancel} type="button" data-news-confirm-action="cancel" className="fx-btn" onClick={cancelTest} disabled={!!busyTest}>Отмена</button>
            <button type="button" data-news-confirm-action="confirm" onClick={() => void check(pendingTest.id)} disabled={!!busyTest} className="min-h-[32px] rounded-full border border-revise bg-revise px-3 text-[13px] font-semibold text-canvas disabled:opacity-50">
              {busyTest ? 'Проверяю…' : 'Проверить'}
            </button>
          </div>
        </div>
      ) : null}

      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={e => {
          e.preventDefault();
          void act(async () => {
            await api('/api/news/sources', { method: 'POST', body: { title: form.title, url: form.url, poll_sec: 300 } });
            setForm({ title: '', url: '' });
          });
        }}
      >
        <label className="text-xs text-ink">Название<input className="fx-field mt-1 block w-52" value={form.title} maxLength={80} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
        <label className="flex-1 text-xs text-ink">Адрес RSS или Atom (https)<input className={`fx-field mt-1 block w-full min-w-[260px] ${MONO}`} value={form.url} onChange={e => setForm({ ...form, url: e.target.value })} placeholder="https://example.com/rss.xml" /></label>
        <button type="submit" data-network-action="news-source-add" className="fx-btn" disabled={!form.title.trim() || !form.url.trim()}>Добавить источник</button>
      </form>
      {msg ? <p role="alert" className="text-sm text-deny">✕ {msg}</p> : null}
      {testError ? (
        <p ref={testErrorRef} tabIndex={-1} role="alert" data-news-error="source-test" className="text-sm text-deny outline-none">
          ✕ Не удалось проверить ленту: {testError}
        </p>
      ) : null}
    </section>
  );
}

function Pipeline({ settings, lastRun, total, onSaved }: { settings: Settings; lastRun: RunReport; total: number; onSaved: () => void }) {
  const [f, setF] = useState<Settings>(settings);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const num = (k: keyof Settings, v: string) => setF({ ...f, [k]: Number(v) });
  const setWatch = (i: number, patch: Partial<WatchItem>) => setF({ ...f, watchlist: f.watchlist.map((w, j) => (j === i ? { ...w, ...patch } : w)) });

  const save = async () => {
    setMsg(null);
    try {
      await api('/api/news/settings', { method: 'PUT', body: { ...f, enabled: settings.enabled } });
      setMsg({ ok: true, text: 'Настройки сохранены' });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  };
  const field = (label: string, k: keyof Settings, hint: string, step = 1) => (
    <label className="block text-xs text-ink">
      {label}
      <input type="number" step={step} className={`fx-field mt-1 block w-full ${MONO}`} value={Number(f[k])} onChange={e => num(k, e.target.value)} />
      <span className="mt-1 block text-muted">{hint}</span>
    </label>
  );

  return (
    <section aria-label="Настройки конвейера" className="space-y-6">
      <BlockMeta window={lastRun.at ? `цикл ${fmtTime(lastRun.at)}` : 'нет запуска'} records={total} updated={fmtTime(lastRun.at)} />
      {!lastRun.at ? <EmptyState compact icon="database" title="Нет данных" description="Конвейер ещё не запускался. Это не 0 новостей: результат цикла неизвестен." /> : null}
      {lastRun.at && total === 0 ? <EmptyState compact icon="analytics" title="0 новостей" description="Последний цикл завершён, но записей нет." /> : null}
      <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-4">
        {field('Порог релевантности для основной модели', 'relevance_threshold', 'От 0 до 1. Выше порог — меньше вызовов дорогой модели.', 0.05)}
        {field('Интервал цикла, с', 'interval_sec', '15–3600')}
        {field('Заголовков в запросе малой модели', 'batch_size', '1–50')}
        {field('Запросов малой модели за цикл', 'max_small_calls', '1–20')}
        {field('Запросов основной модели за цикл', 'max_large_calls', '0–50. Ноль отключает ступень 2.')}
        {field('Возраст новостей, ч', 'max_age_hours', 'Более старые отбрасываются при сборе.')}
        <label className="block text-xs text-ink">Малая модель<input className={`fx-field mt-1 block w-full ${MONO}`} value={f.small_model} placeholder="по умолчанию из «Настроек»" onChange={e => setF({ ...f, small_model: e.target.value })} /><span className="mt-1 block text-muted">Тот же адрес и ключ, другое имя модели.</span></label>
        <label className="block text-xs text-ink">Основная модель<input className={`fx-field mt-1 block w-full ${MONO}`} value={f.large_model} placeholder="по умолчанию из «Настроек»" onChange={e => setF({ ...f, large_model: e.target.value })} /></label>
      </div>

      <div>
        <h3 className="mb-1 text-sm font-semibold text-ink">Список наблюдения</h3>
        <p className="mb-2 text-xs text-muted">Малая модель отбирает новости только по этим тикерам. Названия помогают найти компанию в заголовке.</p>
        <div className="space-y-2">
          {f.watchlist.map((w, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <input aria-label="Тикер" className={`fx-field w-32 ${MONO}`} value={w.symbol} onChange={e => setWatch(i, { symbol: e.target.value.toUpperCase() })} />
              <input aria-label="Биржа" className="fx-field w-28" value={w.exchange} placeholder="Биржа" onChange={e => setWatch(i, { exchange: e.target.value })} />
              <input aria-label="Названия" className="fx-field min-w-[260px] flex-1" value={w.names.join(', ')} placeholder="Названия через запятую" onChange={e => setWatch(i, { names: e.target.value.split(',').map(x => x.trim()).filter(Boolean) })} />
              <button type="button" className="fx-btn" onClick={() => setF({ ...f, watchlist: f.watchlist.filter((_, j) => j !== i) })}>Убрать</button>
            </div>
          ))}
        </div>
        <button type="button" className="fx-btn mt-2" onClick={() => setF({ ...f, watchlist: [...f.watchlist, { symbol: '', exchange: '', names: [] }] })}>Добавить тикер</button>
      </div>

      <div className="flex items-center gap-3">
        <button type="button" data-network-action="news-settings-save" className="fx-btn" onClick={() => void save()}>Сохранить</button>
        {msg ? <span role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-allow' : 'text-deny'}`}>{msg.ok ? '✓ ' : '✕ '}{msg.text}</span> : null}
      </div>
    </section>
  );
}
