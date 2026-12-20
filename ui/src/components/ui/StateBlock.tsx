import type { ReactNode } from 'react';
import { cn } from './cn';
import { Icon, type IconName } from './Icon';

interface StateBlockProps {
  title: string;
  description?: string;
  icon?: IconName;
  action?: ReactNode;
  tone?: 'neutral' | 'error' | 'loading';
  compact?: boolean;
  className?: string;
}

function StateBlock({ title, description, icon = 'info', action, tone = 'neutral', compact = false, className }: StateBlockProps) {
  const isError = tone === 'error';
  return (
    <div
      role={isError ? 'alert' : tone === 'loading' ? 'status' : undefined}
      aria-live={isError ? 'assertive' : tone === 'loading' ? 'polite' : undefined}
      className={cn(
        'rounded-md border px-4',
        compact ? 'py-4' : 'py-6',
        isError ? 'border-deny/35 bg-deny/5' : 'border-dashed border-line bg-card',
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <Icon
          name={icon}
          size={16}
          className={cn('mt-0.5 shrink-0', isError ? 'text-deny' : 'text-faint', tone === 'loading' && 'animate-spin')}
        />
        <div className="min-w-0">
          <p className={cn('text-[13px] font-medium', isError ? 'text-deny' : 'text-ink')}>{title}</p>
          {description ? <p className="mt-1 max-w-[62ch] text-xs leading-5 text-muted">{description}</p> : null}
          {action ? <div className="mt-3">{action}</div> : null}
        </div>
      </div>
    </div>
  );
}

export function EmptyState(props: Omit<StateBlockProps, 'tone'>) {
  return <StateBlock {...props} tone="neutral" />;
}

export function ErrorState(props: Omit<StateBlockProps, 'tone' | 'icon'> & { icon?: IconName }) {
  return <StateBlock {...props} tone="error" icon={props.icon ?? 'alert'} />;
}

export function LoadingState(props: Omit<StateBlockProps, 'tone' | 'icon'> & { icon?: IconName }) {
  return <StateBlock {...props} tone="loading" icon={props.icon ?? 'refresh'} />;
}
