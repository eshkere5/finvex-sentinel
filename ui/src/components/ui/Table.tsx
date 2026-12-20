import { forwardRef, type HTMLAttributes, type ReactNode, type TdHTMLAttributes, type ThHTMLAttributes } from 'react';
import { cn } from './cn';

export interface TableProps {
  children: ReactNode;
  className?: string;
  minWidth?: number;
  maxHeight?: number | string;
  ariaLabel?: string;
  caption?: string;
}

export function Table({ children, className, minWidth = 720, maxHeight, ariaLabel, caption }: TableProps) {
  return (
    <div className="overflow-auto border-y border-line" style={maxHeight ? { maxHeight } : undefined}>
      <table aria-label={ariaLabel} className={cn('w-full text-left text-[13px]', className)} style={{ minWidth }}>
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        {children}
      </table>
    </div>
  );
}

export function TableHead({ children, sticky = true, className }: { children: ReactNode; sticky?: boolean; className?: string }) {
  return (
    <thead className={cn('border-b border-line-strong text-xs text-muted', sticky && 'sticky top-0 z-10 bg-canvas', className)}>
      {children}
    </thead>
  );
}

export function TableBody({ children, className }: { children: ReactNode; className?: string }) {
  return <tbody className={className}>{children}</tbody>;
}

export interface TableRowProps extends HTMLAttributes<HTMLTableRowElement> {
  selected?: boolean;
}

export const TableRow = forwardRef<HTMLTableRowElement, TableRowProps>(function TableRow(
  { selected, className, children, ...rest },
  ref,
) {
  return (
    <tr
      ref={ref}
      aria-selected={selected || undefined}
      className={cn(
        'border-t border-line transition-colors duration-hover ease-out first:border-t-0 hover:bg-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-steel',
        selected && 'bg-steel-soft shadow-[inset_2px_0_0_var(--accent-steel)]',
        className,
      )}
      {...rest}
    >
      {children}
    </tr>
  );
});

export function TableHeaderCell({ className, children, ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th scope="col" className={cn('px-2 py-2 font-medium', className)} {...rest}>
      {children}
    </th>
  );
}

export function TableCell({ className, children, ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td className={cn('px-2 py-2 align-middle', className)} {...rest}>
      {children}
    </td>
  );
}
