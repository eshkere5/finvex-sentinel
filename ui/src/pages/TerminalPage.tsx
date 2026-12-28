import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import '../styles/terminal.css';
import { hasDecisions, publicMarket, symbolOnVenue, typedVenue, VENUES } from '../lib/marketVenues';
import { barStats } from '../lib/terminalSeries';
import { sourceLabel } from '../components/charts/chartTokens';
import { useApi } from '../lib/api';
import { useGatewayStream } from '../hooks/useGatewayStream';
import { useInspectorDrawer, useInspectorStore } from '../store/useInspectorStore';
import { useTerminalStore } from '../store/useTerminalStore';
import { ChartTrading, type OpenPlan } from '../components/terminal/ChartTrading';
import type { TicketPreset } from '../components/terminal/OrderTicket';
import { ExternalOrders } from '../components/operator/ExternalOrders';
import { TradingHalt } from '../components/operator/TradingHalt';
import { useFlow } from '../hooks/useFlow';
import { useDeals } from '../hooks/useDeals';
import { useVenueDesk } from '../hooks/useVenueDesk';
import { cacheVerdicts, MONO, type Verdict } from '../components/inspector';
import { DecisionBadge, DecisionIcon } from '../components/ui/DecisionMark';
import { Button } from '../components/ui/Button';
import { Icon, type IconName } from '../components/ui/Icon';
import { StatusChip, type StatusTone } from '../components/ui/StatusChip';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../components/ui/Table';
import { arrowPath, countByDecision, signalInk, worstDecision } from '../components/terminal/markerModel';
import { DECISION_LABEL, DECISION_TEXT_COLOR, STALE_AFTER_MIN, fmtAge, fmtNum, priceDigits } from '../lib/theme';
import type { AssetRange, ChartMode, DecisionKind, StreamStatus, TerminalMarker } from '../types/terminal';

// Не нужно для первого кадра графика, поэтому грузится следом.
const ContextSidebar = lazy(() => import('../components/terminal/ContextSidebar').then(m => ({ default: m.ContextSidebar })));
const OrderTicket = lazy(() => import('../components/terminal/OrderTicket').then(m => ({ default: m.OrderTicket })));
const PlanList = lazy(() => import('../components/terminal/PlanList').then(m => ({ default: m.PlanList })));
const DecisionOutcome = lazy(() => import('../components/terminal/DecisionOutcome').then(m => ({ default: m.DecisionOutcome })));
const DecisionPipeline = lazy(() => import('../components/terminal/DecisionPipeline').then(m => ({ default: m.DecisionPipeline })));

const NO_MARKERS: TerminalMarker[] = [];
const RANGES: AssetRange[] = ['1d', '1w', '1m', '3m', '1y'];
const MODES: ChartMode[] = ['line', 'candles'];
type DeskTab = 'orders' | 'verdicts' | 'events';
const DESK_TABS: { value: DeskTab; label: string }[] = [
  { value: 'orders', label: 'Заявки и счёт' }, { value: 'verdicts', label: 'Решения' }, { value: 'events', label: 'События' },
];
const FEED_TIME = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const MARKER_STATUS_KEY = 'finvex.terminal.markerStatus';
const MARKER_STATUS: DecisionKind[] = ['allow', 'revise', 'deny', 'needs_approval'];
const DEFAULT_MARKER_STATUS: Record<DecisionKind, boolean> = { allow: true, revise: true, deny: true, needs_approval: true };

function readMarkerStatus(): Record<DecisionKind, boolean> {
  try {
    const raw = localStorage.getItem(MARKER_STATUS_KEY);
    if (!raw) return DEFAULT_MARKER_STATUS;
    const parsed = JSON.parse(raw) as Partial<Record<DecisionKind, boolean>>;
    const out = { ...DEFAULT_MARKER_STATUS };
    for (const key of MARKER_STATUS) if (typeof parsed[key] === 'boolean') out[key] = parsed[key] as boolean;
    return out;
  } catch {
    return DEFAULT_MARKER_STATUS;
  }
}

function saveMarkerStatus(value: Record<DecisionKind, boolean>): void {
  try { localStorage.setItem(MARKER_STATUS_KEY, JSON.stringify(value)); } catch { /* локальное хранилище недоступно */ }
}

const STREAM: Record<StreamStatus, { label: string; value: string; tone: StatusTone; icon: IconName }> = {
  live: { label: 'Поток', value: 'подключён', tone: 'ok', icon: 'activity' },
  connecting: { label: 'Поток', value: 'подключение', tone: 'neutral', icon: 'clock' },
  reconnecting: { label: 'Поток', value: 'переподключение', tone: 'warn', icon: 'refresh' },
  offline: { label: 'Поток', value: 'недоступен', tone: 'bad', icon: 'alert' },
};

export default function TerminalPage() {
  useGatewayStream();

  const symbol = useTerminalStore(s => s.symbol);
  const exchange = useTerminalStore(s => s.exchange);
  const range = useTerminalStore(s => s.range);
  // У Мосбиржи открытой ленты сделок нет, лишний раз не спрашиваем.
  const flow = useFlow(exchange, exchange === 'moex' ? '' : symbol).data;
  const mode = useTerminalStore(s => s.mode);
  const onlyThis = useTerminalStore(s => s.onlyThis);
  const status = useTerminalStore(s => s.status);
  const asset = useTerminalStore(s => s.asset);
  const tick = useTerminalStore(s => s.tick);
  const markers = useTerminalStore(s => s.markers);
  const stats = useTerminalStore(s => s.stats);
  const logs = useTerminalStore(s => s.logs);

  const setSymbol = useTerminalStore(s => s.setSymbol);
  const publicView = !hasDecisions(exchange, symbol);
  const feed = useTerminalStore(s => s.feed);
  const received = useTerminalStore(s => s.received);
  const feedError = useTerminalStore(s => s.assetError);
  const setRange = useTerminalStore(s => s.setRange);
  const setMode = useTerminalStore(s => s.setMode);
  const toggleOnlyThis = useTerminalStore(s => s.toggleOnlyThis);

  const [symInput, setSymInput] = useState(symbol);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!wide) return;
    const exit = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useInspectorStore.getState().stack.length) setWide(false);
    };
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  }, [wide]);
  const [openGroup, setOpenGroup] = useState<number | null>(null);
  const [markerStatus, setMarkerStatus] = useState<Record<DecisionKind, boolean>>(readMarkerStatus);
  const toggleMarkerStatus = (key: DecisionKind) => setMarkerStatus(prev => {
    const next = { ...prev, [key]: !prev[key] };
    saveMarkerStatus(next);
    return next;
  });
  const [byAgent, setByAgent] = useState('');
  const agents = useMemo(() => [...new Set(markers.map(m => m.agent))].sort(), [markers]);
  const agent = agents.includes(byAgent) ? byAgent : '';           // на другой монете этого агента может не быть
  const visibleMarkers = useMemo(() => markers.filter(m => markerStatus[m.decision] && (!agent || m.agent === agent)), [markers, markerStatus, agent]);
  const deals = useDeals(symbol, publicView ? NO_MARKERS : visibleMarkers);
  const markerCounts = useMemo(() => countByDecision(agent ? markers.filter(m => m.agent === agent) : markers), [markers, agent]);
  // The ticker field always reflects the active symbol: it is changed by the screener and by verdict clicks too.
  useEffect(() => setSymInput(symbol), [symbol]);
  useEffect(() => setOpenGroup(null), [symbol, exchange]);

  const desk = useVenueDesk();
  const external = desk.runtime.data?.external;
  const [picked, setPicked] = useState<DeskTab | null>(null);
  const tab: DeskTab = picked ?? (external?.control?.can_trade ? 'orders' : 'verdicts');
  const [preset, setPreset] = useState<TicketPreset | null>(null);
  const [openPlan, setOpenPlan] = useState<OpenPlan | null>(null);

  const { openVerdict, openAgent } = useInspectorDrawer();
  const selectedVerdictId = useInspectorStore(s => {
    const top = s.stack[s.stack.length - 1];
    return top?.type === 'verdict' ? top.id : null;
  });
  const verdicts = useApi<{ items: Verdict[] }>('/api/verdicts?limit=30', 5000);
  const markerGroups = useMemo(() => {
    const map = new Map<number, typeof visibleMarkers>();
    for (const m of visibleMarkers) {
      const t = Date.parse(m.ts);
      if (!Number.isFinite(t)) continue;
      const key = Math.floor(t / 3_600_000);          // тот же часовой бар, что и на графике
      map.set(key, [...(map.get(key) ?? []), m]);
    }
    return [...map.entries()].sort((a, b) => b[0] - a[0]).slice(0, 8);
  }, [visibleMarkers]);

  const tickMatches = tick?.symbol === symbol;
  const candles = useTerminalStore(s => s.candles);
  const summary = useMemo(() => barStats(candles), [candles]);
  const price = summary?.last ?? null;
  const age = tickMatches ? (tick?.data_age_min ?? null) : null;
  const stale = tickMatches ? (tick?.stale ?? (age !== null && age > STALE_AFTER_MIN)) : false;
  const chg = summary?.change ?? null;
  const passPct = stats && stats.window ? Math.round((100 * stats.allow) / stats.window) : null;
  const stream = STREAM[status];

  const commitSymbol = () => {
    const typed = symInput.toUpperCase().replace(/[\s/]+/g, '');
    if (typed !== symbol) {
      const venue = typedVenue(typed, exchange);
      setSymbol(venue === 'kraken' && typed === 'BTCUSD' ? 'XBTUSD' : typed, venue);
    }
    setSymInput(useTerminalStore.getState().symbol);
  };

  const handleVerdictClick = (v: Verdict) => {
    cacheVerdicts(verdicts.data?.items ?? []);
    if (v.intent.symbol && v.intent.symbol !== symbol) setSymbol(v.intent.symbol);
    openVerdict(v.id);
  };

  return (
    <div className="fx-terminal isolate" data-wide={wide}>
      <section aria-label="Инструмент" className="fx-quote">
        <div className="fx-identity">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); commitSymbol(); }} className="flex items-end gap-2">
          <label className="block text-xs text-muted">
            <span className="sr-only">Тикер</span>
            <input
              aria-label="Тикер"
              value={symInput}
              maxLength={23}
              spellCheck={false}
              onChange={e => setSymInput(e.target.value.toUpperCase())}
              onBlur={commitSymbol}
              className={`fx-field mt-1 block w-32 text-base font-semibold ${MONO}`}
            />
          </label>
          <label className="block text-xs text-muted">
            <span className="sr-only">Биржа</span>
            <select aria-label="Биржа" value={exchange} onChange={e => {
              const venue = e.target.value;
              setSymbol(symbolOnVenue(symbol, venue), venue || typedVenue(symbol, ''));
            }} className="fx-field mt-1 block max-w-[155px]">
              <option value="">Авто</option>
              {VENUES.map(({ id, name }) => {
                const next = symbolOnVenue(symbol, id);
                return <option key={id} value={id}>{name}{next === symbol || id === exchange ? '' : ` · ${next}`}</option>;
              })}
            </select>
          </label>
        </form>
        <div className="fx-instrument-source">{asset ? `${sourceLabel(asset.source)} · ${asset.timeframe}` : 'Источник и интервал'}</div>
        </div>

        <div className="fx-price min-w-0">
          <div className="text-xs text-muted">Последняя цена</div>
          <div className="mt-1 flex min-h-9 flex-wrap items-center gap-x-3">
            <span className={`text-value tracking-tight text-ink ${MONO}`} data-chart-price>
              {fmtNum(price, priceDigits(price))}
            </span>
            {chg !== null ? (
              <span className={`fx-change inline-flex items-center gap-1 text-sm ${MONO}`}
                title="От первого до последнего закрытия в загруженной истории">
                {chg > 0 ? '+' : ''}{fmtNum(chg, 2)}%
                <span className="font-sans text-xs text-steel-300">за период</span>
              </span>
            ) : null}
          </div>
        </div>

        <div className="fx-views">
          <SegmentedControl options={MODES.map(m => ({ value: m, label: m === 'line' ? 'Линия' : 'Свечи' }))} value={mode} onChange={setMode} label="Тип графика" />
          <SegmentedControl options={RANGES.map(r => ({ value: r, label: r }))} value={range} onChange={setRange} label="Период" />
          <button className="fx-expand" aria-label={wide ? 'Вернуть боковую панель' : 'Расширить график'}
            aria-pressed={wide} title={wide ? 'Вернуть боковую панель (Esc)' : 'Расширить график'} onClick={() => setWide(!wide)}>
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={wide ? 'M3 7h4V3m6 0v4h4M3 13h4v4m6 0v-4h4' : 'M3 7V3h4m6 0h4v4M3 13v4h4m6 0h4v-4'} />
            </svg>
          </button>
        </div>
      </section>

      <div className="fx-stream" role="status" aria-label="Состояние потока и выборки">
        {publicMarket && <StatusChip tone={feed === 'ws' ? 'ok' : feedError ? 'bad' : feed === 'waiting' ? 'neutral' : 'warn'}
          label={exchange.toUpperCase()} icon="activity" value={feed === 'ws' ? 'WebSocket' : feedError ? 'нет обновлений' :
            feed === 'delayed' ? 'ISS · задержка 15 мин' : feed === 'rest' ? 'REST · 60 с' : 'подключение'}
          title="Прямой поток включается после первой проверенной свечи. При разрыве остаются снимки биржи." />}
        {publicMarket && received > 0 && <span className="text-xs text-muted">Получено <span className={MONO}>{new Date(received).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</span></span>}
        <StatusChip tone={stream.tone} label={publicMarket ? 'Шлюз' : stream.label} value={stream.value} icon={stream.icon} title="Служебные события Finvex, не биржевые котировки." />
        {tick?.demo && !asset?.synthetic ? <StatusChip tone="warn" label="Шлюз" value="демо" icon="alert" title="Демонстрационный источник; рабочий журнал не изменяется." /> : null}
        {asset?.synthetic ? <StatusChip tone="warn" label="Свечи" value="синтетические" icon="alert" title="Свечи собраны шлюзом, а не внешним источником." /> : null}
        {stale && !publicView ? <StatusChip tone="warn" label="Цена шлюза" value={`устарела · ${fmtAge(age)}`} icon="clock" title="Срез шлюза устарел. Цены графика получены отдельно." /> : null}
        {stats && !publicMarket ? (
          <span className="hidden text-xs text-muted sm:inline">
            Решений <span className={MONO}>{stats.window}</span> · разрешено <span className={MONO}>{passPct === null ? '—' : `${passPct}%`}</span> · агентов <span className={MONO}>{stats.agents}</span>
          </span>
        ) : null}
      </div>

      <div className="fx-desk">
        <div className="min-w-0 space-y-2">
          <ChartTrading desk={desk} last={price} flow={flow} markers={publicView ? NO_MARKERS : visibleMarkers} deals={deals} open={openPlan}
            onLimit={(side, at) => { setWide(false); setPreset({ side, price: at, at: Date.now() }); }} />
          {publicView ? null : (
            <>
              <div className="fx-markers flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
                <div className="fx-directions">
                  <span><svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden="true"><path d={arrowPath} fill="currentColor" /></svg>Покупка</span>
                  <span><svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden="true"><path d={arrowPath} fill="currentColor" transform="rotate(180)" /></svg>Продажа</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Какие маркеры показывать по статусу">
                  {MARKER_STATUS.map(k => (
                    <button key={k} type="button" aria-pressed={markerStatus[k]} data-marker-filter={k}
                      onClick={() => toggleMarkerStatus(k)}
                      title={markerStatus[k] ? 'Скрыть маркеры этого статуса' : 'Показать маркеры этого статуса'}
                      className="inline-flex items-center gap-1.5"
                      style={{ color: markerStatus[k] ? signalInk[k] : 'var(--text-secondary)' }}>
                      <DecisionIcon d={k} size={13} />{DECISION_LABEL[k]}
                      <span className={MONO}>{markerCounts[k]}</span>
                    </button>
                  ))}
                </div>
                {agents.length > 1 ? (
                  <select aria-label="Агент" value={agent} onChange={e => setByAgent(e.target.value)} className="fx-field max-w-[180px] text-xs" data-agent-filter>
                    <option value="">Все агенты</option>
                    {agents.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                ) : null}
                <span className="sr-only">Нажмите на группу маркеров для просмотра</span>
                <Button variant="secondary" size="sm" aria-pressed={onlyThis} onClick={toggleOnlyThis} className="ml-auto">
                  Намерения: {onlyThis ? symbol : 'все тикеры'}
                </Button>
              </div>
              {markers.length ? (
                <section aria-label="Группы маркеров вердиктов" className="fx-hourly space-y-1 text-xs">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-muted">Маркеры по часам · МСК</span>
                  </div>
                  <ul>
                    {!markerGroups.length ? (
                      <li className="px-1.5 py-2 text-faint">Все маркеры скрыты фильтром.</li>
                    ) : null}
                    {markerGroups.map(([hour, items]) => {
                      const open = openGroup === hour;
                      const buys = items.filter(m => m.side === 'buy').length;
                      const sells = items.length - buys;
                      const worst = worstDecision(items);
                      return (
                        <li key={hour}>
                          <button type="button" aria-expanded={open} onClick={() => setOpenGroup(open ? null : hour)}
                            className="fx-row flex min-h-[32px] w-full items-center gap-3 px-1.5 text-left first:border-t-0">
                            <span className={`w-[92px] shrink-0 text-muted ${MONO}`}>{new Date(hour * 3_600_000).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                            <span className="inline-flex items-center gap-1.5 text-ink"><DecisionIcon d={worst} size={11} />{items.length}</span>
                            <span className="text-muted">{buys ? `покупок ${buys}` : ''}{buys && sells ? ' · ' : ''}{sells ? `продаж ${sells}` : ''}</span>
                            <span className="ml-auto text-faint">{open ? 'свернуть' : 'состав'}</span>
                          </button>
                          {open ? (
                            <ul className="rounded-lg bg-card">
                              {items.slice().sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).map(m => (
                                <li key={m.id}>
                                  <button type="button" onClick={() => openVerdict(m.id)}
                                    className="fx-row grid w-full grid-cols-[48px_76px_minmax(0,1fr)_auto] items-center gap-2 px-1.5 py-1 text-left first:border-t-0">
                                    <span className={`text-muted ${MONO}`}>{new Date(m.ts).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' })}</span>
                                    <span style={{ color: DECISION_TEXT_COLOR[m.decision] }}>
                                      <DecisionIcon d={m.decision} size={10} /> {DECISION_LABEL[m.decision]}
                                    </span>
                                    <span className="min-w-0 truncate text-ink" title={`${m.agent}: ${m.side === 'buy' ? 'покупка' : 'продажа'} ${m.quantity}`}>
                                      {m.side === 'buy' ? 'покупка' : 'продажа'} <span className={MONO}>{m.quantity}</span> · {m.agent}
                                    </span>
                                    <span className="text-faint">открыть</span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}
            </>
          )}
          <section className="fx-ledger" aria-label="Заявки, решения и события">
            <SegmentedControl label="Что показать под графиком" value={tab} onChange={setPicked} options={DESK_TABS} />
            {tab === 'orders' && <div className="fx-stack">
              {external?.control?.can_trade ? <TradingHalt control={external.control} busy={desk.busy} onRun={(n, p, b) => void desk.run(n, p, b)} /> : null}
              {desk.notice ? <p role="status" className="text-sm text-allow">{desk.notice}</p> : null}
              {external?.plans ? <Suspense fallback={null}><PlanList plans={external.plans} desk={desk} symbol={symbol} last={price}
                onEdit={p => { if (p.symbol !== symbol || (exchange && p.venue !== exchange)) setSymbol(p.symbol, p.venue); setOpenPlan({ id: p.id, at: Date.now() }); }} /></Suspense> : null}
              {external ? <ExternalOrders accounts={external.accounts} orders={external.orders} busy={desk.busy} disabled={!!desk.busy}
                onRun={(n, p, b) => void desk.run(n, p, b)} />
                : desk.runtime.data?.enabled ? <a className="fx-btn" href="#runtime">Заявки учебного счёта в «Контуре»</a>
                : <EmptyState compact title="Биржа не подключена" description={publicMarket ? 'Это просмотр рынка, счёта и заявок здесь нет.' : 'Нужны ключи Bybit Testnet или токен песочницы Т-Инвест.'}
                    action={publicMarket ? undefined : <a className="fx-btn" href="#settings">Подключить</a>} />}
            </div>}
            <section hidden={tab !== 'verdicts'} aria-labelledby="feed-h" className="min-w-0">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="feed-h" className="text-section text-ink">Лента вердиктов</h2>
                <span className={`text-xs text-muted ${MONO}`}>Записей {verdicts.data?.items.length ?? '—'}</span>
              </div>

              {verdicts.error && !verdicts.data ? (
                <ErrorState compact title="Не удалось загрузить вердикты" description={verdicts.error} />
              ) : !verdicts.data ? (
                <LoadingState compact title="Загрузка вердиктов…" />
              ) : !verdicts.data.items.length ? (
                <EmptyState compact icon="journal" title="Журнал пока пуст" description="Шлюз ещё не выдавал вердиктов." />
              ) : (
                <Table maxHeight={320} minWidth={620} ariaLabel="Лента последних вердиктов">
                  <TableHead>
                    <tr>
                      <TableHeaderCell className="w-[118px] pl-2">Время</TableHeaderCell>
                      <TableHeaderCell className="w-[28%]">Агент</TableHeaderCell>
                      <TableHeaderCell>Действие</TableHeaderCell>
                      <TableHeaderCell className="w-[126px]">Решение</TableHeaderCell>
                      <TableHeaderCell className="w-[84px] pr-2">Хэш</TableHeaderCell>
                    </tr>
                  </TableHead>
                  <TableBody>
                    {verdicts.data.items.map(v => (
                      <TableRow
                        key={v.id}
                        tabIndex={0}
                        selected={selectedVerdictId === v.id}
                        onClick={() => handleVerdictClick(v)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleVerdictClick(v);
                          }
                        }}
                        className="cursor-pointer"
                      >
                        <TableCell title={v.ts} className={`whitespace-nowrap pl-2 text-muted ${MONO}`}>{FEED_TIME.format(new Date(v.ts))}</TableCell>
                        <TableCell className="truncate pr-2">
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              openAgent(v.agent_id);
                            }}
                            className="inline-flex min-h-[24px] min-w-0 max-w-full items-center truncate text-left text-ink underline decoration-line-strong underline-offset-2 hover:text-ink"
                          >
                            {v.agent_name}
                          </button>
                        </TableCell>
                        <TableCell className={`truncate pr-2 text-ink ${MONO}`}>
                          <Icon name={v.intent.side === 'buy' ? 'arrow-up' : 'arrow-down'} size={12} className="mr-1 inline-block align-[-2px]" />
                          {v.intent.symbol} × {v.intent.quantity}
                        </TableCell>
                        <TableCell>
                          <DecisionBadge d={v.decision} />
                        </TableCell>
                        <TableCell className={`pr-2 text-muted ${MONO}`}>{(v.ledger_hash ?? '').slice(0, 8)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>

            <section hidden={tab !== 'events'} aria-labelledby="log-h" className="min-w-0">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="log-h" className="text-section text-ink">События шлюза</h2>
                <span className={`text-xs text-muted ${MONO}`}>{logs.length} событий</span>
              </div>
              {logs.length ? (
                <div tabIndex={0} className="max-h-[320px] space-y-1 overflow-y-auto text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-steel" role="log" aria-label="События шлюза">
                  {logs.slice(-80).map((l, idx) => (
                    <div key={`${l.id ?? idx}-${l.ts}-${idx}`} className="flex gap-2 leading-snug">
                      <time className={`shrink-0 text-faint ${MONO}`}>{new Date(l.ts * 1000).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour12: false })}</time>
                      <span className="shrink-0 text-muted">[{l.tag}]</span>
                      <span className="min-w-0 break-words text-ink">{l.text}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState compact icon="activity" title="Событий нет" description="С момента подключения событий не было." />
              )}
            </section>
          </section>
        </div>

        <aside aria-label="Контекст инструмента" hidden={wide} className="min-w-0">
          <Suspense fallback={<LoadingState compact title="Загрузка…" />}><ContextSidebar summary={summary} flow={flow} ticket={<OrderTicket desk={desk} last={price} preset={preset} />} /></Suspense>
        </aside>
      </div>

      <div className="fx-health grid grid-cols-1 gap-x-10 gap-y-6 xl:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
        <Suspense fallback={null}><DecisionOutcome symbol={symbol} exchange={exchange} markers={publicView ? NO_MARKERS : markers} /><DecisionPipeline /></Suspense>
      </div>
    </div>
  );
}
