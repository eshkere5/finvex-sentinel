import { cn } from './cn';

/** Visible marker for synthetic/demo data on operator-facing screens. */
export function DemoDataBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-sm border border-revise/40 bg-revise/10 px-2 py-1 text-xs text-revise',
        className,
      )}
    >
      демо-данные / синтетика
    </span>
  );
}
