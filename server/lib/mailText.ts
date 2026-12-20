/**
 * Names that customers type (organization, vendor, contact, questionnaire)
 * end up inside emails Guardentra sends to people outside the customer's
 * workspace. A name must not be able to carry a link or a block of text of
 * the sender's choosing, or the product becomes a way to send someone else's
 * message from a trusted address.
 */

// Characters some programs treat as a full stop inside a host name.
const DOT_LIKE_RE = /[\u3002\uff0e\uff61\u2024]/g;
const SCHEME_RE = /(?<![a-z0-9])[a-z][a-z0-9+.-]{1,15}:\/\/\S*/giu;
// Schemes that work without "//".
const BARE_SCHEME_RE = /(?<![a-z0-9])(?:mailto|javascript|data|tel|sms|vbscript|file)\s*:\S*/giu;
const WWW_RE = /(?<![\p{L}\p{N}])www\.\S*/giu;
// "name.tld" and "a.b.tld/path" (and, below, "1.2.3.4"): mail programs turn these into
// links. An underscore counts as a boundary, as it does for those programs.
const DOMAIN_RE = /(?<![\p{L}\p{N}-])[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,24}(?![\p{L}\p{N}])(?:[/?#]\S*)?/giu;
const IP_RE = /(?<![\p{N}.])\d{1,3}(?:\.\d{1,3}){3}(?![\p{N}])(?:[:/?#]\S*)?/gu;
// Control and bidirectional-override characters, zero-width characters.
const INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/**
 * A single-line label that is safe to place in an email: no links, no
 * invisible characters, bounded length. Returns `fallback` when nothing
 * usable is left. A name such as "Booking.com" is written "Booking com".
 */
export function safeMailLabel(value: unknown, fallback: string, max = 120): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .slice(0, 2000)
    .normalize('NFKC')
    .replace(INVISIBLE_RE, ' ')
    .replace(DOT_LIKE_RE, '.')
    .replace(SCHEME_RE, ' ')
    .replace(BARE_SCHEME_RE, ' ')
    .replace(WWW_RE, ' ')
    .replace(DOMAIN_RE, (match) => match.replace(/[./?#]+/g, ' '))
    .replace(IP_RE, (match) => match.replace(/[.:/?#]+/g, ' '))
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, max).trim() : fallback;
}

/** Default number of emails one workspace may queue per day through the app. */
export const DEFAULT_DAILY_MAIL_CAP = 200;

export function dailyMailCap(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.NOTIFY_DAILY_ORG_CAP);
  return Number.isInteger(raw) && raw > 0 && raw <= 10_000 ? raw : DEFAULT_DAILY_MAIL_CAP;
}

export function mailQuotaDocId(organizationId: string, now: Date): string {
  return `${organizationId}_${now.toISOString().slice(0, 10).replace(/-/g, '')}`;
}

export const MAIL_QUOTA_COLLECTION = 'mail_quota';
