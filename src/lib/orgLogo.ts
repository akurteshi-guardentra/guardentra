/**
 * Company logo addresses (#359).
 *
 * A logo is only ever shown from this application's own origin, at the path the
 * upload route wrote. The older "paste an https link" value is not rendered: it
 * made a vendor's browser fetch an image from a host the requesting company
 * chose, which works as a tracking pixel. Shared by the server (what it stamps on
 * an assessment and returns to the portal) and the browser (what it puts in src).
 */

export const ORG_LOGO_MAX_UPLOAD_BYTES = 1024 * 1024;
export const ORG_LOGO_ACCEPTED_TYPES = ['image/png', 'image/jpeg'] as const;

const ORG_ID = '[A-Za-z0-9_-]{1,128}';
const VERSION = '[a-f0-9]{16}';
const LOGO_PATH = new RegExp(`^/api/branding/logo/(${ORG_ID})/(${VERSION})\\.png$`);

export function orgLogoPath(organizationId: string, version: string): string {
  return `/api/branding/logo/${organizationId}/${version}.png`;
}

export function parseOrgLogoPath(
  value: unknown,
): { organizationId: string; version: string } | null {
  if (typeof value !== 'string') return null;
  const match = LOGO_PATH.exec(value);
  return match ? { organizationId: match[1], version: match[2] } : null;
}

/**
 * The value if it is a logo this application serves, otherwise null. With
 * `organizationId`, the logo must also belong to that company, so one company
 * cannot point at another's.
 */
export function safeOrgLogoPath(value: unknown, organizationId?: string | null): string | null {
  const parsed = parseOrgLogoPath(value);
  if (!parsed) return null;
  if (organizationId && parsed.organizationId !== organizationId) return null;
  return value as string;
}
