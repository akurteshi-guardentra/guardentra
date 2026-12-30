import { useEffect } from 'react';
import { BRAND_SLOGAN } from './brand';

export const APP_TITLE = 'Guardentra';
const DEFAULT_TITLE = `${APP_TITLE} | ${BRAND_SLOGAN}`;

/** Exact routes only, so an unknown address under a known one is not titled as that page. Public pages set their own title. */
const ROUTE_TITLES: [path: string, title: string][] = [
  ['/assessments/triage', 'Risk triage'],
  ['/assessments/new', 'New assessment'],
  ['/assessments', 'Assessments'],
  ['/vendors', 'Vendors'],
  ['/audit-readiness', 'Audit Lab'],
  ['/executive-reports', 'Reports'],
  ['/dashboard', 'Dashboard'],
  ['/settings', 'Settings'],
  ['/pricing', 'Pricing'],
  ['/docs', 'Product guide'],
];

export function titleForPath(pathname: string): string | null {
  // Hidden module route: keep the default title.
  if (pathname === '/vendors/legacy' || pathname.startsWith('/vendors/legacy/')) return null;
  if (/^\/vendors\/[^/]+\/impact\/?$/.test(pathname)) return 'Impact assessment';
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const hit = ROUTE_TITLES.find(([route]) => path === route);
  return hit ? hit[1] : null;
}

export function formatTitle(page: string | null | undefined): string {
  return page ? `${page} | ${APP_TITLE}` : DEFAULT_TITLE;
}

/**
 * Sets the browser tab title for a page (WCAG 2.4.2) so tabs and history
 * entries can be told apart. Pass null for the default product title.
 */
export function usePageTitle(page: string | null | undefined): void {
  useEffect(() => {
    document.title = formatTitle(page);
  }, [page]);
}
