import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, useLocation } from 'react-router-dom';
import { DemoProvider } from './lib/DemoContext';
import { RouteErrorBoundary } from './components/spine/RouteErrorBoundary';
import { hasPersistedFirebaseSession } from './lib/sessionRedirect';
import { loadAppAuthenticated, preload, routesToPreload } from './lib/routePreload';
import { isKnownAppPath } from './lib/appRoutes';
import { LEGAL_PAGES_MODE, legalPageAt } from './lib/legal/legalIndex';


const Landing = lazy(() => import('./pages/Landing').then((m) => ({ default: m.Landing })));
const AppAuthenticated = lazy(loadAppAuthenticated);
const PublicPricing = lazy(() => import('./pages/PublicPricing').then((m) => ({ default: m.PublicPricing })));
const PublicNotFound = lazy(() => import('./pages/PublicNotFound').then((m) => ({ default: m.PublicNotFound })));
// Privacy, Terms and Security pages (#119). The switch is read as a literal here so
// that a build without it does not contain the page or the draft texts at all.
const LEGAL_PAGES_BUILT =
  import.meta.env.VITE_FEATURE_LEGAL_PAGES === 'true' ||
  import.meta.env.VITE_FEATURE_LEGAL_PAGES === '1' ||
  import.meta.env.VITE_FEATURE_LEGAL_PAGES === 'preview';
const LegalPage = LEGAL_PAGES_BUILT
  ? lazy(() => import('./pages/LegalPage').then((m) => ({ default: m.LegalPage })))
  : null;

// AI support chat (#531). Read as a literal, like the legal pages, so that a build
// without the switch contains neither the chat button nor the chat window.
const SUPPORT_CHAT_BUILT =
  import.meta.env.VITE_FEATURE_SUPPORT_CHAT === 'true' || import.meta.env.VITE_FEATURE_SUPPORT_CHAT === '1';
const SupportChatHost = SUPPORT_CHAT_BUILT
  ? lazy(() => import('./components/support/SupportChatHost').then((m) => ({ default: m.SupportChatHost })))
  : null;

// Start the downloads this visit needs before React renders (see routePreload.ts).
if (typeof window !== 'undefined') {
  preload(routesToPreload(window.location.pathname, hasPersistedFirebaseSession()));
}

/**
 * Pricing is public. A visitor with no saved session gets the static page (no
 * Firebase); anyone who may be signed in gets the in-app Pricing page as before.
 * This sits on the catch-all route so the signed-in app still sees the full path.
 *
 * An address the app has no page for gets the static "Page not found" page when
 * there is no saved session, instead of a sign-in form (and without loading Firebase).
 */
function AppOrPublicPage() {
  const { pathname } = useLocation();
  const isPricing = pathname === '/pricing' || pathname === '/pricing/';
  // Legal pages are the same for everyone, signed in or not, and only exist once
  // the switch is on and the text is approved (legalIndex.ts).
  const legal = LegalPage ? legalPageAt(pathname, LEGAL_PAGES_MODE, window.location.hostname) : null;
  if (LegalPage && legal) return <LegalPage meta={legal.meta} view={legal.view} />;
  if (!hasPersistedFirebaseSession()) {
    if (isPricing) return <PublicPricing />;
    if (!isKnownAppPath(pathname)) return <PublicNotFound />;
  }
  return <AppAuthenticated />;
}

function RouteFallback() {
  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center">
      <div
        className="h-8 w-8 rounded-full border-2 border-blue-500 border-t-transparent animate-spin"
        aria-label="Loading"
      />
    </div>
  );
}

/** App-wide boundary; clears a shown error when the user navigates elsewhere. */
function ShellBoundary({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  return (
    <RouteErrorBoundary label="Guardentra" resetKey={pathname} backTo={{ to: '/', label: 'Back to home' }}>
      {children}
    </RouteErrorBoundary>
  );
}

/**
 * Public shell: Landing has no Firebase / Auth / Login UI in the entry graph.
 * All authenticated routes (and /login, /portal) load AppAuthenticated on demand.
 */
function App() {
  return (
    <DemoProvider>
      <Router>
        {/* Top-level boundary: if the app shell chunk itself fails to load (stale
            chunk during a rollout), reload once instead of leaving a blank page. */}
        <ShellBoundary>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<Landing />} />
              <Route path="*" element={<AppOrPublicPage />} />
            </Routes>
          </Suspense>
          {SupportChatHost && (
            <Suspense fallback={null}>
              <SupportChatHost />
            </Suspense>
          )}
        </ShellBoundary>
      </Router>
    </DemoProvider>
  );
}

export default App;
