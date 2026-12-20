import { useMemo } from 'react';
import { EChart } from './EChart';
import { buildBalanceOption, type BalanceBucket } from './builders';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../../ui/Table';
import { EmptyState, ErrorState } from '../../ui/StateBlock';
import { fmtInt } from './format';
import { DECISION_COLOR } from '../../../lib/theme';

export interface BalanceChartProps {
  buckets: BalanceBucket[];
  demo: boolean;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  height?: number;
}

const stoppedOf = (b: BalanceBucket): number => b.revise + b.deny + b.needs;
const totalOf = (b: BalanceBucket): number => b.allow + b.revise + b.deny + b.needs;

/** «Допуск и барьеры» на ECharts: две линии, средние пунктиром, метки максимумов. */
export default function BalanceEChart({
  buckets,
  demo,
  loading = false,
  error = null,
  onRetry,
  height = 260,
}: BalanceChartProps) {
  const desktop = useMediaQuery('(min-width: 768px)');
  const totals = useMemo(() => buckets.map(totalOf), [buckets]);
  const all = totals.reduce((n, v) => n + v, 0);
  const allowN = buckets.reduce((n, b) => n + b.allow, 0);
  const reviseN = buckets.reduce((n, b) => n + b.revise, 0);
  const denyN = buckets.reduce((n, b) => n + b.deny, 0);
  const needsN = buckets.reduce((n, b) => n + b.needs, 0);
  const stoppedN = reviseN + denyN + needsN;
  const netN = allowN - stoppedN;
  const first = buckets[0]?.label ?? '—';
  const last = buckets[buckets.length - 1]?.label ?? '—';
  const average = (values: number[]): number => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
  const allowAvg = average(buckets.map(b => b.allow));
  const stoppedAvg = average(buckets.map(stoppedOf));
  const ariaLabel = `Допуск и барьеры: ${buckets.length} интервалов, разрешено ${allowN}, барьеры ${stoppedN}, `
    + `чистый итог ${netN}, окно ${first}–${last}.`;

  const option = useMemo(
    () => buildBalanceOption({ buckets, compact: !desktop }),
    [buckets, desktop],
  );

  if (loading) {
    return (
      <div data-chart="verdict-balance" aria-busy="true" style={{ height }}
        className="rounded-md border border-dashed border-line bg-card motion-safe:animate-pulse" />
    );
  }
  if (error) {
    return (
      <div data-chart="verdict-balance">
        <ErrorState compact title="График не загружен" description={error}
          action={onRetry ? <button type="button" className="fx-btn" onClick={onRetry}>Повторить</button> : undefined} />
      </div>
    );
  }
  if (!all) {
    return (
      <div data-chart="verdict-balance" data-chart-points={buckets.length}>
        <EmptyState compact icon="journal" title="Нет вердиктов в окне" description="В выбранном окне не было решений." />
      </div>
    );
  }
  if (all < 2) {
    return (
      <div data-chart="verdict-balance" data-chart-points={buckets.length}>
        <EmptyState compact icon="activity" title="Пока мало данных"
          description="Для графика нужно хотя бы два вердикта в выбранном окне." />
      </div>
    );
  }

  return (
    <div data-chart="verdict-balance" data-chart-points={buckets.length}>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-faint">
        <span>Окно {first}–{last}</span>
        <span aria-hidden>·</span>
        <span>{fmtInt(buckets.length)} интервалов</span>
        <span aria-hidden>·</span>
        <span>{fmtInt(all)} вердиктов</span>
        {demo ? <span className="rounded-sm border border-line px-1.5 py-0.5 text-[10px]">демо</span> : null}
      </div>
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" aria-label="Серии графика">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: DECISION_COLOR.allow }} aria-hidden />
          допуск<span className="text-faint font-mono tabular-nums">{allowAvg.toFixed(1)} в среднем</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: DECISION_COLOR.revise }} aria-hidden />
          барьеры<span className="text-faint font-mono tabular-nums">{stoppedAvg.toFixed(1)} в среднем</span>
        </span>
        <span className="ml-auto font-mono tabular-nums text-faint">допуск {allowN} · барьеры {stoppedN} · итог {netN >= 0 ? '+' : ''}{netN}</span>
      </div>
      <EChart option={option} height={height} ariaLabel={ariaLabel} />
      <details className="mt-2 border-t border-line pt-2" data-chart-table>
        <summary className="cursor-pointer text-xs text-muted hover:text-ink">Таблица данных</summary>
        <div className="mt-2">
          <Table minWidth={560} maxHeight={280} ariaLabel="Допуск и барьеры по интервалам" caption="Вердикты по интервалам">
            <TableHead>
              <TableRow>
                <TableHeaderCell className="w-24">Время</TableHeaderCell>
                <TableHeaderCell className="text-right">Разрешено</TableHeaderCell>
                <TableHeaderCell className="text-right">Доработать</TableHeaderCell>
                <TableHeaderCell className="text-right">Отклонено</TableHeaderCell>
                <TableHeaderCell className="text-right">Согласование</TableHeaderCell>
                <TableHeaderCell className="text-right">Барьеры</TableHeaderCell>
                <TableHeaderCell className="text-right">Итого</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {buckets.map((b, i) => (
                <TableRow key={b.minKey}>
                  <TableCell className="font-mono tabular-nums text-muted">{b.label}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{b.allow}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{b.revise}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{b.deny}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{b.needs}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{stoppedOf(b)}</TableCell>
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
