import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useApi } from '../../lib/api';
import { decisionOutcomes, percentTicks } from '../../lib/decisionOutcome';
import { normalizeBars } from '../../lib/terminalSeries';
import type { AssetResp, DecisionKind, TerminalMarker } from '../../types/terminal';
import { CHART } from '../charts/chartTokens';
import { DECISION_LABEL } from '../../lib/theme';
import { SegmentedControl } from '../ui/SegmentedControl';
import { EmptyState, ErrorState, LoadingState } from '../ui/StateBlock';
import { signalInk } from './markerModel';

const H = 176, TOP = 10, BOTTOM = 22, LEFT = 46, RIGHT = 10;
const HORIZONS = ['4', '12', '24'] as const;
type Horizon = (typeof HORIZONS)[number];
const pct = (v: number, digits = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits })} %`;

/** Отказ оценивается наоборот: цена ушла в сторону сделки, значит заработок упущен. */
function verdict(decision: DecisionKind, v: number): string {
  if (decision !== 'deny' || Math.abs(v) < 0.005) return pct(v);
  return `${v < 0 ? 'сбережено' : 'упущено'} ${pct(Math.abs(v)).slice(1)}`;
}

export function DecisionOutcome({ symbol, exchange, markers }: { symbol: string; exchange: string; markers: TerminalMarker[] }) {
  const [horizon, setHorizon] = useState<Horizon>('24');
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const asset = useApi<AssetResp>(markers.length ? `/api/asset?symbol=${encodeURIComponent(symbol)}&range=1w${exchange ? `&exchange=${exchange}` : ''}` : null, 60_000);
  const hours = Number(horizon);
  const rows = useMemo(() => (asset.data ? decisionOutcomes(markers, normalizeBars(asset.data), hours) : []), [asset.data, markers, hours]);
  const drawn = rows.length > 0;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setWidth(Math.round(el.clientWidth));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawn]);

  const ticks = percentTicks(rows.flatMap(r => r.path));
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const x = (h: number) => LEFT + (h / hours) * Math.max(0, width - LEFT - RIGHT);
  const y = (v: number) => TOP + (1 - (v - lo) / (hi - lo)) * (H - TOP - BOTTOM);
  const at = Math.min(hover ?? hours, hours);
  const digits = ticks.some(t => !Number.isInteger(t)) ? (ticks.some(t => !Number.isInteger(t * 10)) ? 2 : 1) : 0;
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setHover(Math.max(0, Math.min(hours, Math.round(((px - LEFT) / Math.max(1, width - LEFT - RIGHT)) * hours))));
  };

  return (
    <section aria-labelledby="outcome-h" className="fx-pane min-w-0" data-outcome={rows.length}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="outcome-h" className="text-section text-ink">Цена после решений</h2>
        <SegmentedControl label="Сколько часов после решения" value={horizon} onChange={v => { setHorizon(v); setHover(null); }}
          options={HORIZONS.map(value => ({ value, label: `${value} ч` }))} />
      </div>
      {asset.error && !asset.data ? <ErrorState compact title="Нет свечей биржи" description={asset.error} />
        : markers.length && !asset.data ? <LoadingState compact title="Загрузка свечей…" />
          : !drawn ? <EmptyState compact icon="activity" title={markers.length ? `Решений старше ${horizon} ч за неделю нет` : `Решений по ${symbol} пока нет`} />
            : <>
              <ul className="mb-1 flex flex-wrap gap-x-5 gap-y-1 text-xs">
                {rows.map(r => (
                  <li key={r.decision} className="inline-flex items-center gap-1.5">
                    <span aria-hidden className="h-0.5 w-3.5 rounded-full" style={{ background: signalInk[r.decision] }} />
                    <span className="text-muted">{DECISION_LABEL[r.decision]} <span className="font-mono tabular-nums">{r.count}</span></span>
                    <span className="font-mono tabular-nums text-ink">{verdict(r.decision, r.path[at])}</span>
                  </li>
                ))}
                <li className="ml-auto font-mono tabular-nums text-muted">через {at} ч</li>
              </ul>
              <div ref={box} onPointerMove={onMove} onPointerLeave={() => setHover(null)} style={{ height: H }}>
                {width > 0 ? (
                  <svg width={width} height={H} role="img" className="block"
                    aria-label={`Изменение цены в сторону сделки через ${hours} ч. ${rows.map(r => `${DECISION_LABEL[r.decision]}, решений ${r.count}: ${verdict(r.decision, r.path[hours])}`).join('. ')}.`}>
                    {ticks.map(t => (
                      <g key={t}>
                        <line x1={LEFT} x2={width - RIGHT} y1={y(t)} y2={y(t)} stroke={t === 0 ? CHART.baseline : CHART.gridFaint} />
                        <text x={LEFT - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" fill={CHART.axis} fontSize={CHART.tick} fontFamily={CHART.font}>{pct(t, digits).replace(' ', '')}</text>
                      </g>
                    ))}
                    {[0, 0.25, 0.5, 0.75, 1].map(k => (
                      <text key={k} x={x(k * hours)} y={H - 5} textAnchor={k === 0 ? 'start' : k === 1 ? 'end' : 'middle'} fill={CHART.axis} fontSize={CHART.tick} fontFamily={CHART.font}>{k ? `${k * hours} ч` : '0'}</text>
                    ))}
                    {hover !== null ? <line x1={x(at)} x2={x(at)} y1={TOP} y2={H - BOTTOM} stroke={CHART.crosshair} strokeDasharray="2 3" /> : null}
                    {rows.map(r => (
                      <g key={r.decision}>
                        <path d={r.path.map((v, h) => `${h ? 'L' : 'M'}${x(h).toFixed(1)} ${y(v).toFixed(1)}`).join('')} fill="none" stroke={signalInk[r.decision]} strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
                        <circle cx={x(at)} cy={y(r.path[at])} r="3" fill={signalInk[r.decision]} stroke={CHART.surface} strokeWidth="1.5" />
                      </g>
                    ))}
                  </svg>
                ) : null}
              </div>
            </>}
    </section>
  );
}
