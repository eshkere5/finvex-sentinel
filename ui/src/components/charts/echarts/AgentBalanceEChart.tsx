import { useMemo } from 'react';
import { EChart } from './EChart';
import { buildAgentBalanceOption, type AgentSeries } from './builders';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../ui/Table';
import { EmptyState, ErrorState } from '../../ui/StateBlock';
import { fmtMskDateTime, fmtInt } from './format';

export interface AgentBalanceChartProps {
  series: AgentSeries[];
  windowLabel: string;
  demo: boolean;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  height?: number;
}

/** «Баланс агентов во времени» на ECharts: линии, подписи у концов и таблица данных. */
export default function AgentBalanceEChart({
  series,
  windowLabel,
  demo,
  loading = false,
  error = null,
  onRetry,
  height = 260,
}: AgentBalanceChartProps) {
  const rows = useMemo(
    () => series
      .flatMap(s => s.points.filter(p => p.v !== null).map(p => ({ t: p.t, name: s.name, color: s.color, v: p.v as number })))
      .sort((a, b) => a.t - b.t),
    [series],
  );
  const desktop = useMediaQuery('(min-width: 768px)');
  const points = rows.length;
  const agents = series.filter(s => s.points.length > 0);
  const ariaLabel = `Баланс агентов во времени: ${agents.length} агентов, ${points} точек, окно ${windowLabel}.`;

  const option = useMemo(
    () => buildAgentBalanceOption({ series, windowLabel, demo, compact: !desktop }),
    [series, windowLabel, demo, desktop],
  );

  if (loading) {
    return (
      <div data-chart="agent-balance" aria-busy="true" style={{ height }}
        className="rounded-md border border-dashed border-line bg-card motion-safe:animate-pulse" />
    );
  }
  if (error) {
    return (
      <div data-chart="agent-balance">
        <ErrorState compact title="График не загружен" description={error}
          action={onRetry ? <button type="button" className="fx-btn" onClick={onRetry}>Повторить</button> : undefined} />
      </div>
    );
  }
  if (points < 2) {
    return (
      <div data-chart="agent-balance" data-chart-points={points}>
        <EmptyState compact icon="activity" title="Пока мало данных"
          description="Для линии нужно хотя бы два решения агентов в выбранной выборке." />
      </div>
    );
  }

  return (
    <div data-chart="agent-balance" data-chart-points={points}>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-faint">
        <span>Окно {windowLabel}</span>
        <span aria-hidden>·</span>
        <span>источник: журнал вердиктов</span>
        <span aria-hidden>·</span>
        <span>{fmtInt(points)} точек</span>
        {demo ? <span className="rounded-sm border border-line px-1.5 py-0.5 text-[10px]">демо</span> : null}
      </div>
      <ul className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" aria-label="Агенты на графике">
        {agents.map(s => (
          <li key={s.id} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden />
            {s.name}
          </li>
        ))}
      </ul>
      <EChart option={option} height={height} ariaLabel={ariaLabel} />
      <p className="mt-1 text-[11px] text-faint">Подпись оси: допуск − правки/отказы. Нулевая линия и границы — пунктиром.</p>
      <details className="mt-2 border-t border-line pt-2" data-chart-table>
        <summary className="cursor-pointer text-xs text-muted hover:text-ink">Таблица данных</summary>
        <div className="mt-2">
          <Table minWidth={420} maxHeight={260} ariaLabel="Данные графика баланса агентов" caption="Баланс агентов по точкам">
            <TableHead>
              <TableRow>
                <TableHeaderCell className="w-40">Время, MSK</TableHeaderCell>
                <TableHeaderCell>Агент</TableHeaderCell>
                <TableHeaderCell className="text-right">Баланс</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row, i) => (
                <TableRow key={`${row.t}-${row.name}-${i}`}>
                  <TableCell className="font-mono tabular-nums text-muted">{fmtMskDateTime(row.t)}</TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full" style={{ background: row.color }} aria-hidden />
                      {row.name}
                    </span>
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{row.v > 0 ? `+${row.v}` : row.v}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  );
}
