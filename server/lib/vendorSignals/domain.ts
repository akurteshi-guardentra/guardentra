/**
 * Which internet name the outside checks look at for a vendor (#472).
 *
 * The name comes from an administrator, or else from the domain of the
 * vendor's contact email. Either way it is text typed by a customer, and the
 * server is about to connect to it, so only a plain public host name gets
 * through here. The address guard (netGuard.ts) is the second line: it checks
 * where the name actually points.
 */
import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';

export const MAX_HOST_LENGTH = 253;

/** Mailbox providers: a contact at one of these says nothing about the vendor's own website. */
const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.net', 'gmx.de', 'gmx.at',
  'web.de', 'mail.com', 'zoho.com', 'yandex.com', 'yandex.ru', 'fastmail.com', 'hey.com',
  'tutanota.com', 'tuta.io', 'qq.com', '163.com', '126.com', 't-online.de', 'orange.fr',
  'comcast.net', 'verizon.net', 'att.net',
]);

/** Names that never leave a private network, and names reserved for tests and examples. */
const REFUSED_SUFFIXES = [
  '.local', '.localhost', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa',
  '.arpa', '.test', '.example', '.invalid', '.onion',
];

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A public host name in lower-case ASCII, or null. Accepts what people paste:
 * "https://www.Example.com/about", "example.com.", "EXAMPLE.COM:443".
 * Refuses addresses written as numbers, single-label names and private suffixes.
 */
export function normalizeHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim().toLowerCase();
  if (!value || value.length > 2048) return null;
  // Control characters, spaces, and the characters that carry credentials or queries.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f@\\]/.test(value)) return null;
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  value = value.split(/[/?#]/, 1)[0];
  // An IPv6 literal, with or without brackets, is never a vendor website.
  if (value.includes('[') || value.includes(']')) return null;
  const colon = value.indexOf(':');
  if (colon !== -1) {
    // The checks only ever use port 443; another port is a different service.
    if (value.slice(colon) !== ':443') return null;
    value = value.slice(0, colon);
  }
  value = value.replace(/\.$/, '');
  if (!value) return null;
  const ascii = domainToASCII(value);
  if (!ascii || ascii.length > MAX_HOST_LENGTH) return null;
  if (isIP(ascii) !== 0) return null;
  const labels = ascii.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((label) => LABEL_RE.test(label))) return null;
  // "1.2.3.4"-like and other all-numeric endings are addresses, not names.
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  if (ascii === 'localhost' || REFUSED_SUFFIXES.some((suffix) => ascii.endsWith(suffix))) return null;
  return ascii;
}

/** The website's host without a leading "www.": the name email and breach checks use. */
export function mailDomainOf(host: string): string {
  return host.startsWith('www.') && host.split('.').length > 2 ? host.slice(4) : host;
}

/** The domain of a contact address, unless it is a mailbox provider. */
export function domainFromContactEmail(email: unknown): string | null {
  if (typeof email !== 'string') return null;
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const host = normalizeHost(email.slice(at + 1));
  if (!host || FREE_MAIL.has(host)) return null;
  return host;
}

/**
 * The name and its parents down to two labels, most specific first:
 * "app.eu.vendor.com" gives itself, "eu.vendor.com" and "vendor.com".
 * Used where a record or a list entry may sit on a parent name.
 */
export function selfAndParents(domain: string): string[] {
  const labels = domain.split('.');
  const out: string[] = [];
  for (let i = 0; i + 2 <= labels.length; i += 1) out.push(labels.slice(i).join('.'));
  return out;
}

export type DomainSource = 'manual' | 'contact_email' | 'none';

/** The domain a vendor is checked under: the administrator's choice first, else the contact's domain. */
export function resolveVendorDomain(input: { manualDomain: unknown; contactEmail: unknown }): {
  domain: string;
  source: DomainSource;
} {
  const manual = normalizeHost(input.manualDomain);
  if (manual) return { domain: manual, source: 'manual' };
  const fromEmail = domainFromContactEmail(input.contactEmail);
  if (fromEmail) return { domain: fromEmail, source: 'contact_email' };
  return { domain: '', source: 'none' };
}
