import type { Request, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from './adminDb.ts';
import { HttpError, requireVerifiedToken, requireWorkspaceAssessmentAccess, type EvidenceDeps } from './evidenceAccess.ts';
import { inviteSeatUnclaimed } from './inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { planAllowsFeature, type PlanFeatureDecision } from './plans.ts';
import { PlanFeatureError } from './planFeatures.ts';
import {
  WORKSPACE_REFUSED_MESSAGE,
  WorkspaceRefusedError,
  actingAuditFields,
  assertWorkspaceStillAllowed,
  requestedWorkspaceId,
  resolveCallerWorkspace,
  type CallerWorkspace,
} from './partner/callerWorkspace.ts';
import {
  ADMINS_ONLY_MESSAGE,
  DEFAULT_REVIEW_WORKFLOW,
  WorkflowInputError,
  answersAreLocked,
  decidersNeeded,
  gateDecision,
  parseWorkflowInput,
  reviewCycleToken,
  sameWorkflow,
  workflowOf,
  type DecisionGate,
  type ReviewWorkflow,
} from '../../src/lib/reviewWorkflow/workflow.ts';
import { reviewWorkflowEnabled } from './reviewWorkflowSwitch.ts';
import { hasTerminalOrgDecision } from '../../src/lib/vendor/assessmentLifecycle.ts';

/**
 * The workspace's own review workflow (#530): who records the final decision,
 * when a second person must approve, and the review deadline.
 *
 * - Settings live in organizations/{orgId}/serverSettings/reviewWorkflow and a
 *   waiting first approval in assessment_approvals/{assessmentId}. No security
 *   rule matches either path, so no browser reads or writes them; these routes
 *   and the decision route are the only way in.
 * - The rules are applied by POST /api/org/assessment-decision, inside the
 *   decision's own transaction (see gateOrgDecision).
 * - Every settings change, first approval and second approval is in the audit
 *   journal, written in the same transaction as the change.
 * - Off unless REVIEW_WORKFLOW_ENABLED is set: nothing is read, stored or enforced.
 */

export { reviewWorkflowEnabled };

export const APPROVALS_COLLECTION = 'assessment_approvals';

export type StoredReviewWorkflow = {
  version: number;
  workflow: ReviewWorkflow;
  updatedAt: string;
  updatedBy: string;
  updatedByName: string;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function reviewWorkflowPath(organizationId: string): string {
  return `organizations/${organizationId}/serverSettings/reviewWorkflow`;
}

export function approvalPath(assessmentId: string): string {
  return `${APPROVALS_COLLECTION}/${assessmentId}`;
}

export function storedWorkflowOf(data: unknown): StoredReviewWorkflow {
  const doc = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const version = Number.isInteger(doc.version) && (doc.version as number) > 0 ? (doc.version as number) : 0;
  return {
    version,
    workflow: version > 0 ? workflowOf(doc.workflow) : { ...DEFAULT_REVIEW_WORKFLOW },
    updatedAt: text(doc.updatedAt),
    updatedBy: text(doc.updatedBy),
    updatedByName: text(doc.updatedByName),
  };
}

/** A first approval that waits for (or got) its second person. */
export type StoredApproval = {
  organizationId: string;
  assessmentId: string;
  /** pending: waits. confirmed: a second person approved. closed: another decision was recorded instead. */
  status: 'pending' | 'confirmed' | 'closed';
  cycleToken: string;
  /** The version of the rules the first approval was given under. */
  workflowVersion: number;
  outcome: string;
  residualRiskLevel: string;
  decisionNotes: string;
  remediationOwner: string;
  remediationDueAt: string;
  requestedBy: string;
  requestedByName: string;
  requestedAt: string;
  /** Set when the first approver is partner staff: the partner organization they belong to. */
  requestedViaPartnerOrgId: string;
  confirmedBy: string;
  confirmedByName: string;
  confirmedAt: string;
};

export function storedApprovalOf(data: unknown): StoredApproval | null {
  if (!data || typeof data !== 'object') return null;
  const doc = data as Record<string, unknown>;
  const status = doc.status === 'pending' || doc.status === 'confirmed' || doc.status === 'closed' ? doc.status : null;
  if (!status || !text(doc.organizationId) || !text(doc.requestedBy)) return null;
  return {
    organizationId: text(doc.organizationId),
    assessmentId: text(doc.assessmentId),
    status,
    cycleToken: text(doc.cycleToken),
    workflowVersion: Number.isInteger(doc.workflowVersion) ? (doc.workflowVersion as number) : -1,
    outcome: text(doc.outcome),
    residualRiskLevel: text(doc.residualRiskLevel),
    decisionNotes: typeof doc.decisionNotes === 'string' ? doc.decisionNotes : '',
    remediationOwner: text(doc.remediationOwner),
    remediationDueAt: text(doc.remediationDueAt),
    requestedBy: text(doc.requestedBy),
    requestedByName: text(doc.requestedByName),
    requestedAt: text(doc.requestedAt),
    requestedViaPartnerOrgId: text(doc.requestedViaPartnerOrgId),
    confirmedBy: text(doc.confirmedBy),
    confirmedByName: text(doc.confirmedByName),
    confirmedAt: text(doc.confirmedAt),
  };
}

/** What the browser is shown of an approval. `mine` instead of ids: nobody needs another person's uid. */
export type ApprovalView = {
  assessmentId: string;
  status: StoredApproval['status'];
  outcome: string;
  residualRiskLevel: string;
  decisionNotes: string;
  remediationOwner: string;
  remediationDueAt: string;
  requestedByName: string;
  requestedAt: string;
  /** The caller asked for this approval, so someone else has to confirm it. */
  mine: boolean;
  /** The caller could give the second approval (the server decides again when they try). */
  canConfirm: boolean;
  confirmedByName: string;
  confirmedAt: string;
};

export function approvalView(
  approval: StoredApproval,
  callerUid: string,
  caller: { isAdmin: boolean; isPartner: boolean; adminsOnly: boolean } = { isAdmin: true, isPartner: false, adminsOnly: false },
): ApprovalView {
  return {
    assessmentId: approval.assessmentId,
    status: approval.status,
    outcome: approval.outcome,
    residualRiskLevel: approval.residualRiskLevel,
    decisionNotes: approval.decisionNotes,
    remediationOwner: approval.remediationOwner,
    remediationDueAt: approval.remediationDueAt,
    requestedByName: approval.requestedByName,
    requestedAt: approval.requestedAt,
    mine: approval.requestedBy === callerUid,
    canConfirm:
      approval.status === 'pending' &&
      approval.requestedBy !== callerUid &&
      (!caller.adminsOnly || caller.isAdmin) &&
      !(caller.isPartner && !!approval.requestedViaPartnerOrgId),
    confirmedByName: approval.confirmedByName,
    confirmedAt: approval.confirmedAt,
  };
}

function isAdminRole(role: unknown): boolean {
  const r = text(role);
  return r === 'admin' || r === 'owner';
}

function mayDecideRole(role: unknown): boolean {
  const r = text(role) || 'member';
  return r === 'admin' || r === 'owner' || r === 'member';
}

/** Reads one document inside the decision's transaction. */
export type TransactionDocReader = (path: string) => Promise<Record<string, unknown> | null>;

export type OrgDecisionGate = {
  gate: DecisionGate;
  workflowVersion: number;
  cycleToken: string;
  /** The first approval on file for this assessment, whatever its state. */
  standing: StoredApproval | null;
};

/**
 * Custom workflows belong to a paid plan (`customWorkflows` in PLAN_FEATURES). A
 * workspace whose plan does not include them, or no longer does, decides as a
 * workspace without a saved workflow: its stored rules are kept but not applied.
 */
export function workflowPlanDecision(org: Record<string, unknown> | null | undefined): PlanFeatureDecision {
  return planAllowsFeature(
    { planId: org?.planId, vendorCap: org?.vendorCap, subscriptionStatus: org?.subscriptionStatus, createdAtMs: null },
    'customWorkflows',
  );
}

/** The rules that apply: the stored ones on a plan that includes them, otherwise none. */
function appliedWorkflow(stored: StoredReviewWorkflow, org: Record<string, unknown> | null | undefined): StoredReviewWorkflow {
  return workflowPlanDecision(org).allowed ? stored : { ...EMPTY, workflow: { ...DEFAULT_REVIEW_WORKFLOW } };
}

/**
 * Applies the workspace's workflow to one decision request. Called from the
 * decision transaction, after every other check has passed, so a first approval
 * is only ever kept for a decision that could have been recorded.
 *
 * Partner staff act as a plain member of the client's workspace: never as an
 * administrator, whatever their role at home.
 */
export async function gateOrgDecision(input: {
  readDoc: TransactionDocReader;
  assessmentId: string;
  assessment: Record<string, unknown>;
  outcome: string;
  residualRiskLevel: string;
  remediationOwner?: string;
  remediationDueAt?: string;
  callerUid: string;
  /** Set when the caller is partner staff acting in the client's workspace. */
  actingAsPartner: boolean;
}): Promise<OrgDecisionGate> {
  const organizationId = text(input.assessment.organizationId);
  if (!organizationId) throw new HttpError(500, 'Assessment organization is required');
  const stored = appliedWorkflow(
    storedWorkflowOf(await input.readDoc(reviewWorkflowPath(organizationId))),
    await input.readDoc(`organizations/${organizationId}`),
  );
  const cycleToken = reviewCycleToken(input.assessment);
  const standingRaw = storedApprovalOf(await input.readDoc(approvalPath(input.assessmentId)));
  // A document that names another workspace is not this assessment's approval.
  const standing = standingRaw && standingRaw.organizationId === organizationId ? standingRaw : null;

  let callerIsAdmin = false;
  if (!input.actingAsPartner && stored.workflow.decider === 'admins_only') {
    const user = await input.readDoc(`users/${input.callerUid}`);
    callerIsAdmin = !!user && text(user.organizationId) === organizationId && isAdminRole(user.role);
  }
  let vendorCriticality: unknown;
  const vendorId = text(input.assessment.vendorId);
  if (stored.workflow.secondApproval === 'high_risk' && vendorId) {
    const vendor = await input.readDoc(`vendors/${vendorId}`);
    if (vendor && text(vendor.organizationId) === organizationId) vendorCriticality = vendor.criticality;
  }
  // The first approver must still be someone who may record this decision: a person
  // removed from the workspace, or no longer an administrator where only administrators
  // decide, has not approved. Partner staff: their access to this workspace is read again.
  const firstApproverMayDecide =
    standing?.status === 'pending' && stored.workflow.secondApproval !== 'off'
      ? await firstApproverStillAllowed(input.readDoc, standing, stored.workflow, organizationId)
      : false;
  const gate = gateDecision({
    workflow: stored.workflow,
    outcome: input.outcome,
    residualRiskLevel: input.residualRiskLevel,
    callerUid: input.callerUid,
    callerIsAdmin,
    vendorCriticality,
    cycleToken,
    workflowVersion: stored.version,
    // The portal is shut once the vendor submits and opens again only for corrections.
    answersLocked: answersAreLocked(input.assessment),
    remediationOwner: input.remediationOwner,
    remediationDueAt: input.remediationDueAt,
    standing: standing ? { ...standing, viaPartner: !!standing.requestedViaPartnerOrgId } : null,
    firstApproverMayDecide,
    callerIsPartner: input.actingAsPartner,
  });
  return { gate, workflowVersion: stored.version, cycleToken, standing };
}

/** Whether the person who gave a first approval may still record that decision today. */
async function firstApproverStillAllowed(
  readDoc: TransactionDocReader,
  standing: StoredApproval,
  workflow: ReviewWorkflow,
  organizationId: string,
): Promise<boolean> {
  if (standing.requestedViaPartnerOrgId) {
    return (
      workflow.decider !== 'admins_only' &&
      (await partnerStaffStillAssigned(readDoc, standing.requestedBy, standing.requestedViaPartnerOrgId, organizationId))
    );
  }
  const first = await readDoc(`users/${standing.requestedBy}`);
  return (
    !!first &&
    text(first.organizationId) === organizationId &&
    !inviteSeatUnclaimed(first) &&
    (workflow.decider === 'admins_only' ? isAdminRole(first.role) : mayDecideRole(first.role))
  );
}

/**
 * Whether a waiting approval can still be confirmed, for the screens: same round of
 * answers is checked by the caller; here the rules in force and the first approver.
 * The decision route decides again in its own transaction.
 */
export async function approvalStillCounts(
  readDoc: TransactionDocReader,
  approval: StoredApproval,
  stored: StoredReviewWorkflow,
): Promise<boolean> {
  if (approval.status !== 'pending') return true;
  if (approval.workflowVersion !== stored.version || stored.workflow.secondApproval === 'off') return false;
  return firstApproverStillAllowed(readDoc, approval, stored.workflow, approval.organizationId);
}

/**
 * Whether a partner person is still assigned to the client workspace, from the same
 * records the partner access check uses. Any doubt is "no".
 */
async function partnerStaffStillAssigned(
  readDoc: TransactionDocReader,
  uid: string,
  partnerOrgId: string,
  organizationId: string,
): Promise<boolean> {
  try {
    const user = await readDoc(`users/${uid}`);
    const workspace = await resolveCallerWorkspace({
      uid,
      user,
      requestedOrganizationId: organizationId,
      loadMembership: (id) => readDoc(`org_memberships/${id}`),
      loadPartnerLink: (id) => readDoc(`partner_links/${id}`),
    });
    return workspace.via === 'partner' && workspace.partnerOrgId === partnerOrgId;
  } catch {
    return false;
  }
}

/** Thrown out of the decision transaction: nothing was recorded; keep this as the first approval. */
export class NeedsSecondApproval extends Error {
  constructor(readonly request: ApprovalRequestInput) {
    super('second approval needed');
    this.name = 'NeedsSecondApproval';
  }
}

export type ApprovalRequestInput = {
  assessmentId: string;
  cycleToken: string;
  workflowVersion: number;
  outcome: string;
  residualRiskLevel: string;
  decisionNotes: string;
  remediationOwner: string;
  remediationDueAt: string;
  requestedBy: string;
  requestedByName: string;
  /** Partner staff acting in the client's workspace, or null for a member. */
  acting: CallerWorkspace | null;
};

/**
 * Keeps a first approval. Runs right after the decision transaction refused to
 * record the decision, in a transaction of its own, so it reads the assessment
 * and the caller's access again: a final decision recorded in between, a new
 * submission, or access taken away means nothing is kept.
 */
export async function storeApprovalRequest(
  db: Firestore,
  input: ApprovalRequestInput,
  at: string,
): Promise<StoredApproval> {
  const assessmentRef = db.collection('assessments').doc(input.assessmentId);
  const approvalRef = db.doc(approvalPath(input.assessmentId));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(assessmentRef);
    if (!snap.exists) throw new HttpError(404, 'Assessment not found');
    const assessment = (snap.data() || {}) as Record<string, unknown>;
    const organizationId = text(assessment.organizationId);
    if (!organizationId) throw new HttpError(500, 'Assessment organization is required');
    if (hasTerminalOrgDecision(assessment)) throw new HttpError(409, 'A terminal decision already exists');
    if (reviewCycleToken(assessment) !== input.cycleToken || !answersAreLocked(assessment)) {
      throw new HttpError(409, 'The vendor submitted new answers in the meantime. Open the review again.');
    }

    // The rules are read again here: a change saved in between means the request starts over.
    const rulesNow = appliedWorkflow(
      storedWorkflowOf((await tx.get(db.doc(reviewWorkflowPath(organizationId)))).data()),
      (await tx.get(db.collection('organizations').doc(organizationId))).data(),
    );
    if (rulesNow.version !== input.workflowVersion) {
      throw new HttpError(409, 'The review workflow was changed in the meantime. Record your decision again.');
    }
    if (input.acting) {
      if (rulesNow.workflow.decider === 'admins_only') throw new HttpError(403, ADMINS_ONLY_MESSAGE);
      try {
        await assertWorkspaceStillAllowed(tx, db, input.requestedBy, input.acting);
      } catch (err) {
        if (err instanceof WorkspaceRefusedError) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
        throw err;
      }
      if (input.acting.organizationId !== organizationId) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
    } else {
      const userSnap = await tx.get(db.collection('users').doc(input.requestedBy));
      const user = userSnap.exists ? userSnap.data() || {} : null;
      if (!user || text(user.organizationId) !== organizationId || !mayDecideRole(user.role) || inviteSeatUnclaimed(user)) {
        throw new HttpError(403, 'Reviewer permission required');
      }
      if (rulesNow.workflow.decider === 'admins_only' && !isAdminRole(user.role)) throw new HttpError(403, ADMINS_ONLY_MESSAGE);
    }
    const existing = storedApprovalOf((await tx.get(approvalRef)).data());
    const same =
      !!existing &&
      existing.organizationId === organizationId &&
      existing.status === 'pending' &&
      existing.cycleToken === input.cycleToken &&
      existing.workflowVersion === input.workflowVersion &&
      existing.requestedBy === input.requestedBy &&
      existing.outcome === input.outcome &&
      existing.residualRiskLevel === input.residualRiskLevel &&
      existing.decisionNotes === input.decisionNotes &&
      existing.remediationOwner === input.remediationOwner &&
      existing.remediationDueAt === input.remediationDueAt;
    // The same request sent again: already kept, no second journal entry.
    if (same && existing) return existing;

    const approval: StoredApproval = {
      organizationId,
      assessmentId: input.assessmentId,
      status: 'pending',
      cycleToken: input.cycleToken,
      workflowVersion: input.workflowVersion,
      outcome: input.outcome,
      residualRiskLevel: input.residualRiskLevel,
      decisionNotes: input.decisionNotes,
      remediationOwner: input.remediationOwner,
      remediationDueAt: input.remediationDueAt,
      requestedBy: input.requestedBy,
      requestedByName: input.requestedByName,
      requestedAt: at,
      requestedViaPartnerOrgId: input.acting?.via === 'partner' ? input.acting.partnerOrgId : '',
      confirmedBy: '',
      confirmedByName: '',
      confirmedAt: '',
    };
    const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
      eventId: materialAuditEventId([
        organizationId,
        'decision.approval_requested',
        input.assessmentId,
        input.cycleToken,
        input.requestedBy,
        at,
      ]),
      tenantId: organizationId,
      eventType: 'decision.approval_requested',
      actorId: input.requestedBy,
      actorType: 'user',
      objectType: 'assessment',
      objectId: input.assessmentId,
      createdAt: at,
      payload: {
        outcome: input.outcome,
        residualRiskLevel: input.residualRiskLevel,
        workflowVersion: input.workflowVersion,
        hasNotes: Boolean(input.decisionNotes.trim()),
        // An earlier first approval by someone else is replaced by this one.
        replacesEarlierRequest: !!existing && existing.status === 'pending' && existing.requestedBy !== input.requestedBy,
        ...(input.acting ? actingAuditFields(input.acting) : {}),
      },
    });
    if (preparedAudit.exists) throw new HttpError(409, 'Another change was saved at the same moment. Try again.');
    tx.set(approvalRef, approval);
    commitPreparedMaterialAuditIntent(tx, preparedAudit);
    return approval;
  });
}

function liveDb(): Firestore {
  ensureAdmin();
  return getAdminDb();
}

/** What the decision route needs of this feature. Absent on a deps object means off. */
export type ReviewWorkflowDecisionDeps = {
  enabled: () => boolean;
  requestApproval: (input: ApprovalRequestInput, at: string) => Promise<StoredApproval>;
};

export function liveReviewWorkflowDecisionDeps(getDb: () => Firestore = liveDb): ReviewWorkflowDecisionDeps {
  return {
    enabled: () => reviewWorkflowEnabled(),
    requestApproval: (input, at) => storeApprovalRequest(getDb(), input, at),
  };
}

export type WorkflowSaveResult =
  | { outcome: 'changed'; stored: StoredReviewWorkflow }
  | { outcome: 'unchanged'; stored: StoredReviewWorkflow }
  | { outcome: 'conflict'; stored: StoredReviewWorkflow }
  | { outcome: 'too_few_deciders'; have: number; need: number }
  | { outcome: 'not_admin' }
  | { outcome: 'not_found' }
  | { outcome: 'plan_required'; decision: PlanFeatureDecision };

export type ReviewWorkflowStore = {
  /** One document by path, for the checks the screens share with the decision route. */
  readDoc: TransactionDocReader;
  read(organizationId: string): Promise<StoredReviewWorkflow>;
  pendingApprovals(organizationId: string): Promise<StoredApproval[]>;
  approval(assessmentId: string): Promise<StoredApproval | null>;
  /** Whether the organization's plan includes custom workflows. */
  planDecision(organizationId: string): Promise<PlanFeatureDecision>;
  save(input: {
    actorUid: string;
    actorName: string;
    workflow: ReviewWorkflow;
    expectedVersion: number;
    at: string;
  }): Promise<WorkflowSaveResult>;
};

/** Most waiting approvals returned in one read. A workspace with more gets 200 of them, shown oldest first. */
export const MAX_PENDING_APPROVALS = 200;

export function liveReviewWorkflowStore(getDb: () => Firestore = liveDb): ReviewWorkflowStore {
  return {
    async readDoc(path) {
      const snap = await getDb().doc(path).get();
      return snap.exists ? ((snap.data() || {}) as Record<string, unknown>) : null;
    },
    async planDecision(organizationId) {
      const snap = await getDb().collection('organizations').doc(organizationId).get();
      return workflowPlanDecision(snap.exists ? snap.data() : null);
    },
    async read(organizationId) {
      const snap = await getDb().doc(reviewWorkflowPath(organizationId)).get();
      return storedWorkflowOf(snap.exists ? snap.data() : null);
    },
    async pendingApprovals(organizationId) {
      const snap = await getDb()
        .collection(APPROVALS_COLLECTION)
        .where('organizationId', '==', organizationId)
        .where('status', '==', 'pending')
        .limit(MAX_PENDING_APPROVALS)
        .get();
      return snap.docs
        .map((d) => storedApprovalOf(d.data()))
        .filter((a): a is StoredApproval => !!a)
        .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
    },
    async approval(assessmentId) {
      const snap = await getDb().doc(approvalPath(assessmentId)).get();
      return storedApprovalOf(snap.exists ? snap.data() : null);
    },
    async save({ actorUid, actorName, workflow, expectedVersion, at }) {
      const db = getDb();
      const actorRef = db.collection('users').doc(actorUid);
      return db.runTransaction(async (tx): Promise<WorkflowSaveResult> => {
        // Read in the transaction: a role taken away a moment ago changes nothing.
        const actorSnap = await tx.get(actorRef);
        const actor = actorSnap.exists ? actorSnap.data() || {} : null;
        const organizationId = text(actor?.organizationId);
        if (!actor || !organizationId || text(actor.role) !== 'admin' || inviteSeatUnclaimed(actor)) {
          return { outcome: 'not_admin' };
        }
        const orgSnap = await tx.get(db.collection('organizations').doc(organizationId));
        if (!orgSnap.exists) return { outcome: 'not_found' };
        const plan = workflowPlanDecision(orgSnap.data());
        if (!plan.allowed) return { outcome: 'plan_required', decision: plan };
        const ref = db.doc(reviewWorkflowPath(organizationId));
        const storedSnap = await tx.get(ref);
        const stored = storedWorkflowOf(storedSnap.exists ? storedSnap.data() : null);
        if (stored.version !== expectedVersion) return { outcome: 'conflict', stored };
        if (sameWorkflow(stored.workflow, workflow)) return { outcome: 'unchanged', stored };

        // A workflow nobody can complete would stop every approval: count who may decide.
        const need = decidersNeeded(workflow);
        if (need > 1) {
          const members = await tx.get(db.collection('users').where('organizationId', '==', organizationId));
          const have = members.docs.filter((d) => {
            const u = d.data() || {};
            if (inviteSeatUnclaimed(u)) return false;
            return workflow.decider === 'admins_only' ? isAdminRole(u.role) : mayDecideRole(u.role);
          }).length;
          if (have < need) return { outcome: 'too_few_deciders', have, need };
        }

        const version = stored.version + 1;
        const next: StoredReviewWorkflow = { version, workflow, updatedAt: at, updatedBy: actorUid, updatedByName: actorName };
        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, 'organization.review_workflow_changed', version]),
          tenantId: organizationId,
          eventType: 'organization.review_workflow_changed',
          actorId: actorUid,
          actorType: 'user',
          objectType: 'organization',
          objectId: organizationId,
          createdAt: at,
          payload: {
            version,
            previousVersion: stored.version,
            // The rules themselves are settings, not personal data: the journal shows exactly what applied when.
            ...workflow,
            previous: stored.workflow,
          },
        });
        if (preparedAudit.exists) throw new HttpError(409, 'Another change was saved at the same moment. Try again.');
        tx.set(ref, next);
        tx.set(ref.collection('versions').doc(String(version)), next);
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome: 'changed', stored: next };
      });
    },
  };
}

export type ReviewWorkflowView = {
  /** False where this deployment does not offer the workflow at all. */
  available: boolean;
  /** Set when the only thing missing is the plan; the workspace's own people see what to upgrade to. */
  planRequired?: boolean;
  canEdit: boolean;
  version: number;
  updatedAt: string;
  updatedByName: string;
  workflow: ReviewWorkflow;
  /** First approvals that wait for a second person, oldest first. */
  pendingApprovals: ApprovalView[];
};

function view(
  stored: StoredReviewWorkflow,
  flags: { available: boolean; canEdit: boolean },
  pendingApprovals: ApprovalView[] = [],
): ReviewWorkflowView {
  return {
    ...flags,
    version: stored.version,
    updatedAt: stored.updatedAt,
    updatedByName: stored.updatedByName,
    workflow: stored.workflow,
    pendingApprovals,
  };
}

/** A name can be an email address when the person set none: partner staff are not shown a client's addresses. */
function nameFor(name: string, viewerIsPartner: boolean): string {
  return viewerIsPartner && name.includes('@') ? '' : name;
}

const EMPTY: StoredReviewWorkflow = {
  version: 0,
  workflow: { ...DEFAULT_REVIEW_WORKFLOW },
  updatedAt: '',
  updatedBy: '',
  updatedByName: '',
};

export type ReviewWorkflowRouteDeps = Pick<EvidenceDeps, 'verifyIdToken' | 'getUser' | 'resolveWorkspace' | 'getAssessment'> & {
  store?: ReviewWorkflowStore;
  enabled?: () => boolean;
  now?: () => Date;
};

function sendError(res: Response, err: unknown, what: string) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof WorkflowInputError) {
    res.status(400).json({ error: err.message });
    return;
  }
  console.error(`[review-workflow] ${what} failed`, err instanceof Error ? err.name : 'error');
  res.status(500).json({ error: 'The request could not be completed. Nothing was changed.' });
}

/**
 * GET /api/org/review-workflow: the workflow and the waiting approvals of the
 * caller's workspace, or of the client workspace named by the workspace header
 * when the caller is assigned partner staff there (read only).
 */
export async function handleReviewWorkflowRead(req: Request, res: Response, deps: ReviewWorkflowRouteDeps): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    // A vendor's portal session learns nothing about organization routes.
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    const user = await deps.getUser(decoded.uid);
    const homeOrg = text(user?.organizationId);
    if (!user || !homeOrg || inviteSeatUnclaimed(user)) throw new HttpError(403, 'Not a member of a workspace.');
    res.setHeader('Cache-Control', 'no-store');
    if (!(deps.enabled || reviewWorkflowEnabled)()) {
      // Nothing is read where the feature is off.
      res.json(view(EMPTY, { available: false, canEdit: false }));
      return;
    }
    let organizationId = homeOrg;
    let canEdit = text(user.role) === 'admin';
    let requested: string;
    try {
      requested = requestedWorkspaceId(req as { headers?: Record<string, string | string[] | undefined> });
    } catch {
      throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
    }
    if (requested && requested !== homeOrg) {
      if (!deps.resolveWorkspace) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
      try {
        const workspace = await deps.resolveWorkspace({ uid: decoded.uid, user, requestedOrganizationId: requested });
        if (workspace.via !== 'partner') throw new WorkspaceRefusedError('bad_header');
        organizationId = workspace.organizationId;
        canEdit = false;
      } catch (err) {
        if (err instanceof WorkspaceRefusedError) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
        throw err;
      }
    }
    const store = deps.store || liveReviewWorkflowStore();
    if (!(await store.planDecision(organizationId)).allowed) {
      // Stored rules of a workspace whose plan ended are not shown or applied.
      const off = view(EMPTY, { available: false, canEdit: false });
      res.json(organizationId === homeOrg ? { ...off, planRequired: true } : off);
      return;
    }
    const [stored, pending] = await Promise.all([store.read(organizationId), store.pendingApprovals(organizationId)]);
    // A first approval that no longer counts (the rules changed, or its giver may no longer
    // decide) is not shown as waiting: the next approval would be a new first one.
    // One read per record for the whole list, however many approvals one person asked for.
    const seen = new Map<string, ReturnType<typeof store.readDoc>>();
    const readOnce: typeof store.readDoc = (path) => {
      if (!seen.has(path)) seen.set(path, store.readDoc(path));
      return seen.get(path)!;
    };
    const counted = await Promise.all(pending.map((a) => approvalStillCounts(readOnce, a, stored)));
    const viewerIsPartner = organizationId !== homeOrg;
    const caller = {
      isAdmin: !viewerIsPartner && isAdminRole(user.role),
      isPartner: viewerIsPartner,
      adminsOnly: stored.workflow.decider === 'admins_only',
    };
    // The list only says which assessments wait and for whom; the notes and the plan are
    // shown on the review screen, to people who may review that assessment.
    const listed = pending
      .filter((_, i) => counted[i])
      .map((a) => ({
        ...approvalView(a, decoded.uid, caller),
        requestedByName: nameFor(a.requestedByName, viewerIsPartner),
        decisionNotes: '',
        remediationOwner: '',
        remediationDueAt: '',
      }));
    res.json(view(viewerIsPartner ? { ...stored, updatedByName: '' } : stored, { available: true, canEdit }, listed));
  } catch (err) {
    sendError(res, err, 'read');
  }
}

/**
 * POST /api/org/review-workflow { workflow: { decider, secondApproval, reviewDays }, expectedVersion }
 * Administrators only; always the administrator's own workspace.
 */
export async function handleReviewWorkflowSave(req: Request, res: Response, deps: ReviewWorkflowRouteDeps): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    if (!(deps.enabled || reviewWorkflowEnabled)()) {
      throw new HttpError(409, 'The review workflow is not available yet.');
    }
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const expectedVersion = body.expectedVersion;
    if (!Number.isInteger(expectedVersion) || (expectedVersion as number) < 0) {
      throw new HttpError(400, 'Reload the page and try again.');
    }
    const workflow = parseWorkflowInput(body.workflow);
    const name = text(decoded.name) || text(decoded.email) || 'Administrator';
    const store = deps.store || liveReviewWorkflowStore();
    const result = await store.save({
      actorUid: decoded.uid,
      actorName: name.slice(0, 120),
      workflow,
      expectedVersion: expectedVersion as number,
      at: (deps.now?.() || new Date()).toISOString(),
    });
    res.setHeader('Cache-Control', 'no-store');
    if (result.outcome === 'not_admin') {
      res.status(403).json({ error: 'Administrator permission required', code: 'not_admin' });
      return;
    }
    if (result.outcome === 'not_found') {
      res.status(404).json({ error: 'Organization not found.', code: 'not_found' });
      return;
    }
    if (result.outcome === 'plan_required') {
      const refusal = new PlanFeatureError(result.decision);
      res.status(refusal.status).json(refusal.body());
      return;
    }
    if (result.outcome === 'too_few_deciders') {
      res.status(409).json({
        error:
          workflow.decider === 'admins_only'
            ? 'A second approval needs two administrators, and this workspace has one. Make another team member an administrator first, or let any reviewer decide.'
            : 'A second approval needs two people in the workspace. Invite a team member first.',
        code: 'too_few_deciders',
      });
      return;
    }
    const flags = { available: true, canEdit: true };
    if (result.outcome === 'conflict') {
      res.status(409).json({
        error: 'Someone else changed the review workflow while you were editing. Their version is shown now; make your change again.',
        code: 'conflict',
        workflow: view(result.stored, flags),
      });
      return;
    }
    if (result.outcome === 'changed') console.info('[review-workflow] changed', { version: result.stored.version });
    res.json({ changed: result.outcome === 'changed', workflow: view(result.stored, flags) });
  } catch (err) {
    sendError(res, err, 'save');
  }
}

/**
 * GET /api/org/review-workflow/approval?assessmentId=…
 * The first approval on file for one assessment (waiting or confirmed), for anyone
 * who may review that assessment: a member of its workspace or assigned partner staff.
 * `approval` is null when there is none for the current round of answers.
 */
export async function handleApprovalRead(req: Request, res: Response, deps: ReviewWorkflowRouteDeps): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    res.setHeader('Cache-Control', 'no-store');
    if (!(deps.enabled || reviewWorkflowEnabled)()) {
      res.json({ approval: null });
      return;
    }
    const assessmentId = text(req.query?.assessmentId);
    if (!assessmentId || assessmentId.length > 200 || assessmentId.includes('/')) {
      throw new HttpError(400, 'assessmentId is required.');
    }
    const assessment = await deps.getAssessment(assessmentId);
    if (!assessment) throw new HttpError(404, 'Assessment not found');
    const acting = await requireWorkspaceAssessmentAccess(req, decoded, assessment, deps);
    const store = deps.store || liveReviewWorkflowStore();
    const organizationId = text(assessment.organizationId);
    if (!organizationId || !(await store.planDecision(organizationId)).allowed) {
      res.json({ approval: null });
      return;
    }
    const approval = await store.approval(assessmentId);
    let current =
      approval &&
      approval.organizationId === organizationId &&
      approval.status !== 'closed' &&
      approval.cycleToken === reviewCycleToken(assessment)
        ? approval
        : null;
    let caller: Parameters<typeof approvalView>[2];
    if (current?.status === 'pending') {
      const stored = await store.read(organizationId);
      if (!(await approvalStillCounts(store.readDoc, current, stored))) current = null;
      const user = acting === null ? await deps.getUser(decoded.uid) : null;
      caller = { isAdmin: isAdminRole(user?.role), isPartner: acting !== null, adminsOnly: stored.workflow.decider === 'admins_only' };
    }
    const shown = current ? approvalView(current, decoded.uid, caller) : null;
    res.json({
      approval: shown
        ? {
            ...shown,
            requestedByName: nameFor(shown.requestedByName, acting !== null),
            confirmedByName: nameFor(shown.confirmedByName, acting !== null),
          }
        : null,
    });
  } catch (err) {
    sendError(res, err, 'approval read');
  }
}
