import { createHash, randomUUID } from 'node:crypto';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Request, Response } from 'express';
import {
  AI_REVIEW_FILES_PROMPT_VERSION,
  AI_REVIEW_PROMPT_VERSION,
  buildEvidenceReviewFilesPrompt,
  buildEvidenceReviewPrompt,
  buildReviewSources,
  canonicalSourceText,
  droppedCount,
  parseModelFindings,
  validateModelFindings,
  type ReviewFinding,
  type ValidationStats,
} from '../../src/lib/aiReview/evidenceReview.ts';
import {
  buildFilePages,
  canonicalFileText,
  eligibleReviewFiles,
  type EligibleReviewFile,
  type ExtractedReviewFile,
  type ReviewFileSummary,
} from '../../src/lib/aiReview/reviewFiles.ts';
import { hasTerminalOrgDecision } from '../../src/lib/vendor/assessmentLifecycle.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import type { AuditEmitEnvelope } from './audit/types.ts';
import { HttpError, requireOrgAssessmentAccess } from './evidenceAccess.ts';
import { aiReviewFilesNoticeFrom } from './aiFileReviewQuota.ts';

/**
 * AI evidence review for the live assessment review screen.
 *
 * - Sources are read from the stored assessment, never from the request body.
 * - Uploaded files are read only while the uploads switch is on, and only files
 *   the malware scanner marked clean, at the generation it marked clean (#437).
 *   The server extracts their text; a quote from a file is checked against the
 *   page it cites, the same way as a quote from an answer.
 * - The model proposes; only findings whose quotes are found in the vendor's
 *   own answer or comment are stored (see validateModelFindings).
 * - Findings are drafts until a reviewer accepts or rejects each one. Nothing
 *   here records or changes the assessment decision.
 * - Records live in assessment_ai_reviews/{assessmentId}. No Firestore rule
 *   matches that collection, so clients cannot read or write it; this module
 *   is the only reader and writer and checks organization membership itself.
 * - Generation and every finding decision commit a durable audit intent in the
 *   same transaction. The audit payload carries provenance only, no vendor text.
 */

export const AI_REVIEW_COLLECTION = 'assessment_ai_reviews';
export const AI_REVIEW_VERSIONS = 'versions';
export const MAX_DECISION_NOTE_CHARS = 500;

export type FindingDecisionValue = 'accepted' | 'rejected';

export type FindingDecision = {
  decision: FindingDecisionValue;
  decidedBy: string;
  decidedByName: string;
  decidedAt: string;
  note: string;
};

export type StoredFinding = ReviewFinding & {
  decision: FindingDecision | null;
  /** How many times a reviewer has decided this finding; keys the audit event. */
  decisionCount: number;
};

export type StoredAiReview = {
  organizationId: string;
  assessmentId: string;
  reviewId: string;
  status: 'draft';
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  createdByName: string;
  model: string;
  promptVersion: string;
  sourceHash: string;
  coverage: {
    sourcesReviewed: number;
    sourcesOmitted: number;
    truncatedFields: number;
    /** Present when the review covered uploaded files (#437). */
    filePagesRead?: number;
    filePagesOmitted?: number;
  };
  /** One entry per clean uploaded file, read or not. Absent on reviews of answers alone. */
  files?: ReviewFileSummary[];
  /** How many times these same answers and files were read again after a passing failure. */
  fileRetries?: number;
  stats: ValidationStats;
  findings: StoredFinding[];
};

type AuditIntent = AuditEmitEnvelope & { eventId: string };

export type AiReviewTransactionResult<T> = {
  result: T;
  review?: StoredAiReview;
  archive?: StoredAiReview;
  audit?: AuditIntent;
};

export type AiReviewDeps = {
  getAssessment: (assessmentId: string) => Promise<Record<string, unknown> | null>;
  getUser: (uid: string) => Promise<Record<string, unknown> | null>;
  getReview: (assessmentId: string) => Promise<StoredAiReview | null>;
  /**
   * Reads the assessment and the current review, runs `fn`, then writes the
   * returned review, archive copy and audit intent atomically.
   */
  transact: <T>(
    assessmentId: string,
    fn: (ctx: {
      assessment: Record<string, unknown> | null;
      review: StoredAiReview | null;
    }) => Promise<AiReviewTransactionResult<T>>,
  ) => Promise<T>;
  aiAvailable: () => boolean;
  /** `withFiles` is set when the prompt carries file pages (larger input, file citations). */
  generate: (prompt: string, options?: { withFiles?: boolean }) => Promise<{ text: string; model: string }>;
  /**
   * Whether files may be read for this organization: the deployment's switch, the
   * system/uploads switch and the workspace's own choice. 'unknown' means it could
   * not be read. Absent means off, so no file is ever read.
   */
  uploadsState?: (organizationId: string) => Promise<'on' | 'off' | 'unknown'>;
  /**
   * Whether this deployment can read files at all (AI_REVIEW_FILES_ENABLED). Only used to
   * word the reviewer's notice: where it can, a workspace that is off now may be on by the
   * time the button is pressed. Absent means it cannot.
   */
  fileReadingDeployed?: () => boolean;
  /** Fetches and parses eligible files. Absent means no file is read. */
  readFiles?: (files: EligibleReviewFile[]) => Promise<ExtractedReviewFile[]>;
  /**
   * Counts one model call that carries file text against the organization's daily
   * allowance. False means the day is used up. Absent means no allowance is kept.
   */
  reserveFileReview?: (organizationId: string) => Promise<boolean>;
  /** Maps an upstream model failure to a response (shared with the other AI routes). */
  sendUpstreamError: (res: Response, err: unknown) => unknown;
  now?: () => Date;
  newId?: () => string;
};

/**
 * Hash of what a review covers: the answers and comments, plus the clean files
 * it may read (path and generation). With no eligible file the hash is the same
 * as before files were read, so reviews of written answers stay valid.
 */
export function sourceHashOf(
  assessment: Record<string, unknown>,
  files: EligibleReviewFile[] = [],
): {
  hash: string;
  sourceSet: ReturnType<typeof buildReviewSources>;
} {
  const sourceSet = buildReviewSources(assessment);
  const hasher = createHash('sha256').update(canonicalSourceText(sourceSet.sources), 'utf8');
  if (files.length > 0) hasher.update(`\nfiles:${canonicalFileText(files)}`, 'utf8');
  return { hash: hasher.digest('hex'), sourceSet };
}

const CURRENT_PROMPT_VERSIONS: readonly string[] = [
  AI_REVIEW_PROMPT_VERSION,
  AI_REVIEW_FILES_PROMPT_VERSION,
];

/** True when the review was made with a prompt this code still uses. */
function madeWithCurrentMethod(review: Pick<StoredAiReview, 'promptVersion'>): boolean {
  return CURRENT_PROMPT_VERSIONS.includes(review.promptVersion);
}

/**
 * Reading the same answers and files again is allowed this many times. Some
 * "passing" failures repeat on every run (a file that is always too slow), and
 * a rerun can cost a model call, so it must end.
 */
export const MAX_FILE_RETRIES = 2;

/**
 * One review run per assessment at a time in this server process. Ten clicks,
 * or ten browser tabs, must not become ten model calls. Another instance of the
 * server does not see this set; the stored-review check still limits the cost
 * there to one extra call per instance.
 */
const reviewsInFlight = new Set<string>();

/**
 * What a rerun does with the files it read, compared with the stored review:
 * - 'replace' only when everything read before was read again and more was
 *   added, so a new review never covers less than the one it replaces;
 * - otherwise 'keep' the stored findings and their decisions.
 */
export function rerunOutcome(stored: ReviewFileSummary[], now: ReviewFileSummary[]): 'replace' | 'keep' {
  const nowById = new Map(now.map((f) => [f.fileId, f]));
  let gained = false;
  for (const before of stored) {
    const after = nowById.get(before.fileId);
    const afterPages = after && after.status === 'read' ? after.pagesRead : 0;
    const beforePages = before.status === 'read' ? before.pagesRead : 0;
    if (afterPages < beforePages) return 'keep';
    if (afterPages > beforePages) gained = true;
  }
  return gained ? 'replace' : 'keep';
}

/**
 * For a kept review: a file that could not be read "just now" and has since
 * turned out to be unreadable for good is shown as such. Files that were read
 * keep their entry, because the stored findings come from that read.
 */
function settledFileStates(stored: ReviewFileSummary[], now: ReviewFileSummary[]): ReviewFileSummary[] {
  const nowById = new Map(now.map((f) => [f.fileId, f]));
  return stored.map((before) => {
    const after = nowById.get(before.fileId);
    if (before.status !== 'try_again' || !after) return before;
    if (after.status === 'read' || after.status === 'try_again') return before;
    return { ...before, status: after.status, pagesRead: 0, pagesTotal: after.pagesTotal };
  });
}

/** A file could not be read for a passing reason when the review ran; running again may read it. */
function hasRetryableFile(review: Pick<StoredAiReview, 'files' | 'fileRetries'>): boolean {
  if ((review.fileRetries || 0) >= MAX_FILE_RETRIES) return false;
  return (review.files || []).some((f) => f.status === 'try_again');
}

async function uploadsStateFor(
  deps: Pick<AiReviewDeps, 'uploadsState' | 'readFiles'>,
  organizationId: string,
): Promise<'on' | 'off' | 'unknown'> {
  if (!deps.uploadsState || !deps.readFiles) return 'off';
  // No organization, no workspace choice to go by: no file is read.
  if (!organizationId) return 'off';
  try {
    const state = await deps.uploadsState(organizationId);
    return state === 'on' || state === 'off' ? state : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * The files this review may read right now. Empty whenever the uploads switch is off, and
 * without the files uploaded before the vendor notice existed where the deployment names
 * that moment (AI_REVIEW_FILES_NOTICE_FROM).
 */
function reviewFilesOf(
  assessmentId: string,
  assessment: Record<string, unknown>,
  uploadsOn: boolean,
): EligibleReviewFile[] {
  return eligibleReviewFiles(assessmentId, assessment, uploadsOn, aiReviewFilesNoticeFrom());
}

function caller(req: Request): DecodedIdToken {
  const user = (req as Request & { user?: DecodedIdToken }).user;
  // The shared auth middleware lets local demos through without a token. This
  // feature reads and writes tenant records, so it needs a verified uid everywhere.
  if (!user || typeof user.uid !== 'string' || !user.uid.trim()) {
    throw new HttpError(401, 'Authentication required');
  }
  return user;
}

function callerName(decoded: DecodedIdToken): string {
  const name = typeof decoded.name === 'string' ? decoded.name.trim() : '';
  const email = typeof decoded.email === 'string' ? decoded.email.trim() : '';
  return (name || email || 'Reviewer').slice(0, 120);
}

function tenantOf(assessment: Record<string, unknown>): string {
  return String(assessment.organizationId || '').trim();
}

/** A stored review is only ever returned to the organization that owns the assessment. */
function reviewForAssessment(
  review: StoredAiReview | null,
  assessmentId: string,
  assessment: Record<string, unknown>,
): StoredAiReview | null {
  if (!review) return null;
  if (review.assessmentId !== assessmentId) return null;
  if (!review.organizationId || review.organizationId !== tenantOf(assessment)) return null;
  return review;
}

/** What the browser gets: no uids, plus whether the answers changed or the record is locked. */
export function toReviewView(
  review: StoredAiReview,
  assessment: Record<string, unknown>,
  uploadsOn = false,
) {
  const current = sourceHashOf(assessment, reviewFilesOf(review.assessmentId, assessment, uploadsOn));
  const answersChanged = current.hash !== review.sourceHash;
  const locked = hasTerminalOrgDecision(assessment);
  const methodChanged = !locked && !madeWithCurrentMethod(review);
  return {
    reviewId: review.reviewId,
    createdAt: review.createdAt,
    createdByName: review.createdByName,
    model: review.model,
    promptVersion: review.promptVersion,
    // Out of date when the vendor's answers or readable files changed, or when the review method (prompt and
    // server checks) changed since it ran. Either way it can be run again and not decided on.
    // Once the assessment decision is recorded the review is a closed record: a later method
    // change does not mark it.
    stale: answersChanged || methodChanged,
    // 'files': the answers are as they were, and uploaded files that can be read are new or
    // changed. A review that covered files cannot tell the two apart and reports 'answers'.
    staleReason: answersChanged
      ? !review.files && sourceHashOf(assessment).hash === review.sourceHash
        ? ('files' as const)
        : ('answers' as const)
      : methodChanged
        ? ('method' as const)
        : null,
    locked,
    coverage: review.coverage,
    files: (review.files || []).map((f) => ({
      fileId: f.fileId,
      fileName: f.fileName,
      questionNumber: f.questionNumber,
      status: f.status,
      pagesRead: f.pagesRead,
      pagesTotal: f.pagesTotal,
    })),
    // A file could not be read for a passing reason: the same inputs may be reviewed once more.
    canRetryFiles: !locked && !answersChanged && !methodChanged && hasRetryableFile(review),
    discarded: droppedCount(review.stats),
    findings: review.findings.map((f) => ({
      id: f.id,
      type: f.type,
      severity: f.severity,
      title: f.title,
      detail: f.detail,
      citations: f.citations.map((c) => ({
        sourceId: c.sourceId,
        questionId: c.questionId,
        questionNumber: c.questionNumber,
        field: c.field,
        quote: c.quote,
        context: c.context || c.quote,
        contextStart: c.context ? c.contextStart || 0 : 0,
        ...(c.field === 'file' ? { fileName: c.fileName || 'Uploaded file', page: c.page || 0 } : {}),
      })),
      decision: f.decision
        ? {
            decision: f.decision.decision,
            decidedByName: f.decision.decidedByName,
            decidedAt: f.decision.decidedAt,
            note: f.decision.note,
          }
        : null,
    })),
  };
}

export type AiReviewView = ReturnType<typeof toReviewView>;

function decisionsOf(review: StoredAiReview): string {
  return JSON.stringify(review.findings.map((f) => [f.id, f.decision || null, f.decisionCount || 0]));
}

/** A failure of the model call itself, as opposed to our own storage or code. */
class UpstreamAiError extends Error {
  constructor(readonly original: unknown) {
    super('AI upstream failure');
  }
}

function sendError(res: Response, err: unknown, deps: Pick<AiReviewDeps, 'sendUpstreamError'>) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof UpstreamAiError) {
    deps.sendUpstreamError(res, err.original);
    return;
  }
  console.error('[ai] evidence review request failed', err);
  res.status(500).json({ error: 'The request could not be completed. Nothing was changed.' });
}

/** Same shape rule as the other assessment routes: a plain document id, never a path. */
function assessmentIdFrom(raw: unknown): string {
  const assessmentId = String(raw || '').trim();
  if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
    throw new HttpError(400, 'A valid assessmentId is required.');
  }
  return assessmentId;
}

async function loadAuthorizedAssessment(
  decoded: DecodedIdToken,
  assessmentId: string,
  deps: Pick<AiReviewDeps, 'getAssessment' | 'getUser'>,
): Promise<Record<string, unknown>> {
  const assessment = await deps.getAssessment(assessmentId);
  // Someone with no organization learns nothing. A member of some organization
  // can tell a missing id (404) from another tenant's id (403); ids are random.
  if (!assessment) {
    const user = await deps.getUser(decoded.uid);
    if (!user || !String(user.organizationId || '').trim()) {
      throw new HttpError(403, 'Organization membership required');
    }
    throw new HttpError(404, 'Assessment not found');
  }
  await requireOrgAssessmentAccess(decoded, assessment, deps.getUser);
  return assessment;
}

/** GET /api/ai/assessment-review?assessmentId= — the stored review, no model call. */
export async function handleAiReviewGet(req: Request, res: Response, deps: AiReviewDeps) {
  try {
    const decoded = caller(req);
    const assessmentId = assessmentIdFrom(req.query?.assessmentId);
    const assessment = await loadAuthorizedAssessment(decoded, assessmentId, deps);
    const review = reviewForAssessment(await deps.getReview(assessmentId), assessmentId, assessment);
    const filesState = await uploadsStateFor(deps, tenantOf(assessment));
    res.json({
      review: review ? toReviewView(review, assessment, filesState === 'on') : null,
      // Lets the screen say before the first run that uploaded files will be read (#437).
      // true: the next run reads files. false: this deployment reads none. null: it may,
      // because the switches cannot be read just now or the workspace's choice, off at this
      // moment, can change before the button is pressed; the screen then says "may".
      filesOn: filesState === 'on' ? true : filesState === 'unknown' || deps.fileReadingDeployed?.() === true ? null : false,
    });
  } catch (err) {
    sendError(res, err, deps);
  }
}

/** POST /api/ai/assessment-review { assessmentId } — run the model and store draft findings. */
export async function handleAiReviewGenerate(req: Request, res: Response, deps: AiReviewDeps) {
  try {
    const decoded = caller(req);
    const assessmentId = assessmentIdFrom(req.body?.assessmentId);
    const assessment = await loadAuthorizedAssessment(decoded, assessmentId, deps);
    if (hasTerminalOrgDecision(assessment)) {
      throw new HttpError(409, 'This assessment already has a recorded decision.');
    }
    const uploadsState = await uploadsStateFor(deps, tenantOf(assessment));
    // Not knowing whether files may be read is no basis for a paid run: a review made
    // without them would go out of date as soon as the switch can be read again.
    if (uploadsState === 'unknown') {
      res.status(503).json({ error: 'The review could not start just now. Try again in a moment.' });
      return;
    }
    if (reviewsInFlight.has(assessmentId)) {
      res.status(409).json({ error: 'An AI review of this assessment is already running. Wait for it to finish.' });
      return;
    }
    reviewsInFlight.add(assessmentId);
    try {
      await runGenerate(res, deps, { decoded, assessmentId, assessment, uploadsOn: uploadsState === 'on' });
    } finally {
      reviewsInFlight.delete(assessmentId);
    }
  } catch (err) {
    sendError(res, err, deps);
  }
}

async function runGenerate(
  res: Response,
  deps: AiReviewDeps,
  args: {
    decoded: DecodedIdToken;
    assessmentId: string;
    assessment: Record<string, unknown>;
    uploadsOn: boolean;
  },
): Promise<void> {
  const { decoded, assessmentId, assessment, uploadsOn } = args;
  {
    const eligibleFiles = reviewFilesOf(assessmentId, assessment, uploadsOn);
    const { hash, sourceSet } = sourceHashOf(assessment, eligibleFiles);
    if (sourceSet.sources.length === 0) {
      throw new HttpError(409, 'There are no vendor answers to review yet.');
    }

    // Same answers, same files, same method: return the stored review instead of paying for a
    // second run. The one exception is a file that could not be read for a passing reason last time.
    const existing = reviewForAssessment(await deps.getReview(assessmentId), assessmentId, assessment);
    if (
      existing &&
      existing.sourceHash === hash &&
      madeWithCurrentMethod(existing) &&
      !hasRetryableFile(existing)
    ) {
      res.json({ review: toReviewView(existing, assessment, uploadsOn), reused: true });
      return;
    }

    if (!deps.aiAvailable()) {
      res.status(503).json({ error: 'AI review is not available here.', code: 'manual_review' });
      return;
    }

    // Files are fetched and parsed only now, after access, the uploads switch and the AI
    // budget have all been checked. readFiles never throws; a file it cannot read is listed.
    const extracted =
      eligibleFiles.length > 0 && deps.readFiles ? await deps.readFiles(eligibleFiles) : [];
    const fileSet = buildFilePages(extracted);
    const retryOf = existing && existing.sourceHash === hash && madeWithCurrentMethod(existing) ? existing : null;
    // The reader was too busy to take a file and nothing was read: this is load, not a result.
    // No review is stored, no model call is made and no rerun is used up.
    if (fileSet.pages.length === 0 && extracted.some((e) => e.status === 'try_again' && e.busy)) {
      res.status(503).json({
        error: 'The uploaded files could not be read just now because the server is busy. Try again in a moment.',
      });
      return;
    }
    const withFiles = fileSet.pages.length > 0;
    const willCallModel = !retryOf || rerunOutcome(retryOf.files || [], fileSet.files) !== 'keep';
    // Reviews that carry file text are the expensive ones. Each model call is counted, also
    // one that then fails, so neither many assessments nor repeated failures can run up a bill.
    // Asked before a rerun is counted: a review refused here must not use up a rerun.
    if (willCallModel && withFiles && deps.reserveFileReview && !(await deps.reserveFileReview(tenantOf(assessment)))) {
      throw new HttpError(
        429,
        "Today's limit of AI reviews with uploaded files is reached for this workspace. Try again tomorrow.",
      );
    }
    let fileRetries = 0;
    if (retryOf) {
      // Count the attempt before anything is paid for, so a rerun whose model call fails or
      // times out is still counted. A rerun replaces the stored review only when it covers
      // everything that one covered and more; otherwise the findings and decisions stay.
      const outcome = rerunOutcome(retryOf.files || [], fileSet.files);
      // A rerun that changes nothing because the reader was busy is load, not an attempt.
      const counted = !(outcome === 'keep' && extracted.some((e) => e.busy));
      const kept = await deps.transact(assessmentId, async ({ assessment: latest, review: stored }) => {
        if (!latest) throw new HttpError(404, 'Assessment not found');
        await requireOrgAssessmentAccess(decoded, latest, deps.getUser);
        if (hasTerminalOrgDecision(latest)) {
          throw new HttpError(409, 'This assessment already has a recorded decision.');
        }
        const current = reviewForAssessment(stored, assessmentId, latest);
        if (!current || current.reviewId !== retryOf.reviewId) {
          throw new HttpError(409, 'This AI review was replaced by a newer one. Reload and try again.');
        }
        // Counted from the stored review, not from the copy read before the files were:
        // two reruns at the same time on different servers must not share one number.
        const used = current.fileRetries || 0;
        if (counted && used >= MAX_FILE_RETRIES) {
          throw new HttpError(409, 'The files of this AI review cannot be read again. Reload to see it.');
        }
        const next: StoredAiReview = {
          ...current,
          ...(counted ? { fileRetries: used + 1 } : {}),
          ...(outcome === 'keep' && current.files
            ? { files: settledFileStates(current.files, fileSet.files) }
            : {}),
        };
        return { result: { review: next, assessment: latest }, review: next };
      });
      if (outcome === 'keep') {
        res.json({ review: toReviewView(kept.review, kept.assessment, uploadsOn), reused: true });
        return;
      }
      fileRetries = kept.review.fileRetries || 0;
    }
    const promptVersion = withFiles ? AI_REVIEW_FILES_PROMPT_VERSION : AI_REVIEW_PROMPT_VERSION;
    const prompt = withFiles
      ? buildEvidenceReviewFilesPrompt(sourceSet.sources, fileSet.pages)
      : buildEvidenceReviewPrompt(sourceSet.sources);

    const generated = await deps.generate(prompt, { withFiles }).catch((err: unknown) => {
      throw new UpstreamAiError(err);
    });
    const proposed = parseModelFindings(generated.text);
    if (!proposed) {
      throw new HttpError(502, 'The AI returned a result that could not be read. Nothing was saved.');
    }
    const { findings, stats } = validateModelFindings(proposed, sourceSet.sources, fileSet.pages);

    const nowIso = (deps.now?.() || new Date()).toISOString();
    const reviewId = deps.newId?.() || randomUUID();
    const saved = await deps.transact(assessmentId, async ({ assessment: latest, review: previous }) => {
      if (!latest) throw new HttpError(404, 'Assessment not found');
      await requireOrgAssessmentAccess(decoded, latest, deps.getUser);
      if (hasTerminalOrgDecision(latest)) {
        throw new HttpError(409, 'This assessment already has a recorded decision.');
      }
      const tenantId = tenantOf(latest);
      if (!tenantId) throw new HttpError(500, 'Assessment organization is required');
      const review: StoredAiReview = {
        organizationId: tenantId,
        assessmentId,
        reviewId,
        status: 'draft',
        createdAt: nowIso,
        updatedAt: nowIso,
        createdBy: decoded.uid,
        createdByName: callerName(decoded),
        model: String(generated.model || 'unknown').slice(0, 80),
        promptVersion,
        // The hash of what the review covered, even if answers or files changed meanwhile.
        sourceHash: hash,
        coverage: {
          sourcesReviewed: sourceSet.sources.length,
          sourcesOmitted: sourceSet.omitted,
          truncatedFields: sourceSet.truncatedFields,
          ...(eligibleFiles.length > 0
            ? { filePagesRead: fileSet.pages.length, filePagesOmitted: fileSet.pagesOmitted }
            : {}),
        },
        ...(eligibleFiles.length > 0 ? { files: fileSet.files } : {}),
        ...(fileRetries > 0 ? { fileRetries } : {}),
        stats,
        findings: findings.map((f) => ({ ...f, decision: null, decisionCount: 0 })),
      };
      const prior = reviewForAssessment(previous, assessmentId, latest);
      // A choice recorded on the old review while its files were being read again (possibly on
      // another server) must not vanish into the archive: keep the old review and say so.
      // The same holds when another server finished its own rerun first: that newer review, and
      // any choice recorded on it, is not archived by this one.
      if (retryOf && (!prior || prior.reviewId !== retryOf.reviewId)) {
        throw new HttpError(409, 'This AI review was replaced by a newer one. Reload to see it.');
      }
      if (retryOf && prior && decisionsOf(prior) !== decisionsOf(retryOf)) {
        throw new HttpError(
          409,
          'A choice was recorded on this AI review while its files were being read again. Nothing was replaced. Reload to see it.',
        );
      }
      return {
        result: { review, assessment: latest },
        review,
        archive: prior || undefined,
        audit: {
          eventId: materialAuditEventId([tenantId, 'ai_review.generated', assessmentId, reviewId]),
          tenantId,
          eventType: 'ai_review.generated',
          actorId: decoded.uid,
          actorType: 'user',
          objectType: 'assessment',
          objectId: assessmentId,
          createdAt: nowIso,
          payload: {
            reviewId,
            operation: 'evidence_review',
            model: review.model,
            promptVersion: review.promptVersion,
            sourceHash: hash,
            sourcesReviewed: review.coverage.sourcesReviewed,
            sourcesOmitted: review.coverage.sourcesOmitted,
            // Counts only: no file name, path or text (#17).
            filesEligible: eligibleFiles.length,
            filesRead: fileSet.files.filter((f) => f.status === 'read').length,
            filePagesRead: fileSet.pages.length,
            findingsProposed: stats.proposed,
            findingsKept: stats.kept,
            findingsDiscarded: droppedCount(stats),
            replacedReviewId: prior?.reviewId || null,
          },
        },
      };
    });

    res.json({ review: toReviewView(saved.review, saved.assessment, uploadsOn), reused: false });
  }
}

/**
 * POST /api/ai/assessment-review-decision
 * { assessmentId, reviewId, findingId, decision: 'accepted' | 'rejected', note? }
 */
export async function handleAiReviewDecision(req: Request, res: Response, deps: AiReviewDeps) {
  try {
    const decoded = caller(req);
    const assessmentId = assessmentIdFrom(req.body?.assessmentId);
    const reviewId = String(req.body?.reviewId || '').trim();
    const findingId = String(req.body?.findingId || '').trim();
    const decision = String(req.body?.decision || '').trim() as FindingDecisionValue;
    const note = String(req.body?.note || '').trim();
    if (!reviewId || !findingId) throw new HttpError(400, 'reviewId and findingId are required.');
    if (decision !== 'accepted' && decision !== 'rejected') {
      throw new HttpError(400, 'decision must be accepted or rejected.');
    }
    if (note.length > MAX_DECISION_NOTE_CHARS) {
      throw new HttpError(400, `note must be ${MAX_DECISION_NOTE_CHARS} characters or fewer.`);
    }
    // Refuse a foreign or missing assessment before opening a transaction.
    const authorized = await loadAuthorizedAssessment(decoded, assessmentId, deps);
    // Whether the review is still current depends on the switch: without it, record nothing.
    const uploadsState = await uploadsStateFor(deps, tenantOf(authorized));
    if (uploadsState === 'unknown') {
      res.status(503).json({ error: 'Your choice could not be saved just now. Try again in a moment.' });
      return;
    }
    const uploadsOn = uploadsState === 'on';
    // A review being made right now may replace the stored one; a choice saved in that
    // moment would go into the archive and vanish from the screen.
    if (reviewsInFlight.has(assessmentId)) {
      throw new HttpError(409, 'An AI review of this assessment is running. Try again when it has finished.');
    }

    const nowIso = (deps.now?.() || new Date()).toISOString();
    const saved = await deps.transact(assessmentId, async ({ assessment, review: stored }) => {
      if (!assessment) throw new HttpError(404, 'Assessment not found');
      await requireOrgAssessmentAccess(decoded, assessment, deps.getUser);
      if (hasTerminalOrgDecision(assessment)) {
        throw new HttpError(409, 'The assessment decision is recorded. AI findings can no longer be changed.');
      }
      const review = reviewForAssessment(stored, assessmentId, assessment);
      if (!review) throw new HttpError(404, 'AI review not found');
      if (review.reviewId !== reviewId) {
        throw new HttpError(409, 'This AI review was replaced by a newer one. Reload and try again.');
      }
      // A finding quotes the answers as they were. Once the vendor changes them,
      // it must not be accepted into the record; the reviewer runs the review again.
      const filesNow = reviewFilesOf(assessmentId, assessment, uploadsOn);
      if (sourceHashOf(assessment, filesNow).hash !== review.sourceHash) {
        throw new HttpError(
          409,
          "The vendor's answers or files changed after this AI review ran. Run it again before accepting or rejecting findings.",
        );
      }
      if (!madeWithCurrentMethod(review)) {
        throw new HttpError(
          409,
          'The AI review method was updated after this review ran. Run it again before accepting or rejecting findings.',
        );
      }
      const index = review.findings.findIndex((f) => f.id === findingId);
      if (index < 0) throw new HttpError(404, 'Finding not found');
      const finding = review.findings[index];
      if (finding.decision && finding.decision.decision === decision && finding.decision.note === note) {
        return { result: { review, assessment } };
      }
      const tenantId = tenantOf(assessment);
      const sequence = (finding.decisionCount || 0) + 1;
      const nextFinding: StoredFinding = {
        ...finding,
        decisionCount: sequence,
        decision: {
          decision,
          decidedBy: decoded.uid,
          decidedByName: callerName(decoded),
          decidedAt: nowIso,
          note,
        },
      };
      const next: StoredAiReview = {
        ...review,
        updatedAt: nowIso,
        findings: review.findings.map((f, i) => (i === index ? nextFinding : f)),
      };
      return {
        result: { review: next, assessment },
        review: next,
        audit: {
          eventId: materialAuditEventId([
            tenantId,
            'ai_review.finding_decided',
            assessmentId,
            reviewId,
            findingId,
            sequence,
          ]),
          tenantId,
          eventType: 'ai_review.finding_decided',
          actorId: decoded.uid,
          actorType: 'user',
          objectType: 'assessment',
          objectId: assessmentId,
          createdAt: nowIso,
          payload: {
            reviewId,
            findingId,
            findingType: finding.type,
            severity: finding.severity,
            decision,
            previousDecision: finding.decision?.decision || null,
            hasNote: Boolean(note),
            model: review.model,
            promptVersion: review.promptVersion,
          },
        },
      };
    });

    res.json({ review: toReviewView(saved.review, saved.assessment, uploadsOn) });
  } catch (err) {
    sendError(res, err, deps);
  }
}

/** Firestore-backed reads and the atomic write used by the live routes. */
export function liveAiReviewStore(getDb: () => Firestore): Pick<
  AiReviewDeps,
  'getAssessment' | 'getUser' | 'getReview' | 'transact'
> {
  return {
    async getAssessment(assessmentId) {
      const snap = await getDb().collection('assessments').doc(assessmentId).get();
      return snap.exists ? ((snap.data() || {}) as Record<string, unknown>) : null;
    },
    async getUser(uid) {
      const snap = await getDb().collection('users').doc(uid).get();
      return snap.exists ? ((snap.data() || {}) as Record<string, unknown>) : null;
    },
    async getReview(assessmentId) {
      const snap = await getDb().collection(AI_REVIEW_COLLECTION).doc(assessmentId).get();
      return snap.exists ? (snap.data() as StoredAiReview) : null;
    },
    async transact(assessmentId, fn) {
      const db = getDb();
      const assessmentRef = db.collection('assessments').doc(assessmentId);
      const reviewRef = db.collection(AI_REVIEW_COLLECTION).doc(assessmentId);
      return db.runTransaction(async (tx) => {
        const [assessmentSnap, reviewSnap] = await Promise.all([tx.get(assessmentRef), tx.get(reviewRef)]);
        const outcome = await fn({
          assessment: assessmentSnap.exists ? ((assessmentSnap.data() || {}) as Record<string, unknown>) : null,
          review: reviewSnap.exists ? (reviewSnap.data() as StoredAiReview) : null,
        });
        // All reads (including the audit journal read) happen before any write.
        const preparedAudit = outcome.audit
          ? await prepareMaterialAuditIntent(tx, db, outcome.audit)
          : null;
        if (outcome.archive) {
          tx.set(reviewRef.collection(AI_REVIEW_VERSIONS).doc(outcome.archive.reviewId), outcome.archive);
        }
        if (outcome.review) tx.set(reviewRef, outcome.review);
        if (preparedAudit) commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return outcome.result;
      });
    },
  };
}
