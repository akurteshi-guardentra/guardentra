import React from 'react';
import { ArrowRight, Shield } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BRAND_LINE, STATUS_PAGE_URL, SUPPORT_EMAIL, SUPPORT_MAILTO } from '../../lib/brand';
import { warmLogin } from '../../lib/routePreload';
import { LEGAL_PAGES_MODE, legalFooterLinks } from '../../lib/legal/legalIndex';
import { FEATURES } from '../../lib/featureFlags';
import { openSupportChat } from '../../lib/support/supportChatClient';

/** Request a demo goes to the support inbox (linked from the home page, not the header). */
export const DEMO_MAILTO = `${SUPPORT_MAILTO}?subject=${encodeURIComponent('Demo request')}`;

/** Header shared by the signed-out pages (home, pricing). */
export function PublicHeader() {
  return (
      <header className="relative z-50 container mx-auto px-6 py-6 flex flex-wrap justify-between items-center gap-4">
        <Link to="/" className="flex items-center gap-3 rounded-lg" aria-label="Guardentra home">
          <span className="p-2 bg-blue-500/15 rounded-lg border border-blue-500/30">
            <Shield className="h-6 w-6 text-blue-400" aria-hidden="true" />
          </span>
          <span className="text-2xl font-bold font-display tracking-tight">Guardentra</span>
        </Link>
        <nav aria-label="Main" className="hidden lg:flex items-center gap-6 xl:gap-10 text-sm font-medium text-slate-300">
          <Link to={{ pathname: '/', hash: '#workflow' }} className="hover:text-white">
            How it works
          </Link>
          <Link to={{ pathname: '/', hash: '#packs' }} className="hover:text-white">
            Assessment packs
          </Link>
          <Link to="/pricing" className="hover:text-white">
            Pricing
          </Link>
          <Link to={{ pathname: '/', hash: '#faq' }} className="hover:text-white">
            Questions
          </Link>
          <a href={SUPPORT_MAILTO} className="hover:text-white">
            Contact
          </a>
        </nav>
        <div className="flex items-center gap-1 sm:gap-3">
          {/* The main links are hidden below lg; pricing is the one a phone visitor looks for. */}
          <Link
            to="/pricing"
            className="inline-flex h-11 items-center whitespace-nowrap rounded-lg px-3 text-sm font-semibold text-slate-200 hover:bg-white/5 hover:text-white lg:hidden"
          >
            Pricing
          </Link>
          <Link
            to="/login"
            className="inline-flex h-11 items-center whitespace-nowrap rounded-lg px-3 text-sm font-semibold text-slate-200 hover:bg-white/5 hover:text-white sm:px-4"
            onPointerEnter={warmLogin}
            onFocus={warmLogin}
          >
            Sign in
          </Link>
          {/* The product is self-serve with a Free plan, so the one button every visitor
              sees opens sign-up. A demo request (an email) stays on the home page. */}
          <Link
            to="/login?signup=1"
            className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 sm:px-5"
            onPointerEnter={warmLogin}
            onFocus={warmLogin}
          >
            Start free
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </header>
  );
}

export function PublicFooter() {
  // Empty until the legal pages are switched on and approved (legalIndex.ts).
  const legalLinks = legalFooterLinks(LEGAL_PAGES_MODE, typeof window === 'undefined' ? '' : window.location.hostname);
  return (
      <footer className="border-t border-white/5 py-10">
        <div className="container mx-auto px-6 text-center text-slate-400 text-sm space-y-2">
          <p className="font-medium text-slate-300">{BRAND_LINE}.</p>
          <p>© {new Date().getFullYear()} Guardentra. All rights reserved.</p>
          <p>
            Support:{' '}
            <a href={SUPPORT_MAILTO} className="text-slate-300 underline-offset-2 hover:text-white hover:underline">
              {SUPPORT_EMAIL}
            </a>
            {FEATURES.supportChat && (
              <>
                <span aria-hidden="true"> · </span>
                <button
                  type="button"
                  onClick={openSupportChat}
                  className="text-slate-300 underline-offset-2 hover:text-white hover:underline"
                >
                  Chat with support
                </button>
              </>
            )}
            <span aria-hidden="true"> · </span>
            <a
              href={STATUS_PAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-slate-300 underline-offset-2 hover:text-white hover:underline"
            >
              Status<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
          {legalLinks.length > 0 && (
            <nav aria-label="Legal" className="flex flex-wrap justify-center gap-x-4 gap-y-1">
              {legalLinks.map((page) => (
                <Link
                  key={page.slug}
                  to={page.path}
                  className="text-slate-300 underline-offset-2 hover:text-white hover:underline"
                >
                  {page.linkLabel}
                </Link>
              ))}
            </nav>
          )}
        </div>
      </footer>
  );
}
