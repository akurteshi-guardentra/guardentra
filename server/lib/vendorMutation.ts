import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import type { Request, Response } from 'express';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import { getAdminDb } from './adminDb.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import { inOrganizationTurn, isWriteConflict } from './organizationTurn.ts';
import { effectiveVendorEntitlement, type VendorEntitlement } from './plans.ts';
import { partnerPoolsForClient } from './partner/partnerPlan.ts';
import { partnerWorkspacesEnabled } from './partner/workspaceAccess.ts';
import {
  actingAuditFields,
  assertWorkspaceStillAllowed,
  firestoreWorkspaceLoaders,
  partnerPersonLabel,
  requestedWorkspaceId,
  resolveCallerWorkspace,
  WorkspaceRefusedError,
  type CallerWorkspace,
} from './partner/callerWorkspace.ts';

const VENDOR_BUSY_MESSAGE =
  'Several people are changing vendors at the same moment. Nothing was saved. Please try again.';

const RISK_LEVELS = new Set(['Critical', 'High', 'Medium', 'Low']);

export type VendorCreateSource = 'create' | 'import';

export type VendorCreateInput = {
  name: string;
  category: string;
  criticality: 'Critical' | 'High' | 'Medium' | 'Low';
  primaryContactName?: string;
  primaryContactEmail?: string;
  source: VendorCreateSource;
};

export type VendorCreateResult = {
  vendorId: string;
  deduplicated: boolean;
};

export class VendorMutationError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function normalize(value: unknown): string {
  return String(value || '').trim();
}

function normalizeIdentity(value: unknown): string {
  return normalize(value).toLowerCase().replace(/\s+/g, ' ');
}

export function parseVendorCreateInput(raw: unknown): VendorCreateInput {
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const name = normalize(body.name);
  const category = normalize(body.category);
  const criticality = normalize(body.criticality);
  const primaryContactName = normalize(body.primaryContactName);
  const primaryContactEmail = normalize(body.primaryContactEmail).toLowerCase();
  const source = body.source === 'import' ? 'import' : 'create';

  if (name.length < 2) {
    throw new VendorMutationError(400, 'invalid_vendor', 'Vendor name must be at least 2 characters.');
  }
  if (!category) {
    throw new VendorMutationError(400, 'invalid_vendor', 'Category is required.');
  }
  if (!RISK_LEVELS.has(criticality)) {
    throw new VendorMutationError(400, 'invalid_vendor', 'Criticality is invalid.');
  }
  if (primaryContactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(primaryContactEmail)) {
    throw new VendorMutationError(400, 'invalid_vendor', 'Primary contact email is invalid.');
  }

  return {
    name,
    category,
    criticality: criticality as VendorCreateInput['criticality'],
    ...(primaryContactName ? { primaryContactName } : {}),
    ...(primaryContactEmail ? { primaryContactEmail } : {}),
    source,
  };
}

export function deterministicVendorId(
  organizationId: string,
  input: Pick<VendorCreateInput, 'name' | 'category' | 'primaryContactEmail'>,
): string {
  const identity = materialAuditEventId([
    organizationId,
    'vendor.identity',
    normalizeIdentity(input.name),
    normalizeIdentity(input.category),
    normalizeIdentity(input.primaryContactEmail),
  ]);
  return `vendor_${identity.slice('mat_'.length, 'mat_'.length + 40)}`;
}

function keepExisting<T>(existing: unknown, incoming: T): T | string {
  return typeof existing === 'string' && existing.trim() ? existing : incoming;
}

/**
 * Vendor limit for this org right now (Free plan or the stored plan caps).
 * The org document's Firestore create time is set by the service, so a client
 * cannot backdate a new workspace to escape the Free limit.
 */
function orgVendorEntitlement(orgSnap: {
  data(): Record<string, unknown> | undefined;
  createTime?: { toMillis(): number } | null;
}): VendorEntitlement {
  const org = orgSnap.data() || {};
  let createdAtMs: number | null = null;
  try {
    const ms = orgSnap.createTime?.toMillis();
    createdAtMs = typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
  } catch {
    createdAtMs = null;
  }
  return effectiveVendorEntitlement({
    planId: org.planId,
    vendorCap: org.vendorCap,
    subscriptionStatus: org.subscriptionStatus,
    createdAtMs,
  });
}

/**
 * The organization's own plan is full. A client of a partner that has a program
 * plan may still add vendors while the partner's pool has room; everyone else
 * is refused as before. Only read when partner workspaces are switched on.
 */
export async function assertPartnerPoolHasRoom(
  tx: Transaction,
  db: Firestore,
  organizationId: string,
  cap: number,
  planName: string,
): Promise<void> {
  const pools = partnerWorkspacesEnabled() ? await partnerPoolsForClient(tx, db, organizationId) : [];
  if (pools.some((pool) => pool.used < pool.plan.pooledVendors)) return;
  if (pools.length > 0) {
    const pool = pools[0];
    throw new VendorMutationError(
      409,
      'vendor_cap_reached',
      `Vendor limit reached (${cap} on ${planName}, and your partner's pool of ${pool.plan.pooledVendors} is full). Ask your partner or upgrade your plan to add more vendors.`,
    );
  }
  throw new VendorMutationError(
    409,
    'vendor_cap_reached',
    `Vendor limit reached (${cap} on ${planName}). Upgrade your plan to add more vendors.`,
  );
}

export async function createVendorWithDurableAudit(input: {
  db: Firestore;
  organizationId: string;
  actorId: string;
  /** Role of the caller; restoring an archived vendor needs admin or owner, like archiving. */
  actorRole?: string;
  ownerName: string;
  vendor: VendorCreateInput;
  nowIso?: string;
  /** Set when partner staff act for a client; re-checked inside the transaction. */
  workspace?: CallerWorkspace;
}): Promise<VendorCreateResult> {
  const { db, organizationId, actorId, ownerName, vendor } = input;
  const nowIso = input.nowIso || new Date().toISOString();
  const vendorId = deterministicVendorId(organizationId, vendor);
  const vendorRef = db.collection('vendors').doc(vendorId);
  const orgRef = db.collection('organizations').doc(organizationId);
  if (input.workspace && input.workspace.organizationId !== organizationId) {
    throw new VendorMutationError(403, 'workspace_mismatch', 'Workspace does not match the organization.');
  }

  return db.runTransaction(async (tx) => {
    const orgSnap = await tx.get(orgRef);
    if (!orgSnap.exists) {
      throw new VendorMutationError(404, 'organization_missing', 'Organization not found.');
    }
    if (input.workspace) {
      // Partner staff: access taken away since the first check stops the write.
      await assertWorkspaceStillAllowed(tx, db, actorId, input.workspace);
    }
    const acting = input.workspace ? actingAuditFields(input.workspace) : {};

    const vendorSnap = await tx.get(vendorRef);
    if (vendorSnap.exists) {
      const existing = vendorSnap.data() || {};
      if (String(existing.organizationId || '') !== organizationId) {
        throw new VendorMutationError(409, 'vendor_identity_conflict', 'Vendor identity conflict.');
      }
      if (String(existing.status || '') === 'Archived') {
        // Restoring reverses an archive and uses plan capacity, so it needs the
        // same role as archiving (#226). Fail closed when the role is unknown.
        const restoreRole = String(input.actorRole || '').trim().toLowerCase();
        if (!['admin', 'owner'].includes(restoreRole)) {
          throw new VendorMutationError(
            403,
            'vendor_restore_forbidden',
            'Only an admin can restore an archived vendor.',
          );
        }
        const org = orgSnap.data() || {};
        const rawCount = org.vendorCount;
        const countValid =
          typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount >= 0;
        if (!countValid) {
          throw new VendorMutationError(
            409,
            'vendor_count_inconsistent',
            'Organization vendorCount is missing or inconsistent. Repair the counter before restoring a vendor.',
          );
        }
        const entitlement = orgVendorEntitlement(orgSnap);
        const cap = entitlement.vendorCap;
        if (rawCount >= cap) await assertPartnerPoolHasRoom(tx, db, organizationId, cap, entitlement.name);

        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([
            organizationId,
            'vendor.material-reactivate',
            vendorId,
            // A vendor can be restored more than once; each restore needs its own
            // record. The Archived check above already makes retries a no-op.
            nowIso,
          ]),
          tenantId: organizationId,
          eventType: 'vendor.restored',
          actorId,
          actorType: 'user',
          objectType: 'vendor',
          objectId: vendorId,
          createdAt: nowIso,
          payload: {
            source: vendor.source,
            restoredFromArchive: true,
            previousVendorCount: rawCount,
            nextVendorCount: rawCount + 1,
            ...acting,
          },
        });

        tx.set(
          vendorRef,
          {
            // Keep the archived vendor's own details; the request only fills blanks.
            name: keepExisting(existing.name, vendor.name),
            category: keepExisting(existing.category, vendor.category),
            criticality: keepExisting(existing.criticality, vendor.criticality),
            status: 'Active',
            riskScore: typeof existing.riskScore === 'number' ? existing.riskScore : 0,
            organizationId,
            updatedAt: nowIso,
            archivedAt: null,
            archivedBy: null,
            archiveReason: null,
            ownerName: keepExisting(existing.ownerName, ownerName || 'Unassigned'),
            primaryContactName: keepExisting(
              existing.primaryContactName,
              vendor.primaryContactName || null,
            ),
            primaryContactEmail: keepExisting(
              existing.primaryContactEmail,
              vendor.primaryContactEmail || null,
            ),
          },
          { merge: true },
        );
        tx.set(orgRef, { vendorCount: rawCount + 1 }, { merge: true });
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { vendorId, deduplicated: false };
      }
      return { vendorId, deduplicated: true };
    }

    const org = orgSnap.data() || {};
    // Orgs created before vendorCount was seeded have no counter yet: keep the
    // existing create behaviour (start at 0). Only a present-but-invalid counter
    // is refused, so old orgs can still add vendors.
    const rawCount = org.vendorCount ?? 0;
    const countValid =
      typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount >= 0;
    if (!countValid) {
      throw new VendorMutationError(
        409,
        'vendor_count_inconsistent',
        'Organization vendorCount is inconsistent. Repair the counter before creating a vendor.',
      );
    }
    const count = rawCount;
    const entitlement = orgVendorEntitlement(orgSnap);
    const cap = entitlement.vendorCap;
    if (count >= cap) await assertPartnerPoolHasRoom(tx, db, organizationId, cap, entitlement.name);

    const eventType = vendor.source === 'import' ? 'vendor.imported' : 'vendor.created';
    const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
      eventId: materialAuditEventId([
        organizationId,
        'vendor.material-create',
        vendorId,
      ]),
      tenantId: organizationId,
      eventType,
      actorId,
      actorType: 'user',
      objectType: 'vendor',
      objectId: vendorId,
      createdAt: nowIso,
      payload: {
        source: vendor.source,
        category: vendor.category,
        criticality: vendor.criticality,
        primaryContactPresent: Boolean(vendor.primaryContactEmail),
        ...acting,
      },
    });

    tx.create(vendorRef, {
      name: vendor.name,
      category: vendor.category,
      criticality: vendor.criticality,
      status: 'Active',
      riskScore: 0,
      organizationId,
      createdAt: nowIso,
      ...(vendor.primaryContactName
        ? { primaryContactName: vendor.primaryContactName }
        : {}),
      ...(vendor.primaryContactEmail
        ? { primaryContactEmail: vendor.primaryContactEmail }
        : {}),
      ownerName: ownerName || 'Unassigned',
      assessmentStatus: 'Not Started',
    });
    tx.set(orgRef, { vendorCount: count + 1 }, { merge: true });
    commitPreparedMaterialAuditIntent(tx, preparedAudit);

    return { vendorId, deduplicated: false };
  });
}

export type VendorArchiveResult = {
  vendorId: string;
  alreadyArchived: boolean;
};

/** Assessments that still need reviewer/vendor work block archive (#226). */
export function assessmentBlocksVendorArchive(assessment: {
  status?: unknown;
  decisionOutcome?: unknown;
}): boolean {
  if (String(assessment.status || '') === 'Archived') return false;
  const outcome = assessment.decisionOutcome;
  return outcome !== 'approved' && outcome !== 'conditional' && outcome !== 'rejected';
}

export async function archiveVendorWithDurableAudit(input: {
  db: Firestore;
  organizationId: string;
  actorId: string;
  vendorId: string;
  reason?: string;
  nowIso?: string;
}): Promise<VendorArchiveResult> {
  const { db, organizationId, actorId, vendorId } = input;
  const reason = normalize(input.reason).slice(0, 500);
  const nowIso = input.nowIso || new Date().toISOString();
  if (!vendorId || vendorId.length > 128 || /[/.\s]/.test(vendorId)) {
    throw new VendorMutationError(400, 'invalid_vendor', 'vendorId is invalid.');
  }

  const vendorRef = db.collection('vendors').doc(vendorId);
  const orgRef = db.collection('organizations').doc(organizationId);
  const openAssessmentsQuery = db
    .collection('assessments')
    .where('organizationId', '==', organizationId)
    .where('vendorId', '==', vendorId);

  return db.runTransaction(async (tx) => {
    const [orgSnap, vendorSnap, assessmentSnap] = await Promise.all([
      tx.get(orgRef),
      tx.get(vendorRef),
      tx.get(openAssessmentsQuery),
    ]);

    if (!orgSnap.exists) {
      throw new VendorMutationError(404, 'organization_missing', 'Organization not found.');
    }
    if (!vendorSnap.exists) {
      throw new VendorMutationError(404, 'vendor_missing', 'Vendor not found.');
    }

    const vendor = vendorSnap.data() || {};
    if (String(vendor.organizationId || '') !== organizationId) {
      throw new VendorMutationError(403, 'vendor_forbidden', 'Vendor is not in this organization.');
    }

    if (String(vendor.status || '') === 'Archived') {
      return { vendorId, alreadyArchived: true };
    }

    const blockers = assessmentSnap.docs.filter((doc) =>
      assessmentBlocksVendorArchive(doc.data() || {}),
    );
    if (blockers.length > 0) {
      throw new VendorMutationError(
        409,
        'vendor_has_open_assessments',
        `Cannot archive vendor while ${blockers.length} open assessment(s) remain. Complete or archive empty assessments first.`,
      );
    }

    const org = orgSnap.data() || {};
    const rawCount = org.vendorCount;
    // Fail closed on missing, non-integer, zero or negative counters. A silent
    // Math.max(0, count - 1) clamp would conceal drift (#226 / PR #255 review).
    const countValid =
      typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount >= 1;
    if (!countValid) {
      throw new VendorMutationError(
        409,
        'vendor_count_inconsistent',
        'Organization vendorCount is missing or inconsistent with an active vendor. Repair the counter before archiving.',
      );
    }
    const count = rawCount;
    const nextCount = count - 1;

    const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
      // A restored vendor can be archived again; each archive needs its own record.
      // The Archived check above already makes retries a no-op.
      eventId: materialAuditEventId([organizationId, 'vendor.archived', vendorId, nowIso]),
      tenantId: organizationId,
      eventType: 'vendor.archived',
      actorId,
      actorType: 'user',
      objectType: 'vendor',
      objectId: vendorId,
      createdAt: nowIso,
      payload: {
        previousStatus: String(vendor.status || 'Active'),
        reasonPresent: Boolean(reason),
        openAssessmentCount: 0,
        previousVendorCount: count,
        nextVendorCount: nextCount,
      },
    });

    tx.set(
      vendorRef,
      {
        status: 'Archived',
        archivedAt: nowIso,
        archivedBy: actorId,
        ...(reason ? { archiveReason: reason } : {}),
        updatedAt: nowIso,
      },
      { merge: true },
    );
    tx.set(orgRef, { vendorCount: nextCount }, { merge: true });
    commitPreparedMaterialAuditIntent(tx, preparedAudit);

    return { vendorId, alreadyArchived: false };
  });
}

export type VendorMutationDeps = {
  verifyIdToken: (token: string) => Promise<DecodedIdToken>;
  getUser: (uid: string) => Promise<Record<string, unknown> | null>;
  createVendor: (args: {
    organizationId: string;
    actorId: string;
    actorRole?: string;
    ownerName: string;
    vendor: VendorCreateInput;
    workspace?: CallerWorkspace;
  }) => Promise<VendorCreateResult>;
  /** Decides which organization the request acts in. Defaults to the live records. */
  resolveWorkspace?: (args: {
    uid: string;
    user: Record<string, unknown>;
    requestedOrganizationId: string;
  }) => Promise<CallerWorkspace>;
  archiveVendor: (args: {
    organizationId: string;
    actorId: string;
    vendorId: string;
    reason?: string;
  }) => Promise<VendorArchiveResult>;
};

export function liveVendorMutationDeps(): VendorMutationDeps {
  return {
    async verifyIdToken(token) {
      ensureAdmin();
      return getAuth().verifyIdToken(token);
    },
    async getUser(uid) {
      ensureAdmin();
      const snap = await getAdminDb().collection('users').doc(uid).get();
      return snap.exists ? (snap.data() as Record<string, unknown>) : null;
    },
    async resolveWorkspace(args) {
      ensureAdmin();
      return resolveCallerWorkspace({ ...args, ...firestoreWorkspaceLoaders(getAdminDb()) });
    },
    async createVendor(args) {
      ensureAdmin();
      return inOrganizationTurn(args.organizationId, () =>
        createVendorWithDurableAudit({ db: getAdminDb(), ...args }),
      );
    },
    async archiveVendor(args) {
      ensureAdmin();
      return inOrganizationTurn(args.organizationId, () =>
        archiveVendorWithDurableAudit({ db: getAdminDb(), ...args }),
      );
    },
  };
}

function bearerToken(req: Request): string {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

export async function handleOrgVendorCreate(
  req: Request,
  res: Response,
  deps: VendorMutationDeps,
): Promise<void> {
  try {
    const token = bearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    let decoded: DecodedIdToken;
    try {
      decoded = await deps.verifyIdToken(token);
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }

    if (decoded.portalAssessmentId !== undefined) {
      res.status(403).json({ error: 'Portal sessions cannot use organization vendor routes' });
      return;
    }
    const user = await deps.getUser(decoded.uid);
    if (!user) {
      res.status(403).json({ error: 'Organization membership required' });
      return;
    }
    if (!normalize(user.organizationId)) {
      res.status(403).json({ error: 'Organization membership required' });
      return;
    }
    // The request may name a client workspace (partner staff). With no name it
    // is the caller's own organization and nothing else is read.
    const requested = requestedWorkspaceId(req);
    const workspace: CallerWorkspace =
      requested && deps.resolveWorkspace
        ? await deps.resolveWorkspace({ uid: decoded.uid, user, requestedOrganizationId: requested })
        : await resolveCallerWorkspace({
            uid: decoded.uid,
            user,
            requestedOrganizationId: requested,
            // Without a resolver nothing can prove access to another organization.
            enabled: false,
            loadMembership: async () => null,
            loadPartnerLink: async () => null,
          });
    const organizationId = workspace.organizationId;
    const role = normalize(workspace.role);
    if (!['admin', 'owner', 'member'].includes(role)) {
      res.status(403).json({ error: 'Vendor create permission required' });
      return;
    }
    if (inviteSeatUnclaimed(user)) {
      res.status(403).json({ error: INVITE_SEAT_UNCLAIMED_MESSAGE });
      return;
    }

    const vendor = parseVendorCreateInput(req.body);
    // A partner person's email address is never written into the client's data:
    // only the display name they chose, or a neutral label.
    const ownerName =
      workspace.via === 'partner'
        ? partnerPersonLabel(user.displayName)
        : normalize(user.displayName) || normalize(user.email) || decoded.email || 'Unassigned';

    const result = await deps.createVendor({
      organizationId,
      actorId: decoded.uid,
      ownerName,
      actorRole: role,
      vendor,
      ...(workspace.via === 'partner' ? { workspace } : {}),
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof VendorMutationError || err instanceof WorkspaceRefusedError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    if (isWriteConflict(err)) {
      res.status(503).json({ error: VENDOR_BUSY_MESSAGE, code: 'vendor_busy' });
      return;
    }
    console.error('[vendor-create] failed', err);
    res.status(500).json({ error: 'Could not create vendor.' });
  }
}

export async function handleOrgVendorArchive(
  req: Request,
  res: Response,
  deps: VendorMutationDeps,
): Promise<void> {
  try {
    const token = bearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    let decoded: DecodedIdToken;
    try {
      decoded = await deps.verifyIdToken(token);
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }

    if (decoded.portalAssessmentId !== undefined) {
      res.status(403).json({ error: 'Portal sessions cannot use organization vendor routes' });
      return;
    }
    const user = await deps.getUser(decoded.uid);
    if (!user) {
      res.status(403).json({ error: 'Organization membership required' });
      return;
    }
    const organizationId = normalize(user.organizationId);
    const role = normalize(user.role || 'member');
    if (!organizationId) {
      res.status(403).json({ error: 'Organization membership required' });
      return;
    }
    // Archive changes plan capacity — admin/owner only (#226).
    if (!['admin', 'owner'].includes(role)) {
      res.status(403).json({ error: 'Vendor archive permission required' });
      return;
    }
    if (inviteSeatUnclaimed(user)) {
      res.status(403).json({ error: INVITE_SEAT_UNCLAIMED_MESSAGE });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const vendorId = normalize(body.vendorId);
    const reason = normalize(body.reason);
    if (!vendorId) {
      res.status(400).json({ error: 'vendorId is required.' });
      return;
    }

    const result = await deps.archiveVendor({
      organizationId,
      actorId: decoded.uid,
      vendorId,
      ...(reason ? { reason } : {}),
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof VendorMutationError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    if (isWriteConflict(err)) {
      res.status(503).json({ error: VENDOR_BUSY_MESSAGE, code: 'vendor_busy' });
      return;
    }
    console.error('[vendor-archive] failed', err);
    res.status(500).json({ error: 'Could not archive vendor.' });
  }
}
