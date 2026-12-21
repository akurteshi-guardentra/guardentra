/**
 * Starts downloading the page chunks a visit will need as soon as the entry
 * script runs, instead of one after another (app shell, then sign-in state, then
 * the page). Each loader is the same `import()` the lazy route uses, so the
 * browser fetches every file once and the route picks up the request in flight.
 *
 * A failed warm-up must change nothing for the visitor. While one is pending,
 * `window.__guardentraWarmups` is above zero and public/boot-recovery.js skips its
 * automatic reload (Vite reports every failed import() through `vite:preloadError`,
 * warm-ups included). A lazy route that needs the same file, later or at the same
 * moment, gets the failure through React, and RouteErrorBoundary does the guarded
 * reload (reloadOnceForChunkError in src/lib/chunkReload.ts), which this flag does
 * not affect.
 */
import { isKnownAppPath } from './appRoutes';

export const loadAppAuthenticated = () => import('../AppAuthenticated');
export const loadLogin = () => import('../pages/Login');
export const loadLayout = () => import('../components/Layout');
export const loadDashboard = () => import('../pages/Dashboard');
export const loadVendorPortal = () => import('../pages/VendorPortal');

export type PreloadTarget = 'app' | 'login' | 'layout' | 'dashboard' | 'portal';

const LOADERS: Record<PreloadTarget, () => Promise<unknown>> = {
  app: loadAppAuthenticated,
  login: loadLogin,
  layout: loadLayout,
  dashboard: loadDashboard,
  portal: loadVendorPortal,
};

/**
 * Which chunks to warm for a first request to `pathname`.
 * `hasSession` is the cheap localStorage hint (sessionRedirect.ts), not proof of sign-in.
 */
export function routesToPreload(pathname: string, hasSession: boolean): PreloadTarget[] {
  if (pathname === '/' || pathname === '') {
    // Public home page: nothing extra for a new visitor. A returning signed-in
    // user is redirected to the dashboard, so warm that path.
    return hasSession ? ['app', 'layout', 'dashboard'] : [];
  }
  if (pathname.startsWith('/portal/')) return ['app', 'portal'];
  // Public pricing page: static for a signed-out visitor, so warm nothing (no Firebase).
  if (!hasSession && (pathname === '/pricing' || pathname === '/pricing/')) return [];
  // Signed-out visitors to an address with no page get the static not-found page.
  if (!hasSession && !isKnownAppPath(pathname)) return [];
  // Signed-out visitors to any app path end at the sign-in page.
  if (!hasSession) return ['app', 'login'];
  if (pathname === '/login' || pathname === '/dashboard') return ['app', 'layout', 'dashboard'];
  return ['app', 'layout'];
}

type WarmupWindow = Window & { __guardentraWarmups?: number };

export function preload(targets: PreloadTarget[]): void {
  if (typeof window === 'undefined') return;
  // Offline: every request would fail. Leave the page alone.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const w = window as WarmupWindow;
  for (const target of targets) {
    w.__guardentraWarmups = (w.__guardentraWarmups ?? 0) + 1;
    const done = () => {
      w.__guardentraWarmups = Math.max(0, (w.__guardentraWarmups ?? 1) - 1);
    };
    try {
      void LOADERS[target]().then(done, done);
    } catch {
      done();
    }
  }
}

/** For "Sign in" links: start the sign-in page download on hover or keyboard focus. */
export function warmLogin(): void {
  preload(['app', 'login']);
}
