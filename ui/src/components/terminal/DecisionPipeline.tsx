import { useEffect, useState } from 'react';
import { useInspectorDrawer } from '../../store/useInspectorStore';
import { useTerminalStore } from '../../store/useTerminalStore';
import { Icon, type IconName } from '../ui/Icon';
import type { TerminalModule } from '../../types/terminal';

interface NodeDef {
  id: string;
  label: string;
  sub: string;
  moduleId: string;
  serverId: string;
}

const COLS: { title: string; nodes: NodeDef[] }[] = [
  {
    title: 'Вход',
    nodes: [
      { id: 'agent', label: 'Агент', sub: 'намерение', moduleId: 'agent-hub', serverId: 'hub' },
      { id: 'ctx', label: 'Контекст', sub: 'рынок', moduleId: 'market-context', serverId: 'data' },
      { id: 'facts', label: 'Факты', sub: 'сверка', moduleId: 'fact-check', serverId: 'verify' },
    ],
  },
  { title: 'Проверка', nodes: [{ id: 'guard', label: 'Защитный слой', sub: 'правила и вердикт', moduleId: 'guardrails', serverId: 'guard' }] },
  {
    title: 'Фиксация',
    nodes: [
      { id: 'mon', label: 'Монитор', sub: 'наблюдение', moduleId: 'monitoring', serverId: 'monitor' },
      { id: 'led', label: 'Журнал', sub: 'хэш-цепочка', moduleId: 'audit-chain', serverId: 'ledger' },
      { id: 'rep', label: 'Отчёт', sub: 'комплаенс', moduleId: 'compliance', serverId: 'comply' },
    ],
  },
];

const STATE: Record<TerminalModule['state'], { icon: IconName; label: string; cls: string }> = {
  ACTIVE: { icon: 'activity', label: 'активен', cls: 'text-allow' },
  IDLE: { icon: 'clock', label: 'ожидает', cls: 'text-muted' },
  OFF: { icon: 'minus', label: 'выключен', cls: 'text-muted' },
};
const PULSE_MS = 4000;

export function DecisionPipeline() {
  const modules = useTerminalStore(s => s.modules);
  const pulse = useTerminalStore(s => s.pulse);
  const { openModule } = useInspectorDrawer();
  const [, force] = useState(0);

  // Подсветка последнего события гаснет сама, без внешнего события в store.
  useEffect(() => {
    if (!pulse) return;
    const left = PULSE_MS - (Date.now() - pulse.ts);
    if (left <= 0) return;
    const t = window.setTimeout(() => force(x => x + 1), left + 20);
    return () => window.clearTimeout(t);
  }, [pulse]);

  const byId = new Map(modules.map(m => [m.id, m]));
  const recent = pulse && Date.now() - pulse.ts < PULSE_MS ? pulse : null;
  const lit = (id: string): boolean => {
    if (!recent) return false;
    if (recent.kind === 'verdict') return ['agent', 'ctx', 'guard', 'led'].includes(id);
    if (recent.kind === 'verify') return ['facts', 'ctx', 'guard', 'mon'].includes(id);
    return false;
  };

  return (
    <section aria-labelledby="pipe-h">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 id="pipe-h" className="text-section text-ink">Путь решения</h2>
        <span className="text-xs text-muted">Состояние модулей по данным шлюза. Выделение — последнее событие потока.</span>
      </div>
      <div className="grid grid-cols-1 border-y border-line md:grid-cols-3 md:divide-x md:divide-line">
        {COLS.map((col, ci) => (
          <div key={col.title} className="py-2 md:px-3 md:first:pl-0 md:last:pr-0">
            <div className="mb-1 text-xs text-muted">
              {ci + 1}. {col.title}
            </div>
            <ul>
              {col.nodes.map(n => {
                const srv = byId.get(n.serverId);
                const st = STATE[srv?.state ?? 'IDLE'];
                const hi = lit(n.id);
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => openModule(n.moduleId)}
                      aria-current={hi ? 'true' : undefined}
                      className={`fx-row flex min-h-[40px] w-full items-center justify-between gap-3 px-2 text-left first:border-t-0 ${st.cls}`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-medium text-ink">{n.label}</span>
                        <span className="block truncate text-xs text-muted">
                          {n.sub}
                          {srv?.avg_ms != null ? ` · ${srv.avg_ms.toFixed(0)} мс` : ''}
                        </span>
                      </span>
                      <span className={`inline-flex shrink-0 items-center gap-1 text-xs ${st.cls}`}>
                        <Icon name={st.icon} size={11} />
                        {st.label}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
