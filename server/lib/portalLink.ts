import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Private key of a vendor's portal link.
 *
 * The assessment id is readable by every member of the requesting
 * organization, so an id alone must not open the vendor's portal: a member
 * could open it and answer as the vendor. Each new assessment gets a random
 * key that is stored only in this server-only collection (firestore.rules
 * denies every client read and write) and is delivered to the vendor inside
 * the invitation and reminder emails as `/portal/<id>#k=<key>`.
 *
 * The key is stored as issued, not hashed: a later reminder must be able to
 * send the same working link again. Rotating it per email would break the
 * link in the vendor's earlier message.
 *
 * Assessments created before this change have no record here and keep the
 * id-only link that is already in the vendor's inbox.
 */
export const PORTAL_LINK_COLLECTION = 'assessment_portal_links';

export type PortalLinkRecord = {
  organizationId: string;
  key: string;
  createdAt: string;
  /** Who created the assessment. */
  createdBy: string | null;
  /**
   * The vendor contact the link may be emailed to, fixed on the server when
   * the assessment is created. The vendor document's contact email can be
   * edited from an organization browser, so it is not trusted on its own:
   * see `portalLinkMailDecision`.
   */
  recipientEmail: string | null;
  /** Raised each time an administrator re-addresses the link (new key). */
  version: number;
};

/** 256 random bits, URL-safe. */
export function newPortalLinkKey(): string {
  return randomBytes(32).toString('base64url');
}

export function normalizePortalRecipient(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length > 0 && email.length <= 320 ? email : null;
}

export function buildPortalLinkRecord(input: {
  organizationId: string;
  key: string;
  createdAt: string;
  createdBy?: string | null;
  recipientEmail?: unknown;
}): PortalLinkRecord {
  return {
    organizationId: input.organizationId,
    key: input.key,
    createdAt: input.createdAt,
    createdBy: input.createdBy || null,
    recipientEmail: normalizePortalRecipient(input.recipientEmail),
    version: 0,
  };
}

export function storedPortalLinkVersion(record: unknown): number {
  const v = (record as { version?: unknown } | null | undefined)?.version;
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0;
}

/** The recipient fixed on the link record, or null when none was recorded. */
export function storedPortalLinkRecipient(record: unknown): string | null {
  return normalizePortalRecipient((record as { recipientEmail?: unknown } | null | undefined)?.recipientEmail);
}

/**
 * May the private link be emailed to the vendor's current contact address?
 *
 * - `send`: the address is the one fixed on the link record.
 * - `confirm`: the address differs (or none was recorded) and the sender is
 *   an administrator. Nothing is sent. The administrator is shown both
 *   addresses and must re-address the link explicitly through
 *   POST /api/org/portal-link-recipient, which issues a new key and records
 *   the change.
 * - `refuse`: the address differs and the sender is an ordinary member. A
 *   member who could redirect the email could read the link and answer as the
 *   vendor.
 */
export function portalLinkMailDecision(input: {
  storedRecipient: string | null;
  currentRecipient: string;
  senderIsAdmin: boolean;
}): 'send' | 'confirm' | 'refuse' {
  const current = normalizePortalRecipient(input.currentRecipient);
  if (current && input.storedRecipient && current === input.storedRecipient) return 'send';
  return input.senderIsAdmin ? 'confirm' : 'refuse';
}

/** The stored key, or null when the assessment has no private link. */
export function storedPortalLinkKey(record: unknown): string | null {
  const key = (record as { key?: unknown } | null | undefined)?.key;
  return typeof key === 'string' && key.length > 0 ? key : null;
}

/** Constant-time comparison; lengths are equalised by hashing both sides. */
export function portalLinkKeyMatches(stored: string, presented: unknown): boolean {
  if (typeof presented !== 'string' || presented.length === 0 || presented.length > 256) return false;
  const a = createHash('sha256').update(stored, 'utf8').digest();
  const b = createHash('sha256').update(presented, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * The key travels in the URL fragment: browsers do not send a fragment to the
 * server, so it stays out of access logs and Referer headers.
 */
export function buildPortalUrl(baseUrl: string, assessmentId: string, key: string | null): string {
  const url = `${baseUrl}/portal/${encodeURIComponent(assessmentId)}`;
  return key ? `${url}#k=${encodeURIComponent(key)}` : url;
}

/**
 * May a portal session start? A record with a matching key: yes. A record
 * with a missing, wrong or unreadable key: no. No record at all: yes when the
 * assessment predates private links, and no when the assessment is marked
 * `portalLinkProtected` (its record was lost; the portal stays shut rather
 * than falling back to the id-only link).
 */
export function portalLinkAllowsSession(
  link: { exists: boolean; record?: unknown; assessmentProtected?: boolean },
  presentedKey: unknown,
): boolean {
  if (!link.exists) return link.assessmentProtected !== true;
  const key = storedPortalLinkKey(link.record);
  return key !== null && portalLinkKeyMatches(key, presentedKey);
}
