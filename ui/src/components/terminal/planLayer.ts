import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView } from 'lightweight-charts';
import type { Role } from '../../lib/pricePlans';
import { fmtNum, priceDigits } from '../../lib/theme';
import type { Candle } from '../../types/terminal';

export interface PriceLevel { key: string; price: number; role: Role; drag: boolean; dim?: boolean; draft?: boolean }
export interface PriceZone { from: number; to: number; role: Role; draft?: boolean }
export type Placing = 'plan-level' | 'plan-corridor';
export const ROLE_INK: Record<Role, string> = { buy: '#7cc4ff', sell: '#d9b482', stop: '#f08c84', alert: '#b8c7d6' };

type MainSeries = ISeriesApi<'Candlestick'> | ISeriesApi<'Area'>;
type XY = { x: number; y: number };
const GAP = 28;

interface Handlers {
  place: (prices: number[]) => void;
  drag: (key: string, price: number) => void;
  menu: (at: XY & { price: number }) => void;
}

/** Линии планов и заявок: двигаются за линию или за подпись. Подписи - обычные кнопки, слой только ставит их по высоте. */
export class PlanLayer {
  private levels: PriceLevel[] = [];
  private zones: PriceZone[] = [];
  private placing: Placing | null = null;
  private first: number | null = null;
  private hover: number | null = null;
  private dragging: { key: string; offset: number; scale: { minValue: number; maxValue: number } | null } | null = null;
  private engaged = false;
  private repaint: Array<() => void> = [];
  private off: Array<() => void> = [];

  constructor(private chart: IChartApi, private series: MainSeries[], private host: HTMLElement, private tags: HTMLElement,
    private candles: () => Candle[], private on: Handlers) {
    for (const s of series) this.attach(s);
    const listen = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      host.addEventListener(type, fn, { capture: true, passive: false });
      this.off.push(() => host.removeEventListener(type, fn, { capture: true }));
    };
    listen('pointerdown', e => this.onDown(e));
    listen('pointermove', e => this.onHover(e));
    listen('contextmenu', e => this.onMenu(e));
    const mute = (e: Event) => { if (this.engaged) { e.stopPropagation(); if (e.cancelable) e.preventDefault(); } };
    listen('mousedown', mute);
    listen('touchstart', mute);
    listen('touchmove', mute);
    const move = (e: PointerEvent) => this.onMove(e);
    const up = (e: PointerEvent) => this.onUp(e);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    this.off.push(() => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    });
  }

  destroy() { for (const fn of this.off) fn(); this.off = []; }

  set(levels: PriceLevel[], zones: PriceZone[]) { this.levels = levels; this.zones = zones; this.redraw(); }

  place(mode: Placing | null) {
    if (mode === this.placing) return;
    this.placing = mode; this.first = null; this.hover = null;
    this.host.style.cursor = mode ? 'crosshair' : '';
    this.redraw();
  }

  redraw() { for (const fn of this.repaint) fn(); }

  /** Перетаскивание можно начать и с подписи: на телефоне попасть в линию трудно. */
  grab(key: string, clientY: number) {
    const level = this.levels.find(l => l.key === key && l.drag);
    const y = level && this.main().priceToCoordinate(level.price);
    if (!level || y == null) return;
    this.dragging = { key, offset: y - (clientY - this.host.getBoundingClientRect().top), scale: this.range() };
  }

  // ---- координаты
  private main() { return this.series.find(s => s.options().visible) ?? this.series[0]; }

  private at(e: MouseEvent): XY | null {
    const box = this.host.getBoundingClientRect();
    const xy = { x: e.clientX - box.left, y: e.clientY - box.top };
    const height = this.chart.panes()[0]?.getHeight() ?? box.height;
    return xy.x >= 0 && xy.x <= this.chart.timeScale().width() && xy.y >= 0 && xy.y <= height ? xy : null;
  }

  private price(y: number): number | null {
    const p = this.main().coordinateToPrice(y);
    return p != null && p > 0 ? Number(p.toFixed(priceDigits(p))) : null;
  }

  private hit(y: number, reach: number): PriceLevel | null {
    let best: PriceLevel | null = null;
    let near = reach;
    for (const l of this.levels) {
      const at = l.drag ? this.main().priceToCoordinate(l.price) : null;
      if (at != null && Math.abs(at - y) <= near) { near = Math.abs(at - y); best = l; }
    }
    return best;
  }

  // ---- указатель
  private onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const xy = this.at(e);
    if (!xy) return;
    if (this.placing) {
      const price = this.price(xy.y);
      if (price === null) return;
      this.stop(e);
      this.hover = price;
      if (this.placing === 'plan-corridor' && this.first === null) { this.first = price; this.redraw(); return; }
      this.finish(price);
      return;
    }
    if (this.host.style.cursor === 'crosshair') return;         // активен инструмент рисования
    const level = this.hit(xy.y, e.pointerType === 'mouse' ? 6 : 12);
    if (!level) return;
    this.stop(e);
    this.grab(level.key, e.clientY);
  }

  private finish(price: number) {
    const prices = this.first === null ? [price] : [this.first, price];
    if (prices.length === 2 && prices[0] === prices[1]) return;
    this.place(null);
    this.on.place(prices);
  }

  private stop(e: PointerEvent) { this.engaged = true; e.stopImmediatePropagation(); }

  private onHover(e: PointerEvent) {
    if (this.placing) { this.host.style.cursor = 'crosshair'; e.stopImmediatePropagation(); return; }
    if (this.dragging || e.pointerType !== 'mouse' || this.host.style.cursor === 'crosshair') return;
    const xy = this.at(e);
    if (xy && this.hit(xy.y, 6)) { this.host.style.cursor = 'ns-resize'; e.stopImmediatePropagation(); }
    else if (this.host.style.cursor === 'ns-resize') this.host.style.cursor = '';
  }

  private onMove(e: PointerEvent) {
    const y = e.clientY - this.host.getBoundingClientRect().top;
    if (this.placing) {
      const xy = this.at(e);
      this.hover = xy && this.price(xy.y);
      this.redraw();
    } else if (this.dragging) {
      const height = this.chart.panes()[0]?.getHeight() ?? 0;
      const price = this.price(Math.max(2, Math.min(height - 2, y + this.dragging.offset)));
      if (price !== null) this.on.drag(this.dragging.key, price);
      e.preventDefault();
    }
  }

  private onUp(e: PointerEvent) {
    if (this.placing === 'plan-corridor' && this.first !== null && this.engaged) {
      const xy = this.at(e);
      const from = this.main().priceToCoordinate(this.first);
      const price = xy && this.price(xy.y);
      if (xy && price !== null && from != null && Math.abs(xy.y - from) > 8) this.finish(price);
    }
    this.dragging = null;
    this.engaged = false;
  }

  private onMenu(e: MouseEvent) {
    const xy = this.at(e);
    const price = xy && this.price(xy.y);
    e.preventDefault();
    if (xy && price !== null) this.on.menu({ ...xy, price });
  }

  // ---- отрисовка
  /** Уровни рядом с видимым диапазоном расширяют шкалу, далёкие не сжимают свечи. */
  private range(): { minValue: number; maxValue: number } | null {
    if (this.dragging) return this.dragging.scale;
    const view = this.chart.timeScale().getVisibleLogicalRange();
    const all = this.candles();
    const seen = view ? all.slice(Math.max(0, Math.floor(view.from)), Math.max(0, Math.ceil(view.to) + 1)) : all;
    if (!seen.length) return null;
    const low = seen.reduce((m, c) => Math.min(m, c.l), Infinity);
    const high = seen.reduce((m, c) => Math.max(m, c.h), 0);
    const reach = Math.max(high - low, high * 0.004) * 0.45;
    const near = this.levels.map(l => l.price).filter(p => p >= low - reach && p <= high + reach);
    return near.length ? { minValue: Math.min(...near), maxValue: Math.max(...near) } : null;
  }

  private attach(series: MainSeries) {
    let update: (() => void) | undefined;
    const view: IPrimitivePaneView = {
      zOrder: () => 'top',
      renderer: () => ({ draw: target => {
        if (series !== this.main()) return;
        target.useMediaCoordinateSpace(({ context, mediaSize }) => { context.save(); this.paint(context, mediaSize.width); context.restore(); });
        this.arrange();
      } }),
    };
    const views = [view];
    const axis = (): ISeriesPrimitiveAxisView[] => (series !== this.main() ? [] : this.shown().map(l => ({
      coordinate: () => series.priceToCoordinate(l.price) ?? -100,
      text: () => fmtNum(l.price, priceDigits(l.price)),
      textColor: () => '#0b0f14',
      backColor: () => ROLE_INK[l.role],
    })));
    const primitive: ISeriesPrimitive = {
      attached: ({ requestUpdate }) => { update = requestUpdate; },
      detached: () => { update = undefined; },
      paneViews: () => views,
      priceAxisViews: axis,
      autoscaleInfo: () => { const priceRange = this.range(); return priceRange ? { priceRange } : null; },
    };
    series.attachPrimitive(primitive);
    this.repaint.push(() => update?.());
  }

  /** Линии вместе с той, что сейчас ставится. */
  private shown(): PriceLevel[] {
    const out = this.levels;
    if (!this.placing) return out;
    const role: Role = this.placing === 'plan-corridor' ? 'buy' : 'alert';
    return [...out, ...[this.first, this.hover].filter((p): p is number => p !== null)
      .map((price, i) => ({ key: `new:${i}`, price, role, drag: false, draft: true }))];
  }

  private paint(ctx: CanvasRenderingContext2D, width: number) {
    const y = (p: number) => this.main().priceToCoordinate(p);
    const zones = this.first !== null && this.hover !== null
      ? [...this.zones, { from: this.first, to: this.hover, role: 'buy' as Role, draft: true }] : this.zones;
    for (const z of zones) {
      const a = y(z.from);
      const b = y(z.to);
      if (a == null || b == null) continue;
      ctx.fillStyle = `${ROLE_INK[z.role]}${z.draft ? '24' : '14'}`;
      ctx.fillRect(0, Math.min(a, b), width, Math.abs(a - b));
    }
    for (const l of this.shown()) {
      const at = y(l.price);
      if (at == null) continue;
      ctx.globalAlpha = l.dim ? 0.45 : 1;
      ctx.strokeStyle = ROLE_INK[l.role];
      ctx.lineWidth = l.draft ? 2 : 1.5;
      ctx.setLineDash(l.draft ? [7, 4] : l.drag ? [] : [3, 4]);
      ctx.beginPath();
      ctx.moveTo(0, at);
      ctx.lineTo(width, at);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  /** Подписи по высоте линий; тесные раздвигаются, ушедшие за край скрываются. */
  private arrange() {
    const height = this.chart.panes()[0]?.getHeight() ?? 0;
    const right = this.host.clientWidth - this.chart.timeScale().width();
    this.tags.style.right = `${Math.max(0, right) + 6}px`;
    const rows: { el: HTMLElement; y: number }[] = [];
    for (const el of Array.from(this.tags.children) as HTMLElement[]) {
      const level = this.levels.find(l => l.key === el.dataset.line);
      const y = level ? this.main().priceToCoordinate(level.price) : null;
      if (y == null || y < 0 || y > height) el.style.visibility = 'hidden';
      else rows.push({ el, y });
    }
    rows.sort((a, b) => a.y - b.y);
    let last = -Infinity;
    for (const row of rows) { row.y = last = Math.max(row.y, last + GAP, GAP / 2); }
    let next = height - GAP / 2;
    for (const row of [...rows].reverse()) { row.y = Math.min(row.y, next); next = row.y - GAP; }
    for (const { el, y } of rows) { el.style.visibility = 'visible'; el.style.transform = `translateY(${Math.round(y - GAP / 2 + 1)}px)`; }
  }
}
