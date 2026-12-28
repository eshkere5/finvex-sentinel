const TABS = [
  { href: '#lab', label: 'Чат' },
  { href: '#lab/connect', label: 'Подключение' },
  { href: '#agents', label: 'Агенты' },
] as const;

/** Общий переключатель раздела «Агент»: чат, подключение своего агента, список и контроль. */
export function AgentNav({ current }: { current: typeof TABS[number]['href'] }) {
  return (
    <nav aria-label="Раздел «Агент»" className="fx-seg w-max max-w-full">
      {TABS.map(t => <a key={t.href} href={t.href} aria-current={t.href === current ? 'page' : undefined}>{t.label}</a>)}
    </nav>
  );
}
