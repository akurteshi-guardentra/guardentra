import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Request, Response } from 'express';
import { getAuth } from 'firebase-admin/auth';
import {
  FieldPath,
  FieldValue,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getConfiguredStorageBucket } from './adminConfig.ts';
import { getAdminDb } from './adminDb.ts';
import { PORTAL_LINK_COLLECTION, storedPortalLinkVersion } from './portalLink.ts';
import { draftFieldChanges, toDraftMaps } from '../../src/lib/vendor/portalSharedDraft.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import {
  readUploadsEnabled,
  UPLOADS_DISABLED_CODE,
  UPLOADS_DISABLED_MESSAGE,
} from './uploadsSwitch.ts';
import {
  classifyStorageMetadata,
  encodeTrustMapKey,
  isOrgAttachmentPath,
  isPortalEvidencePath,
  lookupTrustRecord,
  mergeTrustMapEntry,
  optionBRecordedState,
  requiredSatisfyingEvidenceItems,
  reviewerTrustMatchesObject,
  shouldReplaceTrustRecord,
  trustMapAliasKeys,
  trustedEvidenceFileNames,
  type EvidenceTrustMap,
  type EvidenceTrustRecord,
} from '../../src/lib/vendor/evidenceTrust.ts';
import {
  canSignOffAssessment,
  decisionRequiresNotes,
  decisionRequiresRemediationPlan,
  hasTerminalOrgDecision,
  normalizeRemediationDueAt,
} from '../../src/lib/vendor/assessmentLifecycle.ts';
import type { DecisionOutcome } from '../../src/lib/vendor/assessmentExceptions.ts';
import type { RiskLevel } from '../../src/lib/vendor/types.ts';
import { isAnswered, type PortalQuestion } from '../../src/lib/vendor/questionBank.ts';
import { partitionVendorAssessmentPatch } from '../../src/lib/vendor/vendorAssessmentPrivacy.ts';
import {
  attestationsComplete,
  effectiveAnswersForProgress,
  type AnswerProposal,
  type PortalAttestations,
} from '../../src/lib/vendor/portalProposals.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import type { AuditEmitEnvelope } from './audit/types.ts';
import { reviewWorkflowEnabled } from './reviewWorkflowSwitch.ts';
import { evidenceTrustAuditIntent } from './audit/evidenceJournal.ts';
import { clearDownloadTokenAtGeneration } from './downloadToken.ts';
import { authoritativeGeneration, fileAtGeneration } from './storageGeneration.ts';
import {
  WORKSPACE_REFUSED_MESSAGE,
  WorkspaceRefusedError,
  actingAuditFields,
  assertWorkspaceStillAllowed,
  firestoreWorkspaceLoaders,
  partnerPersonLabel,
  requestedWorkspaceId,
  resolveCallerWorkspace,
  type CallerWorkspace,
} from './partner/callerWorkspace.ts';

const DECISION_OUTCOMES: readonly DecisionOutcome[] = [
  'approved',
  'conditional',
  'remediate',
  'rejected',
];

export type StorageObjectMeta = {
  contentType?: string;
  size?: string | number;
  generation?: string | number;
};

export type EvidenceDeps = {
  verifyIdToken: (token: string) => Promise<DecodedIdToken>;
  getAssessment: (assessmentId: string) => Promise<Record<string, unknown> | null>;
  getUser: (uid: string) => Promise<Record<string, unknown> | null>;
  /**
   * Partner workspaces: decides whether the caller may act in another
   * organization named by the request. Absent means nobody can.
   */
  resolveWorkspace?: (args: {
    uid: string;
    user: Record<string, unknown>;
    requestedOrganizationId: string;
  }) => Promise<CallerWorkspace>;
  /**
   * Partner workspaces: writes the "file opened by partner staff" entry into
   * the client's audit journal. Must throw when it cannot write; the download
   * is then refused. Absent means a partner caller gets no file.
   */
  recordPartnerDownload?: (args: {
    workspace: CallerWorkspace;
    actorId: string;
    assessmentId: string;
    storagePath: string;
    generation: string;
  }) => Promise<void>;
  /** Current private-link version; portal sessions from an earlier link are refused. */
  getPortalLinkVersion?: PortalLinkVersionReader;
  getStorageMetadata: (storagePath: string) => Promise<StorageObjectMeta | null>;
  clearDownloadToken: (storagePath: string, generation: string) => Promise<void>;
  /**
   * Records the trust state and, in the same transaction, an
   * `evidence.registered` journal entry (#436 B4). `actorId` is the portal
   * session that asked for the check.
   */
  writeTrustRecord: (
    assessmentId: string,
    storagePath: string,
    record: EvidenceTrustRecord,
    actorId?: string | null
  ) => Promise<EvidenceTrustRecord>;
  signReadUrl: (storagePath: string, generation: string) => Promise<string>;
  /** No-upload launch switch (system/uploads). Must fail closed: false on any doubt. */
  uploadsEnabled: () => Promise<boolean>;
  runAssessmentTransaction: (
    assessmentId: string,
    updater: (
      current: Record<string, unknown>,
      /** The reviewer-only record of this assessment, read in the same transaction. */
      readReview?: () => Promise<Record<string, unknown> | null>,
      /** Any one document by its path, read in the same transaction (before the first write). */
      readDoc?: (path: string) => Promise<Record<string, unknown> | null>,
    ) => Record<string, unknown> | Promise<Record<string, unknown>>,
    auditIntentFactory?: (
      current: Record<string, unknown>,
      patch: Record<string, unknown>,
    ) => (AuditEmitEnvelope & { eventId: string }) | null,
    skipProductWriteWhen?: (
      current: Record<string, unknown>,
      patch: Record<string, unknown>,
    ) => boolean,
    prepareRelatedWrites?: (
      tx: Transaction,
      db: Firestore,
      current: Record<string, unknown>,
      patch: Record<string, unknown>,
    ) => Promise<(() => void) | void>,
  ) => Promise<Record<string, unknown>>;
  /**
   * The workspace's own review workflow (#530). Absent, or `enabled()` false,
   * means the decision route behaves exactly as it did before the feature.
   */
  reviewWorkflow?: import('./reviewWorkflow.ts').ReviewWorkflowDecisionDeps;
};

/** The standing decision was sent again unchanged: the transaction ends without a write. */
class SameDecisionAgain extends Error {
  constructor(readonly patch: Record<string, unknown>) {
    super('same decision again');
  }
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** True when this assessment already has a recorded portal submission. */
export function portalSubmissionAlreadyRecorded(
  current: Record<string, unknown>,
): boolean {
  // Sent back with a "remediate" decision and the portal still open: the stored
  // submission is the one the reviewer returned, so the next one is new (#481).
  if (current.decisionOutcome === 'remediate' && current.portalOpen === true) return false;
  const submittedSnapshot =
    current.submittedSnapshot && typeof current.submittedSnapshot === 'object'
      ? current.submittedSnapshot
      : null;
  return Boolean(
    submittedSnapshot &&
      (current.status === 'Under Review' ||
        current.status === 'Completed' ||
        current.portalOpen === false),
  );
}

/**
 * A portal submission patch is applied only for a first submit in this attempt.
 * An empty dedup patch must not be treated as a new submission.
 */
export function portalSubmissionPatchApplied(
  patch: Record<string, unknown>,
): boolean {
  const snapshot = patch.submittedSnapshot;
  return (
    patch.status === 'Under Review' &&
    patch.portalOpen === false &&
    Boolean(snapshot && typeof snapshot === 'object')
  );
}

/**
 * The submissions a new one replaces, oldest first (#481). They are kept inside
 * submittedSnapshot because firestore.rules lets no browser change that field.
 */
function submissionsBefore(current: Record<string, unknown>): Record<string, unknown>[] {
  if (!current.submittedSnapshot || typeof current.submittedSnapshot !== 'object') return [];
  const { earlierSubmissions, ...replaced } = current.submittedSnapshot as Record<string, unknown>;
  return [...(Array.isArray(earlierSubmissions) ? earlierSubmissions : []), replaced];
}

/**
 * True when a returned assessment holds edits the vendor has not submitted (#481).
 * Approving would put the decision on a draft while the record keeps the older,
 * signed answers. Compared by the portal's own rule, so a vendor who only opened
 * the link, or typed a note and cleared it again, has changed nothing.
 */
function hasUnsentCorrection(current: Record<string, unknown>): boolean {
  if (current.decisionOutcome !== 'remediate' || current.portalOpen !== true) return false;
  const submitted = current.submittedSnapshot;
  if (!submitted || typeof submitted !== 'object') return false;
  const changes = draftFieldChanges(toDraftMaps(submitted), toDraftMaps(current), [
    'answers',
    'comments',
    'evidenceByQuestion',
  ]);
  return changes.length > 0;
}

/** The vendor's browser needs the submission it just made, not the ones before it. */
function withoutEarlierSubmissions(patch: Record<string, unknown>): Record<string, unknown> {
  if (!patch.submittedSnapshot || typeof patch.submittedSnapshot !== 'object') return patch;
  const { earlierSubmissions: _before, ...submittedSnapshot } = patch.submittedSnapshot as Record<string, unknown>;
  return { ...patch, submittedSnapshot };
}

/**
 * Project Under Review onto the vendor only for the attempt that applies the
 * first submission. Immediate duplicates, post-decision replays, and replays
 * of an older submitted assessment return no product patch and must not
 * rewrite the vendor. Uses this attempt's current snapshot and patch.
 */
export function portalSubmissionProjectsVendor(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): boolean {
  if (portalSubmissionAlreadyRecorded(current)) return false;
  return portalSubmissionPatchApplied(patch);
}

export function bearerToken(req: Request): string {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

export async function requireVerifiedToken(
  req: Request,
  deps: Pick<EvidenceDeps, 'verifyIdToken'>
): Promise<DecodedIdToken> {
  const token = bearerToken(req);
  if (!token) throw new HttpError(401, 'Authentication required');
  try {
    return await deps.verifyIdToken(token);
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (code.includes('id-token-expired') || /expired/i.test(String(err))) {
      throw new HttpError(401, 'Token expired');
    }
    throw new HttpError(401, 'Invalid or expired token');
  }
}

/** Current version of the vendor's private link (0 when never re-addressed). */
export type PortalLinkVersionReader = (assessmentId: string) => Promise<number>;

export const livePortalLinkVersion: PortalLinkVersionReader = async (assessmentId) => {
  ensureAdmin();
  const snap = await getAdminDb().collection(PORTAL_LINK_COLLECTION).doc(assessmentId).get();
  return snap.exists ? storedPortalLinkVersion(snap.data()) : 0;
};

/**
 * A portal session is bound to one assessment and to the version of the link
 * it was opened with. After an administrator re-addresses the link, a session
 * opened with the earlier link is refused here (and in firestore.rules).
 */
export async function requirePortalAssessment(
  decoded: DecodedIdToken,
  assessmentId: string,
  readLinkVersion?: PortalLinkVersionReader,
): Promise<void> {
  const claim = decoded.portalAssessmentId;
  if (!claim || typeof claim !== 'string') {
    throw new HttpError(403, 'Portal session required');
  }
  if (claim !== assessmentId) {
    throw new HttpError(403, 'Portal session does not match this assessment');
  }
  if (readLinkVersion) {
    const raw = (decoded as { portalLinkVersion?: unknown }).portalLinkVersion;
    const sessionVersion = typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : 0;
    if (sessionVersion !== (await readLinkVersion(assessmentId))) {
      throw new HttpError(403, 'This link has been replaced. Use the newest link you were sent.');
    }
  }
}

export function parseDecisionOutcome(raw: unknown): DecisionOutcome {
  const outcome = String(raw || '');
  if (!(DECISION_OUTCOMES as readonly string[]).includes(outcome)) {
    throw new HttpError(400, 'Invalid decision outcome');
  }
  return outcome as DecisionOutcome;
}

const RESIDUAL_RISK_LEVELS: readonly RiskLevel[] = ['Critical', 'High', 'Medium', 'Low'];

export function parseResidualRiskLevel(raw: unknown): RiskLevel {
  const level = String(raw || '');
  if (!(RESIDUAL_RISK_LEVELS as readonly string[]).includes(level)) {
    throw new HttpError(400, 'Valid residualRiskLevel is required.');
  }
  return level as RiskLevel;
}

/**
 * Convert a serializable assessment patch into a Firestore `tx.update` payload.
 * `decisionNotes: null` becomes FieldValue.delete() so a prior remediate note is removed.
 * The API/local patch stays JSON-serializable and must not contain `undefined`.
 */
export function toFirestoreAssessmentUpdate(
  patch: Record<string, unknown>
): Record<string, unknown> {
  const update: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      throw new HttpError(500, `Firestore update must not contain undefined field "${key}"`);
    }
    if (
      value === null &&
      (key === 'decisionNotes' ||
        key === 'decidedBy' ||
        key === 'decidedByName' ||
        key === 'residualRiskLevel' ||
        key === 'remediationOwner' ||
        key === 'remediationDueAt')
    ) {
      update[key] = FieldValue.delete();
    } else {
      update[key] = value;
    }
  }
  return update;
}

export function isFirestoreDeleteSentinel(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { isEqual?: unknown }).isEqual === 'function' &&
    (value as FieldValue).isEqual(FieldValue.delete())
  );
}

/** Same merge rules as Admin `tx.update`: omitted keys stay; delete sentinels remove keys. */
export function applyFirestoreAssessmentUpdate(
  current: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const next = { ...current };
  const update = toFirestoreAssessmentUpdate(patch);
  for (const [key, value] of Object.entries(update)) {
    if (isFirestoreDeleteSentinel(value)) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next;
}

export async function requireOrgAssessmentAccess(
  decoded: DecodedIdToken,
  assessment: Record<string, unknown>,
  getUser: EvidenceDeps['getUser'],
  opts?: { adminOnly?: boolean }
): Promise<void> {
  if (decoded.portalAssessmentId) {
    throw new HttpError(403, 'Portal sessions cannot use organization evidence routes');
  }
  if (!decoded.uid) throw new HttpError(401, 'Authentication required');
  const user = await getUser(decoded.uid);
  if (!user) throw new HttpError(403, 'Organization membership required');
  const userOrg = String(user.organizationId || '');
  const assessOrg = String(assessment.organizationId || '');
  if (!userOrg || !assessOrg || userOrg !== assessOrg) {
    throw new HttpError(403, 'Cross-tenant access denied');
  }
  if (inviteSeatUnclaimed(user)) {
    throw new HttpError(403, INVITE_SEAT_UNCLAIMED_MESSAGE);
  }
  const role = String(user.role || 'member');
  if (role !== 'admin' && role !== 'member' && role !== 'owner') {
    throw new HttpError(403, 'Reviewer permission required');
  }
  if (opts?.adminOnly && role !== 'admin' && role !== 'owner') {
    throw new HttpError(403, 'Administrator permission required');
  }
}

/**
 * Same gate as `requireOrgAssessmentAccess`, for the routes partner staff may
 * use. Without the `X-Guardentra-Workspace` header (or when it names the
 * caller's own organization) it IS that gate, unchanged. With the header, the
 * caller must be assigned partner staff for exactly the organization that owns
 * this assessment; they act as a plain member. Returns the partner workspace,
 * or null for the home path. Never falls back to the home organization.
 */
export async function requireWorkspaceAssessmentAccess(
  req: Pick<Request, 'headers'>,
  decoded: DecodedIdToken,
  assessment: Record<string, unknown>,
  deps: Pick<EvidenceDeps, 'getUser' | 'resolveWorkspace'>,
): Promise<CallerWorkspace | null> {
  let requested: string;
  try {
    requested = requestedWorkspaceId(req as { headers?: Record<string, string | string[] | undefined> });
  } catch {
    throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
  }
  if (!requested) {
    await requireOrgAssessmentAccess(decoded, assessment, deps.getUser);
    return null;
  }
  if (decoded.portalAssessmentId) {
    throw new HttpError(403, 'Portal sessions cannot use organization evidence routes');
  }
  if (!decoded.uid) throw new HttpError(401, 'Authentication required');
  const user = await deps.getUser(decoded.uid);
  if (!user) throw new HttpError(403, 'Organization membership required');
  if (requested === String(user.organizationId || '')) {
    await requireOrgAssessmentAccess(decoded, assessment, async () => user);
    return null;
  }
  if (!deps.resolveWorkspace) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
  let workspace: CallerWorkspace;
  try {
    workspace = await deps.resolveWorkspace({
      uid: decoded.uid,
      user,
      requestedOrganizationId: requested,
    });
  } catch (err) {
    if (err instanceof WorkspaceRefusedError) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
    throw err;
  }
  const assessOrg = String(assessment.organizationId || '');
  if (workspace.via !== 'partner' || !assessOrg || workspace.organizationId !== assessOrg) {
    // Assigned to the named client, but this assessment belongs to someone else.
    throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
  }
  return workspace;
}

/**
 * Journals "partner staff opened an evidence file" in the client's audit
 * trail. The file is named by a short fingerprint of its path, not by the
 * path or file name, so the entry carries no vendor document title. Access is
 * read again in the same transaction, so a removed assignment writes nothing
 * and the caller gets no link.
 */
export async function recordPartnerEvidenceDownload(
  db: Firestore,
  args: {
    workspace: CallerWorkspace;
    actorId: string;
    assessmentId: string;
    storagePath: string;
    generation: string;
  },
  options: { now?: Date; enabled?: boolean } = {},
): Promise<void> {
  const { workspace, actorId, assessmentId, storagePath, generation } = args;
  if (workspace.via !== 'partner') return;
  const at = (options.now || new Date()).toISOString();
  const fileRef = materialAuditEventId([assessmentId, storagePath]).slice(4, 20);
  const eventId = materialAuditEventId([
    workspace.organizationId,
    'evidence.partner_download',
    assessmentId,
    storagePath,
    generation,
    actorId,
    at,
  ]);
  await db.runTransaction(async (tx) => {
    try {
      await assertWorkspaceStillAllowed(tx, db, actorId, workspace, options.enabled);
    } catch (err) {
      if (err instanceof WorkspaceRefusedError) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
      throw err;
    }
    const prepared = await prepareMaterialAuditIntent(tx, db, {
      eventId,
      tenantId: workspace.organizationId,
      eventType: 'evidence.partner_download',
      actorId,
      actorType: 'user',
      objectType: 'assessment',
      objectId: assessmentId,
      createdAt: at,
      payload: { fileRef, generation, ...actingAuditFields(workspace) },
    });
    commitPreparedMaterialAuditIntent(tx, prepared);
  });
}

type RunAssessmentTransaction = EvidenceDeps['runAssessmentTransaction'];

export async function executeAssessmentTransaction(
  db: Firestore,
  assessmentId: string,
  updater: Parameters<RunAssessmentTransaction>[1],
  auditIntentFactory?: Parameters<RunAssessmentTransaction>[2],
  skipProductWriteWhen?: Parameters<RunAssessmentTransaction>[3],
  prepareRelatedWrites?: Parameters<RunAssessmentTransaction>[4],
  hooks?: {
    afterAssessmentRead?: (attempt: number) => Promise<void>;
  },
): Promise<Record<string, unknown>> {
  const ref = db.collection('assessments').doc(assessmentId);
  let attempt = 0;
  return db.runTransaction(async (tx) => {
    attempt += 1;
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpError(404, 'Assessment not found');
    if (hooks?.afterAssessmentRead) await hooks.afterAssessmentRead(attempt);
    const current = (snap.data() || {}) as Record<string, unknown>;
    const patch = await updater(
      current,
      async () => {
        const review = await tx.get(db.collection('assessment_reviews').doc(assessmentId));
        return review.exists ? ((review.data() || {}) as Record<string, unknown>) : null;
      },
      async (path) => {
        const doc = await tx.get(db.doc(path));
        return doc.exists ? ((doc.data() || {}) as Record<string, unknown>) : null;
      },
    );

    const auditIntent = auditIntentFactory?.(current, patch) || null;
    const preparedAudit = auditIntent
      ? await prepareMaterialAuditIntent(tx, db, auditIntent)
      : null;
    const commitRelatedWrites = prepareRelatedWrites
      ? await prepareRelatedWrites(tx, db, current, patch)
      : undefined;
    const skipProductWrite = Boolean(skipProductWriteWhen?.(current, patch));

    const partitioned = partitionVendorAssessmentPatch(patch);
    if (!skipProductWrite) {
      tx.update(ref, toFirestoreAssessmentUpdate(partitioned.publicPatch));
    }
    if (partitioned.hasPrivate) {
      const organizationId = String(current.organizationId || '').trim();
      if (!organizationId) {
        throw new HttpError(500, 'Assessment organization is required for the reviewer record');
      }
      tx.set(
        db.collection('assessment_reviews').doc(assessmentId),
        {
          ...toFirestoreAssessmentUpdate(partitioned.privatePatch),
          organizationId,
        },
        { merge: true },
      );
    }
    commitRelatedWrites?.();
    if (preparedAudit) {
      commitPreparedMaterialAuditIntent(tx, preparedAudit);
    }
    return patch;
  });
}

/**
 * Records what the server found when it checked an uploaded object, and the
 * `evidence.registered` journal entry for it, in one transaction (#436 B4).
 */
export async function writeValidationTrustRecord(
  db: Firestore,
  assessmentId: string,
  storagePath: string,
  record: EvidenceTrustRecord,
  actorId?: string | null,
): Promise<EvidenceTrustRecord> {
  const ref = db.collection('assessments').doc(assessmentId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpError(404, 'Assessment not found');
    const data = snap.data() || {};
    if (data.portalOpen !== true) {
      throw new HttpError(403, 'Portal is closed');
    }
    const map = (data.evidenceTrustByStoragePath || {}) as EvidenceTrustMap;
    const existing = lookupTrustRecord(storagePath, map);
    const merged = mergeTrustMapEntry(map, storagePath, record);
    const key = encodeTrustMapKey(storagePath);
    const nextRecord = lookupTrustRecord(storagePath, merged);
    if (!nextRecord) throw new HttpError(500, 'Could not record evidence trust');
    if (!shouldReplaceTrustRecord(existing, record)) {
      return nextRecord;
    }
    // The journal entry and the trust record commit together, so a file
    // the server accepted or refused cannot be left without its entry.
    const tenantId = String(data.organizationId || '').trim();
    if (!tenantId) throw new HttpError(500, 'Assessment organization is required to record evidence');
    const preparedAudit = await prepareMaterialAuditIntent(
      tx,
      db,
      evidenceTrustAuditIntent({
        tenantId,
        assessmentId,
        storagePath,
        record: nextRecord,
        source: 'validation',
        actorId,
      }),
    );
    const args: unknown[] = [new FieldPath('evidenceTrustByStoragePath', key), nextRecord];
    for (const alias of trustMapAliasKeys(storagePath)) {
      if (alias !== key && alias in map && !(alias in merged)) {
        args.push(new FieldPath('evidenceTrustByStoragePath', alias), FieldValue.delete());
      }
    }
    tx.update(ref, ...(args as [FirebaseFirestore.FieldPath, unknown, ...unknown[]]));
    commitPreparedMaterialAuditIntent(tx, preparedAudit);
    return nextRecord;
  });
}

export function liveEvidenceDeps(): EvidenceDeps {
  return {
    async verifyIdToken(token) {
      ensureAdmin();
      return getAuth().verifyIdToken(token);
    },
    async getAssessment(assessmentId) {
      ensureAdmin();
      const snap = await getAdminDb().collection('assessments').doc(assessmentId).get();
      return snap.exists ? (snap.data() as Record<string, unknown>) : null;
    },
    getPortalLinkVersion: (assessmentId) => livePortalLinkVersion(assessmentId),
    async getUser(uid) {
      ensureAdmin();
      const snap = await getAdminDb().collection('users').doc(uid).get();
      return snap.exists ? (snap.data() as Record<string, unknown>) : null;
    },
    async resolveWorkspace(args) {
      ensureAdmin();
      return resolveCallerWorkspace({ ...args, ...firestoreWorkspaceLoaders(getAdminDb()) });
    },
    async recordPartnerDownload(args) {
      ensureAdmin();
      await recordPartnerEvidenceDownload(getAdminDb(), args);
    },
    async getStorageMetadata(storagePath) {
      const { getStorage } = await import('firebase-admin/storage');
      ensureAdmin();
      const bucket = getConfiguredStorageBucket(getStorage());
      const file = bucket.file(storagePath);
      const [exists] = await file.exists();
      if (!exists) return null;
      const [metadata] = await file.getMetadata();
      return metadata as StorageObjectMeta;
    },
    async clearDownloadToken(storagePath, generation) {
      const bound = authoritativeGeneration(generation);
      if (!bound) {
        throw new HttpError(409, 'Storage object generation is unavailable.');
      }
      const { getStorage } = await import('firebase-admin/storage');
      ensureAdmin();
      const bucket = getConfiguredStorageBucket(getStorage());
      const file = fileAtGeneration(bucket, storagePath, bound);
      await clearDownloadTokenAtGeneration(file, bound);
    },
    async writeTrustRecord(assessmentId, storagePath, record, actorId) {
      ensureAdmin();
      return writeValidationTrustRecord(getAdminDb(), assessmentId, storagePath, record, actorId);
    },
    async signReadUrl(storagePath, generation) {
      const bound = authoritativeGeneration(generation);
      if (!bound) {
        throw new HttpError(409, 'Storage object generation is unavailable.');
      }
      const { getStorage } = await import('firebase-admin/storage');
      ensureAdmin();
      const bucket = getConfiguredStorageBucket(getStorage());
      const file = fileAtGeneration(bucket, storagePath, bound);
      const [url] = await file.getSignedUrl({
        action: 'read',
        version: 'v4',
        expires: Date.now() + 5 * 60 * 1000,
      });
      return url;
    },
    async uploadsEnabled() {
      ensureAdmin();
      return readUploadsEnabled(getAdminDb());
    },
    async runAssessmentTransaction(
      assessmentId,
      updater,
      auditIntentFactory,
      skipProductWriteWhen,
      prepareRelatedWrites,
    ) {
      ensureAdmin();
      return executeAssessmentTransaction(
        getAdminDb(),
        assessmentId,
        updater,
        auditIntentFactory,
        skipProductWriteWhen,
        prepareRelatedWrites,
      );
    },
    reviewWorkflow: {
      enabled: () => reviewWorkflowEnabled(),
      async requestApproval(input, at) {
        ensureAdmin();
        const { storeApprovalRequest } = await import('./reviewWorkflow.ts');
        return storeApprovalRequest(getAdminDb(), input, at);
      },
    },
  };
}

function sendError(res: Response, err: unknown, fallback: string) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(fallback, err);
  res.status(500).json({ error: fallback });
}

/** Counts only: list entries with a storage path, and the questions that hold one. */
export function countStoredEvidence(evidenceByQuestion: unknown): {
  evidenceFileCount: number;
  evidenceQuestionCount: number;
} {
  let evidenceFileCount = 0;
  let evidenceQuestionCount = 0;
  if (evidenceByQuestion && typeof evidenceByQuestion === 'object' && !Array.isArray(evidenceByQuestion)) {
    for (const items of Object.values(evidenceByQuestion as Record<string, unknown>)) {
      if (!Array.isArray(items)) continue;
      const files = items.filter(
        (item) =>
          item && typeof item === 'object' && typeof (item as { storagePath?: unknown }).storagePath === 'string' &&
          Boolean((item as { storagePath: string }).storagePath),
      ).length;
      evidenceFileCount += files;
      if (files) evidenceQuestionCount += 1;
    }
  }
  return { evidenceFileCount, evidenceQuestionCount };
}

export async function handlePortalValidate(req: Request, res: Response, deps: EvidenceDeps) {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    const assessmentId = String(req.body?.assessmentId || '').trim();
    const storagePath = String(req.body?.storagePath || '').trim();
    if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
      res.status(400).json({ error: 'A valid assessmentId is required.' });
      return;
    }
    await requirePortalAssessment(decoded, assessmentId, deps.getPortalLinkVersion);
    // No-upload launch: an object that reached Storage before the switch went
    // off (or by any other route) is never accepted, trusted or scanned.
    if (!(await deps.uploadsEnabled())) {
      res.status(403).json({ error: UPLOADS_DISABLED_MESSAGE, code: UPLOADS_DISABLED_CODE });
      return;
    }
    if (!isPortalEvidencePath(assessmentId, storagePath)) {
      res.status(400).json({ error: 'storagePath must belong to this assessment.' });
      return;
    }

    const assessment = await deps.getAssessment(assessmentId);
    if (!assessment) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }
    if (assessment.portalOpen !== true) {
      res.status(403).json({ error: 'Portal is closed' });
      return;
    }

    const meta = await deps.getStorageMetadata(storagePath);
    if (!meta) {
      res.status(404).json({ error: 'Storage object not found.' });
      return;
    }

    const generation = authoritativeGeneration(meta.generation);
    if (!generation) {
      res.status(409).json({ error: 'Storage object generation is unavailable.' });
      return;
    }
    try {
      // Clears token metadata for this generation only. The upload-to-validate
      // interval, and any bearer URL already issued, stay outside this call.
      await deps.clearDownloadToken(storagePath, generation);
    } catch {
      console.error('[evidence] download token removal failed');
      res.status(503).json({
        error: 'Evidence could not be accepted until its download token is removed. Retry validation.',
      });
      return;
    }

    const contentType = String(meta.contentType || '');
    const sizeBytes = Number(meta.size) || 0;
    const validation = classifyStorageMetadata({ contentType, sizeBytes });
    const state = optionBRecordedState(validation);
    const record: EvidenceTrustRecord = {
      state,
      storagePath,
      contentType,
      sizeBytes,
      generation,
      updatedAt: new Date().toISOString(),
      validation: validation === 'validated' ? 'validated' : 'rejected',
    };
    const saved = await deps.writeTrustRecord(assessmentId, storagePath, record, decoded.uid);

    // Authoritative malware scan enqueue. Only for scan_pending —
    // metadata quarantine/failure already terminal for Option B validation.
    // In cloud_tasks mode, durable createTask MUST complete before HTTP 200.
    if (saved.state === 'scan_pending') {
      try {
        const { enqueuePortalEvidenceScan } = await import('./malwareScanner/scanObject.ts');
        await enqueuePortalEvidenceScan({
          assessmentId,
          storagePath,
          generation: saved.generation,
          organizationId:
            assessment.organizationId != null
              ? String(assessment.organizationId)
              : undefined,
        });
      } catch (err) {
        console.error('[evidence-scanner] enqueue failed', err);
        // Leave scan_pending fail-closed; client may retry evidence-validate.
        res.status(503).json({
          error: 'Evidence scan enqueue failed; retry validation.',
          state: saved.state,
          storagePath,
          validation: saved.validation,
        });
        return;
      }
    }

    res.json({
      state: saved.state,
      storagePath,
      validation: saved.validation,
    });
  } catch (err) {
    sendError(res, err, 'Could not validate evidence.');
  }
}

export async function handlePortalSubmit(req: Request, res: Response, deps: EvidenceDeps) {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    const assessmentId = String(req.body?.assessmentId || '').trim();
    if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
      res.status(400).json({ error: 'A valid assessmentId is required.' });
      return;
    }
    await requirePortalAssessment(decoded, assessmentId, deps.getPortalLinkVersion);

    const rawAnswers =
      req.body?.answers && typeof req.body.answers === 'object'
        ? (req.body.answers as Record<string, string | string[] | undefined>)
        : {};
    const rawComments =
      req.body?.comments && typeof req.body.comments === 'object'
        ? (req.body.comments as Record<string, string>)
        : {};
    const rawEvidence =
      req.body?.evidenceByQuestion && typeof req.body.evidenceByQuestion === 'object'
        ? (req.body.evidenceByQuestion as Record<string, unknown[]>)
        : {};
    const rawProposals =
      req.body?.answerProposals && typeof req.body.answerProposals === 'object'
        ? (req.body.answerProposals as Record<string, AnswerProposal>)
        : {};
    const rawAttestations =
      req.body?.attestations && typeof req.body.attestations === 'object'
        ? (req.body.attestations as PortalAttestations)
        : null;
    const attestedByName = String(rawAttestations?.attestedByName || '').trim();

    if (!attestationsComplete(rawAttestations) || !attestedByName) {
      res.status(400).json({
        error: 'Both attestations and attestedByName are required before submission.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    // No-upload launch: the client's evidence list is ignored and the stored
    // one is kept, so submit cannot attach file references while uploads are off.
    const uploadsOn = await deps.uploadsEnabled();

    const patch = await deps.runAssessmentTransaction(
      assessmentId,
      async (current) => {
        if (hasTerminalOrgDecision(current)) {
          throw new HttpError(409, 'A terminal decision already exists');
        }
        if (portalSubmissionAlreadyRecorded(current)) return {};
        if (current.portalOpen !== true) {
          throw new HttpError(403, 'Portal is closed');
        }

        const questions = Array.isArray(current.questions)
          ? (current.questions as PortalQuestion[])
          : [];
        if (!questions.length) {
          throw new HttpError(409, 'Assessment has no snapshotted questions');
        }

        const effectiveAnswers = effectiveAnswersForProgress(
          rawAnswers,
          rawProposals,
        );
        const missing = questions.filter(
          (question) => question.required && !isAnswered(effectiveAnswers[question.id]),
        );
        if (missing.length) {
          throw new HttpError(
            400,
            `Answer all required questions (${missing.length} remaining).`,
          );
        }

        const serverAttestations = {
          accuracy: true,
          authority: true,
          attestedAt: nowIso,
          attestedByName,
        };

        const { buildPortalSubmitPatch } = await import(
          '../../src/lib/vendor/assessmentLifecycle.ts'
        );
        const patch = buildPortalSubmitPatch({
          answers: effectiveAnswers,
          comments: rawComments,
          evidenceByQuestion: uploadsOn
            ? rawEvidence
            : ((current.evidenceByQuestion && typeof current.evidenceByQuestion === 'object'
              ? current.evidenceByQuestion
              : {}) as Record<string, unknown[]>),
          nowIso,
          attestations: serverAttestations,
          answerProposals: rawProposals,
        });
        const earlierSubmissions = submissionsBefore(current);
        return {
          ...patch,
          submittedSnapshot: {
            ...patch.submittedSnapshot,
            ...(earlierSubmissions.length ? { earlierSubmissions } : {}),
          },
        } as unknown as Record<string, unknown>;
      },
      (current, submitPatch) => {
        const tenantId = String(current.organizationId || '').trim();
        const vendorId = String(current.vendorId || '').trim();
        if (!tenantId || !vendorId) {
          throw new HttpError(
            500,
            'Assessment tenant/vendor binding is required for durable audit',
          );
        }

        // One audit entry per round: a submit after a "remediate" decision belongs
        // to that decision, not to the first sending.
        const cycleToken = String(
          (current.decisionOutcome === 'remediate' && current.decidedAt) ||
            current.correctionReopenedAt ||
            current.sentAt ||
            current.createdAt ||
            'initial',
        );
        const existingSnapshot =
          current.submittedSnapshot && typeof current.submittedSnapshot === 'object'
            ? (current.submittedSnapshot as Record<string, unknown>)
            : {};
        const submittedSnapshot =
          submitPatch.submittedSnapshot && typeof submitPatch.submittedSnapshot === 'object'
            ? (submitPatch.submittedSnapshot as Record<string, unknown>)
            : existingSnapshot;
        const submittedAt = String(
          submittedSnapshot.submittedAt || current.completedAt || nowIso,
        );
        const questions = Array.isArray(current.questions)
          ? (current.questions as PortalQuestion[])
          : [];

        return {
          eventId: materialAuditEventId([
            tenantId,
            'assessment.submitted',
            assessmentId,
            cycleToken,
          ]),
          tenantId,
          eventType: 'assessment.submitted',
          actorId: decoded.uid,
          actorType: 'portal',
          objectType: 'assessment',
          objectId: assessmentId,
          createdAt: submittedAt,
          payload: {
            vendorId,
            questionCount: questions.length,
            attestedByNamePresent: true,
            // How many files the submission holds, as saved with it.
            ...countStoredEvidence(submitPatch.evidenceByQuestion ?? current.evidenceByQuestion),
          },
        };
      },
      (current) => portalSubmissionAlreadyRecorded(current),
      async (tx, db, current, patch) => {
        const tenantId = String(current.organizationId || '').trim();
        const vendorId = String(current.vendorId || '').trim();
        if (!tenantId || !vendorId) {
          throw new HttpError(
            500,
            'Assessment tenant/vendor binding is required for vendor projection',
          );
        }

        const vendorRef = db.collection('vendors').doc(vendorId);
        const vendorSnap = await tx.get(vendorRef);
        if (!vendorSnap.exists) {
          throw new HttpError(409, 'Assessment vendor no longer exists');
        }
        const vendor = vendorSnap.data() || {};
        if (String(vendor.organizationId || '') !== tenantId) {
          throw new HttpError(403, 'Assessment vendor tenant binding is invalid');
        }

        const projectVendor = portalSubmissionProjectsVendor(current, patch);
        return () => {
          if (!projectVendor) return;
          tx.set(
            vendorRef,
            { assessmentStatus: 'Under Review', updatedAt: nowIso },
            { merge: true },
          );
        };
      },
    );

    res.json({
      ok: true,
      deduplicated: !portalSubmissionPatchApplied(patch),
      patch: withoutEarlierSubmissions(patch),
    });
  } catch (err) {
    sendError(res, err, 'Could not submit assessment.');
  }
}

function authorizedDownloadGeneration(
  res: Response,
  meta: StorageObjectMeta,
): string | null {
  const generation = authoritativeGeneration(meta.generation);
  if (!generation) {
    res.status(409).json({ error: 'Storage object generation is unavailable.' });
    return null;
  }
  return generation;
}

export async function handleEvidenceDownload(
  req: Request,
  res: Response,
  deps: EvidenceDeps,
  kind: 'portal' | 'org'
) {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    const assessmentId = String(req.query.assessmentId || req.body?.assessmentId || '').trim();
    const storagePath = String(req.query.storagePath || req.body?.storagePath || '').trim();
    if (!assessmentId || !isPortalEvidencePath(assessmentId, storagePath)) {
      res.status(400).json({ error: 'A valid assessment evidence path is required.' });
      return;
    }
    const assessment = await deps.getAssessment(assessmentId);
    if (!assessment) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }

    let acting: CallerWorkspace | null = null;
    if (kind === 'portal') {
      await requirePortalAssessment(decoded, assessmentId, deps.getPortalLinkVersion);
      if (assessment.portalOpen !== true) {
        res.status(403).json({ error: 'Portal is closed' });
        return;
      }
    } else {
      acting = await requireWorkspaceAssessmentAccess(req, decoded, assessment, deps);
    }

    const meta = await deps.getStorageMetadata(storagePath);
    if (!meta) {
      res.status(404).json({ error: 'Storage object not found.' });
      return;
    }

    const generation = authorizedDownloadGeneration(res, meta);
    if (!generation) return;

    if (kind === 'portal') {
      // Fail closed (#124 prod smoke finding F1): a vendor gets a signed URL back
      // only for bytes the scanner recorded as clean at this exact generation.
      // Pending, validated, failed, quarantined or stale-generation uploads are
      // refused, so unscanned bytes are never served back out of the bucket.
      const trust = lookupTrustRecord(
        storagePath,
        assessment.evidenceTrustByStoragePath as EvidenceTrustMap
      );
      if (trust?.state === 'quarantined' && String(trust.generation ?? '') === generation) {
        res.status(403).json({ error: 'This file was quarantined by the malware scanner.' });
        return;
      }
      if (!reviewerTrustMatchesObject({ trust, storagePath, generation })) {
        res.status(403).json({
          error: 'This file can be downloaded once the malware scan marks it clean.',
        });
        return;
      }
    }

    if (kind === 'org') {
      const trust = lookupTrustRecord(
        storagePath,
        assessment.evidenceTrustByStoragePath as EvidenceTrustMap
      );
      if (
        !reviewerTrustMatchesObject({
          trust,
          storagePath,
          generation,
        })
      ) {
        res.status(403).json({
          error: 'Reviewer download requires an authoritative clean evidence record.',
        });
        return;
      }
    }

    if (acting) {
      // A person from another company is about to open this client's file:
      // the client's trail gets the entry first, or there is no link.
      if (!deps.recordPartnerDownload) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
      await deps.recordPartnerDownload({
        workspace: acting,
        actorId: decoded.uid,
        assessmentId,
        storagePath,
        generation,
      });
    }

    const url = await deps.signReadUrl(storagePath, generation);
    res.json({ url, expiresInSec: 300, storagePath, kind });
  } catch (err) {
    sendError(res, err, 'Could not authorize download.');
  }
}

export async function handleOrgAttachmentDownload(req: Request, res: Response, deps: EvidenceDeps) {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId) {
      throw new HttpError(403, 'Portal sessions cannot use organization evidence routes');
    }
    const orgId = String(req.query.orgId || req.body?.orgId || '').trim();
    const vendorId = String(req.query.vendorId || req.body?.vendorId || '').trim();
    const storagePath = String(req.query.storagePath || req.body?.storagePath || '').trim();
    if (!orgId || !vendorId || !isOrgAttachmentPath(orgId, vendorId, storagePath)) {
      res.status(400).json({ error: 'A valid organization attachment path is required.' });
      return;
    }
    const user = await deps.getUser(decoded.uid);
    if (!user) throw new HttpError(403, 'Organization membership required');
    const userOrg = String(user.organizationId || '');
    if (!userOrg || userOrg !== orgId) {
      throw new HttpError(403, 'Cross-tenant access denied');
    }
    if (inviteSeatUnclaimed(user)) {
      throw new HttpError(403, INVITE_SEAT_UNCLAIMED_MESSAGE);
    }
    const meta = await deps.getStorageMetadata(storagePath);
    if (!meta) {
      res.status(404).json({ error: 'Storage object not found.' });
      return;
    }
    const generation = authorizedDownloadGeneration(res, meta);
    if (!generation) return;
    const url = await deps.signReadUrl(storagePath, generation);
    res.json({ url, expiresInSec: 300, storagePath });
  } catch (err) {
    sendError(res, err, 'Could not authorize download.');
  }
}

export async function handleOrgDecision(req: Request, res: Response, deps: EvidenceDeps) {
  try {
    // Authenticate before parsing the body (#124 acceptance finding 4): an
    // unauthenticated caller with an incomplete body got 400 (and a hint about
    // the expected fields) instead of 401.
    const decoded = await requireVerifiedToken(req, deps);
    const assessmentId = String(req.body?.assessmentId || '').trim();
    const outcome = parseDecisionOutcome(req.body?.outcome);
    const decisionNotes = String(req.body?.decisionNotes || '');
    const remediationOwner = String(req.body?.remediationOwner || '').trim();
    const remediationDueAt = normalizeRemediationDueAt(String(req.body?.remediationDueAt || ''));
    const residualRiskLevel = parseResidualRiskLevel(req.body?.residualRiskLevel);
    if (!assessmentId) {
      res.status(400).json({ error: 'assessmentId is required.' });
      return;
    }
    if (decisionRequiresNotes(outcome) && !decisionNotes.trim()) {
      res.status(400).json({ error: 'Decision notes are required for this outcome.' });
      return;
    }
    if (decisionRequiresRemediationPlan(outcome) && !remediationOwner) {
      res.status(400).json({ error: 'Remediation owner is required for this outcome.' });
      return;
    }
    if (decisionRequiresRemediationPlan(outcome) && !remediationDueAt) {
      res.status(400).json({ error: 'Valid remediation due date is required for this outcome.' });
      return;
    }

    const {
      APPROVAL_NEEDS_ANSWERS,
      APPROVAL_NEEDS_QUESTIONS,
      APPROVAL_UNLINKED_EVIDENCE,
      APPROVAL_UNVERIFIED_EVIDENCE,
      checkApproval,
      listAssessmentExceptions,
      summarizeDecisionFlags,
    } = await import('../../src/lib/vendor/assessmentExceptions.ts');
    let approvalBasis: 'answers_only' | undefined;
    // The answers that were flagged when the decision was taken, as the server
    // sees them. They go into the decision's audit entry, so the record of
    // what the reviewer decided over does not depend on the browser.
    let flagged: import('../../src/lib/vendor/assessmentExceptions.ts').DecisionFlagSummary = { flaggedQuestionCount: 0, noFileQuestionCount: 0, flagCounts: {} };
    // The residual risk of the decision this one replaces in the same review round.
    let previousResidualRiskLevel: string | null = null;
    const { buildOrgDecisionPatch, buildVendorDecisionProjection, hasTerminalOrgDecision, recordedDecisionOutcome } =
      await import('../../src/lib/vendor/assessmentLifecycle.ts');

    let acting: CallerWorkspace | null = null;
    // The workspace's own review workflow (#530). Null while the feature is off:
    // then nothing below reads, refuses or writes anything it did not before.
    const workflowOn = deps.reviewWorkflow?.enabled() === true;
    const workflowLib = workflowOn ? await import('./reviewWorkflow.ts') : null;
    let workflowGate: import('./reviewWorkflow.ts').OrgDecisionGate | null = null;
    const patch = await deps.runAssessmentTransaction(
      assessmentId,
      async (current, readReview, readDoc) => {
      // Checked inside the transaction callback, so access (own member or
      // assigned partner staff) is read again on every attempt.
      acting = await requireWorkspaceAssessmentAccess(req, decoded, current, deps);
      if (hasTerminalOrgDecision(current)) {
        throw new HttpError(409, 'A terminal decision already exists');
      }
      // #124: the review UI already refuses this through canSignOffAssessment.
      // Reuse that rule here so an untouched assessment cannot be decided by
      // calling the API directly. Do not tighten this to submitted-only.
      if (
        !canSignOffAssessment({
          status: typeof current.status === 'string' ? current.status : undefined,
          progressPct: typeof current.progressPct === 'number' ? current.progressPct : undefined,
          progress: typeof current.progress === 'number' ? current.progress : undefined,
        })
      ) {
        throw new HttpError(409, 'Assessment has not been started and cannot be decided yet.');
      }
      if ((outcome === 'approved' || outcome === 'conditional') && hasUnsentCorrection(current)) {
        throw new HttpError(
          409,
          'The vendor is correcting the answers and has not submitted them again yet. Wait for the new submission, or reject.',
        );
      }
      const questions = Array.isArray(current.questions) ? current.questions : [];
      // Drafts saved while uploads are off carry no evidence map. Here that means
      // "no files", never "evidence not tracked" (#304 third finding).
      const evidenceByQuestion = (current.evidenceByQuestion ?? {}) as Record<string, unknown[]>;
      const exceptions = listAssessmentExceptions({
        questions: questions as {
          id: string;
          category?: string;
          question?: string;
          required?: boolean;
        }[],
        answers: current.answers as Record<string, string | string[]>,
        evidenceByQuestion,
        evidenceTrustByStoragePath: current.evidenceTrustByStoragePath as EvidenceTrustMap,
      });
      flagged = summarizeDecisionFlags({
        exceptions,
        questions: questions as { id?: string }[],
        evidenceByQuestion,
        evidenceTrustByStoragePath: current.evidenceTrustByStoragePath as EvidenceTrustMap,
      });
      const approval =
        outcome === 'approved'
          ? checkApproval({
              exceptions,
              questions: questions as { id?: string }[],
              evidenceByQuestion,
              evidenceTrustByStoragePath: current.evidenceTrustByStoragePath as EvidenceTrustMap,
            })
          : undefined;
      if (approval?.block === 'no_questions') throw new HttpError(409, APPROVAL_NEEDS_QUESTIONS);
      if (approval?.block === 'unanswered') throw new HttpError(409, APPROVAL_NEEDS_ANSWERS);
      if (approval?.block === 'unverified_evidence') throw new HttpError(409, APPROVAL_UNVERIFIED_EVIDENCE);
      if (approval?.block === 'unlinked_evidence') throw new HttpError(409, APPROVAL_UNLINKED_EVIDENCE);
      if (approval?.block) {
        throw new HttpError(
          409,
          'A file on a required question is quarantined, failed its malware scan, is still waiting for one, or has an unreadable entry. Approval is blocked.'
        );
      }
      approvalBasis = approval?.basis;
      if (outcome === 'approved') {
        const satisfying = requiredSatisfyingEvidenceItems({
          questions,
          evidenceByQuestion: current.evidenceByQuestion as Record<string, unknown[]>,
          evidenceTrustByStoragePath: current.evidenceTrustByStoragePath as EvidenceTrustMap,
        });
        for (const item of satisfying) {
          const storagePath = String(item.storagePath || '').trim();
          if (!storagePath) {
            throw new HttpError(
              409,
              'Required evidence is missing a storage path. Approval is blocked.'
            );
          }
          const meta = await deps.getStorageMetadata(storagePath);
          const trust = lookupTrustRecord(
            storagePath,
            current.evidenceTrustByStoragePath as EvidenceTrustMap
          );
          if (
            !meta ||
            meta.generation == null ||
            String(meta.generation) === '' ||
            !reviewerTrustMatchesObject({
              trust,
              storagePath,
              generation: meta.generation,
            })
          ) {
            throw new HttpError(
              409,
              'Required evidence does not match the current Storage object generation. Approval is blocked.'
            );
          }
        }
      }
      const decisionPatch = buildOrgDecisionPatch({
        outcome,
        decidedBy: decoded.uid,
        // A partner person's email address is never written into the client's
        // data: their name when it is not an address, or a neutral label.
        decidedByName: acting
          ? partnerPersonLabel(decoded.name)
          : decoded.name || decoded.email || undefined,
        decisionNotes,
        remediationOwner,
        remediationDueAt: remediationDueAt || undefined,
        residualRiskLevel,
        approvalBasis,
      }) as unknown as Record<string, unknown>;
      // "Remediate" may be decided again while it stands, to change the plan.
      previousResidualRiskLevel = null;
      if (recordedDecisionOutcome(current) === outcome) {
        const standing = (await readReview?.()) ?? null;
        previousResidualRiskLevel = typeof standing?.residualRiskLevel === 'string' ? standing.residualRiskLevel : null;
        const unchanged =
          standing !== null &&
          standing.decidedBy === decisionPatch.decidedBy &&
          standing.residualRiskLevel === decisionPatch.residualRiskLevel &&
          (standing.remediationOwner ?? null) === (decisionPatch.remediationOwner ?? null) &&
          (standing.decisionNotes ?? null) === (decisionPatch.decisionNotes ?? null) &&
          (current.remediationDueAt ?? null) === (decisionPatch.remediationDueAt ?? null);
        // A retry of the same request: already saved and recorded.
        if (unchanged) throw new SameDecisionAgain({ ...decisionPatch, decidedAt: current.decidedAt, status: current.status });
      }
      // Last, so a first approval is only ever kept for a decision that passed every check above.
      workflowGate = null;
      if (workflowLib) {
        // Without a way to read the rules in this transaction the decision is refused, not waved through.
        if (!readDoc) throw new HttpError(500, 'Could not record decision.');
        const gated = await workflowLib.gateOrgDecision({
          readDoc,
          assessmentId,
          assessment: current,
          outcome,
          residualRiskLevel,
          remediationOwner,
          remediationDueAt: remediationDueAt || '',
          callerUid: decoded.uid,
          actingAsPartner: acting !== null,
        });
        if (gated.gate.kind === 'refused') throw new HttpError(403, gated.gate.message);
        if (gated.gate.kind === 'not_yet') throw new HttpError(409, gated.gate.message);
        if (gated.gate.kind === 'request') {
          throw new workflowLib.NeedsSecondApproval({
            assessmentId,
            cycleToken: gated.cycleToken,
            workflowVersion: gated.workflowVersion,
            outcome,
            residualRiskLevel,
            decisionNotes: decisionNotes.trim(),
            remediationOwner,
            remediationDueAt: remediationDueAt || '',
            requestedBy: decoded.uid,
            requestedByName: String(decisionPatch.decidedByName || '').slice(0, 120),
            acting,
          });
        }
        workflowGate = gated;
      }
      // Sending it back again while the vendor is working must not stop their draft
      // from saving: firestore.rules saves drafts only while it is "In Progress".
      return outcome === 'remediate' && current.portalOpen === true && current.status === 'In Progress'
        ? { ...decisionPatch, status: 'In Progress' }
        : decisionPatch;
      },
      (current, decisionPatch) => {
        const tenantId = String(current.organizationId || '').trim();
        if (!tenantId) {
          throw new HttpError(500, 'Assessment organization is required for durable audit');
        }
        const submittedSnapshot =
          current.submittedSnapshot && typeof current.submittedSnapshot === 'object'
            ? (current.submittedSnapshot as Record<string, unknown>)
            : {};
        const cycleToken = String(
          submittedSnapshot.submittedAt ||
            current.correctionReopenedAt ||
            current.completedAt ||
            current.createdAt ||
            'initial',
        );
        const eventId = materialAuditEventId([
          tenantId,
          'decision.finalized',
          assessmentId,
          cycleToken,
          outcome,
          // Every change of a standing decision is its own entry, also a change back.
          ...(recordedDecisionOutcome(current) === outcome ? [String(current.decidedAt), String(decisionPatch.decidedAt)] : []),
        ]);

        return {
          eventId,
          tenantId,
          eventType: 'decision.finalized',
          actorId: decoded.uid,
          actorType: 'user',
          objectType: 'assessment',
          objectId: assessmentId,
          payload: {
            outcome,
            closesPortal: decisionPatch.portalOpen === false,
            residualRiskLevel,
            ...(previousResidualRiskLevel ? { previousResidualRiskLevel } : {}),
            remediationRequired: decisionRequiresRemediationPlan(outcome),
            remediationOwnerPresent: Boolean(remediationOwner),
            remediationDueAt: remediationDueAt || null,
            hasNotes: Boolean(decisionNotes.trim()),
            approvalBasis: decisionPatch.approvalBasis === 'answers_only' ? 'answers_only' : null,
            // Counts only: question ids, question text and answers stay on the assessment.
            ...flagged,
            ...(acting ? actingAuditFields(acting) : {}),
            // Second approval (#530): who approved first, and under which version of the rules.
            ...(workflowGate?.gate.kind === 'record' && workflowGate.gate.confirms && workflowGate.standing
              ? {
                  secondApproval: true,
                  firstApprovedBy: workflowGate.standing.requestedBy,
                  firstApprovedAt: workflowGate.standing.requestedAt,
                  workflowVersion: workflowGate.workflowVersion,
                  // The second person may word the notes differently; the journal says when they did.
                  notesDifferFromFirstApproval: workflowGate.standing.decisionNotes !== decisionNotes.trim(),
                }
              : {}),
            // A first approval was waiting and this decision is not its confirmation: the journal
            // keeps what had been asked, since the waiting approval itself is closed with it.
            ...(workflowGate?.standing?.status === 'pending' && !(workflowGate.gate.kind === 'record' && workflowGate.gate.confirms)
              ? {
                  closedWaitingApproval: {
                    requestedBy: workflowGate.standing.requestedBy,
                    requestedAt: workflowGate.standing.requestedAt,
                    outcome: workflowGate.standing.outcome,
                    residualRiskLevel: workflowGate.standing.residualRiskLevel,
                  },
                }
              : {}),
          },
        };
      },
      undefined,
      async (tx, db, current, decisionPatch) => {
        // A first approval on file is settled with the decision, in the same transaction:
        // confirmed by this second person, or closed because something else was decided.
        const standingApproval = workflowGate?.standing?.status === 'pending' ? workflowGate.standing : null;
        const confirmsApproval = workflowGate?.gate.kind === 'record' && workflowGate.gate.confirms;
        const settleApproval =
          standingApproval && workflowLib
            ? () => {
                tx.set(
                  db.doc(workflowLib.approvalPath(assessmentId)),
                  confirmsApproval
                    ? {
                        status: 'confirmed',
                        confirmedBy: decoded.uid,
                        confirmedByName: String(decisionPatch.decidedByName || '').slice(0, 120),
                        confirmedAt: String(decisionPatch.decidedAt || ''),
                      }
                    : { status: 'closed' },
                  { merge: true },
                );
              }
            : null;
        // Partner staff: profile, membership and link are read again in this
        // transaction, so access taken away meanwhile stops the decision.
        if (acting) {
          try {
            await assertWorkspaceStillAllowed(tx, db, decoded.uid, acting);
          } catch (err) {
            if (err instanceof WorkspaceRefusedError) throw new HttpError(403, WORKSPACE_REFUSED_MESSAGE);
            throw err;
          }
        }
        // Vendor projection (#124 findings 7–8) commits atomically with the decision.
        // A missing or foreign vendor never blocks the decision; it is simply not projected.
        const tenantId = String(current.organizationId || '').trim();
        const vendorId = String(current.vendorId || '').trim();
        if (!tenantId || !vendorId) return settleApproval || undefined;
        const vendorRef = db.collection('vendors').doc(vendorId);
        const vendorSnap = await tx.get(vendorRef);
        if (!vendorSnap.exists) return settleApproval || undefined;
        if (String(vendorSnap.data()?.organizationId || '') !== tenantId) return settleApproval || undefined;
        const projection = buildVendorDecisionProjection({
          outcome,
          residualRiskLevel,
          decidedAt: String(decisionPatch.decidedAt || new Date().toISOString()),
          remediationDueAt: remediationDueAt || null,
        });
        return () => {
          tx.set(vendorRef, projection, { merge: true });
          settleApproval?.();
        };
      },
    );

    res.json({ ok: true, patch });
  } catch (err) {
    // Nothing was recorded: the workflow asks for a second person. Keep this as the first approval.
    if (err && typeof err === 'object' && (err as { name?: unknown }).name === 'NeedsSecondApproval' && deps.reviewWorkflow) {
      try {
        const { approvalView } = await import('./reviewWorkflow.ts');
        const request = (err as unknown as import('./reviewWorkflow.ts').NeedsSecondApproval).request;
        const approval = await deps.reviewWorkflow.requestApproval(request, new Date().toISOString());
        res.status(202).json({ ok: true, pending: true, approval: approvalView(approval, request.requestedBy) });
      } catch (inner) {
        sendError(res, inner, 'Could not record decision.');
      }
      return;
    }
    if (err instanceof SameDecisionAgain) {
      res.json({ ok: true, patch: err.patch });
      return;
    }
    sendError(res, err, 'Could not record decision.');
  }
}

export async function handleArchiveEmptyAssessment(req: Request, res: Response, deps: EvidenceDeps) {
  try {
    const assessmentId = String(req.body?.assessmentId || '').trim();
    const reason = String(req.body?.reason || '');
    const decoded = await requireVerifiedToken(req, deps);
    if (!assessmentId) {
      res.status(400).json({ error: 'assessmentId is required.' });
      return;
    }
    const { buildArchiveEmptyAssessmentPatch, hasEmptyQuestionSnapshot } = await import(
      '../../src/lib/vendor/emptyAssessmentRecovery.ts'
    );

    const patch = await deps.runAssessmentTransaction(assessmentId, async (current) => {
      await requireOrgAssessmentAccess(decoded, current, deps.getUser, { adminOnly: true });
      const { hasTerminalOrgDecision } = await import('../../src/lib/vendor/assessmentLifecycle.ts');
      if (hasTerminalOrgDecision(current)) {
        throw new HttpError(409, 'A terminal decision already exists');
      }
      if (!hasEmptyQuestionSnapshot(current)) {
        throw new HttpError(409, 'Assessment already has snapshotted questions');
      }
      return buildArchiveEmptyAssessmentPatch({
        reason,
        archivedBy: decoded.uid,
      }) as unknown as Record<string, unknown>;
    },
    // Archiving closes the assessment for good, so it is recorded in the same
    // transaction. One assessment can be archived once (a terminal decision is
    // refused above), so the id needs no timestamp and a retry adds nothing.
    (current, archivePatch) => {
      const tenantId = String(current.organizationId || '').trim();
      if (!tenantId) {
        throw new HttpError(500, 'Assessment organization is required for durable audit');
      }
      return {
        eventId: materialAuditEventId([tenantId, 'assessment.archived', assessmentId]),
        tenantId,
        eventType: 'assessment.archived',
        actorId: decoded.uid,
        actorType: 'user',
        objectType: 'assessment',
        objectId: assessmentId,
        createdAt: typeof archivePatch.archivedAt === 'string' ? archivePatch.archivedAt : undefined,
        payload: {
          vendorId: typeof current.vendorId === 'string' ? current.vendorId : null,
          previousStatus: typeof current.status === 'string' ? current.status : null,
          // The typed reason stays on the assessment; the record notes that one was given.
          hasReason: Boolean(String(archivePatch.archiveReason || '').trim()),
          emptyQuestionSnapshot: true,
        },
      };
    });

    res.json({ ok: true, patch });
  } catch (err) {
    sendError(res, err, 'Could not archive assessment.');
  }
}

export async function authorizePortalAi(
  decoded: DecodedIdToken,
  assessmentId: string,
  readLinkVersion?: PortalLinkVersionReader,
): Promise<void> {
  await requirePortalAssessment(decoded, assessmentId, readLinkVersion);
}

export function trustedNamesForAi(
  requested: string[],
  evidenceByQuestion: Record<string, unknown[]> | undefined,
  map: EvidenceTrustMap | undefined
): string[] {
  const allItems = Object.values(evidenceByQuestion || {}).flat();
  const trusted = new Set(trustedEvidenceFileNames(allItems, map));
  return requested.filter((name) => trusted.has(name));
}

export { lookupTrustRecord, encodeTrustMapKey };
