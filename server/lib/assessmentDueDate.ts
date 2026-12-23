/**
 * Changing the due date of a questionnaire that is still with the vendor (#436 B1).
 *
 * The due date decides when the vendor is reminded and when the customer sees
 * "overdue", so the change is made here and recorded in the audit journal in
 * the same transaction. A member of the workspace may move the date while the
 * vendor still owes the first answer; once the vendor has submitted, or a
 * decision exists, the date is history and stays as it was.
 *
 * Known gap, tracked on #436 for the rules change of the B4 lane: firestore.rules
 * does not yet stop a workspace browser from writing `dueAt`, `dueRevision` or
 * `lastReminderKind` directly. This route never trusts the revision for its
 * own record (see the conflict check below).
 *
 * Each change raises `dueRevision`. The reminder worker and the "new due date"
 * email put that number in their queue ids, so reminders for the new date are
 * not dropped as duplicates of the ones sent for the old date.
 *
 * This route does not send email. The browser asks for the
 * `assessment_due_changed` notification afterwards, through the same checked
 * path as every other vendor email.
 */
import type { Request, Response } from 'express';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from './adminDb.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import {
  actingAuditFields,
  assertWorkspaceStillAllowed,
  firestoreWorkspaceLoaders,
  requestedWorkspaceId,
  resolveCallerWorkspace,
  WorkspaceRefusedError,
} from './partner/callerWorkspace.ts';

/** Furthest ahead a due date may be set. */
export const MAX_DUE_DAYS_AHEAD = 365;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export type AssessmentDueDateDeps = {
  db?: Firestore;
  verifyIdToken?: (token: string) => Promise<DecodedIdToken>;
  now?: () => Date;
  partnerWorkspacesEnabled?: () => boolean;
  /** Value written to clear a field; replaced in tests that use a plain-object store. */
  deleteField?: () => unknown;
};

export class AssessmentDueDateError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AssessmentDueDateError';
  }
}

/** The stored instant for a calendar due day: noon UTC, the same day everywhere it is shown. */
export function dueAtForDay(day: string): string {
  return `${day}T12:00:00.000Z`;
}

/** The first day a due date can be moved to: tomorrow on the UTC calendar. */
export function earliestDueDay(now: Date): string {
  return new Date(Date.parse(dueAtForDay(now.toISOString().slice(0, 10))) + DAY_MS).toISOString().slice(0, 10);
}

/**
 * A real calendar day, from tomorrow (UTC) to a year ahead.
 * Returns the day unchanged or throws with the reason shown to the user.
 */
export function parseNewDueDay(value: unknown, now: Date): string {
  const day = typeof value === 'string' ? value.trim() : '';
  if (!DAY_RE.test(day)) {
    throw new AssessmentDueDateError(400, 'due_date_invalid', 'Choose a due date.');
  }
  const ms = Date.parse(dueAtForDay(day));
  // Date.parse accepts 2026-02-31 in some engines by rolling over; a real day survives the round trip.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day) {
    throw new AssessmentDueDateError(400, 'due_date_invalid', 'Choose a due date.');
  }
  // Tomorrow (UTC) at the earliest. The stored moment is noon UTC, so "today"
  // could already be past, and the vendor would get "new due date" and "due
  // today" within minutes of each other.
  const today = now.toISOString().slice(0, 10);
  const earliest = earliestDueDay(now);
  if (day < earliest) {
    throw new AssessmentDueDateError(
      400,
      'due_date_past',
      day < today ? 'The new due date cannot be in the past.' : `The earliest new due date is ${earliest}.`,
    );
  }
  const latest = new Date(Date.parse(dueAtForDay(today)) + MAX_DUE_DAYS_AHEAD * DAY_MS).toISOString().slice(0, 10);
  if (day > latest) {
    throw new AssessmentDueDateError(400, 'due_date_too_far', 'Choose a due date within the next 12 months.');
  }
  return day;
}

type AssessmentFields = Record<string, unknown>;

/** Why the due date of this assessment can no longer move, or null while it can. */
export function dueDateLockedReason(assessment: AssessmentFields): string | null {
  const status = typeof assessment.status === 'string' ? assessment.status : '';
  if (
    status === 'Completed' ||
    assessment.completedAt ||
    assessment.decidedAt ||
    assessment.decisionOutcome
  ) {
    return 'This assessment is closed, so its due date can no longer change.';
  }
  if (status === 'Under Review' || assessment.submittedAt) {
    return 'The vendor has already submitted this assessment, so its due date can no longer change.';
  }
  if (assessment.archivedAt || status === 'Archived') {
    return 'This assessment is archived, so its due date can no longer change.';
  }
  return null;
}

function storedDueDay(assessment: AssessmentFields): string | null {
  if (typeof assessment.dueDate === 'string' && DAY_RE.test(assessment.dueDate.trim())) {
    return assessment.dueDate.trim();
  }
  if (typeof assessment.dueAt === 'string') {
    const ms = Date.parse(assessment.dueAt);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString().slice(0, 10);
  }
  return null;
}

export function storedDueRevision(assessment: AssessmentFields | null | undefined): number {
  const n = assessment?.dueRevision;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
}

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof AssessmentDueDateError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof WorkspaceRefusedError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error('[assessment-due-date] failed', err);
  res.status(500).json({ error: 'The due date could not be changed.' });
}

/** Same answer for "does not exist" and "belongs to someone else", so ids are not confirmed. */
function notFound(): AssessmentDueDateError {
  return new AssessmentDueDateError(404, 'assessment_not_found', 'Assessment not found.');
}

/** POST /api/org/assessment-due-date  { assessmentId, dueDate: 'YYYY-MM-DD' } */
export async function handleAssessmentDueDate(
  req: Request,
  res: Response,
  deps: AssessmentDueDateDeps = {},
): Promise<void> {
  try {
    const token = bearer(req);
    if (!token) throw new AssessmentDueDateError(401, 'auth_required', 'Authentication required.');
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
      throw new AssessmentDueDateError(401, 'auth_required', 'Invalid or expired session.');
    }
    if (!decoded.uid || decoded.portalAssessmentId) {
      throw new AssessmentDueDateError(403, 'org_session_required', 'Organization session required.');
    }

    const assessmentId = String(req.body?.assessmentId || '').trim();
    if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
      throw new AssessmentDueDateError(400, 'assessment_id_invalid', 'A valid assessmentId is required.');
    }
    const now = deps.now || (() => new Date());
    const requestedAt = now();
    const dueDay = parseNewDueDay(req.body?.dueDate, requestedAt);

    const db =
      deps.db ||
      (() => {
        ensureAdmin();
        return getAdminDb();
      })();
    const deleteField = deps.deleteField || (() => FieldValue.delete());

    const userRef = db.collection('users').doc(decoded.uid);
    const userSnap = await userRef.get();
    const userData = userSnap.exists ? userSnap.data() || {} : null;
    const homeOrganizationId = String(userData?.organizationId || '').trim();
    if (!userData || !homeOrganizationId) {
      throw new AssessmentDueDateError(403, 'membership_required', 'Organization membership required.');
    }
    const partnerEnabled = deps.partnerWorkspacesEnabled ? deps.partnerWorkspacesEnabled() : undefined;
    const workspace = await resolveCallerWorkspace({
      uid: decoded.uid,
      user: userData,
      requestedOrganizationId: requestedWorkspaceId(req),
      enabled: partnerEnabled,
      ...firestoreWorkspaceLoaders(db),
    });
    const organizationId = workspace.organizationId;
    if (!['admin', 'owner', 'member'].includes(workspace.role)) {
      throw new AssessmentDueDateError(403, 'membership_required', 'Organization membership required.');
    }
    if (inviteSeatUnclaimed(userData)) {
      throw new AssessmentDueDateError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
    }

    const assessmentRef = db.collection('assessments').doc(assessmentId);
    const result = await db.runTransaction(async (tx) => {
      const [assessmentSnap, currentUserSnap] = await Promise.all([tx.get(assessmentRef), tx.get(userRef)]);
      const currentUser = currentUserSnap.data();
      if (!currentUserSnap.exists || String(currentUser?.organizationId || '') !== homeOrganizationId) {
        throw new AssessmentDueDateError(403, 'membership_changed', 'Organization membership changed; retry.');
      }
      if (inviteSeatUnclaimed(currentUser)) {
        throw new AssessmentDueDateError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
      }
      await assertWorkspaceStillAllowed(tx, db, decoded.uid, workspace, partnerEnabled);

      if (!assessmentSnap.exists) throw notFound();
      const assessment = (assessmentSnap.data() || {}) as AssessmentFields;
      if (String(assessment.organizationId || '') !== organizationId) throw notFound();

      const locked = dueDateLockedReason(assessment);
      if (locked) throw new AssessmentDueDateError(409, 'due_date_locked', locked);

      const previousDay = storedDueDay(assessment);
      const revision = storedDueRevision(assessment);
      if (previousDay === dueDay) {
        // A repeated request (double click, retry after a lost answer) changes nothing.
        return { dueDate: dueDay, dueAt: String(assessment.dueAt || dueAtForDay(dueDay)), dueRevision: revision, changed: false };
      }

      const at = now().toISOString();
      const dueAt = dueAtForDay(dueDay);
      const nextRevision = revision + 1;
      const previousDueAt = typeof assessment.dueAt === 'string' ? assessment.dueAt : null;
      const vendorId = typeof assessment.vendorId === 'string' ? assessment.vendorId : null;

      const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
        eventId: materialAuditEventId([
          organizationId,
          'assessment.due_date_changed',
          assessmentId,
          nextRevision,
          previousDueAt,
          dueAt,
        ]),
        tenantId: organizationId,
        eventType: 'assessment.due_date_changed',
        actorId: decoded.uid,
        actorType: 'user',
        objectType: 'assessment',
        objectId: assessmentId,
        payload: {
          vendorId,
          previousDueAt,
          dueAt,
          dueRevision: nextRevision,
          ...actingAuditFields(workspace),
        },
        createdAt: at,
      });

      // The revision is a field a browser in the workspace can still write
      // (firestore.rules has no allowlist for it yet). If it was lowered, this
      // change could land on a journal entry that already exists and would then
      // go unrecorded. No record, no change.
      if (preparedAudit.exists) {
        throw new AssessmentDueDateError(
          409,
          'due_date_conflict',
          'The due date could not be changed because its change record is out of step. Contact support.',
        );
      }

      tx.update(assessmentRef, {
        dueAt,
        dueDate: dueDay,
        dueRevision: nextRevision,
        dueDateChangedAt: at,
        dueDateChangedBy: decoded.uid,
        updatedAt: at,
        // The reminders already sent were for the old date; the schedule starts again for the new one.
        lastReminderKind: deleteField(),
      });
      commitPreparedMaterialAuditIntent(tx, preparedAudit);
      return { dueDate: dueDay, dueAt, dueRevision: nextRevision, changed: true };
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    sendError(res, err);
  }
}
