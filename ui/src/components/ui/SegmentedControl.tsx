import { cn } from './cn';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}

export function SegmentedControl<T extends string>({ options, value, onChange, label, className }: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn('inline-flex overflow-hidden rounded-sm border border-control bg-card', className)}
    >
      {options.map(option => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'min-h-[30px] border-r border-line px-3 text-[13px] transition-colors duration-hover ease-out last:border-r-0',
              'focus-visible:relative focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-steel',
              selected ? 'bg-steel-soft font-semibold text-ink' : 'text-muted hover:bg-raised hover:text-ink',
              option.disabled && 'cursor-not-allowed opacity-40',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
