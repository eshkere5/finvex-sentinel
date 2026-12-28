import { useMemo } from 'react';
import { EChart } from './EChart';
import { buildEquityOption, type EquityPoint } from './builders';
import { fmtMskDateTime } from './format';

export default function EquityEChart({ points, money, gapMs, height }: {
  points: EquityPoint[]; money: (value: number) => string; gapMs: number; height: number;
}) {
  const last = points[points.length - 1];
  const ariaLabel = `Капитал с ${fmtMskDateTime(points[0].t)} по ${fmtMskDateTime(last.t)}: от ${money(points[0].equity)} до ${money(last.equity)}.`;
  const option = useMemo(() => buildEquityOption({ points, money, gapMs, ariaLabel }),
    [points, money, gapMs, ariaLabel]);
  return <div data-chart="equity" data-chart-points={points.length}><EChart option={option} height={height} ariaLabel={ariaLabel} /></div>;
}
