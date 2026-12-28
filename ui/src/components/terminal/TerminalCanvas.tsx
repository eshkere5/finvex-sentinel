import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AreaSeries,
  ColorType,
  CandlestickSeries,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  TickMarkType,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { SIDE_COLOR, sum } from '../../lib/flow';
import type { FlowView } from '../../types/flow';
import { useInspectorDrawer } from '../../store/useInspectorStore';
import { useTerminalStore } from '../../store/useTerminalStore';
import { DecisionIcon } from '../ui/DecisionMark';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';
import { sourceLabel } from '../charts/chartTokens';
import { fanView, prepareBand } from './forecastBand';

import { DECISION_LABEL, DECISION_TEXT_COLOR, FONT_MONO, THEME, fmtNum, priceDigits } from '../../lib/theme';
import { chartOnly, forecastInterval, hasDecisions, publicMarket } from '../../lib/marketVenues';
import { simpleAverage, barStats, percentChange } from '../../lib/terminalSeries';
import type { Candle, IntentPoint, TerminalMarker } from '../../types/terminal';
import { clusterMarkers, signalInk } from './markerModel';
import { signalLayer } from './signalLayer';
import { flowLayer, flowMarks } from './flowLayer';
import { dealLayer } from './dealLayer';
import { dealText, placeDeals, type Deal } from '../../lib/deals';
import type { DrawingLayer, DrawingState } from './drawings';
import { DrawTools } from './DrawTools';
import { PlanLayer, type Placing, type PriceLevel, type PriceZone } from './planLayer';

const MONO = 'font-mono tabular-nums';
const PERIODS = [20, 50] as const;
type Period = typeof PERIODS[number];
const AVERAGE_COLOR = { 20: '#62c8cb', 50: '#d9b482' };
const surface = '#0b0f14';
const TIME_ZONE = 'Europe/Moscow';
const fmtQty = (value: number) => value.toLocaleString('ru-RU', { maximumSignificantDigits: 5 });
const pct = (value: number | null) => value === null ? '—' : `${value > 0 ? '+' : ''}${fmtNum(value)}%`;

type MainSeries = ISeriesApi<'Candlestick'> | ISeriesApi<'Area'>;
interface Bucket {
  allow: number;
  revise: number;
  deny: number;
}
const ts = (t: number): UTCTimestamp => t as UTCTimestamp;

/** Индекс последней свечи, начавшейся не позже времени t (секунды), либо -1. */
function barIndex(cs: Candle[], t: number): number {
  if (!cs.length || t < cs[0].t) return -1;
  let lo = 0;
  let hi = cs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cs[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  const step = cs.length > 1 ? cs[cs.length - 1].t - cs[cs.length - 2].t : 3600;
  return t > cs[cs.length - 1].t + step ? -1 : lo;
}

const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});
const fmtDateTime = (t: Time): string =>
  typeof t === 'number' ? dateFormat.format(t * 1000) : String(t);

function tickLabel(t: Time, type: TickMarkType): string | null {
  if (typeof t !== 'number') return null;
  const d = new Date(t * 1000);
  if (type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds) return d.toLocaleTimeString('ru-RU', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' });
  if (type === TickMarkType.Year) return d.toLocaleDateString('ru-RU', { timeZone: TIME_ZONE, year: 'numeric' });
  if (type === TickMarkType.Month) return d.toLocaleDateString('ru-RU', { timeZone: TIME_ZONE, month: 'short' });
  return d.toLocaleDateString('ru-RU', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit' });
}

const histOpts = {
  priceFormat: { type: 'custom' as const, formatter: (p: number) => (Number.isInteger(p) ? String(p) : ''), minMove: 1 },
  lastValueVisible: false,
  priceLineVisible: false,
  autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } | null; margins?: { above: number; below: number } } | null) => {
    const r = base();
    return { priceRange: { minValue: 0, maxValue: Math.max(2, r?.priceRange?.maxValue ?? 2) }, margins: r?.margins };
  },
};

/** Торговля на графике: линии планов и заявок, постановка новых уровней, подписи с кнопками. */
export interface ChartTrade {
  levels: PriceLevel[];
  zones: PriceZone[];
  placing: Placing | null;
  setPlacing: (mode: Placing | null) => void;
  onPlace: (prices: number[]) => void;
  onDrag: (key: string, price: number) => void;
  onMenu: (at: { x: number; y: number; price: number; room: number }) => void;
  tags: (grab: (key: string, clientY: number) => void) => ReactNode;
  overlay?: ReactNode;
}

export function TerminalCanvas({ markers, deals, trade, flow }: { markers: TerminalMarker[]; deals: Deal[]; trade: ChartTrade; flow: FlowView | null }) {
  const tagsRef = useRef<HTMLDivElement>(null);
  const planRef = useRef<PlanLayer | null>(null);
  const tradeRef = useRef(trade);
  tradeRef.current = trade;
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lineRef = useRef<ISeriesApi<'Area'> | null>(null);
  const averagesRef = useRef<Partial<Record<Period, ISeriesApi<'Line'>>>>({});
  const forecastSeriesRef = useRef<ISeriesApi<'Line'>[]>([]);
  const [showBand, setShowBand] = useState(true);
  const [showFlow, setShowFlow] = useState(true);
  const [showDeals, setShowDeals] = useState(true);
  const [active, setActive] = useState<Record<Period, boolean>>({ 20: false, 50: false });
  const histRef = useRef<Record<'allow' | 'revise' | 'deny', ISeriesApi<'Histogram'>> | null>(null);
  const repaintSignals = useRef<Array<() => void>>([]);
  const repaintFlow = useRef<Array<() => void>>([]);
  const repaintDeals = useRef<Array<() => void>>([]);
  const priceLines = useRef<{ s: MainSeries; l: IPriceLine }[]>([]);
  const lastKey = useRef('');
  const drawingRef = useRef<DrawingLayer | null>(null);
  const drawingKey = useRef('');
  const [drawing, setDrawing] = useState<DrawingState>({ tool: null, count: 0, selected: false, canUndo: false });
  const [hoverT, setHoverT] = useState<number | null>(null);
  const [view, setView] = useState<{ from: number; to: number } | null>(null);
  const [groupOpen, setGroupOpen] = useState<string | null>(null);
  /** Через сколько баров склеивать маркеры, чтобы стрелки не наезжали при плотном масштабе. */
  const [clusterWindow, setClusterWindow] = useState(1);

  const { openVerdict } = useInspectorDrawer();
  // openVerdict создаётся заново при каждом рендере: график держит его через ref и создаётся один раз.
  const openRef = useRef(openVerdict);
  openRef.current = openVerdict;

  const candles = useTerminalStore(s => s.candles);
  const range = useTerminalStore(s => s.range);
  const exchange = useTerminalStore(s => s.exchange);
  const assetStatus = useTerminalStore(s => s.assetStatus);
  const assetError = useTerminalStore(s => s.assetError);
  const asset = useTerminalStore(s => s.asset);
  const forecastZone = useTerminalStore(s => s.forecastZone);
  const forecastLoading = useTerminalStore(s => s.forecastLoading);
  const forecastError = useTerminalStore(s => s.forecastError);
  const mode = useTerminalStore(s => s.mode);
  const marketOnly = chartOnly(exchange);
  const levels = useTerminalStore(s => marketOnly ? null : s.levels);
  const intents = useTerminalStore(s => s.intents);
  const symbol = useTerminalStore(s => s.symbol);
  const onlyThis = useTerminalStore(s => s.onlyThis);
  const reloadAsset = useTerminalStore(s => s.reloadAsset);

  const seriesKey = `${symbol}|${exchange}|${range}|${asset?.source ?? ''}`;
  const tf = forecastInterval(exchange, range);
  const lastTime = candles[candles.length - 1]?.t;
  const demoClose = asset?.synthetic && asset.source === 'demo' ? candles.at(-1)?.c : undefined;
  const band = useMemo(() => prepareBand(forecastZone, symbol, tf, lastTime, demoClose),
    [forecastZone, symbol, tf, lastTime, demoClose]);
  const projected = showBand ? band : null;
  const averages = useMemo(() => ({
    20: simpleAverage(candles, 20),
    50: simpleAverage(candles, 50),
  }), [candles]);
  const visible = useMemo(() => barStats(candles, view?.from, view?.to), [candles, view]);

  const buckets: Bucket[] = useMemo(() => {
    const out: Bucket[] = candles.map(() => ({ allow: 0, revise: 0, deny: 0 }));
    if (!hasDecisions(exchange, symbol)) return out;
    for (const x of intents as IntentPoint[]) {
      if (onlyThis && x.s !== symbol) continue;
      const i = barIndex(candles, x.t);
      if (i >= 0) out[i][x.d === 'needs_approval' ? 'revise' : x.d] += 1;
    }
    return out;
  }, [candles, intents, onlyThis, symbol, exchange]);
  const bucketTotal = buckets.reduce((a, b) => a + b.allow + b.revise + b.deny, 0);

  const verdictMarks = useMemo(() => {
    const list: { m: TerminalMarker; bar: number }[] = [];
    for (const m of markers) {
      const t = Date.parse(m.ts) / 1000;
      if (!Number.isFinite(t)) continue;
      const bar = barIndex(candles, t);
      if (bar >= 0) list.push({ m, bar });
    }
    return list.sort((a, b) => a.bar - b.bar);
  }, [markers, candles]);

  /** Один бар и одна сторона — одна группа: подписи не наезжают друг на друга. */
  const markerGroups = useMemo(() => {
    const items = verdictMarks.map(x => ({ m: x.m, bar: x.bar, side: x.m.side, decision: x.m.decision }));
    return clusterMarkers(items, clusterWindow);
  }, [verdictMarks, clusterWindow]);

  const activeGroup = groupOpen ? markerGroups.find(g => g.key === groupOpen) ?? null : null;
  const groupItems = activeGroup ? activeGroup.items : [];

  const flowList = useMemo(() => showFlow && flow?.events ? flowMarks(flow.events, candles) : [], [showFlow, flow?.events, candles]);

  const placed = useMemo(() => (showDeals ? placeDeals(deals, candles) : []), [showDeals, deals, candles]);
  const outcome = useMemo(() => new Map(deals.map(x => [x.id, dealText(x)])), [deals]);
  /** Открытой сделке нужно место справа до её срока; прогноз это место уже занимает сам. */
  const tail = useMemo(() => {
    if (projected) return 2;
    const need = Math.max(2, ...placed.filter(d => d.live && d.passed).map(d => Math.ceil(d.to) - candles.length + 1));
    return Math.min(need, Math.max(4, Math.round(candles.length * 0.15)));
  }, [placed, projected, candles.length]);
  const hoverIdx = useMemo(() => (hoverT === null ? -1 : candles.findIndex(c => c.t === hoverT)), [hoverT, candles]);

  // SSE относится к шлюзу. OHLC берём из истории и проверенных биржевых обновлений.
  const latest = { candles, buckets, markerGroups, levels, averages, firstPrice: candles[0]?.c, flow: flowList, flowFrom: flow?.threshold ?? 1, deals: placed, focus: hoverIdx };
  drawingKey.current = `finvex.drawings.${exchange || 'auto'}.${symbol}`;
  const L = useRef(latest);
  L.current = latest;

  const applyLines = () => {
    for (const p of priceLines.current) p.s.removePriceLine(p.l);
    priceLines.current = [];
    const { levels: lv, firstPrice } = L.current;
    for (const s of [candleRef.current, lineRef.current]) {
      if (!s) continue;
      for (const l of lv ?? []) {
        if (!Number.isFinite(l.price) || l.price <= 0) continue;
        const cor = l.kind === 'corridor';
        priceLines.current.push({
          s,
          l: s.createPriceLine({ price: l.price, color: THEME.ink4, lineWidth: 1, lineStyle: cor ? LineStyle.Dashed : LineStyle.Dotted, axisLabelVisible: true, title: l.label || (cor ? 'предел цены' : l.kind) }),
        });
      }
      if (firstPrice > 0) {
        priceLines.current.push({ s, l: s.createPriceLine({ price: firstPrice, color: THEME.ink4, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: 'начало периода' }) });
      }
    }
  };

  const applyMarkers = () => { for (const paint of repaintSignals.current) paint(); };

  const applyHist = () => {
    const chart = chartRef.current;
    if (!chart) return;
    if (!bucketTotal) {
      // Снимаем сами серии: removePane оставляет их даты на оси, и новый период начинается с пустоты.
      for (const series of Object.values(histRef.current ?? {})) chart.removeSeries(series);
      histRef.current = null;
      return;
    }
    if (!histRef.current) {
      const hDeny = chart.addSeries(HistogramSeries, { ...histOpts, color: THEME.deny }, 1);
      const hRevise = chart.addSeries(HistogramSeries, { ...histOpts, color: THEME.revise }, 1);
      const hAllow = chart.addSeries(HistogramSeries, { ...histOpts, color: THEME.allow }, 1);
      histRef.current = { deny: hDeny, revise: hRevise, allow: hAllow };
      chart.panes()[0]?.setStretchFactor(4);
      chart.panes()[1]?.setStretchFactor(1);
    }
    const h = histRef.current;
    const { candles: cs, buckets: bk } = L.current;
    // Столбцы накладываются друг на друга: высокий (все) рисуется первым, низкий (allow) — поверх
    h.deny.setData(cs.map((c, i) => ({ time: ts(c.t), value: bk[i].allow + bk[i].revise + bk[i].deny })));
    h.revise.setData(cs.map((c, i) => ({ time: ts(c.t), value: bk[i].allow + bk[i].revise })));
    h.allow.setData(cs.map((c, i) => ({ time: ts(c.t), value: bk[i].allow })));
  };

  /** Стрелки не должны наезжать: при плотном масштабе соседние маркеры склеиваются. */
  const syncClusterWindow = () => {
    const chart = chartRef.current;
    const host = hostRef.current;
    if (!chart || !host) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const plotWidth = Math.max(160, (host.clientWidth || 640) - 84);
    const pxPerBar = plotWidth / Math.max(1, range.to - range.from);
    const next = Math.min(12, Math.max(1, Math.ceil(16 / pxPerBar)));
    setClusterWindow(prev => (prev === next ? prev : next));
  };

  const fit = () => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.priceScale('right').applyOptions({ autoScale: true });
    chart.timeScale().fitContent();
  };

  const zoom = (factor: number) => {
    const scale = chartRef.current?.timeScale();
    const r = scale?.getVisibleLogicalRange();
    if (!r || !scale) return;
    const length = candles.length + (projected?.extra ?? 0);
    const width = Math.max(3, Math.min(length + 4, (r.to - r.from) * factor));
    const to = Math.min(length + 2, Math.max(width - 1, (r.from + r.to + width) / 2));
    scale.setVisibleLogicalRange({ from: to - width, to });
  };

  const priorBars = useRef<typeof candles>([]);
  const refit = useRef(false);
  const applyData = (resetView: boolean) => {
    const chart = chartRef.current;
    const cs = L.current.candles;
    if (!chart || !candleRef.current || !lineRef.current) return;
    const prior = priorBars.current;
    priorBars.current = cs;
    if (publicMarket && !resetView && cs.length > 1 && prior.length === cs.length &&
        prior.at(-2) === cs.at(-2) && prior.at(-1)?.t === cs.at(-1)?.t) {
      const bar = cs.at(-1)!;
      const time = ts(bar.t);
      candleRef.current.update({ time, open: bar.o, high: bar.h, low: bar.l, close: bar.c });
      lineRef.current.update({ time, value: bar.c });
      for (const p of PERIODS) {
        const value = L.current.averages[p].at(-1);
        if (value != null) averagesRef.current[p]?.update({ time, value });
      }
      return;
    }
    const keep = resetView ? null : chart.timeScale().getVisibleLogicalRange();
    const d = priceDigits(cs.length ? cs[cs.length - 1].c : null);
    const priceFormat = {
      type: 'custom' as const, formatter: (price: number) => fmtNum(price, d), minMove: Math.pow(10, -d),
      tickmarksFormatter: (prices: number[]) => {
        const step = Math.abs(prices[1] - prices[0]) || 0;
        const labels = [L.current.candles.at(-1)?.c, ...(L.current.levels ?? []).map(level => level.price)];
        return prices.map(price => labels.some(v => v != null && Math.abs(v - price) < step * 0.42)
          ? '' : fmtNum(price, d));
      },
    };
    candleRef.current.applyOptions({ priceFormat });
    lineRef.current.applyOptions({ priceFormat });
    candleRef.current.setData(cs.map(c => ({ time: ts(c.t), open: c.o, high: c.h, low: c.l, close: c.c })));
    lineRef.current.setData(cs.map(c => ({ time: ts(c.t), value: c.c })));
    for (const period of PERIODS) {
      const series = averagesRef.current[period];
      const values = L.current.averages[period];
      series?.applyOptions({ priceFormat, pointMarkersVisible: cs.length === period });
      series?.setData(cs.flatMap((bar, i) => {
        const value = values[i];
        return value === null ? [] : [{ time: ts(bar.t), value }];
      }));
    }
    refit.current = resetView;
    if (cs.length && !keep) fit();
    else if (keep) chart.timeScale().setVisibleLogicalRange(keep);
    if (resetView) {
      setView(null);
      setHoverT(null);
      setGroupOpen(null);
    }
  };

  // 1. График создаётся один раз и уничтожается при размонтировании
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const line = { color: '#678299', style: LineStyle.Dashed, width: 1 as const, labelBackgroundColor: '#26445c' };
    const chart = createChart(host, {
      width: host.clientWidth, height: host.clientHeight,
      handleScroll: { vertTouchDrag: false },
      layout: { background: { type: ColorType.Solid, color: surface }, textColor: '#98aabf', fontSize: 12, fontFamily: FONT_MONO, panes: { separatorColor: '#202832', separatorHoverColor: '#39536c' }, attributionLogo: false },
      grid: { vertLines: { color: '#131a21' }, horzLines: { color: '#1e2731' } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: line, horzLine: line },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.16 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 2, minBarSpacing: 0.2, lockVisibleTimeRangeOnResize: true, tickMarkFormatter: tickLabel },
      localization: { locale: 'ru-RU', timeFormatter: fmtDateTime },
    });
    chartRef.current = chart;
    // При переходе между компоновками ширина оси тоже меняется. Сохраняем
    // логическое окно явно, чтобы на телефоне не пропала часть выбранного года.
    let width = host.clientWidth;
    let pending: { from: number; to: number; key: string } | null = null;
    let timer = 0;
    const resize = new ResizeObserver(() => {
      const next = host.clientWidth;
      if (!next || !host.clientHeight) return;
      const scale = chart.timeScale();
      if (next !== width && !pending && L.current.candles.length) {
        const previous = scale.getVisibleLogicalRange();
        if (previous) pending = { ...previous, key: lastKey.current };
      }
      width = next;
      chart.resize(next, host.clientHeight);
      if (!pending) return;
      // Переход от бокового меню к мобильной навигации даёт несколько
      // промежуточных размеров. Восстанавливаем исходное окно после последнего.
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const original = pending;
        pending = null;
        if (!original || original.key !== lastKey.current) return;
        if (original.from <= 0.5 && original.to >= L.current.candles.length - 1) scale.fitContent();
        else scale.setVisibleLogicalRange({ from: original.from, to: original.to });
      }, 80);
    });
    resize.observe(host);
    // Канвас lightweight-charts не фокусируем: role="img" не должен содержать интерактивных потомков.
    for (const c of host.querySelectorAll('canvas')) {
      c.removeAttribute('tabindex');
      c.setAttribute('aria-hidden', 'true');
      c.setAttribute('role', 'presentation');
    }
    // Ссылка-подпись lightweight-charts внутри aria-hidden графика не должна быть фокусируемой.
    for (const a of host.querySelectorAll('a')) {
      a.removeAttribute('href');
      a.removeAttribute('tabindex');
      a.setAttribute('aria-hidden', 'true');
      a.setAttribute('role', 'presentation');
    }

    const candle = chart.addSeries(CandlestickSeries, {
      upColor: surface,
      borderUpColor: '#a6e2ff',
      wickUpColor: '#a6e2ff',
      downColor: '#718599',
      borderDownColor: '#8496a9',
      wickDownColor: '#8496a9',
      priceLineVisible: false,
    });
    const lineS = chart.addSeries(AreaSeries, {
      lineColor: '#a4deff', topColor: 'rgba(84,174,255,.26)', bottomColor: 'rgba(84,174,255,.005)',
      lineWidth: 2, priceLineStyle: LineStyle.Dashed, priceLineColor: '#507087', crosshairMarkerRadius: 4,
    });
    for (const period of PERIODS) {
      averagesRef.current[period] = chart.addSeries(LineSeries, {
        color: AVERAGE_COLOR[period], lineWidth: 2, lineStyle: period === 20 ? LineStyle.Solid : LineStyle.Dashed,
        visible: false, priceLineVisible: false, lastValueVisible: false,
      });
    }
    candleRef.current = candle;
    lineRef.current = lineS;
    repaintFlow.current = [candle, lineS].map(series => flowLayer(chart, series, () => L.current));
    repaintDeals.current = [candle, lineS].map(series => dealLayer(chart, series, () => L.current));
    repaintSignals.current = [candle, lineS].map(series => signalLayer(chart, series, () => L.current));

    // Планы раньше рисунков: если указатель попал в линию плана, рисование его не получает.
    const plans = new PlanLayer(chart, [candle, lineS], host, tagsRef.current!, () => L.current.candles, {
      place: prices => tradeRef.current.onPlace(prices),
      drag: (key, price) => tradeRef.current.onDrag(key, price),
      menu: at => tradeRef.current.onMenu({ ...at, room: hostRef.current?.clientHeight ?? 440 }),
    });
    planRef.current = plans;
    let live = true;
    void import('./drawings').then(m => {
      if (!live) return;
      drawingRef.current = new m.DrawingLayer(chart, [candle, lineS], host, () => L.current.candles, setDrawing);
      drawingRef.current.load(drawingKey.current);
    });

    chart.subscribeCrosshairMove(p => setHoverT(p.point && typeof p.time === 'number' ? p.time : null));
    chart.subscribeClick(p => {
      const id = p.hoveredObjectId;
      if (typeof id === 'string' && id.startsWith('grp:')) {
        setGroupOpen(id.slice(4));
        return;
      }
      setGroupOpen(null);
      if (typeof id === 'string') openRef.current(id);
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(r => {
      if (!r) return;
      const from = Math.ceil(r.from - 1e-6);
      const to = Math.floor(r.to + 1e-6);
      setView(prev => prev?.from === from && prev.to === to ? prev : { from, to });
      syncClusterWindow();
    });

    return () => {
      window.clearTimeout(timer);
      resize.disconnect();
      plans.destroy();
      planRef.current = null;
      live = false;
      drawingRef.current?.destroy();
      drawingRef.current = null;
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      lineRef.current = null;
      histRef.current = null;
      averagesRef.current = {};
      forecastSeriesRef.current = [];
      repaintSignals.current = [];
      repaintFlow.current = [];
      repaintDeals.current = [];
      priceLines.current = [];
      lastKey.current = '';
    };
  }, []);

  // 2. Данные: масштаб сбрасывается только при смене тикера/биржи/периода
  useEffect(() => {
    const changed = lastKey.current !== seriesKey;
    lastKey.current = seriesKey;
    applyData(changed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles, seriesKey]);

  // Only the median and two quantiles contribute time points; paths share one renderer.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const scale = chart.timeScale();
    const before = scale.getVisibleLogicalRange();
    const atFullRange = !before || (before.from <= 0.5 && before.to >= candles.length - 1);
    const previous = forecastSeriesRef.current;
    if (!previous.length && !projected) return;
    for (const series of previous) chart.removeSeries(series);
    forecastSeriesRef.current = [];
    if (projected) {
      const digits = priceDigits(projected.reference);
      for (const key of ['low', 'high', 'mid'] as const) {
        const mid = key === 'mid';
        const series = chart.addSeries(LineSeries, {
          color: mid ? '#d2efff' : '#426e91', lineWidth: mid ? 2 : 1,
          lineStyle: mid ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible:false, lastValueVisible:false, crosshairMarkerVisible:mid,
          priceFormat:{ type:'price', precision:digits, minMove:10 ** -digits },
        });
        series.setData(projected.plot.map(p => ({ time:p.time, value:p[key] })));
        if (mid) {
          const views = [fanView(chart, series, projected)];
          series.attachPrimitive({ paneViews: () => views });
        }
        forecastSeriesRef.current.push(series);
      }
    }
    if (atFullRange || (before && before.from >= candles.length - 1)) scale.fitContent();
    else if (before) scale.setVisibleLogicalRange(before);
  }, [projected, candles.length]);

  // 3. Тип графика: линия или свечи
  useEffect(() => {
    candleRef.current?.applyOptions({ visible: mode === 'candles' });
    lineRef.current?.applyOptions({ visible: mode !== 'candles' });
  }, [mode]);

  useEffect(() => {
    for (const period of PERIODS) {
      averagesRef.current[period]?.applyOptions({ visible: active[period] && candles.length >= period });
    }
  }, [active, candles.length]);
  useEffect(() => drawingRef.current?.load(drawingKey.current), [exchange, symbol]);
  useEffect(() => drawingRef.current?.redraw(), [candles, mode]);
  useEffect(() => planRef.current?.set(trade.levels, trade.zones), [trade.levels, trade.zones, candles, mode]);
  useEffect(() => {
    if (trade.placing && drawing.tool) drawingRef.current?.pick(null);
    planRef.current?.place(trade.placing);
  }, [trade.placing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(applyLines, [levels, candles]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => repaintFlow.current.forEach(redraw => redraw()), [flowList, mode]);
  useEffect(() => repaintDeals.current.forEach(redraw => redraw()), [placed, hoverIdx, mode]);
  useEffect(() => {
    const scale = chartRef.current?.timeScale();
    if (!scale) return;
    const seen = scale.getVisibleLogicalRange();
    scale.applyOptions({ rightOffset: tail });
    if (!seen || (seen.from <= 0.5 && seen.to >= candles.length - 1)) scale.fitContent();
    else scale.setVisibleLogicalRange(seen);
  }, [tail]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(applyMarkers, [markerGroups]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    applyHist();
    // Гистограмма обновляется после свечей: до этого места на оси ещё лежат даты прошлого периода.
    if (refit.current) fit();
    refit.current = false;
  }, [buckets, bucketTotal]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!groupOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setGroupOpen(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [groupOpen]);

  const showState = assetStatus !== 'ready';
  const forecastReady = Boolean(projected);
  const projection = projected?.points.find(p => p.time === hoverT);
  const up = forecastZone?.up_probability;
  const upPct = up != null && up >= 0 && up <= 1 && forecastZone?.probability_available !== false ? Math.round(up * 100) : null;
  const forecastIssue = forecastZone?.status === 'disabled' ? 'расчёт выключен'
    : forecastZone?.status === 'unsupported' ? 'для 10 мин недоступен'
    : forecastZone?.status === 'mismatch' ? 'свеча не совпала'
    : forecastZone?.status === 'unavailable' ? 'не загружен'
    : forecastZone?.status === 'error' ? 'ошибка расчёта'
    : forecastError ? 'нет ответа сервера'
    : forecastZone?.source === 'demo' && forecastZone.status === 'ok' ? 'демопрогноз не совпадает со свечами'
    : forecastZone?.stale ? 'прогноз устарел' : forecastZone?.status === 'ok' ? 'нет актуального горизонта' : 'недоступен';
  const idx = hoverT !== null ? hoverIdx : visible?.end ?? -1;
  const cur = idx >= 0 ? candles[idx] : null;
  const bk = idx >= 0 ? buckets[idx] : null;
  const marks = idx >= 0 ? verdictMarks.filter(v => v.bar === idx) : [];
  const large = hoverIdx >= 0 ? flowList.filter(m => m.bar === hoverIdx) : [];
  const d = priceDigits(cur?.c);
  const pricePrecision = priceDigits(visible?.last);
  const tool = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-sm px-2 text-xs text-muted hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 aria-pressed:bg-steel-soft aria-pressed:text-ink';

  // Высота фиксирована и не зависит от состояния: иначе загрузка/ошибка сдвигает страницу (CLS).
  return (
    <div
      className="relative flex h-[var(--terminal-chart-height)] w-full select-none flex-col overflow-hidden rounded-lg border border-line bg-card"
      aria-busy={assetStatus === 'loading'}
      data-markers={markers.length}
    >
      <p className="sr-only">
        {`График ${symbol}, период ${range}. ${asset ? `${candles.length} баров, источник ${sourceLabel(asset.source)}.` : 'Данные ещё не загружены.'} Покупки — стрелки вверх под баром, продажи — вниз над баром, цвет — статус решения; маркеров ${markers.length}.${forecastReady ? ` Прогноз: ${forecastZone?.up_probability == null ? 'диапазон 80 %' : `${Math.round((forecastZone?.up_probability ?? 0) * 100)}% сценариев выше последней цены`}.` : ''} Колесо масштабирует, перетаскивание сдвигает.`}
      </p>

      {!showState && (
        <div className="shrink-0 border-b border-line">
          <div className="flex flex-wrap items-center justify-between gap-1 border-b border-line bg-raised/50 px-2 py-1">
            <div role="group" aria-label="Скользящие средние" className="flex items-center gap-1">
              {PERIODS.map(period => {
                const available = candles.length >= period;
                const enabled = active[period] && available;
                const hint = available ? `Средняя цена закрытия за ${period} свечей` : `Нужно ${period} свечей, загружено ${candles.length}`;
                return (
                  <button type="button" key={period} disabled={!available} aria-pressed={enabled}
                    title={hint} aria-label={`SMA ${period} · ${hint}`} className={tool}
                    onClick={() => setActive(prev => ({ ...prev, [period]: !prev[period] }))}>
                    <span className={`w-3 border-t-2 ${period === 50 ? 'border-dashed' : ''}`}
                      style={{ borderColor: AVERAGE_COLOR[period] }} />
                    SMA {period}
                    {enabled && idx >= 0 && <span className={`hidden sm:inline ${MONO}`} style={{ color: AVERAGE_COLOR[period] }}>
                      {fmtNum(averages[period][idx], d)}
                    </span>}
                  </button>
                );
              })}
              {!!flow?.events?.length && <button type="button" className={tool} aria-pressed={showFlow} data-flow-toggle
                title={`Сделки крупнее ${sum(flow.threshold)}`} onClick={() => setShowFlow(v => !v)}>
                <span className="h-2 w-2 rounded-full border" style={{ borderColor: SIDE_COLOR.buy, background: SIDE_COLOR.buy + '59' }} />Крупные
              </button>}
              {deals.length > 0 && <button type="button" className={tool} aria-pressed={showDeals} data-deals-toggle={deals.length}
                title="Вход, стоп, цель и выход по заявкам агентов" onClick={() => setShowDeals(v => !v)}>
                <span className="h-0.5 w-3.5 rounded-full" style={{ background: signalInk.allow }} />Сделки
              </button>}
            </div>

            <div role="group" aria-label="Масштаб графика" className="flex items-center">
              <button type="button" className={tool} aria-label="Отдалить график" onClick={() => zoom(1.5)}><Icon name="minus" size={14} /></button>
              <button type="button" className={tool} aria-label="Приблизить график" onClick={() => zoom(2 / 3)}><Icon name="plus" size={14} /></button>
              <button type="button" className={tool} aria-label="Сбросить масштаб" title="Показать весь период" onClick={fit}>
                <Icon name="refresh" size={13} /><span className="hidden sm:inline">Весь период</span>
              </button>
            </div>
          </div>
          <div className={`flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs text-ink ${MONO}`} data-ohlc>
            {projection ? <>
              <span className="text-steel-200">Прогноз · {fmtDateTime(projection.time)} МСК</span>
              <span>От {fmtNum(projection.low, pricePrecision)}</span>
              {!!forecastZone?.samples && <span>Медиана {fmtNum(projection.mid, pricePrecision)}</span>}
              <span>До {fmtNum(projection.high, pricePrecision)}</span>
            </> : cur ? <>
              <span className="text-muted">{fmtDateTime(ts(cur.t))} МСК</span>
              <span className="order-none text-steel-200 sm:order-last" title="От открытия до закрытия свечи">{pct(percentChange(cur.o, cur.c))}</span>
              <span className="flex basis-full flex-wrap justify-between gap-x-3 sm:basis-auto">
                {([['O', cur.o, 'Открытие'], ['H', cur.h, 'Максимум'], ['L', cur.l, 'Минимум'], ['C', cur.c, 'Закрытие']] as const)
                  .map(([key, value, label]) => <span key={key} title={label}><span className="text-muted">{key} </span>{fmtNum(value, d)}</span>)}
              </span>
            </> : <span className="text-muted">За пределами истории</span>}
          </div>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
      <DrawTools state={drawing} placing={trade.placing} onPlace={trade.setPlacing}
        onPick={t => { trade.setPlacing(null); planRef.current?.place(null); drawingRef.current?.pick(t); }} onUndo={() => drawingRef.current?.undo()}
        onRemove={() => drawingRef.current?.remove()} onClear={() => drawingRef.current?.clear()} />
      <div className="relative min-w-0 flex-1">
        <div ref={hostRef} className="absolute inset-0" aria-hidden="true" />
        <div ref={tagsRef} className="fx-levels" role="group" aria-label="Планы и заявки на графике" hidden={showState}>
          {trade.tags((key, y) => planRef.current?.grab(key, y))}
        </div>
        {!showState && trade.overlay}
        {!showState && large.length > 0 && (
          <div className={`pointer-events-none absolute bottom-7 left-2 z-10 flex flex-wrap gap-x-4 rounded-sm bg-card/95 px-2 py-1 text-xs text-ink ${MONO}`} data-flow-hover>
            {large.map(m => <span key={m.side} className="inline-flex items-center gap-1.5">
              <i className="h-2 w-2 rounded-full" style={{ background: SIDE_COLOR[m.side] }} />
              <span className="font-sans text-muted">{m.side === 'buy' ? 'Крупные покупки' : 'Крупные продажи'}</span>{sum(m.value)}{m.n > 1 ? ` · ${m.n}` : ''}
            </span>)}
          </div>
        )}
        {!showState && !activeGroup && hoverIdx >= 0 && marks.length > 0 && (
          <div className="pointer-events-none absolute left-2 right-16 top-1 z-10 text-xs">
            <span className="inline-flex flex-wrap items-center gap-x-3 rounded-sm bg-card/95 px-2 py-1 text-ink">
              {marks.slice(0, 3).map(({ m }) => (
                <span key={m.id} className="inline-flex items-center gap-1.5" style={{ color: DECISION_TEXT_COLOR[m.decision] }}>
                  <DecisionIcon d={m.decision} size={12} />
                  {DECISION_LABEL[m.decision]}
                  <span className={`text-ink ${MONO}`}>
                    {m.side === 'buy' ? 'покупка' : 'продажа'} ×{fmtQty(m.quantity)}, {m.agent}{outcome.get(m.id) ? ` · ${outcome.get(m.id)}` : ''}
                  </span>
                </span>
              ))}
              {marks.length > 3 ? <span className="text-muted">+{marks.length - 3}</span> : null}
              <span className="hidden text-muted sm:inline">· нажмите на маркер для просмотра</span>
            </span>
          </div>
        )}
      </div>
      </div>
      {!showState && (
        <div className="fx-chart-foot shrink-0 border-t border-line px-3 py-2 text-xs text-muted">
          <div className="fx-forecast" aria-label="Прогноз цены">
            {band ? <>
              <button type="button" aria-pressed={showBand} onClick={() => setShowBand(v => !v)}
                title={showBand ? 'Скрыть прогноз' : 'Показать прогноз'}>
                <Icon name="eye" size={14} /> Прогноз · {publicMarket ? asset?.timeframe : tf === '1h' ? '1 ч' : '1 д'}
              </button>
              {showBand && <>
                {band.demo && <span className="fx-replay" title="Расчёт по синтетическим свечам на дату демосессии. Не текущий рынок.">Демо · {fmtDateTime(ts(lastTime!))} МСК</span>}
                <span title="Цена остаётся внутри примерно в 80 % случаев">Диапазон 80 %</span>
                {upPct !== null && <span title="Доля траекторий выше исходной цены на последнем шаге, не сигнал к покупке">
                  Выше {fmtNum(band.reference, priceDigits(band.reference))}: <b>{upPct}%</b>
                </span>}
                {!!forecastZone?.samples && <span>Сценариев: {forecastZone.samples}</span>}
                {!!forecastZone?.agent?.count && <span>Агенты: {forecastZone.agent.buy}↑ / {forecastZone.agent.sell}↓</span>}
                {forecastZone?.agent?.conflict && <span className="text-revise">Расхождение с моделью</span>}
              </>}
            </> : <><span role="status" title={forecastError || forecastZone?.error || undefined}>
              Прогноз · {forecastLoading ? 'расчёт…' : forecastIssue}
            </span>
            {!forecastLoading && forecastZone?.status !== 'disabled' &&
              <button type="button" onClick={reloadAsset} aria-label="Повторить запрос прогноза">Повторить</button>}
            </>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1" data-visible-bars={visible?.count ?? 0}>
            <span>В окне <b className={`font-medium text-ink ${MONO}`}>{visible?.count ?? 0} / {candles.length}</b></span>
            <span>Мин <b className={`font-medium text-ink ${MONO}`}>{fmtNum(visible?.low, pricePrecision)}</b></span>
            <span>Макс <b className={`font-medium text-ink ${MONO}`}>{fmtNum(visible?.high, pricePrecision)}</b></span>
            <span title="Изменение между первым и последним видимыми закрытиями">Изменение <b className={`font-medium text-ink ${MONO}`}>{pct(visible?.change ?? null)}</b></span>
          </div>
          {bucketTotal > 0 ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-line pt-2">
              <span>Намерения на свечу · {onlyThis ? symbol : 'все тикеры'}</span>
              {bk && <span className={`inline-flex gap-3 ${MONO}`}>
                {(['allow', 'revise', 'deny'] as const).map(k => (
                  <span key={k} className="inline-flex items-center gap-1" style={{ color: signalInk[k] }}>
                    <DecisionIcon d={k} size={11} />{bk[k]}
                  </span>
                ))}
              </span>}
            </div>
          ) : hasDecisions(exchange, symbol) && <div className="mt-1 text-faint">В этой выборке нет намерений шлюза</div>}
        </div>
      )}
      {!showState && assetError && (
        <div role="status" className="absolute left-3 right-3 top-24 z-10 flex items-center gap-2 rounded-sm border border-revise/40 bg-card px-2 py-1 text-xs text-revise">
          <Icon name="alert" size={12} />
          Свечи не обновились. Показаны предыдущие данные.
          <button type="button" className="ml-auto underline" onClick={reloadAsset}>Повторить</button>
        </div>
      )}

      {activeGroup && groupItems.length ? (
        <div role="dialog" aria-label="Состав группы маркеров" className="absolute left-3 top-[76px] z-30 w-[min(340px,calc(100%-88px))] border border-line-strong bg-card p-2 shadow-lg">
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold text-ink">
              Маркеры · {activeGroup.side === 'buy' ? 'покупка' : 'продажа'} · <span className={MONO}>{groupItems.length}</span>
            </span>
            <button type="button" onClick={() => setGroupOpen(null)} aria-label="Закрыть состав группы" className="text-xs text-muted hover:text-ink">Закрыть</button>
          </div>
          <ul className="max-h-[168px] overflow-y-auto border-y border-line">
            {groupItems.map(({ m }) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => { setGroupOpen(null); openRef.current(m.id); }}
                  className="fx-row grid w-full grid-cols-[54px_minmax(0,1fr)_auto] items-center gap-2 px-1.5 py-1.5 text-left text-xs first:border-t-0"
                >
                  <span className={`text-muted ${MONO}`}>{new Date(m.ts).toLocaleTimeString('ru-RU', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' })}</span>
                  <span className="min-w-0 truncate text-ink">
                    <DecisionIcon d={m.decision} size={11} />
                    {m.side === 'buy' ? 'покупка' : 'продажа'} <span className={MONO}>{fmtQty(m.quantity)}</span> · {m.agent}
                    {outcome.get(m.id) ? <span className="block whitespace-normal text-muted">{outcome.get(m.id)}</span> : null}
                  </span>
                  <span style={{ color: signalInk[m.decision] }}>{DECISION_LABEL[m.decision]}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {showState ? (
        <div className="absolute inset-0 z-20 grid place-items-center bg-card p-6">
          <div className="w-full max-w-md">
            {assetStatus === 'loading' ? (
              <LoadingState
                compact
                title={`Загрузка свечей ${symbol}…`}
                description="Запрос прервётся через 20 с, если сервер не ответит."
              />
            ) : assetStatus === 'error' ? (
              <ErrorState
                compact
                title={`Не удалось получить свечи ${symbol}`}
                description={assetError ?? 'нет данных'}
                action={<Button variant="secondary" size="sm" onClick={reloadAsset}>Повторить</Button>}
              />
            ) : (
              <EmptyState
                compact
                icon="database"
                title={`Нет свечей ${symbol} за ${range}`}
                description="Источник вернул пустой список."
                action={<Button variant="secondary" size="sm" onClick={reloadAsset}>Запросить снова</Button>}
              />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
