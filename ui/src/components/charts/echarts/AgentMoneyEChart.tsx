import { useMemo } from 'react';
import { EChart } from './EChart';
import { buildAgentMoneyOption, type AgentMoneySeries } from './builders';
import { fmtMskDateTime } from './format';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../ui/Table';
import { useMediaQuery } from '../../../hooks/useMediaQuery';

/** Результат агентов в деньгах. Щелчок по линии выбирает агента. */
export default function AgentMoneyEChart({ series, selected, money, onSelect, height = 260 }: {
  series: AgentMoneySeries[]; selected: string | null; money: (value: number) => string; onSelect: (id: string) => void; height?: number;
}) {
  const compact = useMediaQuery('(max-width: 767px)');
  const rows = useMemo(() => series.map(s => {
    const values = s.points.map(p => p.v);
    return { id: s.id, name: s.name, now: values[values.length - 1], best: Math.max(...values), worst: Math.min(...values) };
  }).sort((a, b) => b.now - a.now), [series]);
  const times = series.flatMap(s => s.points.map(p => p.t));
  const ariaLabel = `Результат агентов в деньгах с ${fmtMskDateTime(Math.min(...times))} по ${fmtMskDateTime(Math.max(...times))}: `
    + `лучший ${rows[0].name} ${money(rows[0].now)}, худший ${rows[rows.length - 1].name} ${money(rows[rows.length - 1].now)}.`;
  const option = useMemo(() => buildAgentMoneyOption({ series, selected, money, ariaLabel, compact }), [series, selected, money, ariaLabel, compact]);
  return (
    <div data-chart="agent-money" data-chart-points={times.length}>
      <EChart option={option} height={height} ariaLabel={ariaLabel}
        onClick={p => { const hit = series.find(s => s.name === p.seriesName); if (hit) onSelect(hit.id); }} />
      <details className="mt-2" data-chart-table>
        <summary className="cursor-pointer text-xs text-muted hover:text-ink">Таблица данных</summary>
        <div className="mt-2">
          <Table minWidth={420} maxHeight={260} ariaLabel="Результат агентов в деньгах">
            <TableHead>
              <TableRow>
                <TableHeaderCell>Агент</TableHeaderCell>
                <TableHeaderCell className="text-right">Сейчас</TableHeaderCell>
                <TableHeaderCell className="text-right">Лучшее</TableHeaderCell>
                <TableHeaderCell className="text-right">Худшее</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map(r => (
                <TableRow key={r.id}>
                  <TableCell>{r.name}</TableCell>
                  <TableCell className="text-right">{money(r.now)}</TableCell>
                  <TableCell className="text-right">{money(r.best)}</TableCell>
                  <TableCell className="text-right">{money(r.worst)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  );
}
