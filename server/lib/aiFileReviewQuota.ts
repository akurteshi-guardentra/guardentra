import type { Firestore } from 'firebase-admin/firestore';

/** Server-only counter, one document per organization and UTC day. No client rule matches it. */
export const AI_FILE_REVIEW_QUOTA_COLLECTION = 'ai_file_review_quota';
/**
 * AI reviews that read uploaded files, per organization and UTC day. A review
 * with a long report costs an estimated 15 to 20 US cents, so the default keeps
 * one organization under about US$5 a day. `AI_FILE_REVIEWS_PER_DAY` overrides it.
 */
export const DEFAULT_AI_FILE_REVIEWS_PER_DAY = 25;

export function aiFileReviewsPerDay(env: Record<string, string | undefined> = process.env): number {
  const raw = String(env.AI_FILE_REVIEWS_PER_DAY ?? '').trim();
  const value = Number(raw);
  return raw !== '' && Number.isInteger(value) && value >= 0 && value <= 10_000
    ? value
    : DEFAULT_AI_FILE_REVIEWS_PER_DAY;
}

export function aiFileReviewQuotaDocId(organizationId: string, now: Date): string {
  return `${organizationId}_${now.toISOString().slice(0, 10).replace(/-/g, '')}`;
}

/**
 * Counts one model call that carries file text against the organization's day.
 * Returns false, and counts nothing, when the day is used up. A call that then
 * fails stays counted: failed calls are paid for as well.
 */
export async function reserveAiFileReview(
  db: Firestore,
  organizationId: string,
  now: Date,
  cap: number,
): Promise<boolean> {
  if (!organizationId) return false;
  const ref = db.collection(AI_FILE_REVIEW_QUOTA_COLLECTION).doc(aiFileReviewQuotaDocId(organizationId, now));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const used = snap.exists && typeof snap.data()?.count === 'number' ? (snap.data()?.count as number) : 0;
    if (used >= cap) return false;
    tx.set(ref, { organizationId, day: now.toISOString().slice(0, 10), count: used + 1 }, { merge: true });
    return true;
  });
}

/**
 * The switch for AI file reading itself, separate from the uploads switch. Off unless
 * `AI_REVIEW_FILES_ENABLED` is "true" or "1" (case and surrounding spaces ignored). While it is off the AI review reads
 * written answers only, whatever system/uploads says: switching uploads on must not, by
 * itself, send text from uploaded documents to the AI provider.
 */
export function aiReviewFilesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = String(env.AI_REVIEW_FILES_ENABLED ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1';
}

/**
 * The moment from which vendors have been told that an AI review may read their files
 * (#437), as epoch milliseconds: AI_REVIEW_FILES_NOTICE_FROM, an ISO time with a zone
 * ("2027-01-05T00:00:00Z"). Files the scanner checked before it are never read, because
 * they were uploaded without the notice. Not set: null, no time condition. Set to anything
 * that is not such a time: NaN, and no file is read, so a typing mistake cannot widen it.
 */
export function aiReviewFilesNoticeFrom(env: Record<string, string | undefined> = process.env): number | null {
  const raw = String(env.AI_REVIEW_FILES_NOTICE_FROM || '').trim();
  if (!raw) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(raw);
  if (!m) return NaN;
  // Date.parse rolls an impossible day ("02-31") or hour ("24:00") forward instead of
  // refusing it; such a value is a typing mistake and reads no file either.
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6] || '0'].map(Number);
  const wall = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const real =
    wall.getUTCFullYear() === year && wall.getUTCMonth() === month - 1 && wall.getUTCDate() === day &&
    wall.getUTCHours() === hour && wall.getUTCMinutes() === minute && wall.getUTCSeconds() === second;
  return real ? Date.parse(raw) : NaN;
}

/**
 * Whether the vendor's upload screen says that an AI review may read the files (#437).
 * A notice, not a permission, and deliberately wider than the reading condition: it does
 * not look at the workspace's own choice. A file uploaded while that choice is off is read
 * once an administrator turns it on, so the vendor is told wherever the deployment can read
 * files at all. It also keeps the customer's choice from link holders.
 */
export function vendorAiFileNotice(
  uploadsEnabled: boolean,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return uploadsEnabled === true && aiReviewFilesEnabled(env);
}

/**
 * What the AI review is told about uploads. With file reading switched off it is always
 * 'off' and system/uploads is not even read, so the review behaves as it did before files.
 */
export async function aiReviewUploadsState(
  readSwitch: () => Promise<'on' | 'off' | 'unknown'>,
  env: Record<string, string | undefined> = process.env,
  /**
   * The workspace's own choice (Settings, off unless an administrator turned it on).
   * Asked only when the deployment reads files and uploads are on. A failed read is
   * 'unknown', never 'on'. Required: a caller that has no workspace to ask gets 'off'.
   */
  workspaceAllows: () => Promise<boolean> = async () => false,
): Promise<'on' | 'off' | 'unknown'> {
  if (!aiReviewFilesEnabled(env)) return 'off';
  const uploads = await readSwitch();
  if (uploads !== 'on') return uploads;
  try {
    return (await workspaceAllows()) === true ? 'on' : 'off';
  } catch {
    return 'unknown';
  }
}
