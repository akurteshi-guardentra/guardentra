/**
 * Partner (MSP) workspaces, slice P2a: the only writers of `partner_links` and
 * `org_memberships` (firestore.rules denies every client write).
 *
 * Design: docs/adr/partner-workspaces.md.
 *
 * - The CLIENT stays in control: a link exists only because a client admin
 *   asked for that partner, and a client admin can remove it at any time. Removal
 *   ends the link and every membership through it in one transaction.
 * - The PARTNER has to agree: the client's step leaves the link `pending`, which
 *   grants nothing (every access check wants `active`). An admin of the partner
 *   organization confirms or declines it, and may end an active link later. Until
 *   the partner confirms, the client is not told the partner organization's name.
 * - Per person, per client: a partner admin assigns named staff of the partner's
 *   own organization to a client that accepted the partner. Role is always
 *   `member`.
 * - Every change is journalled for the audit trail in the same transaction, in the
 *   CLIENT organization's trail, with the actor's home organization and the
 *   organization acted in.
 * - These operations manage the records only. What an active membership opens is
 *   decided elsewhere (`workspaceAccess.ts`, `callerWorkspace.ts`, the slice 3 rules).
 *
 * Every function takes the caller's uid from a verified ID token and reads the
 * caller's organization and role from `users/{uid}` on the server. Nothing about
 * the caller is taken from the request body.
 */
import { inviteSeatUnclaimed } from '../inviteSeat.ts';
import {
  isSafeWorkspaceId,
  orgMembershipDocId,
  partnerLinkDocId,
  resolveWorkspaceAccess,
  type OrgMembershipRecord,
  type PartnerLinkRecord,
} from './workspaceAccess.ts';
import { activePartnerPlan, POOL_CLIENT_SCAN, vendorCountOf } from './partnerPlan.ts';

type Data = Record<string, unknown>;

/** A partner may assign at most this many of its staff to one client. */
export const MAX_PARTNER_STAFF_PER_CLIENT = 50;
/** Lists are capped; an organization with more ACTIVE links than this sees the first ones only. */
export const PARTNER_LIST_LIMIT = 100;
/** Active memberships read per partner and client pair; above the staff cap so a count is never cut short. */
const PAIR_SCAN_LIMIT = MAX_PARTNER_STAFF_PER_CLIENT * 2;

/**
 * The list methods return records of ONE status (the store filters on it; active
 * unless said otherwise), so ended records, which are kept, can never crowd
 * active ones out of a capped list.
 */
export interface PartnerAuditEvent {
  eventType:
    | 'partner.accepted'
    | 'partner.confirmed'
    | 'partner.declined'
    | 'partner.removed'
    | 'partner.staff_assigned'
    | 'partner.staff_removed';
  /** The CLIENT organization: the event is about who may reach its data, so it belongs in its trail. */
  tenantId: string;
  actorId: string;
  objectType: 'partner_link' | 'org_membership';
  objectId: string;
  payload: Data;
  at: string;
}

export type PartnerListStatus = 'active' | 'pending' | 'declined';

export interface PartnerTx {
  /**
   * Journals one audit event in the same transaction as the change. It reads, so
   * it must be called before the first `setLink` / `setMembership` of the transaction.
   */
  audit(event: PartnerAuditEvent): Promise<void>;
  getUser(uid: string): Promise<Data | null>;
  getLink(id: string): Promise<Data | null>;
  getMembership(id: string): Promise<Data | null>;
  listActiveMembershipsByPair(partnerOrgId: string, clientOrgId: string, limit: number): Promise<Array<{ id: string; data: Data }>>;
  /**
   * The partner's active links, read as part of the transaction: a link another
   * request makes active at the same moment makes this transaction run again.
   * Optional so a store without it falls back to the plain read.
   */
  listLinksByPartner?(partnerOrgId: string, limit: number): Promise<Data[]>;
  setLink(id: string, data: Data): void;
  setMembership(id: string, data: Data): void;
}

export interface PartnerStore {
  getUser(uid: string): Promise<Data | null>;
  getOrganization(orgId: string): Promise<Data | null>;
  /** The partner's program plan record (server-only collection), or null. Optional so a store without it counts nothing. */
  getPartnerPlan?(partnerOrgId: string): Promise<Data | null>;
  getLink(id: string): Promise<Data | null>;
  getMembership(id: string): Promise<Data | null>;
  /** Links of one status only (`active` unless said otherwise), so other records never use up the limit. */
  listLinksByClient(clientOrgId: string, limit: number, status?: PartnerListStatus): Promise<Data[]>;
  listLinksByPartner(partnerOrgId: string, limit: number, status?: PartnerListStatus): Promise<Data[]>;
  listActiveMembershipsByPair(partnerOrgId: string, clientOrgId: string, limit: number): Promise<Array<{ id: string; data: Data }>>;
  listMembershipsByUid(uid: string, limit: number): Promise<Data[]>;
  transaction<T>(run: (tx: PartnerTx) => Promise<T>): Promise<T>;
}

export interface PartnerResult {
  status: number;
  body: Data;
}

export const fail = (status: number, error: string, code: string): PartnerResult => ({ status, body: { error, code } });

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
export const orgName = (org: Data | null): string => text(org?.name).slice(0, 200) || 'Unnamed organization';

export interface Caller {
  uid: string;
  organizationId: string;
  isAdmin: boolean;
}

/** The caller's home organization and role, from the server's own read. */
export async function loadCaller(
  store: PartnerStore,
  principal: { uid?: unknown; portalAssessmentId?: unknown },
): Promise<Caller | PartnerResult> {
  const uid = text(principal.uid);
  if (!uid) return fail(401, 'Authentication required.', 'auth_required');
  // A vendor portal session is never an organization member.
  if (principal.portalAssessmentId) return fail(403, 'Organization session required.', 'org_session_required');
  const user = await store.getUser(uid);
  const organizationId = text(user?.organizationId).trim();
  const role = text(user?.role) || 'member';
  if (!user || !organizationId || !['admin', 'owner', 'member'].includes(role)) {
    return fail(403, 'Organization membership required.', 'membership_required');
  }
  if (inviteSeatUnclaimed(user)) return fail(403, 'Invite seat is not claimed.', 'seat_unclaimed');
  if (!isSafeWorkspaceId(uid) || !isSafeWorkspaceId(organizationId)) {
    return fail(403, 'This account cannot use partner workspaces.', 'unsupported_id');
  }
  return { uid, organizationId, isAdmin: role === 'admin' || role === 'owner' };
}

/** What a replaced record keeps: when and by whom it was last ended. */
function history(previous: Data | null): Data {
  if (!previous) return {};
  const kept: Data = {};
  if (previous.removedAt || previous.lastRemovedAt) kept.lastRemovedAt = previous.removedAt || previous.lastRemovedAt;
  if (previous.removedBy || previous.lastRemovedBy) kept.lastRemovedBy = previous.removedBy || previous.lastRemovedBy;
  // When, not by whom: admins of both sides can read the link, and the partner admin's
  // account id is not theirs to see. The audit event holds the actor.
  if (previous.declinedAt || previous.lastDeclinedAt) kept.lastDeclinedAt = previous.declinedAt || previous.lastDeclinedAt;
  return kept;
}

/**
 * Every partner event names both sides: the organization the actor belongs to
 * (home) and the organization whose access is affected (acting). They differ
 * when a partner admin assigns or takes off staff.
 */
const acting = (homeOrganizationId: string, actingOrganizationId: string, partnerOrgId: string, occurredAt: string): Data => ({
  homeOrganizationId,
  actingOrganizationId,
  partnerOrgId,
  // The trail orders events by when they were written to it; grant and removal
  // on one record need the time of the action itself.
  occurredAt,
});

export const isResult = (value: Caller | PartnerResult): value is PartnerResult => 'status' in value;
const ADMIN_ONLY = () => fail(403, 'Only an organization admin can do this.', 'admin_required');
const DISABLED = () => fail(404, 'Not found.', 'partner_workspaces_disabled');

export interface PartnerDeps {
  store: PartnerStore;
  enabled: boolean;
  now?: () => Date;
}

type Principal = { uid?: unknown; portalAssessmentId?: unknown };

/**
 * A client admin asks for a partner organization by its code. Idempotent.
 *
 * The link is written `pending`: it opens nothing until an admin of the partner
 * organization confirms it. The answer does not name the partner organization,
 * so a code alone never tells the caller whose it is.
 */
export async function acceptPartner(principal: Principal, body: { partnerOrgId?: unknown }, deps: PartnerDeps): Promise<PartnerResult> {
  if (!deps.enabled) return DISABLED();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  if (!caller.isAdmin) return ADMIN_ONLY();
  const partnerOrgId = text(body.partnerOrgId).trim();
  if (!isSafeWorkspaceId(partnerOrgId)) return fail(400, 'A valid partner code is required.', 'invalid_partner');
  if (partnerOrgId === caller.organizationId) {
    return fail(400, 'An organization cannot be its own partner.', 'self_partner');
  }
  const partner = await deps.store.getOrganization(partnerOrgId);
  // Same answer for "no such organization" as for a malformed code.
  if (!partner) return fail(400, 'A valid partner code is required.', 'invalid_partner');
  const at = (deps.now || (() => new Date()))().toISOString();
  const id = partnerLinkDocId(partnerOrgId, caller.organizationId);
  const status = await deps.store.transaction(async (tx): Promise<'active' | 'pending'> => {
    const existing = await tx.getLink(id);
    const samePair = existing && existing.partnerOrgId === partnerOrgId && existing.clientOrgId === caller.organizationId;
    if (samePair && existing.status === 'active') return 'active';
    if (samePair && existing.status === 'pending') return 'pending';
    await tx.audit({
      eventType: 'partner.accepted',
      tenantId: caller.organizationId,
      actorId: caller.uid,
      objectType: 'partner_link',
      objectId: id,
      payload: acting(caller.organizationId, caller.organizationId, partnerOrgId, at),
      at,
    });
    tx.setLink(id, {
      ...history(existing),
      partnerOrgId,
      clientOrgId: caller.organizationId,
      status: 'pending',
      acceptedBy: caller.uid,
      acceptedAt: at,
      updatedAt: at,
    });
    return 'pending';
  });
  return {
    status: 200,
    body: {
      ok: true,
      partnerOrgId,
      status,
      // Named only once the partner itself has confirmed the connection.
      ...(status === 'active' ? { partnerName: orgName(partner) } : {}),
    },
  };
}

/** The client a partner admin names, checked the same way in confirm and decline. */
function requestedClient(caller: Caller, body: { clientOrgId?: unknown }): string | PartnerResult {
  const clientOrgId = text(body.clientOrgId).trim();
  if (!isSafeWorkspaceId(clientOrgId) || clientOrgId === caller.organizationId) {
    return fail(400, 'A valid client is required.', 'invalid_client');
  }
  return clientOrgId;
}

const NO_REQUEST = () => fail(404, 'This client has not asked for your organization as a partner.', 'no_partner_request');

/** A partner admin confirms a client's request: the link becomes active. Idempotent. */
export async function confirmPartnerLink(principal: Principal, body: { clientOrgId?: unknown }, deps: PartnerDeps): Promise<PartnerResult> {
  if (!deps.enabled) return DISABLED();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  if (!caller.isAdmin) return ADMIN_ONLY();
  const clientOrgId = requestedClient(caller, body);
  if (typeof clientOrgId !== 'string') return clientOrgId;
  const at = (deps.now || (() => new Date()))().toISOString();
  const id = partnerLinkDocId(caller.organizationId, clientOrgId);
  // A partner with a program plan may connect only as many clients as it includes.
  // The plan is read before the change; the connected clients are counted inside it,
  // so two confirmations in the same instant cannot both take the last place.
  const plan = activePartnerPlan(deps.store.getPartnerPlan ? await deps.store.getPartnerPlan(caller.organizationId) : null);
  const found = await deps.store.transaction(async (tx): Promise<boolean | 'limit'> => {
    const link = await tx.getLink(id);
    if (!link || link.partnerOrgId !== caller.organizationId || link.clientOrgId !== clientOrgId) return false;
    if (link.status === 'active') return true;
    // Only a request the client made and has not withdrawn can be confirmed.
    if (link.status !== 'pending') return false;
    // Applies only to a request that is waiting: anything else got its usual answer above.
    if (plan && plan.clientOrganizations !== null) {
      const links = tx.listLinksByPartner
        ? await tx.listLinksByPartner(caller.organizationId, POOL_CLIENT_SCAN)
        : await deps.store.listLinksByPartner(caller.organizationId, POOL_CLIENT_SCAN);
      const connected = links.filter(
        (other) => other.partnerOrgId === caller.organizationId && other.status === 'active' && isSafeWorkspaceId(text(other.clientOrgId)),
      );
      if (connected.length >= plan.clientOrganizations) return 'limit';
    }
    await tx.audit({
      eventType: 'partner.confirmed',
      tenantId: clientOrgId,
      actorId: caller.uid,
      objectType: 'partner_link',
      objectId: id,
      payload: acting(caller.organizationId, clientOrgId, caller.organizationId, at),
      at,
    });
    tx.setLink(id, { ...link, status: 'active', confirmedAt: at, updatedAt: at });
    return true;
  });
  if (found === 'limit') {
    return fail(
      409,
      `Your partner plan (${plan?.name}) includes ${plan?.clientOrganizations} client organizations. Move to a larger plan to connect more.`,
      'partner_client_limit',
    );
  }
  if (!found) return NO_REQUEST();
  return { status: 200, body: { ok: true, clientOrgId, status: 'active' } };
}

/**
 * A partner admin declines a client's request, or ends an active connection from
 * the partner's side. Every membership through the link ends in the same
 * transaction. The client may ask again later.
 */
export async function declinePartnerLink(principal: Principal, body: { clientOrgId?: unknown }, deps: PartnerDeps): Promise<PartnerResult> {
  if (!deps.enabled) return DISABLED();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  if (!caller.isAdmin) return ADMIN_ONLY();
  const clientOrgId = requestedClient(caller, body);
  if (typeof clientOrgId !== 'string') return clientOrgId;
  const at = (deps.now || (() => new Date()))().toISOString();
  const id = partnerLinkDocId(caller.organizationId, clientOrgId);
  const outcome = await deps.store.transaction(async (tx) => {
    const link = await tx.getLink(id);
    if (!link || link.partnerOrgId !== caller.organizationId || link.clientOrgId !== clientOrgId) return null;
    if (link.status === 'declined') return 0;
    if (link.status !== 'pending' && link.status !== 'active') return null;
    const memberships = await tx.listActiveMembershipsByPair(caller.organizationId, clientOrgId, PAIR_SCAN_LIMIT);
    const ending = memberships.filter((m) => m.data.status === 'active');
    await tx.audit({
      eventType: 'partner.declined',
      tenantId: clientOrgId,
      actorId: caller.uid,
      objectType: 'partner_link',
      objectId: id,
      payload: {
        ...acting(caller.organizationId, clientOrgId, caller.organizationId, at),
        previousStatus: text(link.status),
        membershipsEnded: ending.length,
      },
      at,
    });
    tx.setLink(id, { ...link, status: 'declined', declinedFrom: text(link.status), declinedAt: at, updatedAt: at });
    for (const m of ending) {
      tx.setMembership(m.id, { ...m.data, status: 'removed', removedBy: caller.uid, removedAt: at, updatedAt: at });
    }
    return ending.length;
  });
  if (outcome === null) return NO_REQUEST();
  return { status: 200, body: { ok: true, clientOrgId, status: 'declined', membershipsEnded: outcome } };
}

/**
 * A client admin removes a partner. The link and every membership through it end
 * in one transaction; the access check also reads the link on every call, so a
 * membership written by a racing request cannot outlive the removal.
 */
export async function removePartner(principal: Principal, body: { partnerOrgId?: unknown }, deps: PartnerDeps): Promise<PartnerResult> {
  if (!deps.enabled) return DISABLED();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  if (!caller.isAdmin) return ADMIN_ONLY();
  const partnerOrgId = text(body.partnerOrgId).trim();
  if (!isSafeWorkspaceId(partnerOrgId) || partnerOrgId === caller.organizationId) {
    return fail(400, 'A valid partner code is required.', 'invalid_partner');
  }
  const at = (deps.now || (() => new Date()))().toISOString();
  const id = partnerLinkDocId(partnerOrgId, caller.organizationId);
  const outcome = await deps.store.transaction(async (tx) => {
    const link = await tx.getLink(id);
    if (!link || link.partnerOrgId !== partnerOrgId || link.clientOrgId !== caller.organizationId) return null;
    const memberships = await tx.listActiveMembershipsByPair(partnerOrgId, caller.organizationId, PAIR_SCAN_LIMIT);
    const ending = memberships.filter((m) => m.data.status === 'active');
    // Removing an already ended link with nothing left to end changes nothing and records nothing.
    // A pending request is withdrawn, and a declined one cleared from the client's list,
    // the same way an active partner is removed.
    if (!['active', 'pending', 'declined'].includes(text(link.status)) && !ending.length) return 0;
    await tx.audit({
      eventType: 'partner.removed',
      tenantId: caller.organizationId,
      actorId: caller.uid,
      objectType: 'partner_link',
      objectId: id,
      payload: {
        ...acting(caller.organizationId, caller.organizationId, partnerOrgId, at),
        membershipsEnded: ending.length,
        previousStatus: text(link.status),
        // What the removal was, for the wording in the activity history: only an
        // active partner had access to end.
        change: link.status === 'pending' ? 'request_withdrawn' : link.status === 'declined' ? 'declined_cleared' : 'partner_removed',
      },
      at,
    });
    tx.setLink(id, { ...link, status: 'removed', removedBy: caller.uid, removedAt: at, updatedAt: at });
    let ended = 0;
    for (const m of ending) {
      tx.setMembership(m.id, { ...m.data, status: 'removed', removedBy: caller.uid, removedAt: at, updatedAt: at });
      ended += 1;
    }
    return ended;
  });
  if (outcome === null) return fail(404, 'This partner is not connected.', 'no_partner_link');
  return { status: 200, body: { ok: true, partnerOrgId, status: 'removed', membershipsEnded: outcome } };
}

/** A partner admin assigns one of the partner's own staff to a client that accepted the partner. */
export async function assignPartnerStaff(
  principal: Principal,
  body: { clientOrgId?: unknown; uid?: unknown },
  deps: PartnerDeps,
): Promise<PartnerResult> {
  if (!deps.enabled) return DISABLED();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  if (!caller.isAdmin) return ADMIN_ONLY();
  const clientOrgId = text(body.clientOrgId).trim();
  const staffUid = text(body.uid).trim();
  if (!isSafeWorkspaceId(clientOrgId) || clientOrgId === caller.organizationId) {
    return fail(400, 'A valid client is required.', 'invalid_client');
  }
  if (!isSafeWorkspaceId(staffUid)) return fail(400, 'A valid team member is required.', 'invalid_staff');
  // Only people whose home organization is the partner, with a settled seat.
  const isOwnStaff = (staff: Data | null) =>
    Boolean(staff) && text(staff?.organizationId) === caller.organizationId && !inviteSeatUnclaimed(staff);
  const INVALID_STAFF = () => fail(400, 'A valid team member is required.', 'invalid_staff');
  if (!isOwnStaff(await deps.store.getUser(staffUid))) return INVALID_STAFF();
  const at = (deps.now || (() => new Date()))().toISOString();
  const linkId = partnerLinkDocId(caller.organizationId, clientOrgId);
  const membershipId = orgMembershipDocId(staffUid, clientOrgId);
  const outcome = await deps.store.transaction(async (tx): Promise<'ok' | 'no_link' | 'full' | 'not_staff'> => {
    // Read again here: a person removed from the partner at this moment must not
    // be left with an assignment written after the removal ended the others.
    if (!isOwnStaff(await tx.getUser(staffUid))) return 'not_staff';
    const link = await tx.getLink(linkId);
    if (!link || link.status !== 'active' ||
      link.partnerOrgId !== caller.organizationId || link.clientOrgId !== clientOrgId) {
      return 'no_link';
    }
    const existing = await tx.getMembership(membershipId);
    // A record for this person and client through ANOTHER partner is replaced: the
    // person's home organization was just read as the caller's, and the access
    // decision only honours a membership whose partner is the person's home, so
    // that record no longer grants anything. The earlier partner is kept on the record.
    const replaced = existing && existing.partnerOrgId !== caller.organizationId ? existing : null;
    if (existing && existing.status === 'active' && existing.partnerOrgId === caller.organizationId &&
      existing.uid === staffUid && existing.organizationId === clientOrgId && existing.role === 'member') {
      return 'ok';
    }
    const current = await tx.listActiveMembershipsByPair(caller.organizationId, clientOrgId, PAIR_SCAN_LIMIT);
    const active = current.filter((m) => m.data.status === 'active' && m.id !== membershipId).length;
    if (active >= MAX_PARTNER_STAFF_PER_CLIENT) return 'full';
    await tx.audit({
      eventType: 'partner.staff_assigned',
      tenantId: clientOrgId,
      actorId: caller.uid,
      objectType: 'org_membership',
      objectId: membershipId,
      payload: {
        ...acting(caller.organizationId, clientOrgId, caller.organizationId, at),
        staffUid,
        role: 'member',
        ...(replaced ? { previousPartnerOrgId: text(replaced.partnerOrgId) } : {}),
      },
      at,
    });
    tx.setMembership(membershipId, {
      ...history(existing),
      ...(replaced ? { previousPartnerOrgId: text(replaced.partnerOrgId) } : {}),
      uid: staffUid,
      organizationId: clientOrgId,
      partnerOrgId: caller.organizationId,
      role: 'member',
      status: 'active',
      assignedBy: caller.uid,
      assignedAt: at,
      updatedAt: at,
    });
    return 'ok';
  });
  if (outcome === 'not_staff') return INVALID_STAFF();
  // "Not accepted" and "no such client" read the same to the partner.
  if (outcome === 'no_link') return fail(404, 'This client is not connected to your organization.', 'no_partner_link');
  if (outcome === 'full') {
    return fail(409, `At most ${MAX_PARTNER_STAFF_PER_CLIENT} people can be assigned to one client.`, 'staff_limit');
  }
  return { status: 200, body: { ok: true, clientOrgId, uid: staffUid, role: 'member', status: 'active' } };
}

/** A partner admin takes one of its staff off a client. */
export async function unassignPartnerStaff(
  principal: Principal,
  body: { clientOrgId?: unknown; uid?: unknown },
  deps: PartnerDeps,
): Promise<PartnerResult> {
  if (!deps.enabled) return DISABLED();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  if (!caller.isAdmin) return ADMIN_ONLY();
  const clientOrgId = text(body.clientOrgId).trim();
  const staffUid = text(body.uid).trim();
  if (!isSafeWorkspaceId(clientOrgId) || !isSafeWorkspaceId(staffUid) || clientOrgId === caller.organizationId) {
    return fail(400, 'A valid client and team member are required.', 'invalid_request');
  }
  const at = (deps.now || (() => new Date()))().toISOString();
  const membershipId = orgMembershipDocId(staffUid, clientOrgId);
  const found = await deps.store.transaction(async (tx) => {
    const existing = await tx.getMembership(membershipId);
    // Only memberships that came through the caller's own organization.
    if (!existing || existing.partnerOrgId !== caller.organizationId ||
      existing.uid !== staffUid || existing.organizationId !== clientOrgId) {
      return false;
    }
    if (existing.status !== 'removed') {
      await tx.audit({
        eventType: 'partner.staff_removed',
        tenantId: clientOrgId,
        actorId: caller.uid,
        objectType: 'org_membership',
        objectId: membershipId,
        payload: { ...acting(caller.organizationId, clientOrgId, caller.organizationId, at), staffUid },
        at,
      });
      tx.setMembership(membershipId, { ...existing, status: 'removed', removedBy: caller.uid, removedAt: at, updatedAt: at });
    }
    return true;
  });
  if (!found) return fail(404, 'This person is not assigned to that client.', 'no_membership');
  return { status: 200, body: { ok: true, clientOrgId, uid: staffUid, status: 'removed' } };
}

/**
 * What the caller may know about partner connections:
 * - `partners`: for an admin, the partners this organization asked for (as client), each
 *   `active`, still `pending`, or `declined` by the partner. Only an active partner is named;
 *   the others are shown by their code.
 * - `clients`: for an admin, the clients this organization confirmed (as partner), with assigned staff.
 * - `requests`: for an admin, the clients that asked for this organization and wait for an answer.
 * - `workspaces`: for anyone, the client organizations this person may act in right now
 *   (each one re-checked through the access decision, link included).
 */
export async function partnerOverview(principal: Principal, deps: PartnerDeps): Promise<PartnerResult> {
  if (!deps.enabled) return DISABLED();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  const { store } = deps;
  const home = caller.organizationId;

  const partners: Data[] = [];
  const clients: Data[] = [];
  const requests: Data[] = [];
  let pooledVendorsUsed = 0;
  let partnerListFull = false;
  if (caller.isAdmin) {
    const asClient = (await store.listLinksByClient(home, PARTNER_LIST_LIMIT))
      .filter((link) => link.clientOrgId === home && isSafeWorkspaceId(text(link.partnerOrgId)) && link.status === 'active');
    const waiting = (await store.listLinksByClient(home, PARTNER_LIST_LIMIT, 'pending'))
      .filter((link) => link.clientOrgId === home && isSafeWorkspaceId(text(link.partnerOrgId)) && link.status === 'pending');
    // So the client learns the answer: a request the partner declined stays listed until the client clears it or asks again.
    const refused = (await store.listLinksByClient(home, PARTNER_LIST_LIMIT, 'declined'))
      .filter((link) => link.clientOrgId === home && isSafeWorkspaceId(text(link.partnerOrgId)) && link.status === 'declined');
    partners.push(...await Promise.all([...waiting, ...refused].map(async (link) => {
      // A partner that confirmed once and later ended the connection is already known to the client by name.
      const wasConnected = link.status === 'declined' && link.declinedFrom === 'active';
      return {
        partnerOrgId: text(link.partnerOrgId),
        // Not named unless the partner confirmed.
        partnerName: wasConnected ? orgName(await store.getOrganization(text(link.partnerOrgId))) : null,
        status: text(link.status),
        ...(wasConnected ? { wasConnected: true } : {}),
        acceptedAt: text(link.acceptedAt) || null,
        staffCount: 0,
      };
    })));
    partners.push(...await Promise.all(asClient.map(async (link) => {
      const partnerOrgId = text(link.partnerOrgId);
      const [staff, org] = await Promise.all([
        store.listActiveMembershipsByPair(partnerOrgId, home, PAIR_SCAN_LIMIT),
        store.getOrganization(partnerOrgId),
      ]);
      return {
        partnerOrgId,
        partnerName: orgName(org),
        status: 'active',
        acceptedAt: text(link.acceptedAt) || null,
        // Counts only: the client sees how many partner staff have access, named in the activity history later.
        staffCount: staff.filter((m) => m.data.status === 'active').length,
      };
    })));
    const listedAsPartner = await store.listLinksByPartner(home, PARTNER_LIST_LIMIT);
    partnerListFull = listedAsPartner.length >= PARTNER_LIST_LIMIT;
    const asPartner = listedAsPartner
      .filter((link) => link.partnerOrgId === home && isSafeWorkspaceId(text(link.clientOrgId)) && link.status === 'active');
    clients.push(...await Promise.all(asPartner.map(async (link) => {
      const clientOrgId = text(link.clientOrgId);
      const [staff, org] = await Promise.all([
        store.listActiveMembershipsByPair(home, clientOrgId, PAIR_SCAN_LIMIT),
        store.getOrganization(clientOrgId),
      ]);
      pooledVendorsUsed += vendorCountOf(org);
      return {
        clientOrgId,
        clientName: orgName(org),
        staff: staff
          .filter((m) => m.data.status === 'active' && m.data.partnerOrgId === home && m.data.organizationId === clientOrgId)
          .map((m) => ({ uid: text(m.data.uid), assignedAt: text(m.data.assignedAt) || null })),
      };
    })));
  }

  if (caller.isAdmin) {
    const asked = (await store.listLinksByPartner(home, PARTNER_LIST_LIMIT, 'pending'))
      .filter((link) => link.partnerOrgId === home && isSafeWorkspaceId(text(link.clientOrgId)) && link.status === 'pending');
    requests.push(...await Promise.all(asked.map(async (link) => {
      const clientOrgId = text(link.clientOrgId);
      return {
        clientOrgId,
        clientName: orgName(await store.getOrganization(clientOrgId)),
        requestedAt: text(link.acceptedAt) || null,
        // So the partner's admins can see they already said no to this client.
        declinedBefore: Boolean(link.lastDeclinedAt),
      };
    })));
  }

  const workspaces: Data[] = [];
  for (const membership of await store.listMembershipsByUid(caller.uid, PARTNER_LIST_LIMIT)) {
    const organizationId = text(membership.organizationId);
    if (!isSafeWorkspaceId(organizationId)) continue;
    const access = await resolveWorkspaceAccess({
      uid: caller.uid,
      homeOrganizationId: home,
      requestedOrganizationId: organizationId,
      enabled: true,
      loadMembership: (id) => store.getMembership(id) as Promise<OrgMembershipRecord | null>,
      loadPartnerLink: (id) => store.getLink(id) as Promise<PartnerLinkRecord | null>,
    });
    if (!access.allowed || access.via !== 'partner') continue;
    workspaces.push({ organizationId, name: orgName(await store.getOrganization(organizationId)), role: 'member' });
  }

  // The partner's own admins see their program plan and how much of it is used.
  const plan = caller.isAdmin && store.getPartnerPlan ? activePartnerPlan(await store.getPartnerPlan(home)) : null;
  let partnerPlan: Data | null = null;
  if (plan) {
    // Counted over the same clients the limits are checked against, not the shorter list shown above.
    let connected = clients.length;
    if (partnerListFull) {
      const all = (await store.listLinksByPartner(home, POOL_CLIENT_SCAN))
        .filter((link) => link.partnerOrgId === home && link.status === 'active' && isSafeWorkspaceId(text(link.clientOrgId)));
      connected = all.length;
      const orgs = await Promise.all(all.map((link) => store.getOrganization(text(link.clientOrgId))));
      pooledVendorsUsed = orgs.reduce((sum, org) => sum + vendorCountOf(org), 0);
    }
    partnerPlan = {
      name: plan.name,
      clientOrganizations: { used: connected, limit: plan.clientOrganizations },
      pooledVendors: { used: pooledVendorsUsed, limit: plan.pooledVendors },
    };
  }

  return { status: 200, body: { homeOrganizationId: home, partnerCode: caller.isAdmin ? home : null, partners, clients, requests, workspaces, partnerPlan } };
}
