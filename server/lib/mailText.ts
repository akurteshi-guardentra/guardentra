/**
 * Names that customers type (organization, vendor, contact, questionnaire)
 * end up inside emails Guardentra sends to people outside the customer's
 * workspace. A name must not be able to carry a link or a block of text of
 * the sender's choosing, or the product becomes a way to send someone else's
 * message from a trusted address.
 */

const SCHEME_RE = /\b[a-z][a-z0-9+.-]{1,15}:\/\/\S*/gi;
const WWW_RE = /\bwww\.\S*/gi;
// "name.tld" and "a.b.tld/path": mail programs turn these into links.
const DOMAIN_RE = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}(?:[/?#]\S*)?/gi;
// Control and bidirectional-override characters, zero-width characters.
const INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/**
 * A single-line label that is safe to place in an email: no links, no
 * invisible characters, bounded length. Returns `fallback` when nothing
 * usable is left.
 */
export function safeMailLabel(value: unknown, fallback: string, max = 120): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .replace(INVISIBLE_RE, ' ')
    .replace(SCHEME_RE, ' ')
    .replace(WWW_RE, ' ')
    .replace(DOMAIN_RE, (match) => match.replace(/[./?#]+/g, ' '))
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
