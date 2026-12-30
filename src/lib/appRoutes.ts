/**
 * Every address the signed-in app (AppAuthenticated.tsx) has a route for.
 * A signed-out visitor to one of these is sent to sign in; a signed-out visitor
 * to anything else gets the public "Page not found" page instead of a sign-in
 * form for a page that does not exist.
 *
 * Keep in step with the route table: src/tests/appRoutes.test.tsx reads
 * AppAuthenticated.tsx and fails when a route is missing here.
 */
export const APP_ROUTE_PATHS: readonly string[] = [
  '/login',
  '/onboarding',
  '/portal/:assessmentId',
  '/dashboard',
  '/gov-intel',
  '/trust-intelligence',
  '/risks',
  '/compliance',
  '/incidents',
  '/devices',
  '/trust-vault',
  '/contract-negotiator',
  '/connectors',
  '/gmail-audit',
  '/policies',
  '/policies/draftsman',
  '/vendors',
  '/vendors/legacy',
  '/vendors/:vendorId/impact',
  '/assessments',
  '/assessments/triage',
  '/assessments/new',
  '/audit-readiness',
  '/calendar',
  '/executive-reports',
  '/health',
  '/settings',
  '/pricing',
  '/docs',
  '/ai-assistant',
  '/support-inbox',
];

const MATCHERS: RegExp[] = APP_ROUTE_PATHS.map((route) => {
  const pattern = route
    .split('/')
    .map((part) => (part.startsWith(':') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  // React Router matches without regard to letter case or trailing slashes.
  return new RegExp(`^${pattern}/*$`, 'i');
});

/** True when the signed-in app has a page at `pathname` ("/" is the public home page and counts). */
export function isKnownAppPath(pathname: string): boolean {
  if (pathname === '' || pathname === '/') return true;
  return MATCHERS.some((re) => re.test(pathname));
}
