import { useMemo, type ReactNode } from 'react';
import { MONO } from './tokens';

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void }) {
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex(t => t.id === value);
    if (e.key === 'ArrowRight') onChange(tabs[(i + 1) % tabs.length].id);
    if (e.key === 'ArrowLeft') onChange(tabs[(i - 1 + tabs.length) % tabs.length].id);
  };
  return (
    <div role="tablist" onKeyDown={onKey} className="sticky top-0 z-10 flex gap-1 border-b border-line bg-card px-4">
      {tabs.map(t => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
          className={`-mb-px border-b-2 px-3 py-2 text-xs font-medium ${t.id === value ? 'border-steel text-steel-300' : 'border-transparent text-muted hover:text-ink'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-2 px-4 py-3"><h3 className="text-xs font-medium text-muted">{title}</h3>{children}</section>
);

export const Pre = ({ value }: { value: unknown }) => {
  const text = useMemo(() => JSON.stringify(value, null, 2), [value]);
  return (
    <div className="relative">
      <button onClick={() => navigator.clipboard?.writeText(text)} className="absolute right-2 top-2 rounded-md border border-control bg-canvas px-2 py-0.5 text-xs text-muted hover:text-ink">Копировать</button>
      <pre className={`max-h-[60vh] overflow-auto rounded-lg border border-line bg-canvas p-3 pr-20 text-xs leading-relaxed text-ink ${MONO}`}>{text}</pre>
    </div>
  );
};

export const Status = ({ loading, error }: { loading: boolean; error: string | null }) =>
  error
    ? <p className="m-4 rounded-lg border border-deny/30 bg-deny/10 p-3 text-sm text-deny">{error}</p>
    : loading
      ? <p className="m-4 text-sm text-muted">Загрузка…</p>
      : null;

export const LinkBtn = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button onClick={onClick} className="text-steel-300 underline decoration-steel/30 underline-offset-2 hover:decoration-steel">{children}</button>
);
