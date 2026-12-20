import { cn } from '../ui/cn';
import { Icon, type IconName } from '../ui/Icon';
import { Logo } from '../ui/Logo';

export interface SidebarItem {
  section: string;
  label: string;
  icon: IconName;
}

export interface SidebarGroup {
  label: string;
  items: SidebarItem[];
}

export function Sidebar({ groups, settings, current }: { groups: SidebarGroup[]; settings: SidebarItem; current: string }) {
  return (
    <aside aria-label="Навигация" className="hidden border-r border-line bg-canvas md:fixed md:inset-y-0 md:left-0 md:z-nav md:flex md:w-[232px] md:flex-col">
      <a href="#terminal" className="flex h-14 shrink-0 items-center px-5 focus-visible:outline-offset-[-2px]" aria-label="Finvex Sentinel, на главную">
        <Logo />
      </a>

      <nav aria-label="Основная навигация" className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {groups.map(group => (
          <div key={group.label} className="mt-5 first:mt-2">
            <div className="px-3 pb-1.5 text-xs text-faint">{group.label}</div>
            <div className="space-y-0.5">
              {group.items.map(item => {
                const active = item.section === current;
                return (
                  <a
                    key={item.section}
                    href={`#${item.section}`}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'group relative flex min-h-9 items-center gap-2.5 rounded-sm px-3 text-[13px] transition-colors duration-hover ease-out',
                      active ? 'bg-steel-soft text-ink' : 'text-muted hover:bg-raised hover:text-ink',
                    )}
                  >
                    {active ? <span className="absolute inset-y-2 left-0 w-0.5 bg-steel" aria-hidden /> : null}
                    <Icon name={item.icon} size={15} className={active ? 'text-steel-300' : 'text-faint'} />
                    <span className="truncate">{item.label}</span>
                  </a>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-line px-2 py-3">
        <a
          href={`#${settings.section}`}
          aria-current={settings.section === current ? 'page' : undefined}
          className={cn(
            'group relative flex min-h-9 items-center gap-2.5 rounded-sm px-3 text-[13px] transition-colors duration-hover ease-out',
            settings.section === current ? 'bg-steel-soft text-ink' : 'text-muted hover:bg-raised hover:text-ink',
          )}
        >
          {settings.section === current ? <span className="absolute inset-y-2 left-0 w-0.5 bg-steel" aria-hidden /> : null}
          <Icon name={settings.icon} size={15} className={settings.section === current ? 'text-steel-300' : 'text-faint'} />
          <span className="truncate">{settings.label}</span>
        </a>
      </div>
    </aside>
  );
}
