import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, UTCTimestamp } from 'lightweight-charts';
import type { Candle } from '../../types/terminal';
import type { FlowEvent, FlowSide } from '../../types/flow';
import { SIDE_COLOR, bubble } from '../../lib/flow';

export interface FlowMark { bar: number; side: FlowSide; price: number; value: number; n: number }

/** Крупные сделки одной свечи и одной стороны складываем: иначе на дневном графике они лягут друг на друга. */
export function flowMarks(events: FlowEvent[], candles: Candle[]): FlowMark[] {
  if (candles.length < 2) return [];
  const step = candles[candles.length - 1].t - candles[candles.length - 2].t;
  const sums = new Map<string, FlowMark>();
  for (const e of events) {
    const t = e.t / 1000;
    let bar = candles.length - 1;
    while (bar >= 0 && candles[bar].t > t) bar -= 1;
    if (bar < 0 || t >= candles[bar].t + step) continue;
    const key = `${bar}${e.side}`, m = sums.get(key);
    if (m) {
      m.price = (m.price * m.value + e.price * e.value) / (m.value + e.value);
      m.value += e.value;
      m.n += 1;
    } else sums.set(key, { bar, side: e.side, price: e.price, value: e.value, n: 1 });
  }
  return [...sums.values()].sort((a, b) => b.value - a.value);
}

/** Круги под маркерами решений: площадь по сумме, центр на средней цене сделок. */
export function flowLayer(chart: IChartApi, series: ISeriesApi<'Candlestick'> | ISeriesApi<'Area'>,
  snapshot: () => { candles: Candle[]; flow: FlowMark[]; flowFrom: number }) {
  let redraw: (() => void) | undefined;
  const view: IPrimitivePaneView = {
    zOrder: () => 'normal',
    renderer: () => ({
      draw(target) {
        const { candles, flow, flowFrom } = snapshot();
        if (!flow.length || !series.options().visible) return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: size }) => {
          const scale = chart.timeScale();
          ctx.save();
          for (const m of flow) {
            const bar = candles[m.bar];
            const x = bar ? scale.timeToCoordinate(bar.t as UTCTimestamp) : null;
            const y = series.priceToCoordinate(m.price);
            if (x == null || y == null || x < 0 || x > size.width) continue;
            ctx.beginPath();
            ctx.arc(x, y, bubble(m.value, flowFrom), 0, Math.PI * 2);
            ctx.fillStyle = SIDE_COLOR[m.side] + '40';
            ctx.fill();
            ctx.strokeStyle = SIDE_COLOR[m.side];
            ctx.lineWidth = 1.25;
            ctx.stroke();
          }
          ctx.restore();
        });
      },
    }),
  };
  const views = [view];
  const primitive: ISeriesPrimitive = {
    attached({ requestUpdate }) { redraw = requestUpdate; },
    detached() { redraw = undefined; },
    paneViews: () => views,
  };
  series.attachPrimitive(primitive);
  return () => redraw?.();
}
