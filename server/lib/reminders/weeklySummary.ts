/**
 * Weekly summary email (#436 B9): once a week the customer's admins get one
 * email that says what waits for them (answers without a decision), what waits
 * for their vendors (questionnaires overdue or due this week), which vendor
 * reviews are due, and what happened in the last seven days.
 *
 * It runs like the workers beside it: a bounded scan, a deterministic mail
 * queue id so nothing is sent twice, and a marker written with the queue entry
 * in one atomic write. Four choices keep it useful:
 *
 *  - nothing is sent in a week with nothing to report;
 *  - a workspace's administrator can turn it off in Settings (the choice is
 *    kept where only the server reads it, see weeklySummarySettings.ts);
 *  - it goes out on Monday from WEEKLY_SUMMARY_HOUR_UTC and is caught up for
 *    SEND_WINDOW_HOURS when the server was not running at that hour; after
 *    that the week is skipped, because Monday's news is stale by Thursday;
 *  - it goes to the customer's verified admins only, never to a vendor, and
 *    carries vendor names, question set names, dates and counts. No answers,
 *    no findings, no risk ratings.
 */
import { getAuth } from 'firebase-admin/auth';
import { FieldPath } from 'firebase-admin/firestore';
import { getAdminDb } from '../adminDb.ts';
import { buildMailQueueDocument, MAIL_COLLECTION, validateMailInput } from '../mailQueue.ts';
import { resolvePublicAppUrl } from '../notificationIntent.ts';
import { isBackWithVendorForRemediation } from '../../../src/lib/vendor/assessmentLifecycle.ts';
import { reviewDueState, REVIEW_DUE_LIST_PATH } from '../../../src/lib/vendor/reviewDue.ts';
import { submittedTimeOf } from '../../../src/lib/vendor/submittedTime.ts';
import { DAY_MS } from './plan.ts';
import { adminRecipients, type AdminLookup } from './statusMail.ts';
import { cleanLabel, isAlreadyExistsError, productionLike, type Db } from './worker.ts';
import {
  orgWantsWeeklySummary,
  weeklySummaryEnabled,
  weeklySummaryMayMail,
  weeklySummarySettingsRef,
} from './weeklySummarySettings.ts';

let timer: ReturnType<typeof setInterval> | null = null;
/** The week this process has finished, so the rest of the send window costs nothing. */
let finishedWeek: string | null = null;

const HOUR_MS = 3_600_000;
const ORG_PAGE_SIZE = 200;
export const MAX_ORG_PAGES = 50;
export const SCAN_BUDGET_MS = 120_000;
/** Assessments and vendors read for one workspace; far above today's volume, logged when hit. */
export const MAX_RECORDS_PER_ORG = 2000;
/** How long after Monday's hour a missed summary is still sent. */
export const SEND_WINDOW_HOURS = 36;
/** Lines written out per section; the rest are counted. */
export const MAX_LISTED = 5;
/** "The last seven days" and "the next seven days". */
export const SUMMARY_DAYS = 7;
export const DEFAULT_HOUR_UTC = 13;

/** With the vendor: sent and not yet submitted. Same set as the reminder worker's. */
const WITH_VENDOR = new Set(['Sent', 'In Progress', 'Due Soon', 'Overdue']);

function pollMs(): number {
  return Math.max(60_000, parseInt(process.env.WEEKLY_SUMMARY_POLL_MS || '900000', 10) || 900_000);
}

export function sendHourUtc(env: NodeJS.ProcessEnv = process.env): number {
  const hour = parseInt(env.WEEKLY_SUMMARY_HOUR_UTC || '', 10);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_HOUR_UTC;
}

/**
 * The week a summary may be sent for at this moment: the UTC date of the
 * Monday whose send window is open, or null outside the window.
 */
export function openWeek(nowMs: number, hourUtc: number = DEFAULT_HOUR_UTC): string | null {
  if (!Number.isFinite(nowMs)) return null;
  const now = new Date(nowMs);
  const sinceMonday = (now.getUTCDay() + 6) % 7;
  let monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - sinceMonday * DAY_MS;
  // Early on a Monday the window that may still be open is last week's.
  if (nowMs < monday + hourUtc * HOUR_MS) monday -= 7 * DAY_MS;
  const start = monday + hourUtc * HOUR_MS;
  if (nowMs >= start + SEND_WINDOW_HOURS * HOUR_MS) return null;
  return new Date(monday).toISOString().slice(0, 10);
}

function idSafe(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-');
}

export function weeklySummaryQueueId(organizationId: string, week: string, uid: string): string {
  return `weekly-summary_${idSafe(organizationId)}_${week.replace(/\D/g, '')}_${idSafe(uid)}`;
}

type Fields = Record<string, unknown>;

export type SummaryLine = { vendorName: string; detail: string };
export type WeeklySummary = {
  /** Answers are in and no decision is recorded. Longest waiting first. */
  waitingForDecision: SummaryLine[];
  /** With the vendor, due date passed. Longest overdue first. */
  overdue: SummaryLine[];
  /** With the vendor, due within SUMMARY_DAYS. Soonest first. */
  dueSoon: SummaryLine[];
  /** Vendors whose review date arrived and whose reassessment has not started. Longest waiting first. */
  reviewsDue: SummaryLine[];
  lastWeek: { sent: number; answered: number; decided: number };
};

function time(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);

/** Midnight UTC of the due day: the stored day when there is one (as the reminder emails print it), else the day of `dueAt`. */
function dueDayMs(a: Fields): number | null {
  if (typeof a.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.dueDate.trim())) {
    const at = Date.parse(`${a.dueDate.trim()}T00:00:00.000Z`);
    if (Number.isFinite(at)) return at;
  }
  const at = time(a.dueAt);
  return at === null ? null : Date.parse(`${day(at)}T00:00:00.000Z`);
}

/** What the email says, from one workspace's assessments and vendors. No I/O. */
export function summarize(
  assessments: ReadonlyArray<Fields>,
  vendors: ReadonlyArray<Fields & { id: string }>,
  nowMs: number,
): WeeklySummary {
  const since = nowMs - SUMMARY_DAYS * DAY_MS;
  const today = Date.parse(`${day(nowMs)}T00:00:00.000Z`);
  const within = (at: number | null) => at !== null && at > since && at <= nowMs;

  const waiting: Array<[number, SummaryLine]> = [];
  const overdue: Array<[number, SummaryLine]> = [];
  const dueSoon: Array<[number, SummaryLine]> = [];
  const lastWeek = { sent: 0, answered: 0, decided: 0 };
  const byVendor = new Map<string, Fields[]>();

  for (const a of assessments) {
    if (typeof a.vendorId === 'string') {
      byVendor.set(a.vendorId, [...(byVendor.get(a.vendorId) ?? []), a]);
    }
    // An archived empty assessment is stored as Completed with archivedAt; nobody answered or decided it.
    if (a.status === 'Archived' || a.archivedAt) continue;
    if (within(time(a.sentAt))) lastWeek.sent += 1;
    // The vendor's submission time: a closing decision moves `completedAt` to the decision.
    const submitted = time(submittedTimeOf(a));
    if (within(submitted)) lastWeek.answered += 1;
    if (within(time(a.decidedAt))) lastWeek.decided += 1;

    const vendorName = cleanLabel(a.vendorName, 'A vendor', 60);
    const what = cleanLabel(a.frameworkName, 'security assessment', 80);
    // Older rows may not say whether the portal is open; the dashboard counts them as waiting too.
    if (a.status === 'Under Review' && a.portalOpen !== true && !isBackWithVendorForRemediation(a)) {
      const waited = submitted === null ? null : Math.max(0, Math.round((today - Date.parse(`${day(submitted)}T00:00:00.000Z`)) / DAY_MS));
      waiting.push([
        submitted ?? nowMs,
        {
          vendorName,
          detail: waited === null ? what : `${what}, ${waited === 0 ? 'answers came in today' : `waiting ${days(waited)}`}`,
        },
      ]);
      continue;
    }
    if (typeof a.status !== 'string' || !WITH_VENDOR.has(a.status)) continue;
    // Sent back for corrections (#481): the due date belonged to the first round, as on the dashboard.
    if (isBackWithVendorForRemediation(a)) continue;
    const due = dueDayMs(a);
    if (due === null) continue;
    // By calendar day, as the app does: a questionnaire due today is not overdue yet.
    if (due < today) {
      overdue.push([due, { vendorName, detail: `${what}, due ${day(due)}, ${days(Math.round((today - due) / DAY_MS))} late` }]);
    } else if (due <= today + SUMMARY_DAYS * DAY_MS) {
      dueSoon.push([due, { vendorName, detail: `${what}, due ${due === today ? 'today' : day(due)}` }]);
    }
  }

  const reviews: Array<[number, SummaryLine]> = [];
  for (const v of vendors) {
    if (reviewDueState({ nextReviewAt: v.nextReviewAt, status: v.status }, byVendor.get(v.id) ?? [], nowMs) !== 'due') continue;
    const at = time(v.nextReviewAt) ?? nowMs;
    reviews.push([at, { vendorName: cleanLabel(v.name, 'A vendor', 60), detail: `review date ${day(at)}` }]);
  }

  const ordered = (rows: Array<[number, SummaryLine]>) => rows.sort((x, y) => x[0] - y[0]).map(([, line]) => line);
  return {
    waitingForDecision: ordered(waiting),
    overdue: ordered(overdue),
    dueSoon: ordered(dueSoon),
    reviewsDue: ordered(reviews),
    lastWeek,
  };
}

/** A week with nothing open and nothing done gets no email. */
export function worthSending(s: WeeklySummary): boolean {
  return (
    s.waitingForDecision.length + s.overdue.length + s.dueSoon.length + s.reviewsDue.length > 0 ||
    s.lastWeek.sent + s.lastWeek.answered + s.lastWeek.decided > 0
  );
}

function section(title: string, lines: SummaryLine[], link?: string): string {
  if (!lines.length) return '';
  const listed = lines.slice(0, MAX_LISTED).map((l) => `- ${l.vendorName}: ${l.detail}`);
  if (lines.length > listed.length) listed.push(`- and ${lines.length - listed.length} more`);
  return `${title} (${lines.length})\n${listed.join('\n')}\n${link ? `${link}\n` : ''}\n`;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function buildWeeklySummaryMail(input: {
  organizationName: string;
  summary: WeeklySummary;
  baseUrl: string;
}): { subject: string; text: string } {
  const { summary: s, baseUrl } = input;
  const headline = [
    s.waitingForDecision.length ? `${s.waitingForDecision.length} waiting for your decision` : '',
    s.overdue.length ? `${s.overdue.length} overdue` : '',
    s.reviewsDue.length ? count(s.reviewsDue.length, 'vendor review due', 'vendor reviews due') : '',
  ].filter(Boolean);
  const w = s.lastWeek;
  const activity =
    w.sent + w.answered + w.decided > 0
      ? `In the last ${SUMMARY_DAYS} days: ${[
          count(w.sent, 'questionnaire sent', 'questionnaires sent'),
          `${w.answered} answered by vendors`,
          count(w.decided, 'decision recorded', 'decisions recorded'),
        ].join(', ')}.\n\n`
      : '';
  return {
    subject: headline.length ? `Your weekly summary: ${headline.join(', ')}` : 'Your weekly summary from Guardentra',
    text:
      `Hello,\n\nHere is this week's vendor review summary for ${input.organizationName}.\n\n` +
      section('Waiting for your decision', s.waitingForDecision, `Review the answers: ${baseUrl}/assessments`) +
      section('Overdue with the vendor', s.overdue) +
      section(`Due in the next ${SUMMARY_DAYS} days`, s.dueSoon) +
      section('Vendor reviews due', s.reviewsDue, `Start a review: ${baseUrl}${REVIEW_DUE_LIST_PATH}`) +
      activity +
      `Open Guardentra: ${baseUrl}/\n\n` +
      'You are receiving this because you are an admin of this Guardentra workspace. ' +
      'An admin can turn this weekly email off in Settings.',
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

/** Only what the summary uses is read: never answers, findings or contact details. */
const FIELDS = {
  assessments: [
    'vendorId', 'vendorName', 'frameworkName', 'status', 'portalOpen', 'sentAt', 'completedAt', 'decidedAt',
    'decisionOutcome', 'archivedAt',
    'dueAt', 'dueDate', 'submittedSnapshot.submittedAt',
  ],
  vendors: ['name', 'status', 'nextReviewAt'],
} as const;

async function orgRecords(db: Db, collection: 'assessments' | 'vendors', organizationId: string) {
  const snap = await db
    .collection(collection)
    .where('organizationId', '==', organizationId)
    .select(...FIELDS[collection])
    .limit(MAX_RECORDS_PER_ORG)
    .get();
  if (snap.docs.length >= MAX_RECORDS_PER_ORG) {
    console.warn(`[weekly-summary] organization ${organizationId}: only the first ${MAX_RECORDS_PER_ORG} ${collection} were read`);
  }
  return {
    rows: snap.docs.map((d) => ({ ...((d.data() || {}) as Fields), id: d.id })),
    complete: snap.docs.length < MAX_RECORDS_PER_ORG,
  };
}

async function summarizeOrganization(
  db: Db,
  organizationId: string,
  organizationName: unknown,
  week: string,
  nowMs: number,
  baseUrl: string,
  lookup: AdminLookup,
): Promise<number> {
  const settingsRef = weeklySummarySettingsRef(db, organizationId);
  const settingsSnap = await settingsRef.get();
  const settings = settingsSnap.exists ? ((settingsSnap.data() || {}) as Fields) : null;
  // Read once per pass, outside the write below: a choice changed in the seconds
  // between this read and the queue write takes effect from the next week.
  if (settings?.weeklySummaryFor === week) return 0;

  // Merged, so the marker never replaces the workspace's choice in the same document.
  const marker = { weeklySummaryFor: week };

  // Marked as well, so turning it on again after Monday's pass starts with the next week's email.
  if (!orgWantsWeeklySummary(settings)) {
    await settingsRef.set(marker, { merge: true });
    return 0;
  }

  // An address outside the test environment's limit counts as no address at all.
  const recipients = await adminRecipients(db, organizationId, async (uid) => {
    const user = await lookup(uid);
    return user && weeklySummaryMayMail(user.email) ? user : null;
  });
  if (!recipients.length) {
    await settingsRef.set(marker, { merge: true });
    return 0;
  }

  const assessments = await orgRecords(db, 'assessments', organizationId);
  const vendors = await orgRecords(db, 'vendors', organizationId);
  // With assessments missing, a vendor whose reassessment is under way could look due: say nothing instead.
  const summary = summarize(assessments.rows, assessments.complete ? vendors.rows : [], nowMs);
  if (!worthSending(summary)) {
    await settingsRef.set(marker, { merge: true });
    return 0;
  }

  const mail = buildWeeklySummaryMail({
    organizationName: cleanLabel(organizationName, 'your workspace', 80),
    summary,
    baseUrl,
  });
  const write = db.batch();
  let mails = 0;
  for (const { uid, email } of recipients) {
    const input = { to: email, subject: mail.subject, text: mail.text };
    const invalid = validateMailInput(input);
    if (invalid) {
      console.warn(`[weekly-summary] organization ${organizationId}: email not queued (${invalid.error})`);
      continue;
    }
    write.create(db.collection(MAIL_COLLECTION).doc(weeklySummaryQueueId(organizationId, week, uid)), {
      ...buildMailQueueDocument(input),
      notification: { intentType: 'weekly_summary', organizationId, week },
    });
    mails += 1;
  }
  // The emails and the marker are written together or not at all. `create`
  // fails when another server instance queued this week's email a moment ago;
  // then nothing here is written and that instance's marker stands.
  write.set(settingsRef, marker, { merge: true });
  try {
    await write.commit();
  } catch (err) {
    if (isAlreadyExistsError(err)) return 0;
    throw err;
  }
  return mails;
}

export async function processWeeklySummaries(
  nowMs: number = Date.now(),
  lookup: AdminLookup = authLookup,
  /** Wall clock for the scan's time budget; injected in tests. */
  clock: () => number = Date.now,
): Promise<number> {
  if (!weeklySummaryEnabled()) return 0;
  const week = openWeek(nowMs, sendHourUtc());
  if (!week || finishedWeek === week) return 0;
  try {
    const baseUrl = resolvePublicAppUrl(process.env.PUBLIC_APP_URL, productionLike());
    const db = getAdminDb();
    let queued = 0;
    let complete = true;
    let cursor: unknown = null;
    const startedMs = clock();
    let overBudget = false;
    // Every pass starts at the first workspace; those already handled cost one small read each.
    for (let page = 0; ; page += 1) {
      let query = db.collection('organizations').orderBy(FieldPath.documentId()).limit(ORG_PAGE_SIZE);
      if (cursor) query = query.startAfter(cursor);
      const snap = await query.get();
      for (const orgSnap of snap.docs) {
        if (clock() - startedMs >= SCAN_BUDGET_MS) {
          overBudget = true;
          break;
        }
        try {
          queued += await summarizeOrganization(
            db,
            orgSnap.id,
            (orgSnap.data() || {}).name,
            week,
            nowMs,
            baseUrl,
            lookup,
          );
        } catch (err) {
          // One workspace must not stop the others; it has no marker, so the next pass retries it.
          complete = false;
          console.warn(`[weekly-summary] organization ${orgSnap.id} skipped (non-fatal)`, err);
        }
      }
      if (!overBudget && snap.docs.length < ORG_PAGE_SIZE) break;
      cursor = snap.docs[snap.docs.length - 1];
      if (overBudget || page + 1 >= MAX_ORG_PAGES) {
        // Workspaces already handled carry this week's marker, so the next pass moves through them quickly.
        complete = false;
        console.warn('[weekly-summary] scan stopped at its limit; the remaining workspaces follow on the next pass');
        break;
      }
    }
    if (complete) finishedWeek = week;
    if (queued) console.log(`[weekly-summary] queued ${queued} email(s) for the week of ${week}`);
    return queued;
  } catch (err) {
    console.warn('[weekly-summary] tick failed (non-fatal)', err);
    return 0;
  }
}

/** Tests only: forget which week this process finished. */
export function resetWeeklySummaryState(): void {
  finishedWeek = null;
}

export function startWeeklySummaryWorker(): void {
  if (!weeklySummaryEnabled()) {
    console.log('[weekly-summary] disabled (set WEEKLY_SUMMARY_ENABLED=true)');
    return;
  }
  if (timer) return;
  console.log(`[weekly-summary] starting poll every ${pollMs()}ms, Mondays from ${sendHourUtc()}:00 UTC`);
  void processWeeklySummaries();
  timer = setInterval(() => void processWeeklySummaries(), pollMs());
}
