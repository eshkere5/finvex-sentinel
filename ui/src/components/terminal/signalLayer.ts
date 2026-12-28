import type { IChartApi, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, UTCTimestamp } from 'lightweight-charts';
import { arrowPath, markerShape, signalInk, type MarkerGroupModel, type MarkerLike } from './markerModel';
import type { Candle } from '../../types/terminal';

type Group = MarkerGroupModel<MarkerLike & { m: { id: string } }>;
type Hit = { x: number; y: number; id: string; labelY?: number };

/** Coordinates and hit targets are recomputed on every chart draw, including zoom and pan. */
export function signalLayer(chart: IChartApi, series: ISeriesApi<'Candlestick'> | ISeriesApi<'Area'>,
  snapshot: () => { candles: Candle[]; markerGroups: Group[] }) {
  const arrow = new Path2D(arrowPath);
  const hits: Hit[] = [];
  let redraw: (() => void) | undefined;
  const view: IPrimitivePaneView = {
    zOrder: () => 'top',
    renderer: () => ({
      draw(target) {
        hits.length = 0;
        if (!series.options().visible) return;
        const { candles, markerGroups } = snapshot();
        const wicks = series.seriesType() === 'Candlestick';
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: size }) => {
          const scale = chart.timeScale();
          ctx.save();
          ctx.font = '600 11px Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineJoin = 'round';
          for (const group of markerGroups) {
            const bar = candles[group.bar];
            if (!bar) continue;
            const x = scale.timeToCoordinate(bar.t as UTCTimestamp);
            if (x == null || x < 0 || x > size.width) continue;
            const below = markerShape(group.side).position === 'belowBar';
            const anchor = series.priceToCoordinate(wicks ? (below ? bar.l : bar.h) : bar.c);
            if (anchor == null || anchor < 0 || anchor > size.height) continue;
            const dir = below ? 1 : -1;
            const y = anchor + dir * 14;
            const count = group.items.length;
            const ink = signalInk[group.worst];
            hits.push({ x, y, labelY: count > 1 ? y + dir * 15 : undefined,
              id: count === 1 ? group.items[0].m.id : 'grp:' + group.key });
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(1, dir);
            ctx.fillStyle = ink;
            ctx.strokeStyle = '#080e14';
            ctx.lineWidth = 2.5;
            ctx.stroke(arrow);
            ctx.shadowColor = ink + '90';
            ctx.shadowBlur = 5;
            ctx.fill(arrow);
            ctx.restore();
            if (count > 1) {
              ctx.strokeStyle = '#080e14';
              ctx.lineWidth = 3;
              ctx.fillStyle = ink;
              ctx.strokeText('×' + count, x, y + dir * 15);
              ctx.fillText('×' + count, x, y + dir * 15);
            }
          }
          ctx.restore();
        });
      },
    }),
  };
  const views = [view];
  const primitive: ISeriesPrimitive = {
    attached({ requestUpdate }) { redraw = requestUpdate; },
    detached() { redraw = undefined; hits.length = 0; },
    paneViews: () => views,
    hitTest(x, y) {
      if (!series.options().visible) return null;
      let closest: Hit | undefined;
      let distance = 12;
      for (const hit of hits) {
        const d = Math.hypot(x - hit.x, Math.min(Math.abs(y - hit.y), Math.abs(y - (hit.labelY ?? hit.y))));
        if (d < distance) { closest = hit; distance = d; }
      }
      return closest ? { externalId: closest.id, zOrder: 'top', cursorStyle: 'pointer', distance, hitTestPriority: 2 } : null;
    },
  };
  series.attachPrimitive(primitive);
  return () => redraw?.();
}
