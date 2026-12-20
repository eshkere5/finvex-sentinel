import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType, type LazyExoticComponent } from 'react';
import { InspectorDrawer } from './components/inspector';
import { TopHeader } from './components/TopHeader';
import { MobileNav } from './components/layout/MobileNav';
import { Sidebar, type SidebarGroup } from './components/layout/Sidebar';
import type { IconName } from './components/ui/Icon';
import { LoadingState } from './components/ui/StateBlock';
import { RealtimeProvider } from './core/realtime';
import { useModuleRegistry, useNavItems, type NavSection } from './core/moduleRegistry';

const TerminalPage = lazy(() => import('./pages/TerminalPage'));
const JournalAuditPage = lazy(() => import('./pages/JournalAuditPage'));
const AgentsPage = lazy(() => import('./pages/AgentsPage'));
const MandatesPage = lazy(() => import('./pages/MandatesPage'));
const ApprovalsPage = lazy(() => import('./pages/ApprovalsPage'));
const RuntimePage = lazy(() => import('./pages/RuntimePage'));
const ScenarioPage = lazy(() => import('./pages/ScenarioPage'));
const LabPage = lazy(() => import('./pages/LabPage'));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'));
const RulesPage = lazy(() => import('./pages/RulesPage'));
const ModulesPage = lazy(() => import('./pages/ModulesPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

type Section = NavSection;
type PageComponent = LazyExoticComponent<ComponentType>;
const PAGES: Record<Section, { label: string; navLabel: string; description: string; Page: PageComponent }> = {
  terminal: { label: 'Терминал', navLabel: 'Терминал', description: 'Цена, контекст и решения шлюза по выбранному инструменту.', Page: TerminalPage },
  journal: { label: 'Журнал и Аудит', navLabel: 'Журнал', description: 'Целостность хэш-цепочки, причины остановки и выгрузки.', Page: JournalAuditPage },
  agents: { label: 'Агенты', navLabel: 'Агенты', description: 'Режимы, вердикты и управление доступом подключённых агентов.', Page: AgentsPage },
  mandates: { label: 'Мандаты', navLabel: 'Мандаты', description: 'Сценарии пользователя: границы действий, объёмов, частоты и срока.', Page: MandatesPage },
  approvals: { label: 'Согласования', navLabel: 'Согласования', description: 'Задачи, которым нужно решение оператора перед отправкой заявки.', Page: ApprovalsPage },
  runtime: { label: 'Контур исполнения', navLabel: 'Контур', description: 'Резервы, сверка, автостоп и остановка всех агентов без реального брокера.', Page: RuntimePage },
  scenario: { label: 'Сценарий', navLabel: 'Сценарий', description: 'Восемь шагов живого демо и ссылки на записи журнала.', Page: ScenarioPage },
  lab: { label: 'Аналитик', navLabel: 'Аналитик', description: 'Диалог с аналитиком Finvex Sentinel: рынок, песочница и проверка фактов.', Page: LabPage },
  analytics: { label: 'Аналитика', navLabel: 'Аналитика', description: 'Тон новостей по бумагам, TSFM и конвейер оценок для правил.', Page: AnalyticsPage },
  rules: { label: 'Правила', navLabel: 'Правила', description: 'Пороги защитного слоя и срабатывания проверок.', Page: RulesPage },
  modules: { label: 'Модули', navLabel: 'Модули', description: 'Состав модулей, зависимости и телеметрия вызовов.', Page: ModulesPage },
  settings: { label: 'Настройки', navLabel: 'Настройки', description: 'Подключения, модели и диагностика контура.', Page: SettingsPage },
};
const MAIN_ORDER: Section[] = ['terminal', 'journal', 'agents', 'mandates', 'approvals', 'runtime', 'lab', 'analytics', 'rules', 'modules'];
const NAV_ICON: Record<Section, IconName> = {
  terminal: 'terminal',
  journal: 'journal',
  agents: 'agents',
  mandates: 'mandate',
  approvals: 'check',
  runtime: 'shield',
  scenario: 'play',
  lab: 'chat',
  analytics: 'analytics',
  rules: 'rules',
  modules: 'modules',
  settings: 'settings',
};
const NAV_GROUP: Array<{ label: string; sections: Section[] }> = [
  { label: 'Работа', sections: ['terminal', 'journal', 'agents', 'mandates', 'approvals', 'runtime', 'scenario', 'lab'] },
  { label: 'Система', sections: ['analytics', 'rules', 'modules'] },
];
const isSection = (s: string): s is Section => s in PAGES;
const fromHash = (): Section => {
  const h = location.hash.slice(1);
  if (h === 'verdicts' || h === 'audit') return 'journal';
  return isSection(h) ? h : 'terminal';
};

function useHashSection() {
  const [section, setSection] = useState<Section>(fromHash);
  useEffect(() => {
    const on = () => setSection(fromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return section;
}

export default function App() {
  const load = useModuleRegistry(s => s.load);
  const enabled = useModuleRegistry(s => s.enabled);
  const navItems = useNavItems();
  const section = useHashSection();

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

  const current: Section = available.has(section) ? section : 'terminal';
  const { Page, label, description } = PAGES[current];

  useEffect(() => {
    document.title = `${label} — Finvex Sentinel`;
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', `${description} Finvex Sentinel — контроль AI-агентов в финансовых процессах.`);
  }, [label, description]);

  const groups: SidebarGroup[] = NAV_GROUP.map(group => ({
    label: group.label,
    items: group.sections
      .filter(s => available.has(s))
      .map(s => ({ section: s, label: PAGES[s].navLabel, icon: NAV_ICON[s] })),
  })).filter(group => group.items.length > 0);

  const settings = { section: 'settings' as const, label: PAGES.settings.navLabel, icon: NAV_ICON.settings };

  return (
    <RealtimeProvider>
      <div className="min-h-screen bg-canvas text-ink">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-toast focus:rounded-sm focus:border focus:border-steel focus:bg-raised focus:px-3 focus:py-2 focus:text-sm focus:text-ink"
        >
          К содержимому
        </a>
        <Sidebar groups={groups} settings={settings} current={current} />
        <MobileNav groups={groups} settings={settings} current={current} />
        <main
          id="main"
          className="min-h-screen transition-[padding] duration-200 md:pl-[232px] md:pr-[var(--inspector-w,0px)]"
        >
          <TopHeader title={label} description={description} terminal={current === 'terminal'} />
          <div className="mx-auto w-full max-w-page px-4 pb-12 pt-5 md:px-8 md:pt-6">
            <Suspense fallback={<LoadingState compact title="Загрузка раздела…" />}>
              <Page />
            </Suspense>
          </div>
        </main>
        <InspectorDrawer />
      </div>
    </RealtimeProvider>
  );
}
