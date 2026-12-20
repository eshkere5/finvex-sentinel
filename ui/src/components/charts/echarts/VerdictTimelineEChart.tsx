import { useMemo } from 'react';
import { EChart } from './EChart';
import { buildVerdictTimelineOption, type VerdictBucket } from './builders';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { DecisionBadge } from '../../ui/DecisionMark';
import { DecisionLegend } from '../ChartLegend';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../ui/Table';
import { EmptyState, ErrorState } from '../../ui/StateBlock';
import { fmtInt } from './format';

export type TimelineChartBucket = VerdictBucket & { singleVerdictId?: string };

export interface VerdictTimelineChartProps {
  buckets: TimelineChartBucket[];
  activeMinKey: number | null;
  onSelectMinute: (minKey: number | null) => void;
  onOpenVerdict: (verdictId: string) => void;
  emptyText: string;
  demo: boolean;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  height?: number;
}

const totalOf = (b: TimelineChartBucket): number => b.allow + b.revise + b.deny + b.needs;

/** «Решения во времени» на ECharts: stacked bar, dataZoom и таблица данных. */
export default function VerdictTimelineEChart({
  buckets,
  activeMinKey,
  onSelectMinute,
  onOpenVerdict,
  emptyText,
  demo,
  loading = false,
  error = null,
  onRetry,
  height = 300,
}: VerdictTimelineChartProps) {
  const desktop = useMediaQuery('(min-width: 768px)');
  const totals = useMemo(() => buckets.map(totalOf), [buckets]);
  const all = totals.reduce((n, v) => n + v, 0);
  const allowN = buckets.reduce((n, b) => n + b.allow, 0);
  const reviseN = buckets.reduce((n, b) => n + b.revise, 0);
  const denyN = buckets.reduce((n, b) => n + b.deny, 0);
  const needsN = buckets.reduce((n, b) => n + b.needs, 0);
  const first = buckets[0]?.label ?? '—';
  const last = buckets[buckets.length - 1]?.label ?? '—';
  const ariaLabel = `Решения во времени: ${buckets.length} интервалов, разрешено ${allowN}, доработать ${reviseN}, отклонено ${denyN}`
    + `${needsN ? `, нужно согласование ${needsN}` : ''}.`;

  const option = useMemo(
    () => buildVerdictTimelineOption({ buckets, zoom: desktop ? 'full' : 'inside', compact: !desktop }),
    [buckets, desktop],
  );

  const activate = (index: number) => {
    const bucket = buckets[index];
    if (!bucket) return;
    if (totals[index] === 1 && bucket.singleVerdictId) onOpenVerdict(bucket.singleVerdictId);
    else onSelectMinute(activeMinKey === bucket.minKey ? null : bucket.minKey);
  };

  if (loading) {
    return (
      <div data-chart="verdict-timeline" aria-busy="true" style={{ height }}
        className="rounded-md border border-dashed border-line bg-card motion-safe:animate-pulse" />
    );
  }
  if (error) {
    return (
      <div data-chart="verdict-timeline">
        <ErrorState compact title="График не загружен" description={error}
          action={onRetry ? <button type="button" className="fx-btn" onClick={onRetry}>Повторить</button> : undefined} />
      </div>
    );
  }
  if (!all) {
    return (
      <div data-chart="verdict-timeline" data-chart-points={buckets.length}>
        <EmptyState compact icon="journal" title="Нет вердиктов в окне" description={emptyText} />
      </div>
    );
  }
  if (all < 2) {
    return (
      <div data-chart="verdict-timeline" data-chart-points={buckets.length}>
        <EmptyState compact icon="activity" title="Пока мало данных"
          description="Для графика нужно хотя бы два вердикта в выбранном окне." />
      </div>
    );
  }

  return (
    <div data-chart="verdict-timeline" data-chart-points={buckets.length}>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-faint">
        <span>Окно {first}–{last}</span>
        <span aria-hidden>·</span>
        <span>{fmtInt(buckets.length)} интервалов</span>
        <span aria-hidden>·</span>
        <span>{fmtInt(all)} вердиктов</span>
        {demo ? <span className="rounded-sm border border-line px-1.5 py-0.5 text-[10px]">демо</span> : null}
      </div>
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <DecisionLegend compact />
        {needsN ? <DecisionBadge d="needs_approval" /> : null}
      </div>
      <EChart option={option} height={height} ariaLabel={ariaLabel} onClick={params => {
        if (typeof params.dataIndex === 'number') activate(params.dataIndex);
      }} />
      <details className="mt-2 border-t border-line pt-2" data-chart-table>
        <summary className="cursor-pointer text-xs text-muted hover:text-ink">Таблица данных</summary>
        <div className="mt-2">
          <Table minWidth={520} maxHeight={280} ariaLabel="Решения по интервалам" caption="Вердикты по интервалам окна">
            <TableHead>
              <TableRow>
                <TableHeaderCell className="w-28">Время</TableHeaderCell>
                <TableHeaderCell className="text-right">Разрешено</TableHeaderCell>
                <TableHeaderCell className="text-right">Доработать</TableHeaderCell>
                <TableHeaderCell className="text-right">Отклонено</TableHeaderCell>
                <TableHeaderCell className="text-right">Согласование</TableHeaderCell>
                <TableHeaderCell className="text-right">Всего</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {buckets.map((b, i) => (
                <TableRow key={b.minKey} selected={activeMinKey === b.minKey}>
                  <TableCell>
                    <button type="button" aria-pressed={activeMinKey === b.minKey}
                      onClick={() => activate(i)}
                      className="inline-flex min-h-[24px] items-center font-mono tabular-nums text-muted underline decoration-line-strong underline-offset-2 hover:text-ink">
                      {b.label}
                    </button>
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{b.allow}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{b.revise}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{b.deny}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{b.needs}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{totals[i]}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  );
}
