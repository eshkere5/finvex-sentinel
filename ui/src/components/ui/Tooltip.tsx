import { cloneElement, useId, type ReactElement } from 'react';
import { cn } from './cn';

export interface TooltipProps {
  label: string;
  children: ReactElement<{ 'aria-describedby'?: string }>;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  className?: string;
}

export function Tooltip({ label, children, side = 'top', align = 'start', className }: TooltipProps) {
  const id = useId();
  const describedBy = [children.props['aria-describedby'], id].filter(Boolean).join(' ');
  const trigger = cloneElement(children, { 'aria-describedby': describedBy });

  return (
    <span className={cn('group relative inline-flex', className)}>
      {trigger}
      <span
        role="tooltip"
        id={id}
        className={cn(
          'pointer-events-none absolute z-tooltip w-max max-w-[280px] rounded-sm border border-line-strong bg-raised px-2.5 py-1.5 text-xs leading-snug text-ink opacity-0 shadow-overlay transition-opacity duration-hover ease-out',
          align === 'end' ? 'right-0' : 'left-0',
          'group-hover:opacity-100 group-focus-within:opacity-100',
          side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2',
        )}
      >
        {label}
      </span>
    </span>
  );
}
