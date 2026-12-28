import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType, type LazyExoticComponent } from 'react';
import { InspectorDrawer } from './components/inspector';
import { TopHeader } from './components/TopHeader';
import { MobileNav } from './components/layout/MobileNav';
import { Sidebar, type SidebarGroup } from './components/layout/Sidebar';
import type { IconName } from './components/ui/Icon';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { LoadingState } from './components/ui/StateBlock';
import { RealtimeProvider } from './core/realtime';
import { useModuleRegistry, useNavItems, type NavSection } from './core/moduleRegistry';

const TerminalPage = lazy(() => import('./pages/TerminalPage'));
const JournalAuditPage = lazy(() => import('./pages/JournalAuditPage'));
const AgentsPage = lazy(() => import('./pages/AgentsPage'));
const BalancePage = lazy(() => import('./pages/BalancePage'));
const MandatesPage = lazy(() => import('./pages/MandatesPage'));
const ApprovalsPage = lazy(() => import('./pages/ApprovalsPage'));
const RuntimePage = lazy(() => import('./pages/RuntimePage'));
const LabPage = lazy(() => import('./pages/LabPage'));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'));
const FlowPage = lazy(() => import('./pages/FlowPage'));
const RulesPage = lazy(() => import('./pages/RulesPage'));
const ModulesPage = lazy(() => import('./pages/ModulesPage'));
const ModulePage = lazy(() => import('./pages/ModulePage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

type Section = NavSection;
type PageComponent = LazyExoticComponent<ComponentType>;
const PAGES: Record<Section, { label: string; navLabel: string; description: string; Page: PageComponent }> = {
  terminal: { label: 'Терминал', navLabel: 'Терминал', description: 'Цена, контекст и решения шлюза по выбранному инструменту.', Page: TerminalPage },
  journal: { label: 'Журнал и аудит', navLabel: 'Журнал', description: 'Решения шлюза, цепочка записей и отчёты.', Page: JournalAuditPage },
  agents: { label: 'Агенты', navLabel: 'Агенты', description: 'Режимы, вердикты и управление доступом подключённых агентов.', Page: AgentsPage },
  balance: { label: 'Баланс', navLabel: 'Баланс', description: 'Капитал, позиции и результат агентов в деньгах.', Page: BalancePage },
  mandates: { label: 'Мандаты', navLabel: 'Мандаты', description: 'Сценарии пользователя: границы действий, объёмов, частоты и срока.', Page: MandatesPage },
  approvals: { label: 'Согласования', navLabel: 'Согласования', description: 'Задачи, которым нужно решение оператора перед отправкой заявки.', Page: ApprovalsPage },
  runtime: { label: 'Контур исполнения', navLabel: 'Контур', description: 'Резервы, сверка операций и аварийная остановка.', Page: RuntimePage },
  lab: { label: 'Агент', navLabel: 'Агент', description: 'Чат, подключение своего агента по MCP или API и контроль.', Page: LabPage },
  analytics: { label: 'Аналитика', navLabel: 'Аналитика', description: 'Прогнозы, новостные ленты и результаты обработки.', Page: AnalyticsPage },
  flow: { label: 'Крупные сделки', navLabel: 'Крупные сделки', description: 'Крупные сделки и заявки на бирже, перевес сторон и движение цены.', Page: FlowPage },
  rules: { label: 'Правила', navLabel: 'Правила', description: 'Пороги защитного слоя и срабатывания проверок.', Page: RulesPage },
  modules: { label: 'Модули', navLabel: 'Модули', description: 'Состав модулей, зависимости и телеметрия вызовов.', Page: ModulesPage },
  settings: { label: 'Настройки', navLabel: 'Настройки', description: 'Подключения, модели и диагностика контура.', Page: SettingsPage },
};
const NAV_ICON: Record<Section, IconName> = {
  terminal: 'terminal',
  journal: 'journal',
  agents: 'agents',
  balance: 'wallet',
  mandates: 'mandate',
  approvals: 'check',
  runtime: 'shield',
  lab: 'chat',
  analytics: 'analytics',
  flow: 'flow',
  rules: 'rules',
  modules: 'modules',
  settings: 'settings',
};
const NAV_GROUP: Array<{ label: string; sections: Section[] }> = [
  { label: 'Работа', sections: ['terminal', 'lab', 'mandates', 'approvals', 'runtime', 'journal', 'balance'] },
  { label: 'Система', sections: ['analytics', 'flow', 'rules', 'modules'] },
];
const isSection = (s: string): s is Section => s in PAGES;
const fromHash = (): Section => {
  const h = location.hash.slice(1).split('/')[0];
  if (h === 'verdicts' || h === 'audit') return 'journal';
  return isSection(h) ? h : 'terminal';
};

const moduleFromHash = () => /^#module\/([a-z0-9_-]+)$/.exec(location.hash)?.[1] ?? '';

function useHash<T>(read: () => T) {
  const [value, setValue] = useState<T>(read);
  useEffect(() => {
    const on = () => setValue(read);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, [read]);
  return value;
}

export default function App() {
  const load = useModuleRegistry(s => s.load);
  const enabled = useModuleRegistry(s => s.enabled);
  const navItems = useNavItems();
  const section = useHash(fromHash);
  const moduleId = useHash(moduleFromHash);
  const services = useModuleRegistry(s => s.services);
  const registryPending = useModuleRegistry(s => s.status === 'idle' || s.status === 'loading');

  useEffect(() => {
    void load();
    const t = window.setInterval(() => {
      void load();
    }, 15000);
    return () => window.clearInterval(t);
  }, [load]);

  const available = useMemo(() => {
    const set = new Set<Section>(['terminal', 'modules', 'settings']);
    for (const n of navItems) set.add(n.section);
    if (enabled['agent-hub']) set.add('lab');
    return set;
  }, [navItems, enabled]);

  // На прямой ссылке сохраняем шапку раздела, пока реестр проверяет доступность.
  // Страницу монтируем только после подтверждения, без промежуточного запроса свечей.
  const waiting = registryPending && !available.has(section);
  const current: Section = waiting || available.has(section) ? section : 'terminal';
  const { Page } = PAGES[current];
  const service = services.find(m => m.id === moduleId);
  const { label, description } = moduleId ? { label: service?.title ?? 'Модуль', description: service?.summary ?? '' } : PAGES[current];

  useEffect(() => {
    document.title = `${label} — Finvex`;
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', `${description} Finvex — контроль ИИ-агентов в финансовых workflow.`);
  }, [label, description]);

  const groups: SidebarGroup[] = NAV_GROUP.map((group): SidebarGroup => ({
    label: group.label,
    // «Агент» один в меню. Когда чат выключен, он ведёт сразу к списку агентов.
    items: group.sections
      .map(s => (s === 'lab' && !available.has('lab') ? 'agents' : s))
      .filter(s => available.has(s))
      .map(s => ({ section: s, label: s === 'agents' ? PAGES.lab.navLabel : PAGES[s].navLabel, icon: s === 'lab' ? NAV_ICON.agents : NAV_ICON[s] })),
  })).concat({
    label: 'Подключённые',
    items: services.filter(m => m.place === 'remote').map(m => ({ section: `module/${m.id}`, label: m.title, icon: 'modules' as const })),
  }).filter(group => group.items.length > 0);

  const navCurrent = moduleId ? `module/${moduleId}` : current === 'agents' && available.has('lab') ? 'lab' : current;
  const settings = { section: 'settings' as const, label: PAGES.settings.navLabel, icon: NAV_ICON.settings };

  return (
    <RealtimeProvider>
      <div className="min-h-screen bg-canvas text-ink" data-section={moduleId ? 'module' : current}>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-toast focus:rounded-sm focus:border focus:border-steel focus:bg-raised focus:px-3 focus:py-2 focus:text-sm focus:text-ink"
        >
          К содержимому
        </a>
        <Sidebar groups={groups} settings={settings} current={navCurrent} />
        <MobileNav groups={groups} settings={settings} current={navCurrent} />
        <main
          id="main"
          className="min-h-screen transition-[padding] duration-200 md:pl-[232px] md:pr-[var(--inspector-w,0px)]"
        >
          <TopHeader title={label} description={description} terminal={!moduleId && current === 'terminal'} />
          <div className="mx-auto w-full max-w-page px-4 pb-12 pt-5 md:px-8 md:pt-6">
            <ErrorBoundary key={moduleId || current}>
              <Suspense fallback={<LoadingState compact title="Загрузка раздела…" />}>
                {moduleId ? (service || !registryPending ? <ModulePage key={moduleId} id={moduleId} /> : <LoadingState compact title="Загрузка раздела…" />) : waiting ? <LoadingState compact title="Загрузка раздела…" /> : <Page />}
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
        <InspectorDrawer />
      </div>
    </RealtimeProvider>
  );
}
