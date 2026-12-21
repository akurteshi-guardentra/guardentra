/**
 * Partner (MSP) workspaces, slice P2b data routes: which organization a signed-in
 * request acts in.
 *
 * Design: docs/adr/partner-workspaces.md. A tenant data route calls
 * `resolveCallerWorkspace` once, after it has verified the session and read
 * users/{uid}. The request may name another organization in the
 * `X-Guardentra-Workspace` header. Without that header (or when it names the
 * caller's own organization) the result is the home organization and nothing
 * else is read, so existing behaviour does not change.
 *
 * When the header names another organization the decision is made by
 * `resolveWorkspaceAccess` (switch on, active membership for this person, active
 * link accepted by the client). Partner staff always act with the role
 * `member` in the client, whatever their role at home.
 *
 * Fail closed: a refused or failed check throws `WorkspaceRefusedError`; a
 * route must never fall back to the home organization when the header was
 * sent, because the caller would then write into a different company than the
 * one on their screen.
 */
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { inviteSeatUnclaimed } from '../inviteSeat.ts';
import {
  isSafeWorkspaceId,
  orgMembershipDocId,
  partnerLinkDocId,
  partnerWorkspacesEnabled,
  resolveWorkspaceAccess,
  type OrgMembershipRecord,
  type PartnerLinkRecord,
  type WorkspaceDenyReason,
} from './workspaceAccess.ts';

export const WORKSPACE_HEADER = 'x-guardentra-workspace';

const HOME_ROLES = new Set(['admin', 'owner', 'member']);

export type CallerWorkspace =
  | { via: 'home'; organizationId: string; role: string; homeOrganizationId: string }
  | {
      via: 'partner';
      organizationId: string;
      role: 'member';
      homeOrganizationId: string;
      partnerOrgId: string;
    };

export type WorkspaceRefusal = WorkspaceDenyReason | 'home_role' | 'seat_unclaimed' | 'bad_header';

/** One wording for every refusal, so the answer does not reveal which record is missing. */
export const WORKSPACE_REFUSED_MESSAGE = 'You do not have access to that workspace.';

export class WorkspaceRefusedError extends Error {
  readonly status = 403;
  readonly code = 'workspace_access_denied';
  constructor(public readonly reason: WorkspaceRefusal) {
    super(WORKSPACE_REFUSED_MESSAGE);
    this.name = 'WorkspaceRefusedError';
  }
}

type HeaderSource = { headers?: Record<string, string | string[] | undefined> };

/**
 * The organization the request names, or '' when it names none.
 * A header sent more than once, or one that is not a plain id, is refused
 * instead of guessed at.
 */
export function requestedWorkspaceId(req: HeaderSource): string {
  const raw = req.headers?.[WORKSPACE_HEADER];
  if (raw === undefined) return '';
  if (Array.isArray(raw)) throw new WorkspaceRefusedError('bad_header');
  const value = raw.trim();
  if (value === '') return '';
  if (!isSafeWorkspaceId(value)) throw new WorkspaceRefusedError('bad_header');
  return value;
}

export interface CallerWorkspaceInput {
  uid: string;
  /** users/{uid}, already read by the route. */
  user: Record<string, unknown> | null | undefined;
  /** From `requestedWorkspaceId(req)`. */
  requestedOrganizationId: string;
  enabled?: boolean;
  loadMembership: (docId: string) => Promise<OrgMembershipRecord | null | undefined>;
  loadPartnerLink: (docId: string) => Promise<PartnerLinkRecord | null | undefined>;
}

export async function resolveCallerWorkspace(input: CallerWorkspaceInput): Promise<CallerWorkspace> {
  const user = input.user || {};
  const home = typeof user.organizationId === 'string' ? user.organizationId.trim() : '';
  const homeRole = String(user.role || 'member');
  if (!home) throw new WorkspaceRefusedError('no_home_organization');

  const requested = input.requestedOrganizationId;
  if (requested === '' || requested === home) {
    // Home path: the route keeps its own role and seat checks, unchanged.
    return { via: 'home', organizationId: home, role: homeRole, homeOrganizationId: home };
  }

  // Only a settled member of the partner company may act for a client.
  if (!HOME_ROLES.has(homeRole)) throw new WorkspaceRefusedError('home_role');
  if (inviteSeatUnclaimed(user)) throw new WorkspaceRefusedError('seat_unclaimed');

  const access = await resolveWorkspaceAccess({
    uid: input.uid,
    homeOrganizationId: home,
    requestedOrganizationId: requested,
    enabled: input.enabled ?? partnerWorkspacesEnabled(),
    loadMembership: input.loadMembership,
    loadPartnerLink: input.loadPartnerLink,
  });
  if (!access.allowed) throw new WorkspaceRefusedError(access.reason);
  if (access.via !== 'partner') {
    // Not reachable: a request for another organization never resolves to home.
    throw new WorkspaceRefusedError('invalid_organization');
  }
  return {
    via: 'partner',
    organizationId: access.organizationId,
    role: 'member',
    homeOrganizationId: home,
    partnerOrgId: access.partnerOrgId,
  };
}

type Data = Record<string, unknown>;

/** Loaders that read the two server-written records with the Admin SDK. */
export function firestoreWorkspaceLoaders(db: Firestore) {
  const one = async (collection: string, id: string): Promise<Data | null> => {
    const snap = await db.collection(collection).doc(id).get();
    return snap.exists ? (snap.data() as Data) || {} : null;
  };
  return {
    loadMembership: (id: string) => one('org_memberships', id),
    loadPartnerLink: (id: string) => one('partner_links', id),
  };
}

/**
 * Re-checks a partner caller inside the route's own transaction, so access
 * that was taken away between the first check and the write still stops the
 * write. Does nothing for the home path. Call it with the other reads, before
 * the first write of the transaction.
 */
export async function assertWorkspaceStillAllowed(
  tx: Transaction,
  db: Firestore,
  uid: string,
  workspace: CallerWorkspace,
  enabled: boolean = partnerWorkspacesEnabled(),
): Promise<void> {
  if (workspace.via !== 'partner') return;
  const read = async (collection: string, id: string): Promise<Data | null> => {
    const snap = await tx.get(db.collection(collection).doc(id));
    return snap.exists ? (snap.data() as Data) || {} : null;
  };
  const user = await read('users', uid);
  await resolveCallerWorkspace({
    uid,
    user,
    requestedOrganizationId: workspace.organizationId,
    enabled,
    loadMembership: (id) => read('org_memberships', id),
    loadPartnerLink: (id) => read('partner_links', id),
  }).then((again) => {
    if (again.via !== 'partner' || again.partnerOrgId !== workspace.partnerOrgId) {
      throw new WorkspaceRefusedError('membership_mismatch');
    }
  });
}

/**
 * Extra audit payload for an action taken by partner staff: the company the
 * person belongs to and the company they acted in. Empty for the home path,
 * so existing events keep their exact shape.
 */
export function actingAuditFields(workspace: CallerWorkspace): Data {
  if (workspace.via !== 'partner') return {};
  return {
    homeOrganizationId: workspace.homeOrganizationId,
    actingOrganizationId: workspace.organizationId,
    partnerOrgId: workspace.partnerOrgId,
  };
}

/**
 * Name shown in a client's data for a partner person: the name they chose,
 * never an email address or the sign-up placeholder, and always marked as
 * partner staff. People choose their own display name, so without the mark a
 * partner person could read like one of the client's own employees.
 */
export const PARTNER_STAFF_LABEL = 'Partner staff';
export const PARTNER_STAFF_MARK = ' (partner staff)';
export function partnerPersonLabel(name: unknown): string {
  // Control, invisible and text-direction characters are dropped so a name cannot hide or reorder the mark.
  const cleaned = typeof name === 'string'
    ? name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  // Cut by whole characters, never through the middle of one.
  const value = Array.from(cleaned).slice(0, 100).join('').trim();
  if (!value || value.includes('@') || value === 'New User') return PARTNER_STAFF_LABEL;
  // A name that already ends with the mark is not marked twice.
  return value.toLowerCase().endsWith(PARTNER_STAFF_MARK.trim()) ? value : `${value}${PARTNER_STAFF_MARK}`;
}

export { orgMembershipDocId, partnerLinkDocId };
