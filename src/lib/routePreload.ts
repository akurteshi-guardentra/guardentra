/**
 * Starts downloading the page chunks a visit will need as soon as the entry
 * script runs, instead of one after another (app shell, then sign-in state, then
 * the page). Each loader is the same `import()` the lazy route uses, so the
 * browser fetches every file once and the route picks up the request in flight.
 *
 * A failed warm-up is ignored here on purpose: the lazy route runs the same
 * import again and its error goes through the normal recovery
 * (RouteErrorBoundary + src/lib/chunkReload.ts).
 */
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
  // Signed-out visitors to any app path end at the sign-in page.
  if (!hasSession) return ['app', 'login'];
  if (pathname === '/login' || pathname === '/dashboard') return ['app', 'layout', 'dashboard'];
  return ['app', 'layout'];
}

export function preload(targets: PreloadTarget[]): void {
  for (const target of targets) {
    try {
      void LOADERS[target]().catch(() => {});
    } catch {
      /* ignored: see the note at the top of this file */
    }
  }
}

/** For "Sign in" links: start the sign-in page download on hover or focus. */
export function warmLogin(): void {
  preload(['app', 'login']);
}
