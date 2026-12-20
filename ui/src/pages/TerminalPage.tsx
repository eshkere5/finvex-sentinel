import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useApi } from '../lib/api';
import { useGatewayStream } from '../hooks/useGatewayStream';
import { useInspectorDrawer, useInspectorStore } from '../store/useInspectorStore';
import { useTerminalStore } from '../store/useTerminalStore';
import { ContextSidebar } from '../components/terminal/ContextSidebar';
import { DecisionPipeline } from '../components/terminal/DecisionPipeline';
import { TerminalCanvas } from '../components/terminal/TerminalCanvas';
import { GatewayPulse } from '../components/terminal/GatewayPulse';
import { cacheVerdicts, MONO, type Verdict } from '../components/inspector';
import { DecisionBadge, DecisionIcon } from '../components/ui/DecisionMark';
import { Button } from '../components/ui/Button';
import { Icon, type IconName } from '../components/ui/Icon';
import { StatusChip, type StatusTone } from '../components/ui/StatusChip';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { EmptyState, ErrorState, LoadingState } from '../components/ui/StateBlock';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../components/ui/Table';
import { countByDecision, worstDecision } from '../components/terminal/markerModel';
import { DECISION_COLOR, DECISION_LABEL, DECISION_TEXT_COLOR, STALE_AFTER_MIN, fmtAge, fmtNum, priceDigits } from '../lib/theme';
import { DemoDataBadge } from '../components/ui/DemoDataBadge';
import type { AssetRange, ChartMode, DecisionKind, StreamStatus } from '../types/terminal';

const RANGES: AssetRange[] = ['1d', '1w', '1m', '3m', '1y'];
const MODES: ChartMode[] = ['line', 'candles'];
const FEED_TIME = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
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
  const mode = useTerminalStore(s => s.mode);
  const onlyThis = useTerminalStore(s => s.onlyThis);
  const status = useTerminalStore(s => s.status);
  const asset = useTerminalStore(s => s.asset);
  const tick = useTerminalStore(s => s.tick);
  const markers = useTerminalStore(s => s.markers);
  const stats = useTerminalStore(s => s.stats);
  const logs = useTerminalStore(s => s.logs);

  const setSymbol = useTerminalStore(s => s.setSymbol);
  const setExchange = useTerminalStore(s => s.setExchange);
  const setRange = useTerminalStore(s => s.setRange);
  const setMode = useTerminalStore(s => s.setMode);
  const toggleOnlyThis = useTerminalStore(s => s.toggleOnlyThis);

  const [symInput, setSymInput] = useState(symbol);
  const [openGroup, setOpenGroup] = useState<number | null>(null);
  const [markerStatus, setMarkerStatus] = useState<Record<DecisionKind, boolean>>(readMarkerStatus);
  const toggleMarkerStatus = (key: DecisionKind) => setMarkerStatus(prev => {
    const next = { ...prev, [key]: !prev[key] };
    saveMarkerStatus(next);
    return next;
  });
  const visibleMarkers = useMemo(() => markers.filter(m => markerStatus[m.decision]), [markers, markerStatus]);
  const markerCounts = useMemo(() => countByDecision(markers), [markers]);
  // The ticker field always reflects the active symbol: it is changed by the screener and by verdict clicks too.
  useEffect(() => setSymInput(symbol), [symbol]);
  useEffect(() => setOpenGroup(null), [symbol]);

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
  const price = tickMatches ? (tick?.price ?? null) : (asset?.last ?? null);
  const age = tickMatches ? (tick?.data_age_min ?? null) : null;
  const stale = tickMatches ? (tick?.stale ?? (age !== null && age > STALE_AFTER_MIN)) : false;
  const chg = asset && asset.first > 0 && price !== null ? (price / asset.first - 1) * 100 : null;
  const passPct = stats && stats.window ? Math.round((100 * stats.allow) / stats.window) : null;
  const stream = STREAM[status];

  const onSymSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSymbol(symInput);
  };

  const handleVerdictClick = (v: Verdict) => {
    cacheVerdicts(verdicts.data?.items ?? []);
    if (v.intent.symbol && v.intent.symbol !== symbol) setSymbol(v.intent.symbol);
    openVerdict(v.id);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <DemoDataBadge />
        <span className="text-xs text-muted">Свечи и цены — синтетические; реальный брокер не подключён.</span>
      </div>
      <section aria-label="Инструмент" className="flex flex-wrap items-end gap-x-6 gap-y-4">
        <form onSubmit={onSymSubmit} className="flex items-end gap-2">
          <label className="block text-xs text-muted">
            Тикер
            <input
              aria-label="Тикер"
              value={symInput}
              maxLength={20}
              spellCheck={false}
              onChange={e => setSymInput(e.target.value.toUpperCase())}
              onBlur={() => setSymbol(symInput)}
              className={`fx-field mt-1 block w-28 text-base font-semibold ${MONO}`}
            />
          </label>
          <label className="block text-xs text-muted">
            Биржа
            <select aria-label="Биржа" value={exchange} onChange={e => setExchange(e.target.value)} className="fx-field mt-1 block">
              <option value="">Все биржи</option>
              <option value="moex">MOEX</option>
              <option value="bybit">Bybit</option>
            </select>
          </label>
        </form>

        <div className="min-w-0 min-h-[56px]">
          <div className="text-xs text-muted">Последняя цена</div>
          {price !== null ? (
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className={`text-value ${MONO} ${stale ? 'text-muted' : 'text-ink'}`}>{fmtNum(price, priceDigits(price))}</span>
              {chg !== null ? (
                <span className={`inline-flex items-center gap-1 text-sm ${MONO} text-muted`}>
                  <Icon name={chg >= 0 ? 'arrow-up' : 'arrow-down'} size={13} />
                  {fmtNum(Math.abs(chg), 2)}%
                  <span className="font-sans text-xs">за {range}</span>
                </span>
              ) : null}
            </div>
          ) : (
            <div className="mt-2 text-sm text-muted">нет цены от источника</div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          <SegmentedControl options={MODES.map(m => ({ value: m, label: m === 'line' ? 'Линия' : 'Свечи' }))} value={mode} onChange={setMode} label="Тип графика" />
          <SegmentedControl options={RANGES.map(r => ({ value: r, label: r }))} value={range} onChange={setRange} label="Период" />
        </div>
      </section>

      <div className="flex min-h-[28px] flex-wrap items-center gap-2" role="status" aria-label="Состояние потока и выборки">
        <StatusChip tone={stream.tone} label={stream.label} value={stream.value} icon={stream.icon} title="Поток обновлений" />
        {tick?.demo ? <StatusChip tone="warn" label="Данные" value="демо" icon="alert" title="Демонстрационный источник; рабочий журнал не изменяется." /> : null}
        {asset?.synthetic ? <StatusChip tone="warn" label="Свечи" value="синтетические" icon="alert" title="Свечи собраны шлюзом, а не внешним источником." /> : null}
        {stale ? <StatusChip tone="warn" label="Цена" value={`устарела · ${fmtAge(age)}`} icon="clock" title="Цена старше порога и не подмешивается в график как живая." /> : null}
        {stats ? (
          <span className="text-xs text-muted">
            В окне <span className={MONO}>{stats.window}</span> решений · разрешено <span className={MONO}>{passPct === null ? '—' : `${passPct}%`}</span> · агентов <span className={MONO}>{stats.agents}</span>
          </span>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-2">
          <TerminalCanvas markers={visibleMarkers} />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
            <span className="inline-flex items-center gap-1"><Icon name="arrow-up" size={12} /> покупка</span>
            <span className="inline-flex items-center gap-1"><Icon name="arrow-down" size={12} /> продажа</span>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Какие маркеры показывать по статусу">
              {MARKER_STATUS.map(k => (
                <button key={k} type="button" aria-pressed={markerStatus[k]} data-marker-filter={k}
                  onClick={() => toggleMarkerStatus(k)}
                  title={markerStatus[k] ? 'Скрыть маркеры этого статуса' : 'Показать маркеры этого статуса'}
                  className={`inline-flex min-h-[26px] items-center gap-1.5 rounded-sm border px-2 text-[11px] transition-opacity ${markerStatus[k] ? '' : 'opacity-45'}`}
                  style={{ color: DECISION_TEXT_COLOR[k], borderColor: markerStatus[k] ? DECISION_COLOR[k] : 'var(--border-subtle)' }}>
                  <DecisionIcon d={k} size={10} />{DECISION_LABEL[k]}
                  <span className={`text-faint ${MONO}`}>{markerCounts[k]}</span>
                </button>
              ))}
            </div>
            <span>×N — группа; клик — состав.</span>
            <Button variant="secondary" size="sm" aria-pressed={onlyThis} onClick={toggleOnlyThis} className="ml-auto">
              Нижняя панель: {onlyThis ? `только ${symbol}` : 'все тикеры'}
            </Button>
          </div>
          {markers.length ? (
            <section aria-label="Группы маркеров вердиктов" className="space-y-1 text-xs">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-faint">Маркеры по часам</span>
                <span className="text-faint">клик раскрывает состав</span>
              </div>
              <ul className="border-y border-line">
                {!markerGroups.length ? (
                  <li className="px-1.5 py-2 text-faint">Все маркеры скрыты фильтром по статусу.</li>
                ) : null}
                {markerGroups.map(([hour, items]) => {
                  const open = openGroup === hour;
                  const buys = items.filter(m => m.side === 'buy').length;
                  const sells = items.length - buys;
                  const worst = worstDecision(items);
                  return (
                    <li key={hour} className="border-t border-line first:border-t-0">
                      <button type="button" aria-expanded={open} onClick={() => setOpenGroup(open ? null : hour)}
                        className="fx-row flex min-h-[32px] w-full items-center gap-3 px-1.5 text-left first:border-t-0">
                        <span className={`w-[42px] shrink-0 text-muted ${MONO}`}>{new Date(hour * 3_600_000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span>
                        <span className="inline-flex items-center gap-1.5 text-ink"><DecisionIcon d={worst} size={11} />{items.length}</span>
                        <span className="text-muted">{buys ? `покупок ${buys}` : ''}{buys && sells ? ' · ' : ''}{sells ? `продаж ${sells}` : ''}</span>
                        <span className="ml-auto text-faint">{open ? 'свернуть' : 'состав'}</span>
                      </button>
                      {open ? (
                        <ul className="border-t border-line bg-card/60">
                          {items.slice().sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).map(m => (
                            <li key={m.id}>
                              <button type="button" onClick={() => openVerdict(m.id)}
                                className="fx-row grid w-full grid-cols-[48px_76px_minmax(0,1fr)_auto] items-center gap-2 px-1.5 py-1 text-left first:border-t-0">
                                <span className={`text-muted ${MONO}`}>{new Date(m.ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span>
                                <span style={{ color: m.decision === 'deny' ? 'var(--verdict-deny-text)' : m.decision === 'revise' ? 'var(--verdict-revise-text)' : 'var(--verdict-allow-text)' }}>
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

        </div>

        <aside aria-label="Контекст инструмента" className="min-w-0 xl:border-l xl:border-line xl:pl-6">
          <ContextSidebar />
        </aside>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
        <GatewayPulse />
        <DecisionPipeline />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <section aria-labelledby="feed-h" className="min-w-0">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="feed-h" className="text-section text-ink">Лента вердиктов</h2>
            <span className={`text-xs text-muted ${MONO}`}>30 записей</span>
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
                  <TableHeaderCell className="w-[104px] pl-2">Время</TableHeaderCell>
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
                    <TableCell title={v.ts} className={`pl-2 text-muted ${MONO}`}>{FEED_TIME.format(new Date(v.ts))}</TableCell>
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

        <section aria-labelledby="log-h" className="min-w-0">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="log-h" className="text-section text-ink">События шлюза</h2>
            <span className={`text-xs text-muted ${MONO}`}>{logs.length} событий</span>
          </div>
          {logs.length ? (
            <div tabIndex={0} className="max-h-[320px] space-y-1 overflow-y-auto border-y border-line bg-card p-2.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-steel" role="log" aria-label="События шлюза">
              {logs.slice(-80).map((l, idx) => (
                <div key={`${l.id ?? idx}-${l.ts}-${idx}`} className="flex gap-2 leading-snug">
                  <time className={`shrink-0 text-faint ${MONO}`}>{new Date(l.ts * 1000).toLocaleTimeString('ru-RU', { hour12: false })}</time>
                  <span className="shrink-0 text-muted">[{l.tag}]</span>
                  <span className="min-w-0 break-words text-ink">{l.text}</span>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState compact icon="activity" title="Событий нет" description="С момента подключения событий не было." />
          )}
        </section>
      </div>
    </div>
  );
}
