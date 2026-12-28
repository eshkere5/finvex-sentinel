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
    return false;
  };

  return (
    <section aria-labelledby="pipe-h" className="fx-pane min-w-0">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="pipe-h" className="text-section text-ink">Путь решения</h2>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {COLS.map((col, ci) => (
          <div key={col.title} className="flex min-w-0 flex-col">
            <div className="mb-2 flex items-center gap-2 text-xs font-medium text-steel-200">
              <span className="font-mono text-steel-300">0{ci + 1}</span>{col.title}
              <span className="h-px flex-1 bg-line-strong" />
              {ci < COLS.length - 1 && <Icon name="arrow-right" size={13} className="rotate-90 md:rotate-0" />}
            </div>
            <ul className={`flex flex-1 flex-col justify-center gap-1.5 `}>
              {col.nodes.map(n => {
                const srv = byId.get(n.serverId);
                const st = srv ? STATE[srv.state] : { icon: 'minus' as const, label: 'нет данных', cls: 'text-muted' };
                const hi = lit(n.id);
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => openModule(n.moduleId)}
                      aria-current={hi ? 'true' : undefined}
                      className={`fx-row flex min-h-[52px] w-full flex-wrap items-center justify-between gap-x-1 px-2.5 py-1.5 text-left ${st.cls}`}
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
