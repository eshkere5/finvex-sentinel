import type { IChartApi, IPrimitivePaneView, ISeriesApi, UTCTimestamp } from 'lightweight-charts';
import type { ForecastZoneResp } from '../../types/terminal';
import { parseIsoSec } from '../../lib/terminalSeries';

export function prepareBand(zone: ForecastZoneResp | null, symbol: string, tf: string, end?: number, demoClose?: number) {
  if (!zone || zone.status !== 'ok' || zone.symbol !== symbol || zone.timeframe !== tf || !end) return null;
  const q = zone.quantiles;
  const times = (zone.future_timestamps ?? []).map(t => parseIsoSec(t) ?? NaN);
  const start = parseIsoSec(zone.as_of ?? '');
  const n = times.length;
  if (!q || !n || !start || !zone.last || !Number.isFinite(zone.last) || zone.last <= 0) return null;
  // DemoClock replays a fixed session. The server rounds synthetic prices to four decimals.
  // Never replay a past forecast against a market feed or a different demo candle.
  const demo = zone.source === 'demo';
  if (demo !== (demoClose !== undefined)) return null;
  if (demo ? start !== end || !Number.isFinite(demoClose) || Math.abs(zone.last - demoClose!) > 0.00005001 : zone.stale) return null;
  if (![q.q10, q.q50, q.q90].every(a => Array.isArray(a) && a.length === n && a.every(Number.isFinite))) return null;
  if (times.some((t, i) => !Number.isFinite(t) || t <= (i ? times[i-1] : start)
    || q.q10[i] > q.q50[i] || q.q50[i] > q.q90[i])) return null;
  // Never insert model-only timestamps into historical candles: that shifts the bar indexes.
  const offset = times.findIndex(t => t > end);
  if (offset === -1) return null;
  const points = times.slice(offset).map((time, j) => {
    const i = j + offset;
    return { time: time as UTCTimestamp, low:q.q10[i], mid:q.q50[i], high:q.q90[i] };
  });
  const anchor = start >= end;
  const plot = anchor ? [{ time:start as UTCTimestamp, low:zone.last, mid:zone.last, high:zone.last }, ...points] : points;
  const paths = (zone.paths ?? []).filter(a => a.length === n+1 && a.every(Number.isFinite))
    .map(a => anchor ? a : a.slice(offset + 1));
  return { plot, paths, points, extra:points.length + Number(start > end), reference:zone.last, demo };
}

type Band = NonNullable<ReturnType<typeof prepareBand>>;

/** One native pane primitive for the whole fan; the three quantiles own the scale. */
export function fanView(chart: IChartApi, median: ISeriesApi<'Line'>, band: Band): IPrimitivePaneView {
  return {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw(target) {
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: size }) => {
          const xs = band.plot.map(p => chart.timeScale().timeToCoordinate(p.time));
          if (xs.some(x => x === null) || xs[0]! > size.width || xs[xs.length - 1]! < 0) return;
          const y = (v:number) => median.priceToCoordinate(v);
          if (y(band.plot[0].mid) === null) return;
          ctx.save();
          ctx.fillStyle = 'rgba(72,157,243,.055)';
          ctx.fillRect(xs[0]!, 0, xs[xs.length-1]! - xs[0]!, size.height);
          ctx.beginPath();
          band.plot.forEach((p,i) => ctx.lineTo(xs[i]!, y(p.high)!));
          for (let i = band.plot.length - 1; i >= 0; i--) ctx.lineTo(xs[i]!, y(band.plot[i].low)!);
          ctx.closePath();
          ctx.fillStyle = 'rgba(91,180,255,.19)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(138,207,255,.18)';
          ctx.lineWidth = 1;
          for (const path of band.paths) {
            ctx.beginPath();
            path.forEach((v,i) => ctx.lineTo(xs[i]!, y(v)!));
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.setLineDash([3,4]);
          ctx.strokeStyle = '#7195b1';
          ctx.moveTo(xs[0]!, 0);
          ctx.lineTo(xs[0]!, size.height);
          ctx.stroke();
          if (xs[0]! >= 0 && size.width - xs[0]! > 74) {
            ctx.font = '12px Inter, sans-serif';
            ctx.fillStyle = '#a7dcff';
            ctx.fillText('Прогноз', xs[0]! + 8, 17);
          }
          ctx.restore();
        });
      },
    }),
  };
}
