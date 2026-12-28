import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive } from 'lightweight-charts';
import { dealRange, type PlacedDeal } from '../../lib/deals';
import { signalInk } from './markerModel';
import { ROLE_INK } from './planLayer';

/** Сделки агентов: путь от входа до выхода, а у открытых и выбранных ещё стоп и цель. Непропущенные бледные и пунктиром. */
export function dealLayer(chart: IChartApi, series: ISeriesApi<'Candlestick'> | ISeriesApi<'Area'>,
  snapshot: () => { deals: PlacedDeal[]; candles: { h: number; l: number }[]; focus: number }) {
  let redraw: (() => void) | undefined;
  const view: IPrimitivePaneView = {
    zOrder: () => 'normal',
    renderer: () => ({
      draw(target) {
        const { deals, focus } = snapshot();
        if (!deals.length || !series.options().visible) return;
        const scale = chart.timeScale();
        const x0 = scale.logicalToCoordinate(0 as never);
        const x1 = scale.logicalToCoordinate(1 as never);
        if (x0 == null || x1 == null) return;
        const x = (bar: number) => x0 + (bar - 0.5) * (x1 - x0);           // начало свечи, а не её середина
        const y = (price: number | null) => (price ? series.priceToCoordinate(price) : null);
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: size }) => {
          ctx.save();
          ctx.lineCap = 'round';
          for (const { deal, from, to, passed, live } of deals) {
            const left = x(from), right = Math.max(left + 2, x(to)), entry = y(deal.entry);
            if (entry == null || right < 0 || left > size.width) continue;
            const chosen = focus >= 0 && Math.floor(from) === focus;
            ctx.globalAlpha = passed ? 1 : chosen ? 0.8 : 0.45;
            if (chosen || (live && passed)) {
              for (const [price, ink] of [[deal.take, signalInk.allow], [deal.stop, ROLE_INK.stop]] as const) {
                const level = y(price);
                if (level == null) continue;
                ctx.fillStyle = `${ink}1f`;
                ctx.fillRect(left, Math.min(level, entry), right - left, Math.abs(level - entry));
                ctx.strokeStyle = ink;
                ctx.lineWidth = 1.25;
                ctx.setLineDash([]);
                ctx.beginPath();
                ctx.moveTo(left, level);
                ctx.lineTo(right, level);
                ctx.stroke();
              }
            }
            const exit = live ? null : y(deal.exit);
            const ink = live || deal.result === null ? ROLE_INK.alert : deal.result > 0 ? signalInk.allow : ROLE_INK.stop;
            ctx.strokeStyle = ink;
            ctx.fillStyle = ink;
            ctx.lineWidth = 1.75;
            ctx.setLineDash(passed ? [] : [3, 4]);
            ctx.beginPath();
            ctx.moveTo(left, entry);
            ctx.lineTo(right, exit ?? entry);
            ctx.stroke();
            if (exit == null) continue;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.arc(right, exit, 3, 0, Math.PI * 2);
            ctx.fill();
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
    autoscaleInfo(from, to) {
      const { deals, candles } = snapshot();
      const priceRange = deals.length ? dealRange(deals, candles, from, to) : null;
      return priceRange && { priceRange };
    },
  };
  series.attachPrimitive(primitive);
  return () => redraw?.();
}
