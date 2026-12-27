import React from 'react';
import { Link } from 'react-router-dom';
import { cn } from '../lib/utils';

export type PhoneTab = {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
};

/**
 * The main pages as a bar at the bottom of the screen, below the lg breakpoint
 * only: one tap with the thumb instead of opening the menu first. The menu
 * button keeps the full list (documentation, pricing).
 */
export function PhoneTabBar({ tabs, pathname }: { tabs: PhoneTab[]; pathname: string }) {
  if (tabs.length === 0) return null;
  return (
    <nav
      aria-label="Main pages"
      data-testid="phone-tab-bar"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-background/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur lg:hidden print:hidden"
    >
      <ul className="mx-auto flex h-16 max-w-xl items-stretch">
        {tabs.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          return (
            // flex-auto: a long name gets the wider share, so none is cut off at 320 px.
            <li key={tab.href} className="flex-auto">
              <Link
                to={tab.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex h-full flex-col items-center justify-center gap-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-text',
                  active ? 'text-white' : 'text-slate-400'
                )}
              >
                {active && <span className="absolute inset-x-4 top-0 h-0.5 rounded-full bg-primary-text" aria-hidden="true" />}
                <tab.icon className={cn('h-5 w-5 shrink-0', active && 'text-primary-text')} aria-hidden="true" />
                <span className="whitespace-nowrap px-0.5">{tab.name}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
