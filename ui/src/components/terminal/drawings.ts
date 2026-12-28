import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive } from 'lightweight-charts';
import type { Candle } from '../../types/terminal';
import { fmtNum, priceDigits } from '../../lib/theme';

export const TOOLS = ['trend', 'ray', 'level', 'rect', 'fib', 'ruler'] as const;
export type Tool = typeof TOOLS[number];
/** Точка хранится временем и ценой, поэтому рисунок не съезжает при смене периода и масштаба. */
export interface Point { t: number; p: number }
export interface Drawing { id: string; tool: Tool; a: Point; b: Point }

type MainSeries = ISeriesApi<'Candlestick'> | ISeriesApi<'Area'>;
type XY = { x: number; y: number };
type Part = 'a' | 'b' | 'all';
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const INK = '#7cc4ff';
const FIB_INK = '#d9b482';
const MAX_DRAWINGS = 100;
const MAX_UNDO = 50;

/** Время в дробный номер бара и обратно. За краями истории шаг последней свечи продолжается. */
export function timeToIndex(cs: Candle[], t: number): number {
  const n = cs.length;
  if (n < 2) return 0;
  if (t <= cs[0].t) return (t - cs[0].t) / (cs[1].t - cs[0].t);
  if (t >= cs[n - 1].t) return n - 1 + (t - cs[n - 1].t) / (cs[n - 1].t - cs[n - 2].t);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cs[mid].t <= t) lo = mid; else hi = mid;
  }
  return lo + (t - cs[lo].t) / (cs[hi].t - cs[lo].t);
}

export function indexToTime(cs: Candle[], i: number): number {
  const n = cs.length;
  if (n < 2) return cs[0]?.t ?? 0;
  if (i <= 0) return cs[0].t + i * (cs[1].t - cs[0].t);
  if (i >= n - 1) return cs[n - 1].t + (i - n + 1) * (cs[n - 1].t - cs[n - 2].t);
  const lo = Math.floor(i);
  return cs[lo].t + (i - lo) * (cs[lo + 1].t - cs[lo].t);
}

export function segmentDistance(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const k = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - k * dx, p.y - a.y - k * dy);
}

/** Отрезки фигуры в пикселях: по ним и рисуем, и ищем попадание. */
export function segments(tool: Tool, a: XY, b: XY, width: number): [XY, XY][] {
  if (tool === 'level') return [[{ x: 0, y: a.y }, { x: width, y: a.y }]];
  if (tool === 'ray') {
    const dx = b.x - a.x;
    if (Math.abs(dx) < 0.5) return [[a, { x: a.x, y: b.y >= a.y ? a.y + 1e4 : a.y - 1e4 }]];
    const end = dx > 0 ? width : 0;
    return [[a, (end - a.x) / dx > 1 ? { x: end, y: a.y + (b.y - a.y) * (end - a.x) / dx } : b]];
  }
  if (tool === 'fib') {
    const x1 = Math.min(a.x, b.x);
    const x2 = Math.max(a.x, b.x, x1 + 40);
    return FIB.map(k => { const y = b.y + (a.y - b.y) * k; return [{ x: x1, y }, { x: x2, y }]; });
  }
  if (tool === 'rect' || tool === 'ruler') {
    const c = { x: b.x, y: a.y };
    const d = { x: a.x, y: b.y };
    return [[a, c], [c, b], [b, d], [d, a]];
  }
  return [[a, b]];
}

function valid(raw: unknown): raw is Drawing {
  const d = raw as Drawing;
  const point = (x: Point | undefined) => Number.isFinite(x?.t) && Number.isFinite(x?.p);
  return typeof d?.id === 'string' && TOOLS.includes(d.tool) && point(d.a) && point(d.b);
}

export function readDrawings(key: string): Drawing[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter(valid).slice(-MAX_DRAWINGS) : [];
  } catch { return []; }
}

export interface DrawingState { tool: Tool | null; count: number; selected: boolean; canUndo: boolean }

/** Слой рисования: хранит фигуры, перехватывает указатель только когда рисует или попал в фигуру. */
export class DrawingLayer {
  private items: Drawing[] = [];
  private undoStack: Drawing[][] = [];
  private tool: Tool | null = null;
  private draft: Drawing | null = null;
  private selected: string | null = null;
  private drag: { part: Part; from: Point; origin: Drawing; before: Drawing[]; moved: boolean } | null = null;
  private down: XY | null = null;
  private engaged = false;
  private key = '';
  private repaint: Array<() => void> = [];
  private off: Array<() => void> = [];

  constructor(private chart: IChartApi, private series: MainSeries[], private host: HTMLElement,
    private candles: () => Candle[], private notify: (s: DrawingState) => void) {
    for (const s of series) this.attach(s);
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      host.addEventListener(type, fn, { capture: true, passive: false });
      this.off.push(() => host.removeEventListener(type, fn, { capture: true }));
    };
    on('pointerdown', e => this.onDown(e));
    on('pointermove', e => this.onMove(e));
    on('pointerup', e => this.onUp(e));
    on('pointercancel', () => this.cancelDrag());
    // График слушает мышь и касания отдельно: глушим их, пока указатель занят рисованием.
    const mute = (e: Event) => { if (this.engaged) { e.stopPropagation(); if (e.cancelable) e.preventDefault(); } };
    on('mousedown', mute);
    on('touchstart', mute);
    on('touchmove', mute);
    const keys = (e: KeyboardEvent) => this.onKey(e);
    window.addEventListener('keydown', keys, true);
    this.off.push(() => window.removeEventListener('keydown', keys, true));
  }

  destroy() { for (const fn of this.off) fn(); this.off = []; }

  load(key: string) {
    if (key === this.key) return;
    this.key = key;
    this.items = readDrawings(key);
    this.undoStack = [];
    this.tool = null; this.draft = null; this.selected = null; this.drag = null; this.engaged = false;
    this.changed();
  }

  pick(tool: Tool | null) {
    this.tool = this.tool === tool ? null : tool;
    this.draft = null;
    this.selected = null;
    this.changed();
  }

  remove() {
    if (!this.selected) return;
    this.commit(this.items.filter(d => d.id !== this.selected));
    this.selected = null;
    this.changed();
  }

  clear() { if (this.items.length) { this.commit([]); this.selected = null; this.changed(); } }

  undo() {
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.items = previous;
    this.selected = null;
    this.save();
    this.changed();
  }

  redraw() { for (const fn of this.repaint) fn(); }

  private save() { try { localStorage.setItem(this.key, JSON.stringify(this.items)); } catch { /* хранилище недоступно */ } }

  private commit(next: Drawing[], before = this.items) {
    this.undoStack = [...this.undoStack, before].slice(-MAX_UNDO);
    this.items = next.slice(-MAX_DRAWINGS);
    this.save();
  }

  private changed() {
    this.notify({ tool: this.tool, count: this.items.length, selected: this.selected !== null, canUndo: this.undoStack.length > 0 });
    this.host.style.cursor = this.tool ? 'crosshair' : '';
    this.redraw();
  }

  // ---- координаты
  private main() { return this.series.find(s => s.options().visible) ?? this.series[0]; }

  private axis(): { x0: number; step: number } | null {
    const scale = this.chart.timeScale();
    // logicalToCoordinate принимает только целые номера, дробную часть считаем сами.
    const x0 = scale.logicalToCoordinate(0 as never);
    const x1 = scale.logicalToCoordinate(1 as never);
    return x0 == null || x1 == null || x1 === x0 ? null : { x0, step: x1 - x0 };
  }

  private toXY(p: Point): XY | null {
    const axis = this.axis();
    const y = this.main().priceToCoordinate(p.p);
    return axis && y != null ? { x: axis.x0 + timeToIndex(this.candles(), p.t) * axis.step, y } : null;
  }

  private toPoint(xy: XY): Point | null {
    const axis = this.axis();
    const p = this.main().coordinateToPrice(xy.y);
    return axis && p != null && p > 0 && this.candles().length > 1
      ? { t: indexToTime(this.candles(), (xy.x - axis.x0) / axis.step), p } : null;
  }

  private at(e: PointerEvent): XY | null {
    const box = this.host.getBoundingClientRect();
    const xy = { x: e.clientX - box.left, y: e.clientY - box.top };
    const height = this.chart.panes()[0]?.getHeight() ?? box.height;
    return xy.x >= 0 && xy.x <= this.chart.timeScale().width() && xy.y >= 0 && xy.y <= height ? xy : null;
  }

  private hit(xy: XY): { id: string; part: Part } | null {
    const width = this.chart.timeScale().width();
    for (const d of [...this.items].reverse()) {
      const a = this.toXY(d.a);
      const b = this.toXY(d.b);
      if (!a || !b) continue;
      if (d.id === this.selected && d.tool !== 'level') {
        if (Math.hypot(xy.x - a.x, xy.y - a.y) < 10) return { id: d.id, part: 'a' };
        if (Math.hypot(xy.x - b.x, xy.y - b.y) < 10) return { id: d.id, part: 'b' };
      }
      if (segments(d.tool, a, b, width).some(([p, q]) => segmentDistance(xy, p, q) < 6)) return { id: d.id, part: 'all' };
    }
    return null;
  }

  // ---- указатель и клавиатура
  private onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const xy = this.at(e);
    const point = xy && this.toPoint(xy);
    if (!xy || !point) return;
    if (this.tool) {
      this.take(e);
      this.down = xy;
      if (this.draft) this.draft = { ...this.draft, b: point };
      else this.draft = { id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, tool: this.tool, a: point, b: point };
      this.redraw();
      return;
    }
    const target = this.hit(xy);
    if (target) {
      this.take(e);
      const origin = this.items.find(d => d.id === target.id)!;
      this.selected = target.id;
      this.drag = { part: target.part, from: point, origin, before: this.items, moved: false };
      this.changed();
    } else if (this.selected) {
      this.selected = null;
      this.changed();
    }
  }

  private onMove(e: PointerEvent) {
    const xy = this.at(e);
    if (!xy) return;
    const point = this.toPoint(xy);
    if (!point) return;
    if (this.draft) {
      this.draft = { ...this.draft, b: point };
      this.redraw();
    } else if (this.drag) {
      const { part, from, origin } = this.drag;
      const shift = (p: Point): Point => ({ t: p.t + point.t - from.t, p: p.p + point.p - from.p });
      const next = part === 'all' ? { ...origin, a: shift(origin.a), b: shift(origin.b) } : { ...origin, [part]: point };
      if (next.a.p <= 0 || next.b.p <= 0) return;
      this.drag.moved = true;
      this.items = this.items.map(d => d.id === origin.id ? next : d);
      this.redraw();
    } else if (!this.tool && e.pointerType === 'mouse') {
      this.host.style.cursor = this.hit(xy) ? 'pointer' : '';
    }
  }

  private onUp(e: PointerEvent) {
    if (this.draft && this.down) {
      const xy = this.at(e) ?? this.down;
      const second = Math.hypot(xy.x - this.down.x, xy.y - this.down.y) > 6;
      const a = this.toXY(this.draft.a);
      const apart = a !== null && Math.hypot(this.down.x - a.x, this.down.y - a.y) > 6;
      this.down = null;
      if (this.draft.tool === 'level' || second || apart) {
        const done = this.draft.tool === 'level' ? { ...this.draft, a: this.draft.b } : this.draft;
        this.commit([...this.items, done]);
        this.selected = done.id;
        this.draft = null;
        this.tool = null;
      }
      this.changed();
    } else if (this.drag) {
      const { before, moved } = this.drag;
      this.drag = null;
      if (moved) this.commit(this.items, before);
      this.changed();
    }
    this.release(e);
  }

  private cancelDrag() {
    if (this.drag) this.items = this.drag.before;
    this.drag = null; this.draft = null; this.down = null; this.engaged = false;
    this.changed();
  }

  private take(e: PointerEvent) {
    this.engaged = true;
    e.stopPropagation();
    this.host.setPointerCapture(e.pointerId);
  }

  private release(e: PointerEvent) {
    if (this.host.hasPointerCapture(e.pointerId)) this.host.releasePointerCapture(e.pointerId);
    this.engaged = false;
  }

  private onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
    if (e.key === 'Escape' && (this.tool || this.draft || this.selected)) {
      this.tool = null; this.draft = null; this.selected = null; this.down = null;
      this.changed();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) this.remove();
    else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'KeyZ' && this.undoStack.length) this.undo();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // ---- отрисовка
  private attach(series: MainSeries) {
    let update: (() => void) | undefined;
    const view: IPrimitivePaneView = {
      zOrder: () => 'top',
      renderer: () => ({
        draw: target => {
          if (series !== this.main()) return;
          target.useMediaCoordinateSpace(({ context, mediaSize }) => {
            context.save();
            for (const d of this.draft ? [...this.items, this.draft] : this.items) {
              this.paint(context, d, mediaSize.width);
            }
            context.restore();
          });
        },
      }),
    };
    const views = [view];
    const primitive: ISeriesPrimitive = {
      attached: ({ requestUpdate }) => { update = requestUpdate; },
      detached: () => { update = undefined; },
      paneViews: () => views,
    };
    series.attachPrimitive(primitive);
    this.repaint.push(() => update?.());
  }

  private paint(ctx: CanvasRenderingContext2D, d: Drawing, width: number) {
    const a = this.toXY(d.a);
    const b = this.toXY(d.b);
    if (!a || !b) return;
    const active = d.id === this.selected || d === this.draft;
    const ink = d.tool === 'fib' ? FIB_INK : INK;
    ctx.strokeStyle = ink;
    ctx.lineWidth = active ? 2 : 1.5;
    ctx.setLineDash(d.tool === 'ruler' ? [4, 3] : []);
    if (d.tool === 'rect' || d.tool === 'ruler') {
      ctx.fillStyle = `${INK}1c`;
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    }
    const lines = segments(d.tool, a, b, width);
    ctx.beginPath();
    for (const [p, q] of lines) { ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); }
    ctx.stroke();
    ctx.setLineDash([]);
    const digits = priceDigits(d.a.p);
    if (d.tool === 'level') this.label(ctx, fmtNum(d.a.p, digits), 6, a.y - 10, ink);
    if (d.tool === 'fib') {
      // Тесные уровни: подпись пропускается, если налезает на предыдущую.
      let lastY = Infinity;
      lines.forEach(([p], i) => {
        if (Math.abs(p.y - lastY) < 15) return;
        lastY = p.y;
        this.label(ctx, `${fmtNum(FIB[i] * 100, 1)}%  ${fmtNum(d.b.p + (d.a.p - d.b.p) * FIB[i], digits)}`, p.x + 4, p.y - 8, ink);
      });
    }
    if (d.tool === 'ruler') {
      const cs = this.candles();
      const diff = d.b.p - d.a.p;
      const bars = Math.round(timeToIndex(cs, d.b.t) - timeToIndex(cs, d.a.t));
      const sign = diff > 0 ? '+' : '';
      this.label(ctx, `${sign}${fmtNum(diff, digits)}  ${sign}${fmtNum(diff / d.a.p * 100, 2)}%  ${bars} св.`,
        Math.max(4, Math.min(a.x, b.x)), Math.max(12, Math.min(a.y, b.y) - 12), '#e8f3fb');
    }
    if (active && d.tool !== 'level') {
      for (const p of [a, b]) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#0b0f14';
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  private label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, ink: string) {
    ctx.font = '11px Consolas, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const w = ctx.measureText(text).width;
    ctx.fillStyle = '#0b0f14d9';
    ctx.fillRect(x - 3, y - 8, w + 6, 16);
    ctx.fillStyle = ink;
    ctx.fillText(text, x, y);
  }
}
