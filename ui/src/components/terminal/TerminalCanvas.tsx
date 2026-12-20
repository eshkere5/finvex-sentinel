import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ColorType,
  CandlestickSeries,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  TickMarkType,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useInspectorDrawer } from '../../store/useInspectorStore';
import { useTerminalStore } from '../../store/useTerminalStore';
import { DecisionIcon } from '../ui/DecisionMark';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';
import { CHART, sourceLabel } from '../charts/chartTokens';

import { DECISION_COLOR, DECISION_LABEL, DECISION_TEXT_COLOR, FONT_MONO, STALE_AFTER_MIN, THEME, fmtAge, fmtNum, priceDigits } from '../../lib/theme';
import type { Candle, IntentPoint, TerminalMarker } from '../../types/terminal';
import { clusterMarkers, markerShape } from './markerModel';

const MONO = 'font-mono tabular-nums';
const DEFAULT_BARS = 90;
const INTENT_PANE_PX = 120;

type MainSeries = ISeriesApi<'Candlestick'> | ISeriesApi<'Line'>;
interface Bucket {
  allow: number;
  revise: number;
  deny: number;
}
const ts = (t: number): UTCTimestamp => t as UTCTimestamp;

/** Времена серии обязаны быть строго возрастающими и уникальными. */
function clean(candles: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const c of [...candles].sort((a, b) => a.t - b.t)) {
    if (out.length && out[out.length - 1].t === c.t) out[out.length - 1] = c;
    else out.push(c);
  }
  return out;
}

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

const fmtDateTime = (t: Time): string =>
  typeof t === 'number' ? new Date(t * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : String(t);

function tickLabel(t: Time, type: TickMarkType): string | null {
  if (typeof t !== 'number') return null;
  const d = new Date(t * 1000);
  if (type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds) return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (type === TickMarkType.Year) return String(d.getFullYear());
  if (type === TickMarkType.Month) return d.toLocaleDateString('ru-RU', { month: 'short' });
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
}

export function TerminalCanvas({ markers }: { markers: TerminalMarker[] }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lineRef = useRef<ISeriesApi<'Line'> | null>(null);
  const histRef = useRef<Record<'allow' | 'revise' | 'deny', ISeriesApi<'Histogram'>> | null>(null);
  const markerPlugins = useRef<ISeriesMarkersPluginApi<Time>[]>([]);
  const priceLines = useRef<{ s: MainSeries; l: IPriceLine }[]>([]);
  const lastKey = useRef('');
  const nBars = useRef(0);

  const [hoverT, setHoverT] = useState<number | null>(null);
  const [visibleT, setVisibleT] = useState<number | null>(null);
  const [customView, setCustomView] = useState(false);
  const [groupOpen, setGroupOpen] = useState<string | null>(null);
  /** Через сколько баров склеивать маркеры, чтобы стрелки не наезжали при плотном масштабе. */
  const [clusterWindow, setClusterWindow] = useState(1);

  const { openVerdict } = useInspectorDrawer();
  // openVerdict создаётся заново при каждом рендере: график держит его через ref и создаётся один раз.
  const openRef = useRef(openVerdict);
  openRef.current = openVerdict;

  const candlesRaw = useTerminalStore(s => s.candles);
  const range = useTerminalStore(s => s.range);
  const exchange = useTerminalStore(s => s.exchange);
  const assetStatus = useTerminalStore(s => s.assetStatus);
  const assetError = useTerminalStore(s => s.assetError);
  const asset = useTerminalStore(s => s.asset);
  const mode = useTerminalStore(s => s.mode);
  const levels = useTerminalStore(s => s.levels);
  const intents = useTerminalStore(s => s.intents);
  const symbol = useTerminalStore(s => s.symbol);
  const onlyThis = useTerminalStore(s => s.onlyThis);
  const tick = useTerminalStore(s => s.tick);
  const reloadAsset = useTerminalStore(s => s.reloadAsset);

  const candles = useMemo(() => clean(candlesRaw), [candlesRaw]);
  const seriesKey = `${symbol}|${exchange}|${range}`;
  const age = tick?.data_age_min ?? null;
  const stale = tick?.stale ?? (age !== null && age > STALE_AFTER_MIN);
  // Устаревшая цена или цена другого тикера не подмешивается в последнюю свечу как «живая».
  const livePrice = tick && tick.symbol === symbol && tick.price !== null && !stale ? tick.price : null;

  const buckets: Bucket[] = useMemo(() => {
    const out: Bucket[] = candles.map(() => ({ allow: 0, revise: 0, deny: 0 }));
    for (const x of intents as IntentPoint[]) {
      if (onlyThis && x.s !== symbol) continue;
      const i = barIndex(candles, x.t);
      if (i >= 0) out[i][x.d === 'needs_approval' ? 'revise' : x.d] += 1;
    }
    return out;
  }, [candles, intents, onlyThis, symbol]);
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

  // Последние значения для императивных функций графика
  const L = useRef({ candles, buckets, verdictMarks, markerGroups, levels, livePrice, firstPrice: asset?.first ?? null, symbol });
  L.current = { candles, buckets, verdictMarks, markerGroups, levels, livePrice, firstPrice: asset?.first ?? null, symbol };

  const applyLines = () => {
    for (const p of priceLines.current) p.s.removePriceLine(p.l);
    priceLines.current = [];
    const { levels: lv, firstPrice } = L.current;
    for (const s of [candleRef.current, lineRef.current]) {
      if (!s) continue;
      for (const l of lv) {
        if (!Number.isFinite(l.price) || l.price <= 0) continue;
        const cor = l.kind === 'corridor';
        priceLines.current.push({
          s,
          l: s.createPriceLine({ price: l.price, color: cor ? THEME.accent : THEME.ink4, lineWidth: 1, lineStyle: cor ? LineStyle.Dashed : LineStyle.Dotted, axisLabelVisible: true, title: l.label || (cor ? 'коридор' : l.kind) }),
        });
      }
      if (firstPrice !== null && firstPrice > 0) {
        priceLines.current.push({ s, l: s.createPriceLine({ price: firstPrice, color: THEME.ink4, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: 'начало периода' }) });
      }
    }
  };

  const applyMarkers = () => {
    const { candles: cs, markerGroups: groups } = L.current;
    const list: SeriesMarker<Time>[] = groups.map(g => {
      const single = g.items.length === 1 ? g.items[0].m : null;
      const { shape, position } = markerShape(g.side);
      // Покупка — стрелка вверх под баром, продажа — вниз над баром: стороны не перекрываются.
      return {
        time: ts(cs[g.bar].t),
        position,
        shape,
        size: 1,
        color: DECISION_COLOR[g.worst],
        id: single ? single.id : `grp:${g.bar}:${g.side}`,
        text: g.items.length > 1 ? `×${g.items.length}` : '',
      };
    });
    for (const p of markerPlugins.current) p.setMarkers(list);
  };

  const applyHist = () => {
    const h = histRef.current;
    if (!h) return;
    const { candles: cs, buckets: bk } = L.current;
    // Столбцы накладываются друг на друга: высокий (все) рисуется первым, низкий (allow) — поверх
    h.deny.setData(cs.map((c, i) => ({ time: ts(c.t), value: bk[i].allow + bk[i].revise + bk[i].deny })));
    h.revise.setData(cs.map((c, i) => ({ time: ts(c.t), value: bk[i].allow + bk[i].revise })));
    h.allow.setData(cs.map((c, i) => ({ time: ts(c.t), value: bk[i].allow })));
  };

  const liveUpdate = () => {
    const { candles: cs, livePrice: lp } = L.current;
    if (lp === null || !cs.length) return;
    const last = cs[cs.length - 1];
    candleRef.current?.update({ time: ts(last.t), open: last.o, high: Math.max(last.h, lp), low: Math.min(last.l, lp), close: lp });
    lineRef.current?.update({ time: ts(last.t), value: lp });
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

  const defaultView = () => {
    const chart = chartRef.current;
    const n = nBars.current;
    if (!chart || !n) return;
    if (n > DEFAULT_BARS) chart.timeScale().setVisibleLogicalRange({ from: n - DEFAULT_BARS, to: n - 1 + 3 });
    else chart.timeScale().fitContent();
  };

  const applyData = (resetView: boolean) => {
    const chart = chartRef.current;
    const cs = L.current.candles;
    if (!chart || !candleRef.current || !lineRef.current) return;
    const keep = resetView ? null : chart.timeScale().getVisibleLogicalRange();
    const d = priceDigits(cs.length ? cs[cs.length - 1].c : null);
    const priceFormat = { type: 'price' as const, precision: d, minMove: Math.pow(10, -d) };
    candleRef.current.applyOptions({ priceFormat });
    lineRef.current.applyOptions({ priceFormat });
    candleRef.current.setData(cs.map(c => ({ time: ts(c.t), open: c.o, high: c.h, low: c.l, close: c.c })));
    lineRef.current.setData(cs.map(c => ({ time: ts(c.t), value: c.c })));
    nBars.current = cs.length;
    applyHist();
    applyMarkers();
    applyLines();
    liveUpdate();
    if (resetView) defaultView();
    else if (keep) chart.timeScale().setVisibleLogicalRange(keep);
    setVisibleT(cs[cs.length - 1]?.t ?? null);
    window.setTimeout(syncClusterWindow, 0);
  };

  // 1. График создаётся один раз и уничтожается при размонтировании
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const line = { color: CHART.crosshair, style: LineStyle.Dashed, width: 1 as const, labelBackgroundColor: THEME.lineStrong };
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: THEME.s1 }, textColor: CHART.axis, fontSize: 12, fontFamily: FONT_MONO, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: CHART.grid } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: line, horzLine: line },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.14, bottom: 0.08 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 3, tickMarkFormatter: tickLabel },
      localization: { locale: 'ru-RU', timeFormatter: fmtDateTime },
    });
    chartRef.current = chart;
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
      upColor: THEME.s1,
      borderUpColor: THEME.priceUp,
      wickUpColor: THEME.priceUp,
      downColor: THEME.priceDown,
      borderDownColor: THEME.priceDown,
      wickDownColor: THEME.priceDown,
      priceLineVisible: false,
    });
    const lineS = chart.addSeries(LineSeries, { color: THEME.ink, lineWidth: 2, priceLineVisible: false, crosshairMarkerRadius: 4 });
    candleRef.current = candle;
    lineRef.current = lineS;
    markerPlugins.current = [createSeriesMarkers(candle, []), createSeriesMarkers(lineS, [])];

    const histOpts = {
      priceFormat: { type: 'custom' as const, formatter: (p: number) => (Number.isInteger(p) ? String(p) : ''), minMove: 1 },
      lastValueVisible: false,
      priceLineVisible: false,
      autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } | null; margins?: { above: number; below: number } } | null) => {
        const r = base();
        return { priceRange: { minValue: 0, maxValue: Math.max(2, r?.priceRange?.maxValue ?? 2) }, margins: r?.margins };
      },
    };
    const hDeny = chart.addSeries(HistogramSeries, { ...histOpts, color: THEME.deny }, 1);
    const hRevise = chart.addSeries(HistogramSeries, { ...histOpts, color: THEME.revise }, 1);
    const hAllow = chart.addSeries(HistogramSeries, { ...histOpts, color: THEME.allow }, 1);
    histRef.current = { deny: hDeny, revise: hRevise, allow: hAllow };
    chart.panes()[1]?.setHeight(INTENT_PANE_PX);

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
      const n = nBars.current;
      if (!r) return;
      const cs = L.current.candles;
      if (cs.length) {
        const i = Math.min(cs.length - 1, Math.max(0, Math.floor(r.to)));
        setVisibleT(cs[i]?.t ?? null);          // HUD следует за правым краем видимой области
      }
      if (n <= DEFAULT_BARS) return setCustomView(false);
      setCustomView(Math.abs(r.from - (n - DEFAULT_BARS)) > 1.5 || Math.abs(r.to - (n + 2)) > 1.5);
      syncClusterWindow();
    });

    return () => {
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      lineRef.current = null;
      histRef.current = null;
      markerPlugins.current = [];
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

  // 3. Тип графика: линия или свечи
  useEffect(() => {
    candleRef.current?.applyOptions({ visible: mode === 'candles' });
    lineRef.current?.applyOptions({ visible: mode !== 'candles' });
  }, [mode]);

  useEffect(liveUpdate, [livePrice]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(applyLines, [levels, asset?.first]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(applyMarkers, [markerGroups]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(applyHist, [buckets]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!groupOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setGroupOpen(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [groupOpen]);

  const showState = assetStatus !== 'ready';
  const hoverIdx = hoverT !== null ? candles.findIndex(c => c.t === hoverT) : -1;
  const visibleIdx = visibleT !== null ? candles.findIndex(c => c.t === visibleT) : -1;
  const idx = hoverIdx >= 0 ? hoverIdx : visibleIdx >= 0 ? visibleIdx : candles.length - 1;
  const cur = idx >= 0 ? candles[idx] : null;
  const bk = idx >= 0 ? buckets[idx] : null;
  const marks = idx >= 0 ? verdictMarks.filter(v => v.bar === idx) : [];
  const d = priceDigits(cur?.c);

  // Высота фиксирована и не зависит от состояния: иначе загрузка/ошибка сдвигает страницу (CLS).
  return (
    <div
      className="relative h-[var(--terminal-chart-height)] w-full select-none overflow-hidden rounded-lg border border-line bg-card"
      aria-busy={assetStatus === 'loading'}
      data-markers={markers.length}
    >
      <div ref={hostRef} className="absolute inset-0" aria-hidden="true" />
      <p className="sr-only">
        {`График ${symbol}, период ${range}. ${asset ? `${asset.candles.length} баров, источник ${sourceLabel(asset.source)}.` : 'Данные ещё не загружены.'} Покупки — стрелки вверх под баром, продажи — вниз над баром, цвет — статус решения; маркеров ${markers.length}. Колесо масштабирует, перетаскивание сдвигает.`}
      </p>

      {/* Подпись и значения под курсором — обычным текстом, без плавающего окна */}
      {!showState && cur ? (
        <div className="pointer-events-none absolute left-3 right-[84px] top-2 z-10 flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs">
          <span className="text-ink">{mode === 'candles' ? 'Свечи OHLC' : 'Цена закрытия'}</span>
          <span className={`text-muted ${MONO}`}>{fmtDateTime(ts(cur.t))}</span>
          {mode === 'candles' ? (
            <span className={`text-ink ${MONO}`}>
              <span className="text-muted">O </span>{fmtNum(cur.o, d)} <span className="text-muted">H </span>{fmtNum(cur.h, d)} <span className="text-muted">L </span>{fmtNum(cur.l, d)} <span className="text-muted">C </span>{fmtNum(cur.c, d)}
            </span>
          ) : (
            <span className={`text-ink ${MONO}`}>{fmtNum(cur.c, d)}</span>
          )}
          {hoverIdx >= 0 && marks.length ? (
            <span className="inline-flex flex-wrap items-center gap-x-3 text-ink">
              {marks.slice(0, 3).map(({ m }) => (
                <span key={m.id} className="inline-flex items-center gap-1.5" style={{ color: DECISION_TEXT_COLOR[m.decision] }}>
                  <DecisionIcon d={m.decision} size={12} />
                  {DECISION_LABEL[m.decision]}
                  <span className={`text-ink ${MONO}`}>
                    {m.side === 'buy' ? 'buy' : 'sell'} ×{m.quantity}, {m.agent}
                  </span>
                </span>
              ))}
              {marks.length > 3 ? <span className="text-muted">+{marks.length - 3}</span> : null}
              <span className="text-muted">· клик по маркеру откроет вердикт</span>
            </span>
          ) : null}

        </div>
      ) : null}

      {/* Подпись нижней панели */}
      {!showState ? (
        <div className="pointer-events-none absolute left-3 right-[84px] z-10 flex items-baseline justify-between text-xs" style={{ bottom: INTENT_PANE_PX + 6 }}>
          <span className="text-ink">Намерения шлюза на свечу, шт. · {onlyThis ? symbol : 'все тикеры'}</span>
          {bk ? (
            <span className={`inline-flex gap-3 ${MONO}`}>
              {(['allow', 'revise', 'deny'] as const).map(k => (
                <span key={k} className="inline-flex items-center gap-1" style={{ color: DECISION_COLOR[k] }}>
                  <DecisionIcon d={k} size={11} />
                  {bk[k]}
                </span>
              ))}
            </span>
          ) : null}
        </div>
      ) : null}
      {!showState && bucketTotal === 0 ? (
        <div className="pointer-events-none absolute left-0 right-[70px] z-10 grid place-items-center text-xs text-muted" style={{ bottom: 34, height: INTENT_PANE_PX - 36 }}>
          В загруженной выборке намерений для этого окна нет
        </div>
      ) : null}

      {customView ? (
        <button type="button" onClick={defaultView} className="fx-btn absolute bottom-[calc(120px+34px)] right-[84px] z-10 bg-card">
          Сбросить масштаб
        </button>
      ) : null}

      {stale && assetStatus === 'ready' ? (
        <div className="absolute left-3 top-9 z-10 inline-flex items-center gap-1.5 rounded-sm border border-revise/40 bg-card px-2 py-1 text-xs text-revise">
          <Icon name="alert" size={12} />
          Последняя цена от {fmtAge(age)}: в график не подмешивается
        </div>
      ) : null}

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
                  <span className={`text-muted ${MONO}`}>{new Date(m.ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span>
                  <span className="min-w-0 truncate text-ink">
                    <DecisionIcon d={m.decision} size={11} />
                    {m.side === 'buy' ? 'покупка' : 'продажа'} <span className={MONO}>{m.quantity}</span> · {m.agent}
                  </span>
                  <span className={DECISION_TEXT_COLOR[m.decision]}>{DECISION_LABEL[m.decision]}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-faint">Выберите строку, чтобы открыть вердикт.</p>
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
