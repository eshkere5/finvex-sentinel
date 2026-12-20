import type { ReactNode } from 'react';
import { cn } from './cn';
import { Icon, type IconName } from './Icon';

export type StatusTone = 'neutral' | 'ok' | 'warn' | 'bad' | 'steel';

const tones: Record<StatusTone, { box: string; icon: string; fallback: IconName }> = {
  neutral: { box: 'border-line bg-raised', icon: 'text-muted', fallback: 'circle' },
  ok: { box: 'border-allow/30 bg-allow/10', icon: 'text-allow', fallback: 'check' },
  warn: { box: 'border-revise/35 bg-revise/10', icon: 'text-revise', fallback: 'alert' },
  bad: { box: 'border-deny/40 bg-deny/10', icon: 'text-deny', fallback: 'x' },
  steel: { box: 'border-line-strong bg-steel-soft', icon: 'text-steel-300', fallback: 'dot' },
};

export interface StatusChipProps {
  tone: StatusTone;
  label: string;
  value: ReactNode;
  icon?: IconName;
  title?: string;
  className?: string;
}

export function StatusChip({ tone, label, value, icon, title, className }: StatusChipProps) {
  const t = tones[tone];
  return (
    <span
      title={title}
      aria-label={title ? `${label}: ${String(value)}. ${title}` : `${label}: ${String(value)}`}
      className={cn('inline-flex min-h-6 items-center gap-1.5 rounded-sm border px-2 text-xs', t.box, className)}
    >
      <Icon name={icon ?? t.fallback} size={12} className={t.icon} />
      <span className="text-muted">{label}</span>
      <span className="font-medium text-ink">{value}</span>
    </span>
  );
}

const dotTone: Record<StatusTone, string> = {
  neutral: 'bg-line-strong', ok: 'bg-allow', warn: 'bg-revise', bad: 'bg-deny', steel: 'bg-steel',
};

/** Quiet status line for the app header: metadata stays readable without turning into a pill row. */
export function StatusLine({ tone, label, value, title }: Omit<StatusChipProps, 'icon' | 'className'>) {
  return (
    <span
      title={title}
      aria-label={title ? `${label}: ${String(value)}. ${title}` : `${label}: ${String(value)}`}
      className="inline-flex items-baseline gap-1.5"
    >
      <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotTone[tone]}`} />
      <span className="text-faint">{label}</span>
      <span className={`tabular-nums ${tone === 'bad' ? 'text-deny' : tone === 'warn' ? 'text-revise' : 'text-muted'}`}>{value}</span>
    </span>
  );
}
