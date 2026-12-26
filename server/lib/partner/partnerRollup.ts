/**
 * Partner (MSP) workspaces, slice P5: the roll-up.
 *
 * One answer for a partner staff member: for each client they are assigned to
 * right now, how many vendors the client has, how many assessments wait for a
 * review and how many are late. Counts only. No vendor name, no answer, no file
 * and no person leaves the client's organization through this route.
 *
 * Design: docs/adr/partner-workspaces.md.
 *
 * - Per person: only clients this person holds an active assignment for, each
 *   one re-checked through the same access decision every data route uses
 *   (membership, link, home organization). A partner admin who is not assigned
 *   to a client gets no numbers for it.
 * - Read only. Nothing is written and nothing is journalled, the same as the
 *   client's own overview page, which reads the same records.
 * - Bounded: at most ROLLUP_CLIENT_LIMIT clients per answer and
 *   ROLLUP_SCAN_LIMIT records of each kind per client. A count that reached the
 *   limit is marked, so the screen never shows a cut-off number as exact.
 */
import { inviteSeatUnclaimed } from '../inviteSeat.ts';
import { isBackWithVendorForRemediation } from '../../../src/lib/vendor/assessmentLifecycle.ts';
import {
  isSafeWorkspaceId,
  resolveWorkspaceAccess,
  type OrgMembershipRecord,
  type PartnerLinkRecord,
} from './workspaceAccess.ts';
import { PARTNER_LIST_LIMIT, type PartnerResult, type PartnerStore } from './partnerAdmin.ts';

type Data = Record<string, unknown>;

/** Clients summarised in one answer. */
export const ROLLUP_CLIENT_LIMIT = 20;
/** Vendor and assessment records read per client. */
export const ROLLUP_SCAN_LIMIT = 500;

/** The few fields the counts need; the store returns nothing else. */
export const ROLLUP_VENDOR_FIELDS = ['status'] as const;
export const ROLLUP_ASSESSMENT_FIELDS = ['status', 'decisionOutcome', 'portalOpen', 'dueDate', 'dueAt'] as const;

export interface RollupStore {
  /** Up to `limit` vendor records of the organization, reduced to ROLLUP_VENDOR_FIELDS. */
  listVendorFields(organizationId: string, limit: number): Promise<Data[]>;
  /** Up to `limit` assessment records of the organization, reduced to ROLLUP_ASSESSMENT_FIELDS. */
  listAssessmentFields(organizationId: string, limit: number): Promise<Data[]>;
}

export interface ClientCounts {
  vendors: number;
  /** Answers are in and nobody has decided yet. */
  toReview: number;
  /** Still with the vendor and past the due day. */
  overdue: number;
  /** Still with the vendor (late ones included). */
  withVendor: number;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Same calendar due day the client's own screens use (src/lib/vendor/dueDate.ts). */
function dueDay(row: Data): string | null {
  const day = text(row.dueDate).trim();
  if (DAY_RE.test(day)) return day;
  const at = text(row.dueAt).trim();
  if (at) {
    const ms = Date.parse(at);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString().slice(0, 10);
  }
  return null;
}

/**
 * The counts for one client, by the same rules as the client's own overview
 * (src/lib/dashboardAttention.ts): archived vendors are left out; a row that is
 * with the vendor after a "remediate" decision is not late; any other row is
 * late from the UTC day after its due day. `today` is a UTC day (YYYY-MM-DD).
 */
export function summarizeClient(vendors: Data[], assessments: Data[], today: string): ClientCounts {
  const counts: ClientCounts = { vendors: 0, toReview: 0, overdue: 0, withVendor: 0 };
  for (const vendor of vendors) {
    if (text(vendor.status) !== 'Archived') counts.vendors += 1;
  }
  for (const row of assessments) {
    const status = text(row.status) || 'Sent';
    if (status === 'Completed') continue;
    const returned = isBackWithVendorForRemediation(row);
    if (status === 'Under Review' && !returned) {
      counts.toReview += 1;
      continue;
    }
    counts.withVendor += 1;
    if (returned) continue;
    const due = dueDay(row);
    if (due && due < today) counts.overdue += 1;
  }
  return counts;
}

export interface RollupDeps {
  store: PartnerStore;
  data: RollupStore;
  enabled: boolean;
  now?: () => Date;
}

type Principal = { uid?: unknown; portalAssessmentId?: unknown };

const fail = (status: number, error: string, code: string): PartnerResult => ({ status, body: { error, code } });

/** Counts per client for the signed-in person. Answers 404 while the switch is off. */
export async function partnerRollup(principal: Principal, deps: RollupDeps): Promise<PartnerResult> {
  if (!deps.enabled) return fail(404, 'Not found.', 'partner_workspaces_disabled');
  const uid = text(principal.uid);
  if (!uid) return fail(401, 'Authentication required.', 'auth_required');
  // A vendor portal session is never an organization member.
  if (principal.portalAssessmentId) return fail(403, 'Organization session required.', 'org_session_required');
  const { store, data } = deps;
  const user = await store.getUser(uid);
  const home = text(user?.organizationId).trim();
  const role = text(user?.role) || 'member';
  if (!user || !home || !['admin', 'owner', 'member'].includes(role)) {
    return fail(403, 'Organization membership required.', 'membership_required');
  }
  if (inviteSeatUnclaimed(user)) return fail(403, 'Invite seat is not claimed.', 'seat_unclaimed');
  if (!isSafeWorkspaceId(uid) || !isSafeWorkspaceId(home)) {
    return fail(403, 'This account cannot use partner workspaces.', 'unsupported_id');
  }

  const today = (deps.now || (() => new Date()))().toISOString().slice(0, 10);
  const allowed: string[] = [];
  const seen = new Set<string>();
  for (const membership of await store.listMembershipsByUid(uid, PARTNER_LIST_LIMIT)) {
    const organizationId = text(membership.organizationId);
    if (!isSafeWorkspaceId(organizationId) || organizationId === home || seen.has(organizationId)) continue;
    seen.add(organizationId);
    const access = await resolveWorkspaceAccess({
      uid,
      homeOrganizationId: home,
      requestedOrganizationId: organizationId,
      enabled: true,
      loadMembership: (id) => store.getMembership(id) as Promise<OrgMembershipRecord | null>,
      loadPartnerLink: (id) => store.getLink(id) as Promise<PartnerLinkRecord | null>,
    });
    if (access.allowed && access.via === 'partner') allowed.push(organizationId);
  }

  const shown = allowed.slice(0, ROLLUP_CLIENT_LIMIT);
  const clients = await Promise.all(shown.map(async (organizationId) => {
    const [org, vendors, assessments] = await Promise.all([
      store.getOrganization(organizationId),
      data.listVendorFields(organizationId, ROLLUP_SCAN_LIMIT),
      data.listAssessmentFields(organizationId, ROLLUP_SCAN_LIMIT),
    ]);
    return {
      organizationId,
      name: text(org?.name).slice(0, 200) || 'Unnamed organization',
      ...summarizeClient(vendors, assessments, today),
      // A list that came back full may have been cut off: the numbers are then a floor.
      partial: vendors.length >= ROLLUP_SCAN_LIMIT || assessments.length >= ROLLUP_SCAN_LIMIT,
    };
  }));

  return {
    status: 200,
    body: { asOf: today, clients, moreClients: Math.max(0, allowed.length - shown.length) },
  };
}
