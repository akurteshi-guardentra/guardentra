/**
 * The private key of a vendor portal link, as emailed: `/portal/<id>#k=<key>`.
 * It travels only in the fragment, which browsers never send to a server, so
 * it stays out of access logs and Referer headers.
 */
export function portalLinkKeyFromLocation(location: { hash?: string }): string {
  return new URLSearchParams(String(location.hash || '').replace(/^#/, '')).get('k') || '';
}
