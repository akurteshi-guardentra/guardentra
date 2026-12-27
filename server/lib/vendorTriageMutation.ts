import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Request, Response } from 'express';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from './adminDb.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import {
  isTriageComplete,
  nextReviewAtFromCadence,
  recommendFromTriage,
  type AccessLevel,
  type BusinessCriticality,
  type DataExposure,
  type RequirementSignal,
  type ReviewCadence,
  type TriageAnswers,
} from '../../src/lib/vendor/fastTrackTriage.ts';
import {
  actingAuditFields,
  assertWorkspaceStillAllowed,
  firestoreWorkspaceLoaders,
  requestedWorkspaceId,
  resolveCallerWorkspace,
  WorkspaceRefusedError,
  type CallerWorkspace,
} from './partner/callerWorkspace.ts';

const DATA_EXPOSURE = new Set<DataExposure>([
  'public',
  'internal',
  'personal',
  'payment',
  'health',
  'credentials',
]);
const ACCESS_LEVEL = new Set<AccessLevel>(['none', 'user', 'privileged', 'production']);
const BUSINESS_CRITICALITY = new Set<BusinessCriticality>([
  'low',
  'medium',
  'high',
  'critical',
]);
const REQUIREMENTS = new Set<RequirementSignal>([
  'none',
  'soc2_customers',
  'iso_buyers',
  'hipaa',
  'pci',
  'gov',
]);
const REVIEW_CADENCE = new Set<ReviewCadence>([
  'annual',
  'semi_annual',
  'quarterly',
  'continuous',
]);

export class VendorTriageMutationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'VendorTriageMutationError';
  }
}

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function normalizeList<T extends string>(
  value: unknown,
  allowed: Set<T>,
  label: string,
): T[] {
  if (!Array.isArray(value) || !value.length || value.some((item) => typeof item !== 'string')) {
    throw new VendorTriageMutationError(400, 'invalid_triage', `${label} is required.`);
  }
  const normalized = [...new Set(value.map((item) => String(item).trim() as T))].sort();
  if (normalized.some((item) => !allowed.has(item))) {
    throw new VendorTriageMutationError(400, 'invalid_triage', `${label} contains an invalid value.`);
  }
  return normalized;
}

function normalizeScalar<T extends string>(
  value: unknown,
  allowed: Set<T>,
  label: string,
): T {
  const normalized = String(value || '').trim() as T;
  if (!allowed.has(normalized)) {
    throw new VendorTriageMutationError(400, 'invalid_triage', `${label} is invalid.`);
  }
  return normalized;
}

export function parseTriageAnswers(raw: unknown): TriageAnswers {
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const answers: TriageAnswers = {
    dataExposure: normalizeList(body.dataExposure, DATA_EXPOSURE, 'dataExposure'),
    accessLevel: normalizeScalar(body.accessLevel, ACCESS_LEVEL, 'accessLevel'),
    businessCriticality: normalizeScalar(
      body.businessCriticality,
      BUSINESS_CRITICALITY,
      'businessCriticality',
    ),
    requirements: normalizeList(body.requirements, REQUIREMENTS, 'requirements'),
    reviewCadence: normalizeScalar(body.reviewCadence, REVIEW_CADENCE, 'reviewCadence'),
  };
  if (!isTriageComplete(answers)) {
    throw new VendorTriageMutationError(400, 'incomplete_triage', 'Complete all FastTrack signals.');
  }
  return answers;
}

export function triageFingerprint(answers: TriageAnswers): string {
  return JSON.stringify({
    dataExposure: [...answers.dataExposure].sort(),
    accessLevel: answers.accessLevel,
    businessCriticality: answers.businessCriticality,
    requirements: [...answers.requirements].sort(),
    reviewCadence: answers.reviewCadence,
  });
}

export async function saveVendorTriageWithDurableAudit(input: {
  db: Firestore;
  organizationId: string;
  actorId: string;
  vendorId: string;
  answers: TriageAnswers;
  now?: Date;
  /** Set when partner staff act for a client; re-checked inside the transaction. */
  workspace?: CallerWorkspace;
  /** Server switch for the in-transaction re-check; defaults to PARTNER_WORKSPACES_ENABLED. */
  partnerEnabled?: boolean;
}) {
  const { db, organizationId, actorId, vendorId, answers } = input;
  const partner = input.workspace && input.workspace.via === 'partner' ? input.workspace : null;
  if (partner && partner.organizationId !== organizationId) {
    throw new VendorTriageMutationError(403, 'workspace_mismatch', 'Workspace does not match the organization.');
  }
  // The person's own organization: the client for a member, the partner for partner staff.
  const callerHomeOrganizationId = partner ? partner.homeOrganizationId : organizationId;
  const recommendation = recommendFromTriage(answers);
  if (!recommendation) {
    throw new VendorTriageMutationError(400, 'incomplete_triage', 'Complete all FastTrack signals.');
  }

  const now = input.now || new Date();
  const completedAt = now.toISOString();
  const nextReviewAt = nextReviewAtFromCadence(answers.reviewCadence, now);
  const fingerprint = triageFingerprint(answers);
  const eventId = materialAuditEventId(
    partner
      ? // A partner person's rating is its own entry, never folded into a member's earlier one.
        [organizationId, 'triage.completed', vendorId, fingerprint, 'partner', partner.homeOrganizationId, actorId]
      : [organizationId, 'triage.completed', vendorId, fingerprint],
  );

  const userRef = db.collection('users').doc(actorId);
  const vendorRef = db.collection('vendors').doc(vendorId);
  const triageRef = db.collection('vendor_triage').doc(vendorId);

  return db.runTransaction(async (tx) => {
    const [userSnap, vendorSnap, triageSnap] = await Promise.all([
      tx.get(userRef),
      tx.get(vendorRef),
      tx.get(triageRef),
    ]);

    const currentUser = userSnap.data();
    if (
      !userSnap.exists ||
      String(currentUser?.organizationId || '') !== callerHomeOrganizationId
    ) {
      throw new VendorTriageMutationError(
        403,
        'membership_changed',
        'Organization membership changed; retry.',
      );
    }
    if (inviteSeatUnclaimed(currentUser)) {
      throw new VendorTriageMutationError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
    }
    if (partner) {
      // Partner staff: access taken away since the first check stops the write.
      await assertWorkspaceStillAllowed(tx, db, actorId, partner, input.partnerEnabled);
    }
    if (!vendorSnap.exists) {
      throw new VendorTriageMutationError(404, 'vendor_missing', 'Vendor not found.');
    }
    if (String(vendorSnap.data()?.organizationId || '') !== organizationId) {
      throw new VendorTriageMutationError(
        403,
        'cross_tenant_vendor',
        'Cross-tenant vendor access denied.',
      );
    }

    const existing = triageSnap.exists ? triageSnap.data() || {} : {};
    // An exact retry: the stored rating was saved from these same answers (and, for
    // partner staff, by this same person). Its entry has the id made from the answers,
    // or, when that id was already used, the one made from it and the time of the save.
    const storedEventId = String(existing.auditEventId || '');
    if (
      storedEventId &&
      (storedEventId === eventId ||
        storedEventId === materialAuditEventId([eventId, String(existing.completedAt || '')]))
    ) {
      return {
        deduplicated: true,
        completedAt: String(existing.completedAt || completedAt),
        nextReviewAt:
          typeof existing.nextReviewAt === 'string' ? existing.nextReviewAt : nextReviewAt,
        recommendation,
      };
    }

    const auditInput = (id: string) => ({
      eventId: id,
      tenantId: organizationId,
      eventType: 'triage.completed',
      actorId,
      actorType: 'user' as const,
      objectType: 'vendor',
      objectId: vendorId,
      createdAt: completedAt,
      payload: {
        tier: recommendation.tier,
        frameworks: recommendation.frameworks,
        rationale: recommendation.rationale,
        reviewCadence: answers.reviewCadence,
        dataExposure: answers.dataExposure,
        accessLevel: answers.accessLevel,
        businessCriticality: answers.businessCriticality,
        requirements: answers.requirements,
        ...(partner ? actingAuditFields(partner) : {}),
      },
    });
    let auditEventId = eventId;
    let preparedAudit = await prepareMaterialAuditIntent(tx, db, auditInput(auditEventId));
    if (preparedAudit.exists) {
      // These answers were saved before and the rating changed in between (A, B,
      // then A again). This write changes the stored rating, so it gets an entry
      // of its own that says who went back and when (#406). The exact retry was
      // already answered above.
      auditEventId = materialAuditEventId([eventId, completedAt]);
      preparedAudit = await prepareMaterialAuditIntent(tx, db, auditInput(auditEventId));
    }

    tx.set(
      triageRef,
      {
        organizationId,
        vendorId,
        answers,
        tier: recommendation.tier,
        frameworks: recommendation.frameworks,
        rationale: recommendation.rationale,
        questionTarget: recommendation.questionTarget,
        vendorTimeTarget: recommendation.vendorTimeTarget,
        reviewCadence: answers.reviewCadence,
        completedAt,
        completedBy: actorId,
        updatedAt: completedAt,
        nextReviewAt,
        auditEventId,
      },
      { merge: true },
    );

    if (nextReviewAt) {
      tx.set(vendorRef, { nextReviewAt }, { merge: true });
    }
    commitPreparedMaterialAuditIntent(tx, preparedAudit);

    return {
      deduplicated: preparedAudit.exists,
      completedAt,
      nextReviewAt,
      recommendation,
    };
  });
}

export type VendorTriageMutationDeps = {
  db?: Firestore;
  verifyIdToken?: (token: string) => Promise<DecodedIdToken>;
  now?: () => Date;
  /** Server switch for partner workspaces; defaults to PARTNER_WORKSPACES_ENABLED. */
  partnerWorkspacesEnabled?: () => boolean;
};

export async function handleOrgVendorTriage(
  req: Request,
  res: Response,
  deps: VendorTriageMutationDeps = {},
): Promise<void> {
  try {
    const token = bearer(req);
    if (!token) {
      throw new VendorTriageMutationError(401, 'authentication_required', 'Authentication required.');
    }

    const verify =
      deps.verifyIdToken ||
      (async (raw: string) => {
        ensureAdmin();
        return getAuth().verifyIdToken(raw);
      });

    let decoded: DecodedIdToken;
    try {
      decoded = await verify(token);
    } catch {
      throw new VendorTriageMutationError(401, 'invalid_token', 'Invalid or expired token.');
    }
    if (!decoded.uid || decoded.portalAssessmentId) {
      throw new VendorTriageMutationError(403, 'org_session_required', 'Organization session required.');
    }

    const vendorId = String(req.body?.vendorId || '').trim();
    if (!vendorId || vendorId.length > 128 || /[/\.\s]/.test(vendorId)) {
      throw new VendorTriageMutationError(400, 'invalid_vendor', 'A valid vendorId is required.');
    }
    const answers = parseTriageAnswers(req.body?.answers);

    const db =
      deps.db ||
      (() => {
        ensureAdmin();
        return getAdminDb();
      })();
    const userSnap = await db.collection('users').doc(decoded.uid).get();
    if (!userSnap.exists) {
      throw new VendorTriageMutationError(403, 'membership_required', 'Organization membership required.');
    }
    const user = userSnap.data() || {};
    if (!String(user.organizationId || '').trim()) {
      throw new VendorTriageMutationError(403, 'membership_required', 'Organization membership required.');
    }
    // The request may name a client workspace (partner staff). With no name it
    // is the caller's own organization and nothing else is read.
    const partnerEnabled = deps.partnerWorkspacesEnabled ? deps.partnerWorkspacesEnabled() : undefined;
    const workspace = await resolveCallerWorkspace({
      uid: decoded.uid,
      user,
      requestedOrganizationId: requestedWorkspaceId(req),
      enabled: partnerEnabled,
      ...firestoreWorkspaceLoaders(db),
    });
    const organizationId = workspace.organizationId;
    const role = workspace.role;
    if (!['admin', 'owner', 'member'].includes(role)) {
      throw new VendorTriageMutationError(403, 'membership_required', 'Organization membership required.');
    }
    if (inviteSeatUnclaimed(user)) {
      throw new VendorTriageMutationError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
    }

    const result = await saveVendorTriageWithDurableAudit({
      db,
      organizationId,
      actorId: decoded.uid,
      vendorId,
      answers,
      now: deps.now?.(),
      ...(workspace.via === 'partner' ? { workspace, partnerEnabled } : {}),
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof VendorTriageMutationError || err instanceof WorkspaceRefusedError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    console.error('[vendor-triage] failed', err);
    res.status(500).json({ error: 'Could not save the triage. Please try again.' });
  }
}
