import React from 'react';
import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';

/** Shown for an address that matches no page, instead of silently landing on the dashboard. */
export function NotFound() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center justify-center space-y-4 py-24 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-full border border-white/10 bg-white/5">
        <Compass className="h-6 w-6 text-primary-text" aria-hidden="true" />
      </div>
      <h1 className="font-display text-2xl font-bold text-white">Page not found</h1>
      <p className="text-sm text-slate-400">
        This address does not match a page. The link may be old or mistyped.
      </p>
      <div className="flex flex-wrap justify-center gap-2 pt-2">
        <Link
          to="/dashboard"
          className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary/90"
        >
          Go to dashboard
        </Link>
        <Link
          to="/vendors"
          className="inline-flex h-10 items-center rounded-md border border-white/10 px-4 text-sm font-medium text-slate-200 hover:bg-white/5"
        >
          Go to vendors
        </Link>
      </div>
    </div>
  );
}
