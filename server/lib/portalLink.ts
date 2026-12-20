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
};

/** 256 random bits, URL-safe. */
export function newPortalLinkKey(): string {
  return randomBytes(32).toString('base64url');
}

export function buildPortalLinkRecord(input: {
  organizationId: string;
  key: string;
  createdAt: string;
}): PortalLinkRecord {
  return { organizationId: input.organizationId, key: input.key, createdAt: input.createdAt };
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
 * with a missing, wrong or unreadable key: no. No record at all: yes, the
 * assessment predates private links.
 */
export function portalLinkAllowsSession(
  link: { exists: boolean; record?: unknown },
  presentedKey: unknown,
): boolean {
  if (!link.exists) return true;
  const key = storedPortalLinkKey(link.record);
  return key !== null && portalLinkKeyMatches(key, presentedKey);
}
