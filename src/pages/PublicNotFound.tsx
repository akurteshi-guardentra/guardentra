import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { PublicFooter, PublicHeader } from '../components/public/PublicChrome';
import { usePageTitle } from '../lib/pageTitle';

/**
 * "Page not found" for a visitor who is not signed in. Static: no sign-in state,
 * so an unknown address no longer shows a sign-in form for a page that does not exist.
 */
export function PublicNotFound() {
  usePageTitle('Page not found');

  // The server answers every app address with the same page, so tell search
  // engines not to index this one.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => {
      meta.remove();
    };
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-background text-white selection:bg-blue-500/30">
      <PublicHeader />
      <main className="container mx-auto flex max-w-lg flex-1 flex-col items-center justify-center space-y-4 px-6 py-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full border border-white/10 bg-white/5">
          <Compass className="h-6 w-6 text-primary-text" aria-hidden="true" />
        </div>
        <h1 className="font-display text-3xl font-bold tracking-tight">Page not found</h1>
        <p className="text-slate-300">This address does not match a page. The link may be old or mistyped.</p>
        <div className="flex flex-wrap justify-center gap-2 pt-2">
          <Link
            to="/"
            className="inline-flex h-11 items-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            Go to the home page
          </Link>
          <Link
            to="/pricing"
            className="inline-flex h-11 items-center rounded-lg border border-white/10 px-5 text-sm font-semibold text-slate-200 hover:bg-white/5"
          >
            See pricing
          </Link>
          <Link
            to="/login"
            className="inline-flex h-11 items-center rounded-lg border border-white/10 px-5 text-sm font-semibold text-slate-200 hover:bg-white/5"
          >
            Sign in
          </Link>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
