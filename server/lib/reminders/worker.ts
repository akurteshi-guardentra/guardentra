import { FieldValue } from 'firebase-admin/firestore';
import { safeMailLabel } from '../mailText.ts';
import { longDate, renderMailHtml } from '../mailHtml.ts';
import { getAdminDb } from '../adminDb.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from '../audit/materialIntent.ts';
import { buildMailQueueDocument, MAIL_COLLECTION, validateMailInput } from '../mailQueue.ts';
import { resolvePublicAppUrl } from '../notificationIntent.ts';
import {
  PORTAL_LINK_COLLECTION,
  buildPortalUrl,
  portalLinkMailDecision,
  storedPortalLinkKey,
  storedPortalLinkRecipient,
  storedPortalLinkVersion,
} from '../portalLink.ts';
import {
  DAY_MS,
  MAX_DAYS_BEFORE_DUE,
  MAX_OVERDUE_HORIZON_DAYS,
  planReminder,
  type PlannedReminder,
} from './plan.ts';

let timer: ReturnType<typeof setInterval> | null = null;

/**
 * Assessments read per page and pages per tick: a bounded scan, oldest due date
 * first. A tick that reaches the limit leaves the rest to the next tick, which
 * continues behind the last assessment read; after the end the scan starts from
 * the oldest again. So every assessment in the window gets its turn, and a tick
 * never reads more than PAGE_SIZE x MAX_PAGES. A "before" or "due today"
 * reminder is due for 24 hours: at the default poll that leaves room for about
 * 570,000 assessments in the window.
 */
const PAGE_SIZE = 200;
const MAX_PAGES = 10;

/**
 * Where the next tick continues, or null to start from the oldest. Kept in this
 * process only: after a restart, or on a second instance, the scan starts from
 * the oldest, and nothing is sent twice because the queue ids are deterministic.
 */
let resumeAfter: { snap: unknown; dueAt: string } | null = null;

export function resetReminderScanForTests(): void {
  resumeAfter = null;
}

/** The vendor can still answer in these states; anything else gets no reminder. */
const OPEN_STATUSES = new Set(['Sent', 'In Progress', 'Due Soon', 'Overdue']);

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function enabled(): boolean {
  const raw = (process.env.ASSESSMENT_REMINDER_WORKER_ENABLED || '').toLowerCase();
  return raw === 'true' || raw === '1';
}

function pollMs(): number {
  return Math.max(60_000, parseInt(process.env.ASSESSMENT_REMINDER_POLL_MS || '300000', 10) || 300_000);
}

export function productionLike(): boolean {
  const env = (process.env.APP_ENV || process.env.NODE_ENV || '').toLowerCase();
  return env === 'production' || env === 'prod' || env === 'staging';
}

/**
 * Suffix for a queue id after an administrator re-addressed the link, the
 * same form the manual send uses. Without it, a queue entry written for the
 * old address would count as "already sent" for the new one.
 */
export function linkVersionSuffix(version: number): string {
  return Number.isInteger(version) && version > 0 ? `_v${version}` : '';
}

/**
 * Suffix for a queue id after the due date was moved (assessmentDueDate.ts
 * raises `dueRevision`). A "due in 3 days" sent for the old date must not
 * count as already sent for the new one.
 */
export function dueRevisionNumber(revision: unknown): number {
  return typeof revision === 'number' && Number.isInteger(revision) && revision > 0 ? revision : 0;
}

export function dueRevisionSuffix(revision: unknown): string {
  const n = dueRevisionNumber(revision);
  return n > 0 ? `_d${n}` : '';
}

export function assessmentReminderQueueId(
  assessmentId: string,
  kind: string,
  linkVersion = 0,
  dueRevision: unknown = 0,
): string {
  return `assessment-reminder_${assessmentId}_${kind}${dueRevisionSuffix(dueRevision)}${linkVersionSuffix(linkVersion)}`;
}

export function isAlreadyExistsError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 6 || code === 'already-exists';
}

/** Names typed by customers never carry a link into an email (see mailText.ts). */
export const cleanLabel = safeMailLabel;

export function validEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

function days(n: number): string {
  return n === 1 ? '1 day' : `${n} days`;
}

export type ReminderMailInput = {
  planned: PlannedReminder;
  organizationName: string;
  vendorName: string;
  contactName: string;
  frameworkName: string;
  /** Stored calendar due day, YYYY-MM-DD, or '' when unknown. */
  dueDay: string;
  portalUrl: string;
};

/**
 * Subject, plain text and HTML for one automatic reminder. The plain text is the
 * full message; the HTML is the same content with a button (see mailHtml.ts).
 */
export function buildReminderMail(input: ReminderMailInput): { subject: string; text: string; html?: string } {
  const { planned, organizationName, vendorName, frameworkName, portalUrl } = input;
  const greeting = input.contactName ? `Hi ${input.contactName}` : 'Hello';
  // Written out ("12 January 2027"), so nobody has to work out which number is the month.
  const dueDay = input.dueDay ? longDate(input.dueDay) : '';
  const dueOn = dueDay ? ` on ${dueDay}` : '';
  const link = `Complete it here: ${portalUrl}`;
  const saved = 'Your progress saves automatically, so you can continue where you stopped.';
  const asked = `${organizationName} asked ${vendorName} to complete ${frameworkName}.`;

  let subject: string;
  let when: string;
  let closing = '';
  if (planned.phase === 'before') {
    subject = `Due in ${days(planned.daysUntilDue)}: security assessment for ${organizationName}`;
    when = `It is due${dueOn}, in ${days(planned.daysUntilDue)}.`;
  } else if (planned.phase === 'due') {
    const today = planned.dueIsToday || !dueDay;
    subject = today
      ? `Due today: security assessment for ${organizationName}`
      : `Due ${dueDay}: security assessment for ${organizationName}`;
    when = today ? 'It is due today.' : `It was due on ${dueDay}.`;
  } else {
    subject = `Overdue: security assessment for ${organizationName}`;
    when = `It was due${dueOn} and is now ${days(planned.daysLate)} overdue.`;
    closing = planned.isLast
      ? `This is the last automatic reminder. If you need more time, please contact ${organizationName} directly.`
      : `If you need more time, please contact ${organizationName} directly.`;
  }
  const html = renderMailHtml({
    preview: when,
    greeting,
    paragraphs: [`${asked} ${when}`],
    action: { label: 'Open the questionnaire', url: portalUrl },
    closing: closing ? [saved, closing] : [saved],
    organizationName,
  });
  return {
    subject,
    text: `${greeting},\n\n${asked} ${when}\n\n${link}\n\n${saved}${closing ? `\n\n${closing}` : ''}`,
    ...(html ? { html } : {}),
  };
}

type AssessmentData = {
  dueAt?: unknown;
  dueDate?: unknown;
  status?: unknown;
  portalOpen?: unknown;
  submittedAt?: unknown;
  completedAt?: unknown;
  correctionReopenedAt?: unknown;
  portalLinkProtected?: unknown;
  vendorMailHeld?: unknown;
  sentAt?: unknown;
  vendorId?: unknown;
  vendorName?: unknown;
  frameworkName?: unknown;
  organizationId?: unknown;
  requesterOrgName?: unknown;
  reminderSchedule?: { daysBeforeDue?: unknown; onDue?: unknown; daysAfterDue?: unknown } | null;
  reminderScheduleId?: unknown;
  lastReminderKind?: unknown;
  /** Raised each time the due date is moved; part of the queue id. */
  dueRevision?: unknown;
  /** The due revision `lastReminderKind` was written for (absent = never moved). */
  lastReminderRevision?: unknown;
  dueDateChangedAt?: unknown;
};

function dueDayOf(data: AssessmentData, dueMs: number): string {
  if (typeof data.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.dueDate.trim())) {
    return data.dueDate.trim();
  }
  return new Date(dueMs).toISOString().slice(0, 10);
}

/** True while the vendor still owes a first submission. */
function awaitingVendor(data: AssessmentData): boolean {
  if (data.portalOpen !== true) return false;
  if (typeof data.status !== 'string' || !OPEN_STATUSES.has(data.status)) return false;
  // A submitted or reopened-for-correction assessment is past "you have not answered yet".
  if (data.submittedAt || data.completedAt || data.correctionReopenedAt) return false;
  return true;
}

export async function processAssessmentReminders(nowMs: number = Date.now()): Promise<number> {
  if (!enabled()) return 0;
  try {
    // No link, no reminder: a reminder the vendor cannot act on is noise.
    const baseUrl = resolvePublicAppUrl(process.env.PUBLIC_APP_URL, productionLike());
    const db = getAdminDb();

    // Only due dates a schedule can still act on. `dueAt` is an ISO string, so a
    // string range on its single-field index is a date range; no composite index.
    const oldest = new Date(nowMs - (MAX_OVERDUE_HORIZON_DAYS + 1) * DAY_MS).toISOString();
    const newest = new Date(nowMs + (MAX_DAYS_BEFORE_DUE + 1) * DAY_MS).toISOString();

    let queued = 0;
    // A place that has left the window (or a clock that moved back) is no place to continue from.
    if (resumeAfter && (resumeAfter.dueAt < oldest || resumeAfter.dueAt > newest)) resumeAfter = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let query = db
        .collection('assessments')
        .where('dueAt', '>=', oldest)
        .where('dueAt', '<=', newest)
        .orderBy('dueAt')
        .limit(PAGE_SIZE);
      if (resumeAfter) query = query.startAfter(resumeAfter.snap);
      const snap = await query.get();
      if (!snap.docs.length) {
        resumeAfter = null;
        break;
      }

      for (const docSnap of snap.docs) {
        try {
          if (await remindOne(db, docSnap, nowMs, baseUrl)) queued += 1;
        } catch (err) {
          // One bad record must not stop the reminders behind it.
          console.warn(`[reminder-worker] assessment ${docSnap.id} skipped (non-fatal)`, err);
        }
      }

      const last = snap.docs[snap.docs.length - 1];
      const lastDueAt = (last.data() as AssessmentData | undefined)?.dueAt;
      if (snap.docs.length < PAGE_SIZE || typeof lastDueAt !== 'string') {
        resumeAfter = null;
        break;
      }
      resumeAfter = { snap: last, dueAt: lastDueAt };
      if (page === MAX_PAGES - 1) {
        console.log(`[reminder-worker] ${PAGE_SIZE * MAX_PAGES} assessments read; the next tick continues with later due dates`);
      }
    }
    if (queued) console.log(`[reminder-worker] queued ${queued} reminder(s)`);
    return queued;
  } catch (err) {
    console.warn('[reminder-worker] tick failed (non-fatal)', err);
    return 0;
  }
}

export type Db = ReturnType<typeof getAdminDb>;
export type VendorMailTarget = { recipient: string; vendor: Record<string, unknown> };

/**
 * Who may receive mail about an assessment on the vendor side. One place on
 * purpose, shared by every automatic vendor email.
 *
 * The vendor record is the authority, exactly as for a manual reminder: its
 * current primary contact, and only when the vendor still exists in the same
 * organization. A contact the customer removed, a deleted vendor or a vendor
 * of another organization means no email. An assessment with no vendor record
 * gets no automatic email: the address copied onto the assessment is only a
 * copy made at creation, so nothing automatic may mail it.
 */
export async function resolveVendorMailTarget(
  db: Db,
  organizationId: string,
  data: { vendorId?: unknown },
): Promise<VendorMailTarget | null> {
  const vendorId = typeof data.vendorId === 'string' ? data.vendorId.trim() : '';
  if (!vendorId) return null;
  const vendorSnap = await db.collection('vendors').doc(vendorId).get();
  const vendorData = vendorSnap.exists ? vendorSnap.data() || {} : null;
  if (!vendorData || vendorData.organizationId !== organizationId) return null;
  const recipient = validEmail(vendorData.primaryContactEmail);
  return recipient ? { recipient, vendor: vendorData } : null;
}

export type VendorMailHoldReason =
  | 'link_record_missing'
  | 'link_other_organization'
  | 'link_no_key'
  | 'contact_changed';

export type VendorPortalLink =
  | { ok: true; url: string; version: number }
  | { ok: false; reason: VendorMailHoldReason };

/**
 * The questionnaire link an automatic email may carry to `recipient`, or null
 * when no link may be sent. Read at send time, never cached: an administrator
 * can re-address the link, which changes its key.
 *
 * - A link record exists: it must belong to the same organization, hold a key,
 *   and name `recipient` as the address fixed on the server. A worker is never
 *   an administrator, so a changed contact means no email until an
 *   administrator re-addresses the link.
 * - No record and the assessment is marked `portalLinkProtected`: nothing is
 *   sent (the record was lost; the portal stays shut).
 * - No record otherwise: the assessment predates private links and keeps the
 *   link that is already in the vendor's inbox.
 */
export async function resolveVendorPortalUrl(
  db: Db,
  input: {
    baseUrl: string;
    assessmentId: string;
    organizationId: string;
    recipient: string;
    assessmentProtected: boolean;
  },
): Promise<VendorPortalLink> {
  const linkSnap = await db.collection(PORTAL_LINK_COLLECTION).doc(input.assessmentId).get();
  if (!linkSnap.exists) {
    return input.assessmentProtected
      ? { ok: false, reason: 'link_record_missing' }
      : { ok: true, url: buildPortalUrl(input.baseUrl, input.assessmentId, null), version: 0 };
  }
  const record = linkSnap.data() || {};
  if (record.organizationId !== input.organizationId) return { ok: false, reason: 'link_other_organization' };
  const key = storedPortalLinkKey(record);
  if (!key) return { ok: false, reason: 'link_no_key' };
  const decision = portalLinkMailDecision({
    storedRecipient: storedPortalLinkRecipient(record),
    currentRecipient: input.recipient,
    senderIsAdmin: false,
  });
  if (decision !== 'send') return { ok: false, reason: 'contact_changed' };
  return {
    ok: true,
    url: buildPortalUrl(input.baseUrl, input.assessmentId, key),
    version: storedPortalLinkVersion(record),
  };
}

/**
 * Records why an automatic vendor email is being held back, once per reason:
 * one log line (assessment id and reason code, never an address) and the
 * reason on the assessment, so a later screen can tell the customer that
 * emails to this vendor are paused. Written only when the reason changes, so
 * a paused assessment costs no write and no log line on later passes.
 */
export async function noteVendorMailHeld(
  tag: string,
  docSnap: { id: string; ref: { update: (data: Record<string, unknown>) => Promise<unknown> } },
  current: unknown,
  reason: VendorMailHoldReason,
): Promise<void> {
  if (current === reason) return;
  console.warn(`[${tag}] assessment ${docSnap.id}: vendor email held (${reason})`);
  await docSnap.ref.update({ vendorMailHeld: reason });
}

type AssessmentSnap = {
  id: string;
  data: () => unknown;
  ref: { update: (data: Record<string, unknown>) => Promise<unknown> };
};

async function remindOne(db: Db, docSnap: AssessmentSnap, nowMs: number, baseUrl: string): Promise<boolean> {
  const data = (docSnap.data() || {}) as AssessmentData;
  if (!awaitingVendor(data) || data.reminderScheduleId === 'none') {
    // Nothing is due to this vendor any more, so a noted hold would be stale.
    if (data.vendorMailHeld) await docSnap.ref.update({ vendorMailHeld: FieldValue.delete() });
    return false;
  }
  if (typeof data.dueAt !== 'string') return false;
  const dueMs = Date.parse(data.dueAt);
  if (!Number.isFinite(dueMs)) return false;

  const invitedMs = typeof data.sentAt === 'string' ? Date.parse(data.sentAt) : Number.NaN;
  // A moved due date is announced by its own email; like the invitation, it
  // already says when the assessment is due, so a "due in N days" right after
  // it would only be a second email.
  const movedMs = typeof data.dueDateChangedAt === 'string' ? Date.parse(data.dueDateChangedAt) : Number.NaN;
  const sentMs = Number.isFinite(movedMs) && !(invitedMs > movedMs) ? movedMs : invitedMs;
  const planned = planReminder({ nowMs, dueMs, schedule: data.reminderSchedule, sentMs });
  if (!planned) return false;
  // The marker counts only for the due date it was written for. A pass that
  // read the assessment before the date was moved may stamp its old kind back
  // afterwards; with the revision beside it, that cannot hide the same kind
  // of reminder for the new date.
  const dueRevision = dueRevisionNumber(data.dueRevision);
  if (data.lastReminderKind === planned.kind && dueRevisionNumber(data.lastReminderRevision) === dueRevision) {
    return false;
  }

  const organizationId = typeof data.organizationId === 'string' ? data.organizationId : '';
  if (!organizationId) return false;

  const target = await resolveVendorMailTarget(db, organizationId, data);
  if (!target) return false;
  const { recipient, vendor } = target;

  const link = await resolveVendorPortalUrl(db, {
    baseUrl,
    assessmentId: docSnap.id,
    organizationId,
    recipient,
    assessmentProtected: data.portalLinkProtected === true,
  });
  if (!link.ok) {
    await noteVendorMailHeld('reminder-worker', docSnap, data.vendorMailHeld, link.reason);
    return false;
  }
  const portalUrl = link.url;

  let organizationName = cleanLabel(data.requesterOrgName, '');
  if (!organizationName) {
    const orgSnap = await db.collection('organizations').doc(organizationId).get();
    organizationName = cleanLabel(orgSnap.exists ? orgSnap.data()?.name : '', 'A Guardentra customer');
  }

  const mail = buildReminderMail({
    planned,
    organizationName,
    vendorName: cleanLabel(vendor.name ?? data.vendorName, 'your organization'),
    contactName: cleanLabel(vendor.primaryContactName, '', 80),
    frameworkName: cleanLabel(data.frameworkName, 'a security assessment', 160),
    dueDay: dueDayOf(data, dueMs),
    portalUrl,
  });
  const input = { to: recipient, subject: mail.subject, text: mail.text, ...(mail.html ? { html: mail.html } : {}) };
  if (validateMailInput(input)) return false;

  const queueRef = db.collection(MAIL_COLLECTION).doc(assessmentReminderQueueId(docSnap.id, planned.kind, link.version, dueRevision));
  // The reminder and its audit entry are queued in one transaction, so a vendor
  // is never chased without a record of it. Each is created only when missing:
  // a retry or a second server instance adds nothing, a reminder queued before
  // reminders were recorded gets its entry without a second email, and an
  // entry never stands in for an email that is not there. The entry's id comes
  // from the mail id: one reminder, one entry.
  const nowIso = new Date(nowMs).toISOString();
  // Same builder (and therefore the same `source`) as /api/notify/mail: the
  // self-managed worker only delivers `guardentra.notify` documents, so a
  // separate reminder source would be rejected as INVALID_QUEUE (#191).
  const mailDocument = {
    ...buildMailQueueDocument(input),
    notification: {
      intentType: 'assessment_reminder',
      assessmentId: docSnap.id,
      organizationId,
      reminderKind: planned.kind,
    },
  };
  const created = await db.runTransaction(async (tx) => {
    const mailSnap = await tx.get(queueRef);
    const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
      eventId: materialAuditEventId([organizationId, 'assessment.reminder_queued', queueRef.id]),
      tenantId: organizationId,
      eventType: 'assessment.reminder_queued',
      actorId: null,
      actorType: 'worker',
      objectType: 'assessment',
      objectId: docSnap.id,
      createdAt: nowIso,
      payload: {
        vendorId: typeof data.vendorId === 'string' ? data.vendorId : null,
        reminderKind: planned.kind,
        dueAt: data.dueAt,
        mailId: queueRef.id,
        // The address itself stays in the mail queue; the record keeps the domain.
        toDomain: recipient.split('@')[1] || null,
        automatic: true,
      },
    });
    if (!mailSnap.exists) tx.create(queueRef, mailDocument);
    commitPreparedMaterialAuditIntent(tx, preparedAudit);
    return !mailSnap.exists;
  });

  // Marker repair is intentionally after the durable queue create. If this write
  // fails, the next cycle reuses the same deterministic queue id, observes the
  // existing mail intent, and retries only the marker instead of sending twice.
  // `update`, not a merging `set`: an assessment deleted since it was read must
  // stay deleted rather than come back as a two-field stub.
  await docSnap.ref.update({
    lastReminderKind: planned.kind,
    lastReminderAt: new Date(nowMs).toISOString(),
    ...(dueRevision > 0 ? { lastReminderRevision: dueRevision } : {}),
    // Always cleared, not only when this pass read a hold: the other worker
    // may have noted one since the document was read.
    vendorMailHeld: FieldValue.delete(),
  });
  return created;
}

export function startAssessmentReminderWorker(): void {
  if (!enabled()) {
    console.log('[reminder-worker] disabled (set ASSESSMENT_REMINDER_WORKER_ENABLED=true)');
    return;
  }
  if (timer) return;
  console.log(`[reminder-worker] starting poll every ${pollMs()}ms`);
  void processAssessmentReminders();
  timer = setInterval(() => void processAssessmentReminders(), pollMs());
}
