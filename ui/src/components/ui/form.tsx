import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';

export const inputCls =
  'w-full min-h-[34px] rounded-md border border-control bg-raised px-3 py-1.5 text-sm text-ink outline-none placeholder:text-ink0 hover:border-steel-600 focus-visible:border-steel focus-visible:shadow-focus disabled:opacity-50';

/** Панель формы: плоская, без вложенных карточек. */
export function Card({ title, children, className = '' }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-line bg-card p-5 ${className}`}>
      {title ? <h2 className="mb-4 text-[15px] font-semibold text-ink">{title}</h2> : null}
      {children}
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block text-sm text-muted">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-muted">{hint}</span> : null}
    </label>
  );
}

export function TextInput({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={`${inputCls} ${className}`} />;
}

export function Select({ className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...rest} className={`${inputCls} ${className}`}>{children}</select>;
}

export function TextArea({ className = '', ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={`${inputCls} resize-y ${className}`} />;
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="fx-seg w-full">
      {options.map(o => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)} className="flex-1">
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function PrimaryButton({ busy = false, disabled = false, className = '', children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button
      {...rest}
      disabled={busy || disabled}
      className={`min-h-[38px] rounded-sm border border-steel bg-steel px-5 text-sm font-semibold text-canvas hover:bg-steel-300 disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
    >
      {busy ? 'Выполняю…' : children}
    </button>
  );
}

export function GhostButton({ className = '', children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} className={`fx-btn ${className}`}>
      {children}
    </button>
  );
}

export function FormError({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="rounded-md border border-deny/50 bg-deny/10 px-3 py-2 text-sm text-deny">
      ✕ {message}
    </p>
  ) : null;
}

export const parseNum = (s: string): number | null => {
  const t = s.trim().replace(',', '.');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

export const SYMBOL_RE = /^[A-Z0-9_.-]{1,24}$/;
