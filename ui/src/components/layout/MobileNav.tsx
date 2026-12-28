import { useEffect, useRef } from 'react';
import { cn } from '../ui/cn';
import { Logo } from '../ui/Logo';
import type { SidebarGroup, SidebarItem } from './Sidebar';

export function MobileNav({ groups, settings, current }: { groups: SidebarGroup[]; settings: SidebarItem; current: string }) {
  const items = [...groups.flatMap(group => group.items), settings];
  // При входе по прямой ссылке пункт появляется после загрузки реестра,
  // хотя сам current уже задан и не меняется.
  const activeIndex = items.findIndex(item => item.section === current);
  const navRef = useRef<HTMLElement>(null);
  const activeRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const nav = navRef.current;
    const active = activeRef.current;
    if (!nav || !active) return;
    const left = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    nav.scrollTo({ left: Math.max(0, left), behavior: reduce ? 'auto' : 'smooth' });
  }, [current, activeIndex]);

  return (
    <header className="sticky top-0 z-nav border-b border-line bg-canvas md:hidden">
      <div className="flex h-12 items-center justify-between px-4">
        <a href="#terminal" aria-label="Finvex, на главную" className="focus-visible:outline-offset-2">
          <Logo />
        </a>
        <a
          href={`#${settings.section}`}
          aria-current={settings.section === current ? 'page' : undefined}
          className={cn('text-xs', settings.section === current ? 'text-ink' : 'text-muted hover:text-ink')}
        >
          {settings.label}
        </a>
      </div>
      <nav ref={navRef} aria-label="Разделы" className="flex gap-1 overflow-x-auto px-2 pb-1">
        {items
          .filter(item => item.section !== settings.section)
          .map(item => {
            const active = item.section === current;
            return (
              <a
                key={item.section}
                ref={active ? activeRef : null}
                href={`#${item.section}`}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-9 shrink-0 items-center border-b-2 px-2 text-xs transition-colors duration-hover ease-out',
                  active ? 'border-steel text-ink' : 'border-transparent text-muted hover:text-ink',
                )}
              >
                {item.label}
              </a>
            );
          })}
      </nav>
    </header>
  );
}
