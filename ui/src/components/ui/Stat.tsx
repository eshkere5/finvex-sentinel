import type { ReactNode } from 'react';
import { cn } from './cn';
import type { StatusTone } from './StatusChip';

const toneClass: Record<StatusTone, string> = {
  neutral: 'text-ink',
  ok: 'text-allow',
  warn: 'text-revise',
  bad: 'text-deny',
  steel: 'text-steel-300',
};

export interface StatProps {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: string;
  tone?: StatusTone;
  mono?: boolean;
  className?: string;
}

export function Stat({ label, value, unit, hint, tone = 'neutral', mono = false, className }: StatProps) {
  return (
    <div className={cn('fx-metric min-w-0', className)} title={hint}>
      <div className="text-xs text-muted">{label}</div>
      <div
        className={cn(
          'mt-1 flex items-baseline gap-1.5 text-[26px] font-semibold leading-none',
          mono && 'font-mono tabular-nums',
          !mono && 'tabular-nums',
          toneClass[tone],
        )}
      >
        <span className="truncate">{value}</span>
        {unit ? <span className="shrink-0 text-xs font-normal text-muted">{unit}</span> : null}
      </div>
      {hint ? <div className="mt-1 text-xs text-faint">{hint}</div> : null}
    </div>
  );
}
