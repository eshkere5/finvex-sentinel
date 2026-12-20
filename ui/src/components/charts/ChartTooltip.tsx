import type { ReactNode } from 'react';
import { cn } from '../ui/cn';

/** Plain tooltip: no arrow, no glow, no coloured surface. */
export function ChartTooltip({ xPct, children, className }: { xPct: number; children: ReactNode; className?: string }) {
  const left = Math.max(8, Math.min(92, xPct));
  return (
    <div
      role="tooltip"
      className={cn(
        'pointer-events-none absolute top-0 z-10 -translate-x-1/2 whitespace-nowrap rounded-sm border border-line-strong bg-card px-2 py-1 text-xs leading-5 text-ink',
        className,
      )}
      style={{ left: `${left}%` }}
    >
      {children}
    </div>
  );
}
