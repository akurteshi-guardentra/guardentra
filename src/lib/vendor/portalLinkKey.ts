/**
 * The private key of a vendor portal link, as emailed: `/portal/<id>#k=<key>`.
 * It travels in the fragment so it never reaches server logs or Referer
 * headers. A `?k=` query form is accepted too, for mail tools that drop
 * fragments when they rewrite links.
 */
export function portalLinkKeyFromLocation(location: { hash?: string; search?: string }): string {
  const fromHash = new URLSearchParams(String(location.hash || '').replace(/^#/, '')).get('k');
  if (fromHash) return fromHash;
  return new URLSearchParams(String(location.search || '')).get('k') || '';
}
