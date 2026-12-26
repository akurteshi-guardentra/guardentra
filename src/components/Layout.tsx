import React from 'react';
import '../i18n';
import { Link, useLocation } from 'react-router-dom';
import {
  Shield,
  LayoutDashboard,
  Menu,
  X,
  Sparkles,
  LogOut,
  CreditCard,
  BookOpen,
  ClipboardCheck,
  ShieldCheck,
  Scale,
  Settings,
  HelpCircle,
} from 'lucide-react';
import { cn } from '@/src/lib/utils';
import { Button } from './ui/button';
import { useAuth } from '../lib/AuthContext';
import { WorkspaceBar, WorkspaceGate } from './WorkspaceBar';
import { logOut } from '../lib/firebase-utils';
import { useOrgBranding } from '../lib/orgLogoClient';
import { VerificationBanner } from './VerificationBanner';
import { UserGuide } from './UserGuide';
import { useFirstVisitGuide } from '../lib/firstVisitGuide';
import { titleForPath, usePageTitle } from '../lib/pageTitle';
import { BackButton } from './BackButton';
import { InstallApp } from './InstallApp';
import { PhoneTabBar } from './PhoneTabBar';
import { AICopilotPanel } from './AICopilotPanel';
import { FEATURES, isFeatureEnabled, type FeatureKey } from '../lib/featureFlags';

type NavItem = {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  flag: FeatureKey;
};

function initialsOf(name: string): string {
  const parts = name.split(/[\s@._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '?').slice(0, 2);
  return letters.toUpperCase();
}

export function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  usePageTitle(titleForPath(location.pathname));
  // Primary nav destinations — Back is for nested flows (impact, triage, wizard), not these hubs.
  const PRIMARY_NAV_PATHS = new Set([
    '/dashboard',
    '/vendors',
    '/assessments',
    '/audit-readiness',
    '/docs',
    '/pricing',
    '/settings',
  ]);
  const pathNorm = location.pathname.replace(/\/+$/, '') || '/';
  const showBackButton = !PRIMARY_NAV_PATHS.has(pathNorm);
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  const [isUserGuideOpen, setIsUserGuideOpen] = React.useState(false);
  const [isCopilotOpen, setIsCopilotOpen] = React.useState(false);
  const { user, profile } = useAuth();
  const orgBranding = useOrgBranding(profile?.organizationId);
  const [orgLogoFailed, setOrgLogoFailed] = React.useState(false);
  React.useEffect(() => setOrgLogoFailed(false), [orgBranding?.logoUrl]);

  useFirstVisitGuide(isUserGuideOpen, () => setIsUserGuideOpen(true));

  // Escape closes the mobile navigation drawer (WCAG 2.2: dismissible overlay).
  React.useEffect(() => {
    if (!sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sidebarOpen]);

  // Below the lg breakpoint the sidebar is an off-canvas drawer. While it is
  // closed its links must not be reachable by keyboard or screen reader, and
  // while it is open the page behind it must not be (WCAG 2.4.3 / 4.1.2).
  const [isDesktop, setIsDesktop] = React.useState(
    () => typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(min-width: 1024px)').matches
  );
  React.useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => {
      setIsDesktop(mq.matches);
      if (mq.matches) setSidebarOpen(false);
    };
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const drawerOpen = sidebarOpen && !isDesktop;
  const menuButtonRef = React.useRef<HTMLButtonElement>(null);
  const closeButtonRef = React.useRef<HTMLButtonElement>(null);
  const wasDrawerOpen = React.useRef(false);
  React.useEffect(() => {
    if (drawerOpen) closeButtonRef.current?.focus();
    else if (wasDrawerOpen.current) menuButtonRef.current?.focus();
    wasDrawerOpen.current = drawerOpen;
  }, [drawerOpen]);

  const navGroups = [
    {
      label: 'Command',
      items: [{ name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard, flag: 'dashboard' as FeatureKey }],
    },
    {
      label: 'Operations',
      items: [
        { name: 'Vendors', href: '/vendors', icon: ShieldCheck, flag: 'vendorSpine' as FeatureKey },
        { name: 'Assessments', href: '/assessments', icon: ClipboardCheck, flag: 'assessments' as FeatureKey },
      ],
    },
    {
      label: 'Assurance',
      items: [
        { name: 'Audit Lab', href: '/audit-readiness', icon: Scale, flag: 'auditReadiness' as FeatureKey },
      ],
    },
    {
      label: 'Platform',
      items: [
        { name: 'Documentation', href: '/docs', icon: BookOpen, flag: 'docs' as FeatureKey },
        { name: 'Pricing', href: '/pricing', icon: CreditCard, flag: 'pricing' as FeatureKey },
        { name: 'Settings', href: '/settings', icon: Settings, flag: 'settings' as FeatureKey },
      ],
    },
  ]
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => isFeatureEnabled(item.flag)),
    }))
    .filter((group) => group.items.length > 0);

  // The five pages people move between, in the order of the menu.
  const TAB_PATHS = ['/dashboard', '/vendors', '/assessments', '/audit-readiness', '/settings'];
  const phoneTabs = navGroups
    .flatMap((group) => group.items)
    .filter((item) => TAB_PATHS.includes(item.href));

  const orgLogoUrl = orgBranding?.logoUrl && !orgLogoFailed ? orgBranding.logoUrl : null;
  const showOrgLogo = orgLogoUrl !== null;

  return (
    <div className="flex min-h-screen bg-transparent">
      <UserGuide isOpen={isUserGuideOpen} onClose={() => setIsUserGuideOpen(false)} />

      <div
        className={cn(
          'fixed inset-0 z-50 bg-black/80 backdrop-blur-sm lg:hidden',
          sidebarOpen ? 'block' : 'hidden'
        )}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      <div
        inert={!isDesktop && !sidebarOpen}
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex h-dvh w-64 shrink-0 flex-col border-r border-white/10 bg-background pl-[env(safe-area-inset-left)] text-slate-300 transition-transform duration-300 ease-in-out lg:sticky lg:top-0 lg:z-0 lg:translate-x-0 lg:bg-card/60',
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <div className="flex h-16 shrink-0 items-center border-b border-white/5 px-6">
          <div className="relative flex h-8 w-8 items-center justify-center rounded-lg border border-primary/40 bg-primary/15">
            <Shield className="h-5 w-5 text-primary-text" aria-hidden="true" />
          </div>
          <span className="ml-3 font-display text-xl font-bold tracking-tight text-white">
            Guardentra
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto text-slate-400 hover:text-white lg:hidden"
            ref={closeButtonRef}
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </Button>
        </div>

        <nav aria-label="Main navigation" className="custom-scrollbar flex-1 space-y-8 overflow-y-auto px-4 py-6">
          {navGroups.map((group) => (
            <div key={group.label} className="space-y-1">
              <h3 className="mb-2 px-3 text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
                {group.label}
              </h3>
              {group.items.map((item) => {
                const isActive =
                  location.pathname === item.href || location.pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.href}
                    to={item.href}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => setSidebarOpen(false)}
                    className={cn(
                      'group flex items-center rounded-lg px-3 py-2 text-sm font-medium transition-all duration-200',
                      isActive
                        ? 'border border-primary/40 bg-primary/15 text-white'
                        : 'border border-transparent text-slate-300 hover:bg-white/5 hover:text-white'
                    )}
                  >
                    <item.icon
                      className={cn(
                        'mr-3 h-4 w-4 flex-shrink-0 transition-colors',
                        isActive ? 'text-primary-text' : 'text-slate-400 group-hover:text-slate-200'
                      )}
                    />
                    {item.name}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <InstallApp onAsk={() => setSidebarOpen(false)} />
        {(FEATURES.aiCopilot || FEATURES.voiceStudio) && (
          <div className="mt-auto space-y-2 border-t border-white/5 p-4">
            {FEATURES.aiCopilot && (
              <Button
                onClick={() => setIsCopilotOpen(true)}
                className="h-9 w-full cursor-pointer select-none justify-start border-none border-glow bg-blue-600 text-xs text-white hover:bg-blue-500"
              >
                <Sparkles className="mr-2 h-4 w-4 text-blue-200" />
                AI Trust Copilot
              </Button>
            )}
            {FEATURES.voiceStudio && (
              <Link
                to="/ai-assistant"
                className="mt-1 block text-center text-xs font-bold uppercase tracking-widest text-blue-400 hover:text-blue-300"
              >
                Open Voice Studio ➜
              </Link>
            )}
          </div>
        )}
      </div>

      <div inert={drawerOpen} className="relative z-10 flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-x-4 border-b border-white/5 bg-background/90 px-4 backdrop-blur sm:gap-x-6 sm:px-6 lg:px-8">
          <Button
            variant="ghost"
            size="icon"
            ref={menuButtonRef}
            className="-m-2.5 p-2.5 text-slate-400 lg:hidden"
            onClick={() => setSidebarOpen(true)}
            aria-expanded={drawerOpen}
          >
            <span className="sr-only">Open navigation</span>
            <Menu className="h-6 w-6" aria-hidden="true" />
          </Button>
          <div className="flex min-w-0 flex-1 items-center justify-between gap-x-2 self-stretch sm:gap-x-4 lg:gap-x-6">
            {/* The signed-in company's own name and logo (#359). */}
            {/* On a phone the brand is centred in the room between the menu button and the
                account buttons (the true centre of the bar has only about 30 px free on the
                smallest phones). From sm up the brand is at the left. A long name is cut with
                an ellipsis at every width. */}
            <div
              className="flex min-w-0 flex-1 items-center justify-center gap-x-2 sm:flex-initial sm:justify-start sm:gap-x-3"
              data-testid="org-brand"
            >
              {showOrgLogo ? (
                <img
                  src={orgLogoUrl ?? undefined}
                  alt=""
                  data-testid="org-brand-logo"
                  className="h-8 max-w-[5rem] shrink-0 rounded object-contain sm:max-w-[8rem]"
                  onError={() => setOrgLogoFailed(true)}
                />
              ) : null}
              {orgBranding?.name ? (
                <span className="min-w-0 truncate text-sm font-medium text-slate-200">
                  {orgBranding.name}
                </span>
              ) : null}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-x-2 sm:gap-x-4 lg:gap-x-6">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setIsUserGuideOpen(true)}
                className="h-8 w-8 text-slate-400 transition-colors hover:text-primary-text"
                aria-label="Open quick guide"
                title="Quick guide"
              >
                <HelpCircle className="h-5 w-5" aria-hidden="true" />
              </Button>
              <div className="flex items-center gap-x-3">
                <div className="mr-2 hidden flex-col items-end sm:flex">
                  <span className="text-sm font-medium text-white">
                    {profile?.displayName || user?.displayName || 'Analyst'}
                  </span>
                  <span className="text-xs capitalize text-slate-400">
                    {profile?.role || 'CISO'}
                  </span>
                </div>
                <div className="h-8 w-8 rounded-full bg-gradient-to-tr from-primary to-blue-500 p-[1px]">
                  {user?.photoURL ? (
                    <img
                      className="h-full w-full rounded-full object-cover"
                      src={user.photoURL}
                      alt="User"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <span
                      className="flex h-full w-full items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-white"
                      aria-label="User"
                    >
                      {initialsOf(profile?.displayName || user?.displayName || user?.email || '')}
                    </span>
                  )}
                </div>
                <button
                  onClick={() => void logOut('/')}
                  className="ml-2 rounded-md p-2 text-slate-400 transition-colors hover:text-rose-300"
                  title="Log out"
                  aria-label="Log out"
                >
                  <LogOut className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </header>

        {/* Below lg the bottom padding leaves room for the bar with the main pages. */}
        <main className="flex-1 overflow-y-auto p-3 max-lg:pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:p-6 sm:max-lg:pb-[calc(6rem+env(safe-area-inset-bottom))] lg:p-8">
          <VerificationBanner />
          {showBackButton && <BackButton className="mb-2 sm:mb-4" />}
          <div className="mx-auto max-w-7xl">
            <WorkspaceBar />
            <WorkspaceGate>{children}</WorkspaceGate>
          </div>
        </main>
        {!isDesktop && <PhoneTabBar tabs={phoneTabs} pathname={location.pathname} />}
      </div>

      {FEATURES.aiCopilot && (
        <AICopilotPanel isOpen={isCopilotOpen} onClose={() => setIsCopilotOpen(false)} />
      )}
    </div>
  );
}
