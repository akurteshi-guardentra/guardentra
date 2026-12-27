/**
 * Two emails that follow an assessment's status (#372):
 *
 *  - "answers are in": to the customer's admins when a vendor submits;
 *  - review outcome: to the vendor when the customer records a decision. A
 *    remediation request carries the questionnaire link; any other outcome only
 *    says that the review is finished, never which way it went or why. What the
 *    customer wrote in the decision stays with the customer.
 *
 * It runs like the reminder worker and beside it: a bounded scan, one
 * deterministic mail queue id per event so nothing is sent twice, and a marker
 * on the assessment written after the queue entry. The submit and decision
 * handlers are not touched; this worker reads what they stored.
 */
import { getAuth } from 'firebase-admin/auth';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '../adminDb.ts';
import { buildMailQueueDocument, MAIL_COLLECTION, validateMailInput } from '../mailQueue.ts';
import { resolvePublicAppUrl } from '../notificationIntent.ts';
import { inviteSeatUnclaimed } from '../inviteSeat.ts';
import { DAY_MS } from './plan.ts';
import {
  cleanLabel,
  isAlreadyExistsError,
  productionLike,
  linkVersionSuffix,
  noteVendorMailHeld,
  resolveVendorPortalUrl,
  resolveVendorMailTarget,
  validEmail,
  type Db,
} from './worker.ts';

let timer: ReturnType<typeof setInterval> | null = null;

const PAGE_SIZE = 200;
const MAX_PAGES = 5;
/** An event older than this is not announced; it bounds the scan and a first switch-on. */
export const STATUS_MAIL_WINDOW_DAYS = 2;
/** At most this many admins are told that answers are in. */
export const MAX_ADMIN_RECIPIENTS = 5;

const DECISION_OUTCOMES = new Set(['approved', 'conditional', 'remediate', 'rejected']);

function enabled(): boolean {
  const raw = (process.env.ASSESSMENT_STATUS_MAIL_ENABLED || '').toLowerCase();
  return raw === 'true' || raw === '1';
}

function pollMs(): number {
  return Math.max(60_000, parseInt(process.env.ASSESSMENT_STATUS_MAIL_POLL_MS || '300000', 10) || 300_000);
}

/** Digits of an ISO time: a stable, id-safe token for "this submission" or "this decision". */
export function eventToken(iso: string): string {
  return iso.replace(/\D/g, '').slice(0, 17);
}

export function submittedMailQueueId(assessmentId: string, submittedAt: string, uid: string): string {
  return `assessment-submitted_${assessmentId}_${eventToken(submittedAt)}_${uid}`;
}

export function decisionMailQueueId(assessmentId: string, decidedAt: string, linkVersion = 0): string {
  return `assessment-decision_${assessmentId}_${eventToken(decidedAt)}${linkVersionSuffix(linkVersion)}`;
}

export function buildSubmittedMail(input: {
  vendorName: string;
  frameworkName: string;
  reviewUrl: string;
}): { subject: string; text: string } {
  return {
    subject: `Answers are in: ${input.vendorName}`,
    text:
      `Hello,\n\n${input.vendorName} has submitted ${input.frameworkName}. ` +
      `The answers are ready for your review.\n\nReview them here: ${input.reviewUrl}\n\n` +
      'You are receiving this because you are an admin of this Guardentra workspace.',
  };
}

export function buildDecisionMail(input: {
  outcome: string;
  organizationName: string;
  vendorName: string;
  contactName: string;
  frameworkName: string;
  /** Only for a remediation request. */
  portalUrl: string | null;
}): { subject: string; text: string } {
  const greeting = input.contactName ? `Hi ${input.contactName}` : 'Hello';
  if (input.outcome === 'remediate' && input.portalUrl) {
    return {
      subject: `More detail needed: security assessment for ${input.organizationName}`,
      text:
        `${greeting},\n\n${input.organizationName} has reviewed the answers ${input.vendorName} gave to ` +
        `${input.frameworkName} and asks for more detail or corrections.\n\n` +
        `Update your answers here: ${input.portalUrl}\n\n` +
        `Your earlier answers are still there. For what exactly is needed, please contact ${input.organizationName} directly.`,
    };
  }
  return {
    subject: `Review complete: security assessment for ${input.organizationName}`,
    text:
      `${greeting},\n\n${input.organizationName} has completed its review of the answers ${input.vendorName} gave to ` +
      `${input.frameworkName}.\n\n` +
      `${input.organizationName} will contact you about the result and any next steps. ` +
      `For questions, please contact them directly.`,
  };
}

type AssessmentData = Record<string, unknown> & {
  submittedSnapshot?: { submittedAt?: unknown } | null;
};

type AssessmentSnap = {
  id: string;
  data: () => unknown;
  ref: { update: (data: Record<string, unknown>) => Promise<unknown> };
};

export type AdminLookup = (uid: string) => Promise<{ email?: string; emailVerified?: boolean; disabled?: boolean } | null>;

const authLookup: AdminLookup = async (uid) => {
  try {
    const user = await getAuth().getUser(uid);
    return { email: user.email, emailVerified: user.emailVerified, disabled: user.disabled };
  } catch (err) {
    // Only a missing account means "no such admin". Any other failure is
    // rethrown so the event stays unmarked and the next pass retries it.
    if ((err as { code?: unknown } | null)?.code === 'auth/user-not-found') return null;
    throw err;
  }
};

/**
 * Verified sign-in addresses of the organization's admins. The address comes
 * from the sign-in record, never from the profile document, which its owner can
 * edit: mail must not go to an address a member merely typed.
 */
export async function adminRecipients(
  db: Db,
  organizationId: string,
  lookup: AdminLookup,
): Promise<Array<{ uid: string; email: string }>> {
  const snap = await db
    .collection('users')
    .where('organizationId', '==', organizationId)
    .where('role', '==', 'admin')
    .limit(100)
    .get();
  const out: Array<{ uid: string; email: string }> = [];
  const admins = snap.docs
    // An invited administrator who has not taken the seat yet is not a member yet.
    .filter((d) => (d.data() || {}).role === 'admin' && !inviteSeatUnclaimed(d.data()))
    .map((d) => d.id)
    .sort();
  for (const uid of admins) {
    if (out.length >= MAX_ADMIN_RECIPIENTS) break;
    const user = await lookup(uid);
    if (!user || user.disabled || user.emailVerified !== true) continue;
    const email = validEmail(user.email);
    if (email) out.push({ uid, email });
  }
  return out;
}

async function queueOnce(db: Db, queueId: string, doc: Record<string, unknown>): Promise<boolean> {
  try {
    await db.collection(MAIL_COLLECTION).doc(queueId).create(doc);
    return true;
  } catch (err) {
    if (!isAlreadyExistsError(err)) throw err;
    return false;
  }
}

async function announceSubmitted(
  db: Db,
  docSnap: AssessmentSnap,
  baseUrl: string,
  lookup: AdminLookup,
): Promise<number> {
  const data = (docSnap.data() || {}) as AssessmentData;
  // Waiting for the customer: submitted, portal closed, no decision since.
  if (data.status !== 'Under Review' || data.portalOpen !== false) return 0;
  const submittedAt =
    data.submittedSnapshot && typeof data.submittedSnapshot.submittedAt === 'string'
      ? data.submittedSnapshot.submittedAt
      : '';
  if (!submittedAt || !Number.isFinite(Date.parse(submittedAt))) return 0;
  if (data.submittedNoticeFor === submittedAt) return 0;
  const organizationId = typeof data.organizationId === 'string' ? data.organizationId : '';
  if (!organizationId) return 0;

  const recipients = await adminRecipients(db, organizationId, lookup);
  const mail = buildSubmittedMail({
    vendorName: cleanLabel(data.vendorName, 'A vendor'),
    frameworkName: cleanLabel(data.frameworkName, 'a security assessment', 160),
    reviewUrl: `${baseUrl}/assessments`,
  });
  let created = 0;
  for (const { uid, email } of recipients) {
    const input = { to: email, subject: mail.subject, text: mail.text };
    if (validateMailInput(input)) continue;
    const ok = await queueOnce(db, submittedMailQueueId(docSnap.id, submittedAt, uid), {
      ...buildMailQueueDocument(input),
      notification: { intentType: 'assessment_submitted', assessmentId: docSnap.id, organizationId },
    });
    if (ok) created += 1;
  }
  // Marked even with no verified admin: the event is handled, and an admin who
  // verifies later is not surprised by old news.
  await docSnap.ref.update({ submittedNoticeFor: submittedAt });
  return created;
}

async function announceDecision(db: Db, docSnap: AssessmentSnap, baseUrl: string): Promise<number> {
  const data = (docSnap.data() || {}) as AssessmentData;
  const outcome = typeof data.decisionOutcome === 'string' ? data.decisionOutcome : '';
  const decidedAt = typeof data.decidedAt === 'string' ? data.decidedAt : '';
  if (!DECISION_OUTCOMES.has(outcome) || !decidedAt || !Number.isFinite(Date.parse(decidedAt))) return 0;
  if (data.decisionNoticeFor === decidedAt) return 0;
  // A remediation request the vendor has already answered needs no "please update".
  if (outcome === 'remediate' && data.portalOpen !== true) return 0;
  const organizationId = typeof data.organizationId === 'string' ? data.organizationId : '';
  if (!organizationId) return 0;

  const target = await resolveVendorMailTarget(db, organizationId, {
    vendorId: data.vendorId,
  });
  if (!target) return 0;

  // Only a remediation request carries the questionnaire link. When that link
  // may not go to the current contact, nothing is sent and the event stays
  // unmarked: an administrator who re-addresses the link within the window
  // still gets the email out.
  let portalUrl: string | null = null;
  let linkVersion = 0;
  if (outcome === 'remediate') {
    const link = await resolveVendorPortalUrl(db, {
      baseUrl,
      assessmentId: docSnap.id,
      organizationId,
      recipient: target.recipient,
      assessmentProtected: data.portalLinkProtected === true,
    });
    if (!link.ok) {
      await noteVendorMailHeld('status-mail', docSnap, data.vendorMailHeld, link.reason);
      return 0;
    }
    portalUrl = link.url;
    linkVersion = link.version;
  }

  let organizationName = cleanLabel(data.requesterOrgName, '');
  if (!organizationName) {
    const orgSnap = await db.collection('organizations').doc(organizationId).get();
    organizationName = cleanLabel(orgSnap.exists ? orgSnap.data()?.name : '', 'A Guardentra customer');
  }
  const mail = buildDecisionMail({
    outcome,
    organizationName,
    vendorName: cleanLabel(target.vendor.name ?? data.vendorName, 'your organization'),
    contactName: cleanLabel(target.vendor.primaryContactName, '', 80),
    frameworkName: cleanLabel(data.frameworkName, 'a security assessment', 160),
    portalUrl,
  });
  const input = { to: target.recipient, subject: mail.subject, text: mail.text };
  if (validateMailInput(input)) return 0;
  const created = await queueOnce(db, decisionMailQueueId(docSnap.id, decidedAt, linkVersion), {
    ...buildMailQueueDocument(input),
    notification: {
      intentType: outcome === 'remediate' ? 'assessment_remediation_request' : 'assessment_review_complete',
      assessmentId: docSnap.id,
      organizationId,
    },
  });
  await docSnap.ref.update({
    decisionNoticeFor: decidedAt,
    vendorMailHeld: FieldValue.delete(),
  });
  return created ? 1 : 0;
}

async function scan(
  db: Db,
  field: 'completedAt' | 'decidedAt',
  nowMs: number,
  handle: (docSnap: AssessmentSnap) => Promise<number>,
): Promise<number> {
  const oldest = new Date(nowMs - STATUS_MAIL_WINDOW_DAYS * DAY_MS).toISOString();
  const newest = new Date(nowMs + 60_000).toISOString();
  let queued = 0;
  let cursor: unknown = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // Newest first, so a busy day never starves the latest events.
    let query = db
      .collection('assessments')
      .where(field, '>=', oldest)
      .where(field, '<=', newest)
      .orderBy(field, 'desc')
      .limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    if (!snap.docs.length) break;
    for (const docSnap of snap.docs) {
      try {
        queued += await handle(docSnap);
      } catch (err) {
        console.warn(`[status-mail] assessment ${docSnap.id} skipped (non-fatal)`, err);
      }
    }
    if (snap.docs.length < PAGE_SIZE) break;
    cursor = snap.docs[snap.docs.length - 1];
    if (page === MAX_PAGES - 1) {
      console.warn(
        `[status-mail] ${field} scan stopped at ${PAGE_SIZE * MAX_PAGES} assessments; older events in the window were not checked this pass`,
      );
    }
  }
  return queued;
}

export async function processAssessmentStatusMail(
  nowMs: number = Date.now(),
  lookup: AdminLookup = authLookup,
): Promise<number> {
  if (!enabled()) return 0;
  try {
    const baseUrl = resolvePublicAppUrl(process.env.PUBLIC_APP_URL, productionLike());
    const db = getAdminDb();
    // A submission stamps completedAt; a decision stamps decidedAt.
    const submitted = await scan(db, 'completedAt', nowMs, (d) => announceSubmitted(db, d, baseUrl, lookup));
    const decided = await scan(db, 'decidedAt', nowMs, (d) => announceDecision(db, d, baseUrl));
    if (submitted + decided) console.log(`[status-mail] queued ${submitted + decided} email(s)`);
    return submitted + decided;
  } catch (err) {
    console.warn('[status-mail] tick failed (non-fatal)', err);
    return 0;
  }
}

export function startAssessmentStatusMailWorker(): void {
  if (!enabled()) {
    console.log('[status-mail] disabled (set ASSESSMENT_STATUS_MAIL_ENABLED=true)');
    return;
  }
  if (timer) return;
  console.log(`[status-mail] starting poll every ${pollMs()}ms`);
  void processAssessmentStatusMail();
  timer = setInterval(() => void processAssessmentStatusMail(), pollMs());
}
