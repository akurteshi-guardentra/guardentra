/**
 * Privacy, Terms and Security pages (issue #119, #436 item B6).
 *
 * This file is the small part every public page loads: which legal pages exist
 * and whether each one is approved. The texts themselves live in ./content and
 * are only loaded when a page is opened.
 *
 * Nothing here is published by default. A page is reachable only when
 *   1. the build switch VITE_FEATURE_LEGAL_PAGES is "true" (or "1"), AND
 *   2. its entry below says `status: 'approved'` with a version and a date, AND
 *   3. its text has no blank left in [square brackets].
 * Until then the address answers with the ordinary "Page not found" page and
 * the footer shows no link. (The footer goes by 1 and 2 only, so that it need
 * not load the texts; a test keeps 2 from being set while 3 does not hold.)
 *
 * The repository is public, so it holds no draft wording: a file in ./content
 * stays empty until its text is approved. Privacy and Terms (version 1.0) are
 * the owner's own texts, approved by the owner; a lawyer's review is planned for
 * February 2027. Security is still a draft and stays empty.
 *
 * "preview" shows the pages with a draft banner, on a local address only, so
 * the layout or a text being prepared can be looked at. It never works on a
 * hosted address.
 */

export type LegalSlug = 'privacy' | 'terms' | 'security';

export type LegalStatus = 'draft' | 'approved';

export interface LegalPageMeta {
  slug: LegalSlug;
  path: `/${LegalSlug}`;
  /** Page heading. */
  title: string;
  /** Short link text for the footer. */
  linkLabel: string;
  status: LegalStatus;
  /** Set both when the text is approved (by the owner; counsel where consulted); empty while it is a draft. */
  version: string;
  effectiveDate: string;
}

export const LEGAL_PAGES: readonly LegalPageMeta[] = [
  { slug: 'privacy', path: '/privacy', title: 'Privacy Policy', linkLabel: 'Privacy', status: 'approved', version: '1.0', effectiveDate: '2027-01-04' },
  { slug: 'terms', path: '/terms', title: 'Terms of Service', linkLabel: 'Terms', status: 'approved', version: '1.0', effectiveDate: '2027-01-04' },
  { slug: 'security', path: '/security', title: 'Security overview', linkLabel: 'Security', status: 'draft', version: '', effectiveDate: '' },
];

export type LegalPagesMode = 'off' | 'on' | 'preview';

/** Reads the build switch. Anything other than "true"/"1" or "preview" is off. */
export function legalPagesMode(raw: unknown): LegalPagesMode {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'true' || value === '1') return 'on';
  if (value === 'preview') return 'preview';
  return 'off';
}

/** Drafts may only ever be shown on the machine that built them. */
export function isLocalHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** A calendar day written YYYY-MM-DD that exists (no 2027-13-45, no 30 February). */
export function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

/** Approved, versioned and dated. The text itself is checked by `findBlanks` as well. */
export function isApprovedMeta(meta: LegalPageMeta): boolean {
  return meta.status === 'approved' && meta.version.trim() !== '' && isRealDay(meta.effectiveDate);
}

export type LegalPageView = 'published' | 'draft-preview';

/** How a page may be shown for this build and address, or null when it must not be shown at all. */
export function legalPageView(meta: LegalPageMeta, mode: LegalPagesMode, hostname: string): LegalPageView | null {
  if (mode === 'off') return null;
  if (isApprovedMeta(meta)) return 'published';
  if (mode === 'preview' && isLocalHostname(hostname)) return 'draft-preview';
  return null;
}

/** The legal page at this address, when one may be shown. */
export function legalPageAt(
  pathname: string,
  mode: LegalPagesMode,
  hostname: string,
  pages: readonly LegalPageMeta[] = LEGAL_PAGES,
): { meta: LegalPageMeta; view: LegalPageView } | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '').toLowerCase() : pathname;
  const meta = pages.find((page) => page.path === path);
  if (!meta) return null;
  const view = legalPageView(meta, mode, hostname);
  return view ? { meta, view } : null;
}

/** Footer links: only pages that may be shown. */
export function legalFooterLinks(
  mode: LegalPagesMode,
  hostname: string,
  pages: readonly LegalPageMeta[] = LEGAL_PAGES,
): LegalPageMeta[] {
  return pages.filter((page) => legalPageView(page, mode, hostname) !== null);
}

/** The switch for this build. Read here once so pages and the footer agree. */
export const LEGAL_PAGES_MODE: LegalPagesMode = legalPagesMode(
  (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_FEATURE_LEGAL_PAGES,
);
