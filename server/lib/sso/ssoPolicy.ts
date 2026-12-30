import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { HttpError } from '../evidenceAccess.ts';
import { isPaidSubscriptionStatus } from '../plans.ts';

/**
 * Single sign-on (issue 532, docs/SSO.md): the rules that need no database.
 *
 * A workspace proves that it owns an email domain, connects one SAML identity
 * provider, and from then on a person that provider lets through, with an
 * address in that domain, is a member of that workspace.
 */

/** Server switch. Anything but the exact text "true" is off, and every /api/sso path answers 404. */
export function ssoEnabled(env: NodeJS.Dict<string | undefined> = process.env): boolean {
  return env.SSO_ENABLED === 'true';
}

/** The plans that include single sign-on. The org document carries the plan id as plain text. */
export const SSO_PLAN_IDS: readonly string[] = ['enterprise'];

/** Only a workspace that is paying for a plan with single sign-on may set it up. */
export function planIncludesSso(org: Record<string, unknown> | null | undefined): boolean {
  if (!org) return false;
  return (
    typeof org.planId === 'string' &&
    SSO_PLAN_IDS.includes(org.planId) &&
    isPaidSubscriptionStatus(org.subscriptionStatus)
  );
}

export type SsoState = 'ready' | 'on' | 'off';

/** organizations/{orgId}/serverSettings/sso. No security rule matches the path: server only. */
export type SsoSettings = {
  domain?: string;
  domainToken?: string;
  domainStatus?: 'pending' | 'verified';
  domainVerifiedAt?: string;
  providerId?: string;
  spEntityId?: string;
  idpEntityId?: string;
  ssoUrl?: string;
  certificates?: SsoCertificateSummary[];
  state?: SsoState;
  updatedAt?: string;
  updatedBy?: string;
};

/** sso_domains/{domain}: one workspace per proven domain. Server only. */
export type SsoDomainRecord = {
  organizationId: string;
  /** Empty until a provider is connected. */
  providerId: string | null;
  /** True only while the workspace has company sign-in switched on. */
  open: boolean;
  verifiedAt: string;
};

export type SsoCertificateSummary = { fingerprint: string; expiresAt: string };

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Domains where anyone can get a mailbox. Refused early with a clear reason. */
const PUBLIC_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com',
  'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com',
  'gmx.net', 'gmx.at', 'gmx.de', 'web.de', 'mail.com', 'zoho.com', 'yandex.com', 'pm.me', 'hey.com',
  'fastmail.com', 'tutanota.com', 'tuta.io',
]);

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A lower-case host name of at least two labels, or null. Deliberately strict:
 * the value becomes a document id and is looked up in DNS.
 */
export function normalizeDomain(raw: unknown): string | null {
  const value = text(raw).toLowerCase().replace(/\.$/, '');
  if (!value || value.length > 253) return null;
  const labels = value.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((label) => LABEL.test(label))) return null;
  // The last label of a real domain is never all digits (that would be an IP address).
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return value;
}

export function parseDomainInput(raw: unknown): string {
  const domain = normalizeDomain(raw);
  if (!domain) throw new HttpError(400, 'Type your company email domain, for example example.com.');
  if (PUBLIC_MAIL_DOMAINS.has(domain)) {
    throw new HttpError(400, 'This is a public email service. Use a domain your company owns.');
  }
  return domain;
}

/** The domain of an email address, or null when the address is not a plain one. */
export function emailDomain(email: unknown): string | null {
  const value = text(email).toLowerCase();
  const at = value.lastIndexOf('@');
  if (at <= 0 || value.indexOf('@') !== at) return null;
  if (/\s/.test(value)) return null;
  return normalizeDomain(value.slice(at + 1));
}

export const DOMAIN_RECORD_PREFIX = 'guardentra-domain-verification=';

export function newDomainToken(): string {
  return randomBytes(24).toString('hex');
}

export function domainRecordValue(token: string): string {
  return `${DOMAIN_RECORD_PREFIX}${token}`;
}

/**
 * True when one of the domain's TXT records is exactly our record. DNS hands a
 * record over in chunks; they are joined before comparing.
 */
export function txtRecordsProveDomain(records: readonly (readonly string[])[], token: string): boolean {
  if (!token) return false;
  const expected = domainRecordValue(token);
  return records.some((chunks) => chunks.join('').trim() === expected);
}

/** Identity Platform requires the "saml." prefix; the rest is ours and says nothing about the workspace. */
export function newProviderId(): string {
  return `saml.ge-${randomBytes(8).toString('hex')}`;
}

export function isSsoProviderId(value: unknown): value is string {
  return typeof value === 'string' && /^saml\.ge-[0-9a-f]{16}$/.test(value);
}

/** The name our side has in the customer's identity provider ("Entity ID" / "Identifier"). */
export function spEntityIdFor(providerId: string, publicAppUrl: string | undefined): string {
  let origin = 'https://guardentra.com';
  try {
    if (publicAppUrl) origin = new URL(publicAppUrl).origin;
  } catch {
    /* keep the default */
  }
  return `${origin}/sso/${providerId.slice('saml.'.length)}`;
}

/** Where the customer's identity provider sends the person back to ("ACS URL" / "Reply URL"). */
export function acsUrlFor(env: NodeJS.Dict<string | undefined> = process.env): string | null {
  const authDomain =
    text(env.SSO_AUTH_DOMAIN) ||
    (text(env.GCLOUD_PROJECT) || text(env.GOOGLE_CLOUD_PROJECT)
      ? `${text(env.GCLOUD_PROJECT) || text(env.GOOGLE_CLOUD_PROJECT)}.firebaseapp.com`
      : '');
  return authDomain && normalizeDomain(authDomain) ? `https://${authDomain}/__/auth/handler` : null;
}

export const IDP_ENTITY_ID_MAX = 512;
export const SSO_URL_MAX = 2048;
export const CERTIFICATE_TEXT_MAX = 16_000;
export const CERTIFICATES_MAX = 2;

export type SsoProviderInput = {
  idpEntityId: string;
  ssoUrl: string;
  /** PEM text of each certificate, normalised. */
  certificates: string[];
  summaries: SsoCertificateSummary[];
};

const PEM_BLOCK = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+?-----END CERTIFICATE-----/g;

/**
 * Reads what the administrator copied from their identity provider. The
 * certificate is public (it only checks signatures), so it may be stored.
 */
export function parseProviderInput(raw: unknown, now: Date = new Date()): SsoProviderInput {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!body) throw new HttpError(400, 'The sign-in provider details are missing.');
  for (const key of Object.keys(body)) {
    if (key !== 'idpEntityId' && key !== 'ssoUrl' && key !== 'certificate') {
      throw new HttpError(400, `This cannot be set here: ${key.slice(0, 40)}`);
    }
  }
  const idpEntityId = text(body.idpEntityId);
  // eslint-disable-next-line no-control-regex
  if (!idpEntityId || idpEntityId.length > IDP_ENTITY_ID_MAX || /[\u0000-\u001f\u007f\s]/.test(idpEntityId)) {
    throw new HttpError(400, 'Paste the identifier (entity ID) of your sign-in provider.');
  }
  const ssoUrlRaw = text(body.ssoUrl);
  let ssoUrl: URL;
  try {
    ssoUrl = new URL(ssoUrlRaw);
  } catch {
    throw new HttpError(400, 'Paste the sign-in address (SSO URL) of your sign-in provider.');
  }
  if (ssoUrl.protocol !== 'https:' || ssoUrlRaw.length > SSO_URL_MAX || ssoUrl.username || ssoUrl.password) {
    throw new HttpError(400, 'The sign-in address must start with https://.');
  }
  const certificateText = typeof body.certificate === 'string' ? body.certificate : '';
  if (!certificateText.trim() || certificateText.length > CERTIFICATE_TEXT_MAX) {
    throw new HttpError(400, 'Paste the signing certificate of your sign-in provider.');
  }
  const blocks = certificateText.match(PEM_BLOCK) || [];
  if (blocks.length === 0 || blocks.length > CERTIFICATES_MAX) {
    throw new HttpError(
      400,
      `Paste one certificate (at most ${CERTIFICATES_MAX}), including the lines "BEGIN CERTIFICATE" and "END CERTIFICATE".`,
    );
  }
  const certificates: string[] = [];
  const summaries: SsoCertificateSummary[] = [];
  for (const block of blocks) {
    let parsed: X509Certificate;
    try {
      parsed = new X509Certificate(block);
    } catch {
      throw new HttpError(400, 'The certificate could not be read. Copy it again from your sign-in provider.');
    }
    const expires = new Date(parsed.validTo);
    if (!Number.isFinite(expires.getTime()) || expires.getTime() <= now.getTime()) {
      throw new HttpError(400, 'This certificate has expired. Copy the current one from your sign-in provider.');
    }
    certificates.push(parsed.toString().trim());
    summaries.push({
      fingerprint: createHash('sha256').update(parsed.raw).digest('hex'),
      expiresAt: expires.toISOString(),
    });
  }
  return { idpEntityId, ssoUrl: ssoUrl.toString(), certificates, summaries };
}

/** What the first sign-in through a company's provider may lead to. */
export type SsoCompleteDecision =
  | { outcome: 'member' }
  | { outcome: 'other_workspace' }
  | { outcome: 'not_set_up' }
  | { outcome: 'not_open' }
  | { outcome: 'no_seat' }
  | { outcome: 'join'; organizationId: string };

/**
 * The one decision that puts a person into a workspace. Every input comes from
 * the server: the verified token (provider and address), and stored records.
 *
 * A person is let in only when the provider they just signed in with is the
 * provider of the workspace that proved the domain of their address. A
 * provider of another workspace can assert any address it likes; it never
 * matches the domain record of someone else's domain.
 *
 * The caller has already checked that `email` is the address this provider
 * itself gave for the account (see handleSsoComplete), not only the account's
 * own address.
 */
export function decideSsoComplete(input: {
  signInProvider: unknown;
  email: unknown;
  domainRecord: SsoDomainRecord | null;
  /** The domain record was looked up under this domain. */
  domain: string | null;
  profile: Record<string, unknown> | null;
  organization: Record<string, unknown> | null;
  /**
   * The company's provider is the account's only way to sign in. An account that
   * was made some other way first (a password, Google) and had the provider
   * attached afterwards is never put into a workspace here.
   */
  onlySignInMethod: boolean;
  /** Open invitations of the workspace for other people; each holds a seat. */
  openInvitationsForOthers?: number;
}): SsoCompleteDecision {
  const { signInProvider, domainRecord, domain, profile, organization } = input;
  if (!isSsoProviderId(signInProvider) || !domain || emailDomain(input.email) !== domain) {
    return { outcome: 'not_set_up' };
  }
  if (!domainRecord || !domainRecord.organizationId || domainRecord.providerId !== signInProvider) {
    return { outcome: 'not_set_up' };
  }
  if (profile) {
    return text(profile.organizationId) === domainRecord.organizationId
      ? { outcome: 'member' }
      : { outcome: 'other_workspace' };
  }
  if (input.onlySignInMethod !== true) return { outcome: 'not_set_up' };
  if (domainRecord.open !== true) return { outcome: 'not_open' };
  if (!organization) return { outcome: 'not_set_up' };
  const seatCount = typeof organization.seatCount === 'number' ? organization.seatCount : 1;
  const seatCap = typeof organization.seatCap === 'number' ? organization.seatCap : 3;
  // Same sum as for a new invitation: a seat promised to an invited person is not given away.
  const held = Math.max(0, Math.floor(Number(input.openInvitationsForOthers) || 0));
  if (seatCount + held >= seatCap) return { outcome: 'no_seat' };
  return { outcome: 'join', organizationId: domainRecord.organizationId };
}

/** A display name from the token, cleaned; falls back to the part of the address before the @. */
export function ssoDisplayName(name: unknown, email: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = text(name).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(cleaned || email.split('@')[0] || 'New member').slice(0, 120).join('');
}
