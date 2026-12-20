/**
 * Partner (MSP) workspaces, slice 1: who may act in which organization.
 *
 * Design: docs/adr/partner-workspaces.md (proposed). A person keeps one home
 * organization (users/{uid}.organizationId). Access to a second organization is
 * an explicit record, never a rewrite of the home organization:
 *
 *   partner_links/{partnerOrgId}_{clientOrgId}   the client accepted the partner
 *   org_memberships/{uid}_{clientOrgId}          this person may act there
 *
 * Both records are written by the server only (firestore.rules denies every
 * client write). This module is the single decision point for "may this caller
 * act in that organization". It is NOT yet called by any route: nothing in the
 * product grants cross-organization access in this slice.
 *
 * Fail closed: any missing, malformed, inactive or mismatched record denies.
 */

export type PartnerMembershipRole = 'member';

export interface PartnerLinkRecord {
  partnerOrgId?: unknown;
  clientOrgId?: unknown;
  status?: unknown;
}

export interface OrgMembershipRecord {
  uid?: unknown;
  organizationId?: unknown;
  partnerOrgId?: unknown;
  role?: unknown;
  status?: unknown;
}

export type WorkspaceAccess =
  | { allowed: true; organizationId: string; via: 'home' }
  | {
      allowed: true;
      organizationId: string;
      via: 'partner';
      partnerOrgId: string;
      role: PartnerMembershipRole;
    }
  | { allowed: false; reason: WorkspaceDenyReason };

export type WorkspaceDenyReason =
  | 'no_home_organization'
  | 'invalid_organization'
  | 'partner_workspaces_disabled'
  | 'no_membership'
  | 'membership_inactive'
  | 'membership_mismatch'
  | 'no_partner_link'
  | 'partner_link_inactive'
  | 'partner_link_mismatch';

/** Firestore document ids may not contain "/" and we join two ids with "_". */
const SAFE_ID = /^[A-Za-z0-9-]{1,128}$/;

export function isSafeWorkspaceId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value);
}

/**
 * Ids are joined with "_". Neither part may contain "_", so two different
 * pairs can never produce the same document id.
 */
export function orgMembershipDocId(uid: string, organizationId: string): string {
  if (!isSafeWorkspaceId(uid) || !isSafeWorkspaceId(organizationId)) {
    throw new Error('orgMembershipDocId: unsafe id');
  }
  return `${uid}_${organizationId}`;
}

export function partnerLinkDocId(partnerOrgId: string, clientOrgId: string): string {
  if (!isSafeWorkspaceId(partnerOrgId) || !isSafeWorkspaceId(clientOrgId)) {
    throw new Error('partnerLinkDocId: unsafe id');
  }
  if (partnerOrgId === clientOrgId) {
    throw new Error('partnerLinkDocId: an organization cannot be its own partner');
  }
  return `${partnerOrgId}_${clientOrgId}`;
}

/** Server switch. Off unless set to "true" (case and surrounding spaces ignored). Off in every environment today. */
export function partnerWorkspacesEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (env.PARTNER_WORKSPACES_ENABLED || '').trim().toLowerCase() === 'true';
}

export interface ResolveWorkspaceInput {
  uid: string;
  /** users/{uid}.organizationId, already read by the caller's auth middleware. */
  homeOrganizationId: string | null | undefined;
  /** The organization the request names. Empty means the home organization. */
  requestedOrganizationId?: string | null;
  enabled: boolean;
  loadMembership: (docId: string) => Promise<OrgMembershipRecord | null | undefined>;
  loadPartnerLink: (docId: string) => Promise<PartnerLinkRecord | null | undefined>;
}

/**
 * Decides whether the caller may act in the requested organization.
 *
 * The home organization is always allowed and never touches the partner
 * records, so existing behaviour is unchanged when the switch is off or the
 * request names no organization.
 *
 * A loader that throws makes this promise reject. It never resolves to
 * allowed on a failed read; callers must treat a rejection as a refusal.
 */
export async function resolveWorkspaceAccess(
  input: ResolveWorkspaceInput,
): Promise<WorkspaceAccess> {
  const home = input.homeOrganizationId;
  if (typeof home !== 'string' || home.length === 0) {
    return { allowed: false, reason: 'no_home_organization' };
  }
  const requested = input.requestedOrganizationId;
  if (requested === undefined || requested === null || requested === '' || requested === home) {
    return { allowed: true, organizationId: home, via: 'home' };
  }
  if (!isSafeWorkspaceId(requested) || !isSafeWorkspaceId(home) || !isSafeWorkspaceId(input.uid)) {
    return { allowed: false, reason: 'invalid_organization' };
  }
  if (!input.enabled) {
    return { allowed: false, reason: 'partner_workspaces_disabled' };
  }

  const membership = await input.loadMembership(orgMembershipDocId(input.uid, requested));
  if (!membership) return { allowed: false, reason: 'no_membership' };
  // The document id is not trusted on its own: the fields must say the same.
  if (
    membership.uid !== input.uid ||
    membership.organizationId !== requested ||
    membership.partnerOrgId !== home ||
    membership.role !== 'member'
  ) {
    return { allowed: false, reason: 'membership_mismatch' };
  }
  if (membership.status !== 'active') {
    return { allowed: false, reason: 'membership_inactive' };
  }

  // The client's acceptance of the partner is checked on every call, so removing
  // the partner ends access even if a membership record was left behind.
  const link = await input.loadPartnerLink(partnerLinkDocId(home, requested));
  if (!link) return { allowed: false, reason: 'no_partner_link' };
  if (link.partnerOrgId !== home || link.clientOrgId !== requested) {
    return { allowed: false, reason: 'partner_link_mismatch' };
  }
  if (link.status !== 'active') {
    return { allowed: false, reason: 'partner_link_inactive' };
  }

  return {
    allowed: true,
    organizationId: requested,
    via: 'partner',
    partnerOrgId: home,
    role: 'member',
  };
}
