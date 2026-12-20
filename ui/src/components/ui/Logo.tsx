import { cn } from './cn';

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden className="shrink-0 text-steel">
        <rect x="2.5" y="4" width="3.5" height="12" stroke="currentColor" strokeWidth="1.25" />
        <rect x="8.25" y="2.5" width="3.5" height="15" stroke="currentColor" strokeWidth="1.25" />
        <rect x="14" y="4" width="3.5" height="12" stroke="currentColor" strokeWidth="1.25" />
        <path d="M6 8h2.25M11.75 12h2.25" stroke="currentColor" strokeWidth="1.25" />
      </svg>
      <span className="font-display text-[15px] font-semibold tracking-[-0.02em] text-ink">Finvex Sentinel</span>
    </span>
  );
}
