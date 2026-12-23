/**
 * "Vendor review due" (#431): when a vendor's next review date arrives, the
 * customer's admins get one email that lists the vendors and links to the
 * vendor list, where "Start review" opens the reassessment.
 *
 * It runs like the two workers beside it: a bounded scan, a deterministic mail
 * queue id so nothing is sent twice, and a marker written with the queue
 * entry, in one atomic write. Three choices keep it quiet:
 *
 *  - one email per admin per workspace per UTC day, however many vendors come
 *    due that day (a bulk import gives fifty vendors the same review date);
 *  - only review dates that arrived in the last REVIEW_DUE_WINDOW_DAYS days are
 *    announced, so a first switch-on does not mail about dates long past. Those
 *    vendors still show "Review due" in the app;
 *  - a vendor with an assessment under way, or one that left the register, is
 *    not announced at all.
 *
 * The email goes to the customer, never to the vendor, and carries vendor
 * names and review days only.
 */
import { getAuth } from 'firebase-admin/auth';
import { getAdminDb } from '../adminDb.ts';
import { buildMailQueueDocument, MAIL_COLLECTION, validateMailInput } from '../mailQueue.ts';
import { resolvePublicAppUrl } from '../notificationIntent.ts';
import { hasAssessmentUnderWay, REVIEW_DUE_LIST_PATH } from '../../../src/lib/vendor/reviewDue.ts';
import { DAY_MS } from './plan.ts';
import { adminRecipients, type AdminLookup } from './statusMail.ts';
import { cleanLabel, isAlreadyExistsError, productionLike, type Db } from './worker.ts';

let timer: ReturnType<typeof setInterval> | null = null;

const PAGE_SIZE = 200;
/**
 * The scan reads every vendor whose review date arrived in the window, page by
 * page, until the query is exhausted. Two limits keep one pass bounded; both
 * are far above today's volume and are logged when hit, because the vendors
 * not reached then (the oldest in the window) may leave it without an email.
 */
export const MAX_SCAN_PAGES = 100;
export const SCAN_BUDGET_MS = 60_000;
/** A review date that arrived longer ago than this is not announced by email. */
export const REVIEW_DUE_WINDOW_DAYS = 7;
/** Vendor names written out in one email; the rest are counted. */
export const MAX_LISTED_VENDORS = 10;
/** Vendors one email may cover; more wait for the next day's email. */
export const MAX_VENDORS_PER_DIGEST = 100;

function enabled(): boolean {
  const raw = (process.env.VENDOR_REVIEW_REMINDER_ENABLED || '').toLowerCase();
  return raw === 'true' || raw === '1';
}

function pollMs(): number {
  return Math.max(60_000, parseInt(process.env.VENDOR_REVIEW_REMINDER_POLL_MS || '900000', 10) || 900_000);
}

function idSafe(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-');
}

export function reviewDueMailQueueId(organizationId: string, utcDay: string, uid: string): string {
  return `vendor-review-due_${idSafe(organizationId)}_${utcDay.replace(/\D/g, '')}_${idSafe(uid)}`;
}

export type DueVendor = { id: string; name: string; reviewDay: string };

export function buildReviewDueMail(input: { vendors: DueVendor[]; listUrl: string }): { subject: string; text: string } {
  const { vendors, listUrl } = input;
  const count = vendors.length;
  const listed = vendors.slice(0, MAX_LISTED_VENDORS);
  const lines = listed.map((v) => `- ${v.name} (review date ${v.reviewDay})`);
  if (count > listed.length) lines.push(`- and ${count - listed.length} more`);
  return {
    subject: count === 1 ? `Vendor review due: ${vendors[0].name}` : `Vendor reviews due: ${count} vendors`,
    text:
      `Hello,\n\n` +
      (count === 1
        ? 'The review date set for this vendor has arrived:'
        : 'The review date set for these vendors has arrived:') +
      `\n\n${lines.join('\n')}\n\n` +
      `Start the new review here: ${listUrl}\n\n` +
      'Press "Start review" next to a vendor to send a new questionnaire. ' +
      'Earlier assessments and their answers stay on record.\n\n' +
      'You are receiving this because you are an admin of this Guardentra workspace.',
  };
}

const authLookup: AdminLookup = async (uid) => {
  try {
    const user = await getAuth().getUser(uid);
    return { email: user.email, emailVerified: user.emailVerified, disabled: user.disabled };
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === 'auth/user-not-found') return null;
    throw err;
  }
};

type VendorRef = ReturnType<ReturnType<Db['collection']>['doc']>;
type VendorSnap = {
  id: string;
  data: () => unknown;
  ref: VendorRef;
  updateTime?: FirebaseFirestore.Timestamp;
};

type Candidate = { snap: VendorSnap; nextReviewAt: string; name: string };

/** True when the vendor has an assessment of its own organization that is not finished. */
async function reassessmentUnderWay(db: Db, organizationId: string, vendorId: string): Promise<boolean> {
  const snap = await db.collection('assessments').where('vendorId', '==', vendorId).limit(100).get();
  const own = snap.docs
    .map((d) => (d.data() || {}) as { organizationId?: unknown; status?: unknown })
    .filter((a) => a.organizationId === organizationId);
  return hasAssessmentUnderWay(own);
}

async function mark(candidates: Candidate[]): Promise<void> {
  for (const c of candidates) {
    try {
      // `update`, not a merging `set`: a vendor deleted since it was read stays deleted.
      await c.snap.ref.update({ reviewReminderFor: c.nextReviewAt });
    } catch (err) {
      console.warn(`[review-reminder] vendor ${c.snap.id} marker not written (non-fatal)`, err);
    }
  }
}

async function announceOrganization(
  db: Db,
  organizationId: string,
  candidates: Candidate[],
  nowMs: number,
  baseUrl: string,
  lookup: AdminLookup,
): Promise<number> {
  const recipients = await adminRecipients(db, organizationId, lookup);
  if (!recipients.length) {
    // Nobody can be told by email; the app still shows "Review due". Marked so
    // an admin who verifies later is not sent old news.
    await mark(candidates);
    return 0;
  }

  // One email per admin per day: when today's email to any admin exists, these
  // vendors came due after it went out and wait for tomorrow's. Checked before
  // anything else is read, so the rest of the day costs one read per admin.
  const utcDay = new Date(nowMs).toISOString().slice(0, 10);
  const mailRefs = recipients.map(({ uid, email }) => ({
    email,
    ref: db.collection(MAIL_COLLECTION).doc(reviewDueMailQueueId(organizationId, utcDay, uid)),
  }));
  for (const { ref } of mailRefs) if ((await ref.get()).exists) return 0;

  // A vendor whose reassessment has started needs no "review due": handled.
  const due: Candidate[] = [];
  const moot: Candidate[] = [];
  for (const c of candidates) {
    ((await reassessmentUnderWay(db, organizationId, c.snap.id)) ? moot : due).push(c);
  }
  await mark(moot);
  if (!due.length) return 0;

  // Longest waiting first; a very large batch is spread over the following days.
  due.sort((a, b) => a.nextReviewAt.localeCompare(b.nextReviewAt));
  const batch = due.slice(0, MAX_VENDORS_PER_DIGEST);

  const mail = buildReviewDueMail({
    vendors: batch.map((c) => ({ id: c.snap.id, name: c.name, reviewDay: c.nextReviewAt.slice(0, 10) })),
    listUrl: `${baseUrl}${REVIEW_DUE_LIST_PATH}`,
  });
  const vendorIds = batch.map((c) => c.snap.id);

  const mails: Array<{ ref: (typeof mailRefs)[number]['ref']; doc: Record<string, unknown> }> = [];
  for (const { email, ref } of mailRefs) {
    const input = { to: email, subject: mail.subject, text: mail.text };
    const invalid = validateMailInput(input);
    if (invalid) {
      console.warn(`[review-reminder] organization ${organizationId}: email not queued (${invalid.error})`);
      continue;
    }
    mails.push({
      ref,
      doc: {
        ...buildMailQueueDocument(input),
        notification: { intentType: 'vendor_review_due', organizationId, vendorIds },
      },
    });
  }
  if (!mails.length) return 0;

  // The emails and the vendors' markers are written together or not at all, so
  // a pass that stops halfway can neither send twice (markers missing) nor skip
  // an admin (markers set, email missing). `create` fails when another server
  // instance queued the same email a moment ago; then nothing here is written.
  // `update` fails for a vendor deleted or changed since it was read (its
  // review date may have moved), which holds the whole workspace back until
  // the next pass reads the vendors afresh.
  const write = db.batch();
  for (const m of mails) write.create(m.ref, m.doc);
  for (const c of batch) {
    const unchanged = c.snap.updateTime ? { lastUpdateTime: c.snap.updateTime } : undefined;
    if (unchanged) write.update(c.snap.ref, { reviewReminderFor: c.nextReviewAt }, unchanged);
    else write.update(c.snap.ref, { reviewReminderFor: c.nextReviewAt });
  }
  try {
    await write.commit();
  } catch (err) {
    if (isAlreadyExistsError(err)) return 0;
    throw err;
  }
  return mails.length;
}

export async function processVendorReviewReminders(
  nowMs: number = Date.now(),
  lookup: AdminLookup = authLookup,
  /** Wall clock for the scan's time budget; injected in tests. */
  clock: () => number = Date.now,
): Promise<number> {
  if (!enabled()) return 0;
  try {
    const baseUrl = resolvePublicAppUrl(process.env.PUBLIC_APP_URL, productionLike());
    const db = getAdminDb();
    // `nextReviewAt` is an ISO string, so a string range on its single-field
    // index is a date range; no composite index.
    const oldest = new Date(nowMs - REVIEW_DUE_WINDOW_DAYS * DAY_MS).toISOString();
    const newest = new Date(nowMs).toISOString();

    const byOrg = new Map<string, Candidate[]>();
    let cursor: unknown = null;
    const startedMs = clock();
    for (let page = 0; ; page += 1) {
      let query = db
        .collection('vendors')
        .where('nextReviewAt', '>=', oldest)
        .where('nextReviewAt', '<=', newest)
        // Newest first: when a pass is cut short by a limit below, the vendors
        // that just came due are still read, and the ones left out are the
        // oldest in the window, which earlier passes have had their turn at.
        .orderBy('nextReviewAt', 'desc')
        .limit(PAGE_SIZE);
      if (cursor) query = query.startAfter(cursor);
      const snap = await query.get();
      if (!snap.docs.length) break;
      for (const docSnap of snap.docs) {
        const data = (docSnap.data() || {}) as Record<string, unknown>;
        const nextReviewAt = typeof data.nextReviewAt === 'string' ? data.nextReviewAt : '';
        const at = Date.parse(nextReviewAt);
        // The range above compares strings; the parsed time decides.
        if (!Number.isFinite(at) || at > nowMs || at < nowMs - REVIEW_DUE_WINDOW_DAYS * DAY_MS) continue;
        if (data.reviewReminderFor === nextReviewAt) continue;
        if (data.status === 'Archived' || data.status === 'Terminated') continue;
        const organizationId = typeof data.organizationId === 'string' ? data.organizationId : '';
        if (!organizationId) continue;
        const list = byOrg.get(organizationId) ?? [];
        list.push({ snap: docSnap, nextReviewAt, name: cleanLabel(data.name, 'A vendor') });
        byOrg.set(organizationId, list);
      }
      if (snap.docs.length < PAGE_SIZE) break;
      cursor = snap.docs[snap.docs.length - 1];
      if (page + 1 >= MAX_SCAN_PAGES || clock() - startedMs >= SCAN_BUDGET_MS) {
        console.warn(
          `[review-reminder] scan stopped after ${(page + 1) * PAGE_SIZE} vendors; older review dates in the window were not checked this pass`,
        );
        break;
      }
    }

    let queued = 0;
    for (const [organizationId, candidates] of byOrg) {
      try {
        queued += await announceOrganization(db, organizationId, candidates, nowMs, baseUrl, lookup);
      } catch (err) {
        // One workspace must not stop the others; nothing was marked, so the next pass retries.
        console.warn(`[review-reminder] organization ${organizationId} skipped (non-fatal)`, err);
      }
    }
    if (queued) console.log(`[review-reminder] queued ${queued} email(s)`);
    return queued;
  } catch (err) {
    console.warn('[review-reminder] tick failed (non-fatal)', err);
    return 0;
  }
}

export function startVendorReviewReminderWorker(): void {
  if (!enabled()) {
    console.log('[review-reminder] disabled (set VENDOR_REVIEW_REMINDER_ENABLED=true)');
    return;
  }
  if (timer) return;
  console.log(`[review-reminder] starting poll every ${pollMs()}ms`);
  void processVendorReviewReminders();
  timer = setInterval(() => void processVendorReviewReminders(), pollMs());
}
