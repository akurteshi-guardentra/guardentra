import { createHash, randomUUID } from 'node:crypto';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Request, Response } from 'express';
import { buildReviewSources, canonicalSourceText } from '../../src/lib/aiReview/evidenceReview.ts';
import {
  MAX_VERDICT_NOTE_CHARS,
  STANDARD_CHECK_PROMPT_VERSION,
  STANDARD_VERDICTS,
  buildStandardCheckPrompt,
  cleanRequirementText,
  parseModelChecks,
  summarizeVerdicts,
  validateStandardDrafts,
  type AiReading,
  type StandardDraft,
  type StandardDraftStats,
  type StandardRequirement,
  type StandardVerdict,
} from '../../src/lib/vendorStandard/standard.ts';
import { hasTerminalOrgDecision } from '../../src/lib/vendor/assessmentLifecycle.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import type { AuditEmitEnvelope } from './audit/types.ts';
import { HttpError, requireOrgAssessmentAccess } from './evidenceAccess.ts';
import {
  standardHash,
  storedStandardOf,
  vendorStandardRef,
  type StoredVendorStandard,
} from './vendorStandard.ts';

/**
 * Judging one assessment against the workspace's own vendor standard (#436 B11).
 *
 * - A reviewer records, per requirement, "met", "not met" or "not applicable". Only
 *   that is a verdict. It is stored with the wording of the requirement it was given
 *   for, so a verdict never silently moves to a reworded requirement.
 * - The AI can prepare a draft reading per requirement from the vendor's stored
 *   written answers (never from the request, never from uploaded files). A draft is
 *   kept only with a quote found in the vendor's own words, or as "not addressed"
 *   with a fixed sentence of ours. A draft is never a verdict and records nothing.
 * - Nothing here records or changes the assessment decision. Once that decision is
 *   recorded, the check is a closed record.
 * - Records live in assessment_standard_checks/{assessmentId}. No Firestore rule
 *   matches that collection, so clients cannot read or write it; this module is the
 *   only reader and writer and checks organization membership itself.
 * - Every verdict and every AI run commits an audit journal entry in the same
 *   transaction. The entries carry ids, counts and hashes; no vendor text, no note.
 */

export const STANDARD_CHECK_COLLECTION = 'assessment_standard_checks';

export type StoredVerdict = {
  verdict: StandardVerdict;
  note: string;
  /** The requirement as it read when the verdict was recorded. */
  requirementText: string;
  standardVersion: number;
  /** Hash of the vendor's answers the reviewer was looking at. */
  sourceHash: string;
  /** What the AI draft said at that moment, if one was on screen. */
  aiReading: AiReading | null;
  decidedBy: string;
  decidedByName: string;
  decidedAt: string;
  /** How many times this requirement was judged on this assessment; keys the audit entry. */
  decisionCount: number;
};

export type StoredAiDrafts = {
  runId: string;
  createdAt: string;
  createdBy: string;
  createdByName: string;
  model: string;
  promptVersion: string;
  /** Hash of the vendor's answers the drafts were made from. */
  sourceHash: string;
  standardVersion: number;
  standardHash: string;
  sourcesReviewed: number;
  sourcesOmitted: number;
  stats: StandardDraftStats;
  drafts: StandardDraft[];
};

export type StoredStandardCheck = {
  organizationId: string;
  assessmentId: string;
  updatedAt: string;
  /** The standard as it was at the last write: what a closed record shows. */
  standardVersion: number;
  requirements: StandardRequirement[];
  verdicts: Record<string, StoredVerdict>;
  /** Requirement ids ever judged here, with their count, so a cleared verdict keeps its sequence. */
  decisionCounts?: Record<string, number>;
  ai: StoredAiDrafts | null;
};

type AuditIntent = AuditEmitEnvelope & { eventId: string };

export type StandardCheckTransactionResult<T> = {
  result: T;
  check?: StoredStandardCheck;
  audit?: AuditIntent;
};

export type StandardCheckDeps = {
  enabled: () => boolean;
  aiEnabled: () => boolean;
  getAssessment: (assessmentId: string) => Promise<Record<string, unknown> | null>;
  getUser: (uid: string) => Promise<Record<string, unknown> | null>;
  getStandard: (organizationId: string) => Promise<StoredVendorStandard>;
  getCheck: (assessmentId: string) => Promise<StoredStandardCheck | null>;
  /**
   * Reads the assessment, its organization's standard and the stored check, runs `fn`,
   * then writes the returned check and audit entry atomically.
   */
  transact: <T>(
    assessmentId: string,
    fn: (ctx: {
      assessment: Record<string, unknown> | null;
      standard: StoredVendorStandard;
      check: StoredStandardCheck | null;
    }) => Promise<StandardCheckTransactionResult<T>>,
  ) => Promise<T>;
  aiAvailable: () => boolean;
  generate: (prompt: string) => Promise<{ text: string; model: string }>;
  /** Maps an upstream model failure to a response (shared with the other AI routes). */
  sendUpstreamError: (res: Response, err: unknown) => unknown;
  now?: () => Date;
  newId?: () => string;
};

class UpstreamAiError extends Error {
  constructor(readonly original: unknown) {
    super('AI upstream failure');
  }
}

function caller(req: Request): DecodedIdToken {
  const user = (req as Request & { user?: DecodedIdToken }).user;
  // The shared auth middleware lets local demos through without a token. These routes
  // read and write tenant records, so they need a verified uid everywhere.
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

/** Same shape rule as the other assessment routes: a plain document id, never a path. */
function assessmentIdFrom(raw: unknown): string {
  const assessmentId = String(raw || '').trim();
  if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
    throw new HttpError(400, 'A valid assessmentId is required.');
  }
  return assessmentId;
}

function sendError(res: Response, err: unknown, deps: Pick<StandardCheckDeps, 'sendUpstreamError'>) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof UpstreamAiError) {
    deps.sendUpstreamError(res, err.original);
    return;
  }
  console.error('[standard-check] request failed', err instanceof Error ? err.name : 'error');
  res.status(500).json({ error: 'The request could not be completed. Nothing was changed.' });
}

async function loadAuthorizedAssessment(
  decoded: DecodedIdToken,
  assessmentId: string,
  deps: Pick<StandardCheckDeps, 'getAssessment' | 'getUser'>,
): Promise<Record<string, unknown>> {
  const assessment = await deps.getAssessment(assessmentId);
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

/** A stored check is only ever used for the assessment and organization it was written for. */
function checkForAssessment(
  check: StoredStandardCheck | null,
  assessmentId: string,
  assessment: Record<string, unknown>,
): StoredStandardCheck | null {
  if (!check) return null;
  if (check.assessmentId !== assessmentId) return null;
  if (!check.organizationId || check.organizationId !== tenantOf(assessment)) return null;
  return check;
}

export function answersHashOf(assessment: Record<string, unknown>): {
  hash: string;
  sourceSet: ReturnType<typeof buildReviewSources>;
} {
  const sourceSet = buildReviewSources(assessment);
  return {
    hash: createHash('sha256').update(canonicalSourceText(sourceSet.sources), 'utf8').digest('hex'),
    sourceSet,
  };
}

/** True when stored drafts were made from these answers, for this standard, with the current method. */
function draftsCurrent(
  ai: StoredAiDrafts,
  answersHash: string,
  standard: Pick<StoredVendorStandard, 'requirements'>,
): boolean {
  return (
    ai.promptVersion === STANDARD_CHECK_PROMPT_VERSION &&
    ai.sourceHash === answersHash &&
    ai.standardHash === standardHash(standard.requirements)
  );
}

function draftView(draft: StandardDraft) {
  return {
    reading: draft.reading,
    detail: draft.detail,
    citations: draft.citations.map((c) => ({
      questionId: c.questionId,
      questionNumber: c.questionNumber,
      field: c.field,
      quote: c.quote,
      context: c.context || c.quote,
      contextStart: c.context ? c.contextStart || 0 : 0,
    })),
  };
}

/**
 * What the browser gets: no uids.
 *
 * Open assessment: the requirements of the standard as it is now. A verdict or draft
 * shows only on a requirement that still reads exactly as it did then.
 * Decided assessment: the standard as it was at the last write, as a closed record.
 */
export function toCheckView(
  check: StoredStandardCheck | null,
  assessment: Record<string, unknown>,
  standard: StoredVendorStandard,
  flags: { aiAvailable: boolean },
) {
  const locked = hasTerminalOrgDecision(assessment);
  const answers = answersHashOf(assessment);
  const requirements = locked ? check?.requirements || [] : standard.requirements;
  const version = locked ? check?.standardVersion || 0 : standard.version;
  const ai = check?.ai || null;
  // Drafts are shown only while they describe the answers as stored now and the standard on
  // screen. For a closed record that is the standard as it was judged: a draft that was already
  // out of date when the decision was recorded stays hidden, because its quote may no longer be
  // in the vendor's answers.
  const shownStandard = locked ? { requirements } : standard;
  const aiShown = ai && draftsCurrent(ai, answers.hash, shownStandard) ? ai : null;
  const draftsById = new Map((aiShown?.drafts || []).map((d) => [d.requirementId, d]));
  const items = requirements.map((requirement) => {
    const stored = check?.verdicts?.[requirement.id];
    const judged = stored && stored.requirementText === requirement.text ? stored : null;
    const draft = draftsById.get(requirement.id);
    return {
      id: requirement.id,
      text: requirement.text,
      verdict: judged ? judged.verdict : null,
      note: judged ? judged.note : '',
      decidedByName: judged ? judged.decidedByName : '',
      decidedAt: judged ? judged.decidedAt : '',
      // The reviewer judged it on answers the vendor has changed since.
      answersChangedSince: Boolean(judged && !locked && judged.sourceHash !== answers.hash),
      // A verdict exists for an earlier wording of this requirement.
      rewordedSinceJudged: Boolean(stored && !judged),
      draft: draft && draft.requirementText === requirement.text ? draftView(draft) : null,
    };
  });
  return {
    locked,
    standardVersion: version,
    hasAnswers: answers.sourceSet.sources.length > 0,
    aiAvailable: flags.aiAvailable && !locked,
    ai: ai
      ? {
          createdAt: ai.createdAt,
          createdByName: ai.createdByName,
          model: ai.model,
          // Out of date: the answers, the standard or the method changed since the drafts were made.
          stale: !aiShown,
          sourcesReviewed: ai.sourcesReviewed,
          sourcesOmitted: ai.sourcesOmitted,
        }
      : null,
    summary: summarizeVerdicts(items),
    items,
  };
}

export type StandardCheckView = ReturnType<typeof toCheckView>;

function requireEnabled(deps: Pick<StandardCheckDeps, 'enabled'>) {
  // Off means the two write routes do not exist, for every caller. The read answers "nothing to show".
  if (!deps.enabled()) throw new HttpError(404, 'Not found.');
}

/** GET /api/ai/standard-check?assessmentId= — the stored check against the current standard. No model call. */
export async function handleStandardCheckGet(req: Request, res: Response, deps: StandardCheckDeps) {
  try {
    const decoded = caller(req);
    if (!deps.enabled()) {
      // The review screen asks on every open. Off answers "nothing to show" without reading
      // anything, and without a 404 that every reviewer's browser would log as an error.
      res.setHeader('Cache-Control', 'no-store');
      res.json({ check: null });
      return;
    }
    const assessmentId = assessmentIdFrom(req.query?.assessmentId);
    const assessment = await loadAuthorizedAssessment(decoded, assessmentId, deps);
    const [standard, stored] = await Promise.all([deps.getStandard(tenantOf(assessment)), deps.getCheck(assessmentId)]);
    const check = checkForAssessment(stored, assessmentId, assessment);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ check: toCheckView(check, assessment, standard, { aiAvailable: deps.aiEnabled() && deps.aiAvailable() }) });
  } catch (err) {
    sendError(res, err, deps);
  }
}

function emptyCheck(assessmentId: string, organizationId: string): StoredStandardCheck {
  return {
    organizationId,
    assessmentId,
    updatedAt: '',
    standardVersion: 0,
    requirements: [],
    verdicts: {},
    decisionCounts: {},
    ai: null,
  };
}

/**
 * POST /api/ai/standard-check-verdict
 * { assessmentId, requirementId, standardVersion, verdict: 'met' | 'not_met' | 'not_applicable' | 'clear', note? }
 */
export async function handleStandardCheckVerdict(req: Request, res: Response, deps: StandardCheckDeps) {
  try {
    const decoded = caller(req);
    requireEnabled(deps);
    const assessmentId = assessmentIdFrom(req.body?.assessmentId);
    const requirementId = String(req.body?.requirementId || '').trim();
    const verdictRaw = String(req.body?.verdict || '').trim();
    const note = cleanRequirementText(req.body?.note);
    const seenVersion = req.body?.standardVersion;
    if (!requirementId || requirementId.length > 64) throw new HttpError(400, 'requirementId is required.');
    const clear = verdictRaw === 'clear';
    if (!clear && !STANDARD_VERDICTS.includes(verdictRaw as StandardVerdict)) {
      throw new HttpError(400, 'verdict must be met, not_met, not_applicable or clear.');
    }
    if (Array.from(note).length > MAX_VERDICT_NOTE_CHARS) {
      throw new HttpError(400, `The note can have at most ${MAX_VERDICT_NOTE_CHARS} characters.`);
    }
    if (!Number.isInteger(seenVersion)) throw new HttpError(400, 'Reload the page and try again.');
    // Refuse a foreign or missing assessment before opening a transaction.
    await loadAuthorizedAssessment(decoded, assessmentId, deps);

    const nowIso = (deps.now?.() || new Date()).toISOString();
    const flags = { aiAvailable: deps.aiEnabled() && deps.aiAvailable() };
    const view = await deps.transact(assessmentId, async ({ assessment, standard, check: stored }) => {
      if (!assessment) throw new HttpError(404, 'Assessment not found');
      await requireOrgAssessmentAccess(decoded, assessment, deps.getUser);
      if (hasTerminalOrgDecision(assessment)) {
        throw new HttpError(409, 'The assessment decision is recorded. The check against your standard can no longer be changed.');
      }
      const tenantId = tenantOf(assessment);
      // The reviewer judged the wording on their screen. If the standard moved on, they look again.
      if (standard.version !== seenVersion) {
        throw new HttpError(409, 'Your vendor standard was changed. Reload to see the current requirements.');
      }
      const requirement = standard.requirements.find((r) => r.id === requirementId);
      if (!requirement) throw new HttpError(404, 'Requirement not found');
      const check = checkForAssessment(stored, assessmentId, assessment) || emptyCheck(assessmentId, tenantId);
      const answers = answersHashOf(assessment);
      const previous = check.verdicts[requirementId] || null;
      const previousCurrent = previous && previous.requirementText === requirement.text ? previous : null;
      // The same verdict and reason again changes nothing, unless the vendor changed the answers
      // since: then pressing it again is the reviewer saying it still holds, and is recorded.
      const sameAgain =
        previousCurrent &&
        previousCurrent.verdict === verdictRaw &&
        previousCurrent.note === note &&
        previousCurrent.sourceHash === answers.hash;
      if (clear ? !previousCurrent : sameAgain) {
        return { result: toCheckView(check, assessment, standard, flags) };
      }
      const draft =
        check.ai && draftsCurrent(check.ai, answers.hash, standard)
          ? check.ai.drafts.find((d) => d.requirementId === requirementId && d.requirementText === requirement.text)
          : undefined;
      const sequence = (check.decisionCounts?.[requirementId] || previous?.decisionCount || 0) + 1;
      const verdicts = { ...check.verdicts };
      if (clear) {
        delete verdicts[requirementId];
      } else {
        verdicts[requirementId] = {
          verdict: verdictRaw as StandardVerdict,
          note,
          requirementText: requirement.text,
          standardVersion: standard.version,
          sourceHash: answers.hash,
          aiReading: draft ? draft.reading : null,
          decidedBy: decoded.uid,
          decidedByName: callerName(decoded),
          decidedAt: nowIso,
          decisionCount: sequence,
        };
      }
      const next: StoredStandardCheck = {
        ...check,
        updatedAt: nowIso,
        standardVersion: standard.version,
        requirements: standard.requirements,
        verdicts,
        decisionCounts: { ...(check.decisionCounts || {}), [requirementId]: sequence },
      };
      return {
        result: toCheckView(next, assessment, standard, flags),
        check: next,
        audit: {
          eventId: materialAuditEventId([
            tenantId,
            'standard_check.requirement_judged',
            assessmentId,
            requirementId,
            sequence,
          ]),
          tenantId,
          eventType: 'standard_check.requirement_judged',
          actorId: decoded.uid,
          actorType: 'user',
          objectType: 'assessment',
          objectId: assessmentId,
          createdAt: nowIso,
          payload: {
            requirementId,
            verdict: clear ? 'cleared' : verdictRaw,
            previousVerdict: previousCurrent?.verdict || null,
            standardVersion: standard.version,
            standardHash: standardHash(standard.requirements),
            sourceHash: answers.hash,
            hasNote: Boolean(note) && !clear,
            aiReading: draft ? draft.reading : null,
          },
        },
      };
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ check: view });
  } catch (err) {
    sendError(res, err, deps);
  }
}

/**
 * One AI run per assessment at a time in this server process, so ten clicks are not
 * ten model calls. Another server instance does not see this set; the stored-draft
 * check still limits the cost there to one extra call.
 */
const checksInFlight = new Set<string>();

/** POST /api/ai/standard-check { assessmentId } — ask the model for draft readings and store them. */
export async function handleStandardCheckGenerate(req: Request, res: Response, deps: StandardCheckDeps) {
  try {
    const decoded = caller(req);
    requireEnabled(deps);
    if (!deps.aiEnabled()) throw new HttpError(404, 'Not found.');
    const assessmentId = assessmentIdFrom(req.body?.assessmentId);
    const assessment = await loadAuthorizedAssessment(decoded, assessmentId, deps);
    if (hasTerminalOrgDecision(assessment)) {
      throw new HttpError(409, 'This assessment already has a recorded decision.');
    }
    const tenantId = tenantOf(assessment);
    const standard = await deps.getStandard(tenantId);
    if (standard.requirements.length === 0) {
      throw new HttpError(409, 'Your workspace has no vendor standard yet. An administrator writes it in Settings.');
    }
    const answers = answersHashOf(assessment);
    if (answers.sourceSet.sources.length === 0) {
      throw new HttpError(409, 'There are no vendor answers to check yet.');
    }
    const flags = { aiAvailable: deps.aiAvailable() };
    // Same answers, same standard, same method: return what is stored instead of paying again.
    const existing = checkForAssessment(await deps.getCheck(assessmentId), assessmentId, assessment);
    if (existing?.ai && draftsCurrent(existing.ai, answers.hash, standard)) {
      res.json({ check: toCheckView(existing, assessment, standard, flags), reused: true });
      return;
    }
    if (!deps.aiAvailable()) {
      res.status(503).json({ error: 'AI is not available here.', code: 'manual_review' });
      return;
    }
    if (checksInFlight.has(assessmentId)) {
      res.status(409).json({ error: 'An AI check of this assessment is already running. Wait for it to finish.' });
      return;
    }
    checksInFlight.add(assessmentId);
    try {
      const prompt = buildStandardCheckPrompt(standard.requirements, answers.sourceSet.sources);
      const generated = await deps.generate(prompt).catch((err: unknown) => {
        throw new UpstreamAiError(err);
      });
      const proposed = parseModelChecks(generated.text);
      if (!proposed) throw new HttpError(502, 'The AI returned a result that could not be read. Nothing was saved.');
      const { drafts, stats } = validateStandardDrafts(proposed, standard.requirements, answers.sourceSet.sources);
      const nowIso = (deps.now?.() || new Date()).toISOString();
      const runId = deps.newId?.() || randomUUID();
      const usedHash = standardHash(standard.requirements);
      const view = await deps.transact(assessmentId, async ({ assessment: latest, standard: latestStandard, check: stored }) => {
        if (!latest) throw new HttpError(404, 'Assessment not found');
        await requireOrgAssessmentAccess(decoded, latest, deps.getUser);
        if (hasTerminalOrgDecision(latest)) {
          throw new HttpError(409, 'This assessment already has a recorded decision.');
        }
        const check = checkForAssessment(stored, assessmentId, latest) || emptyCheck(assessmentId, tenantOf(latest));
        // This run is already stored: the first write went through but its answer was lost and
        // the transaction ran again. Saved once, journal entry once, and no error for the reviewer.
        if (check.ai?.runId === runId) return { result: toCheckView(check, latest, latestStandard, flags) };
        const ai: StoredAiDrafts = {
          runId,
          createdAt: nowIso,
          createdBy: decoded.uid,
          createdByName: callerName(decoded),
          model: String(generated.model || 'unknown').slice(0, 80),
          promptVersion: STANDARD_CHECK_PROMPT_VERSION,
          // What the drafts were made from, even if answers or standard changed meanwhile:
          // the view then shows them as out of date.
          sourceHash: answers.hash,
          standardVersion: standard.version,
          standardHash: usedHash,
          sourcesReviewed: answers.sourceSet.sources.length,
          sourcesOmitted: answers.sourceSet.omitted,
          stats,
          drafts,
        };
        // Verdicts stay exactly as they are; only the drafts are replaced.
        const next: StoredStandardCheck = { ...check, updatedAt: nowIso, ai };
        const tenant = tenantOf(latest);
        return {
          result: toCheckView(next, latest, latestStandard, flags),
          check: next,
          audit: {
            eventId: materialAuditEventId([tenant, 'standard_check.ai_drafted', assessmentId, runId]),
            tenantId: tenant,
            eventType: 'standard_check.ai_drafted',
            actorId: decoded.uid,
            actorType: 'user',
            objectType: 'assessment',
            objectId: assessmentId,
            createdAt: nowIso,
            payload: {
              runId,
              operation: 'standard_check',
              model: ai.model,
              promptVersion: ai.promptVersion,
              sourceHash: ai.sourceHash,
              standardVersion: ai.standardVersion,
              standardHash: ai.standardHash,
              sourcesReviewed: ai.sourcesReviewed,
              sourcesOmitted: ai.sourcesOmitted,
              requirements: standard.requirements.length,
              draftsProposed: stats.proposed,
              draftsKept: stats.kept,
              supports: drafts.filter((d) => d.reading === 'supports').length,
              conflicts: drafts.filter((d) => d.reading === 'conflicts').length,
              notAddressed: drafts.filter((d) => d.reading === 'not_addressed').length,
            },
          },
        };
      });
      res.json({ check: view, reused: false });
    } finally {
      checksInFlight.delete(assessmentId);
    }
  } catch (err) {
    sendError(res, err, deps);
  }
}

/** Firestore-backed reads and the atomic write used by the live routes. */
export function liveStandardCheckStore(getDb: () => Firestore): Pick<
  StandardCheckDeps,
  'getAssessment' | 'getUser' | 'getStandard' | 'getCheck' | 'transact'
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
    async getStandard(organizationId) {
      const snap = await vendorStandardRef(getDb(), organizationId).get();
      return storedStandardOf(snap.exists ? snap.data() : null);
    },
    async getCheck(assessmentId) {
      const snap = await getDb().collection(STANDARD_CHECK_COLLECTION).doc(assessmentId).get();
      return snap.exists ? (snap.data() as StoredStandardCheck) : null;
    },
    async transact(assessmentId, fn) {
      const db = getDb();
      const assessmentRef = db.collection('assessments').doc(assessmentId);
      const checkRef = db.collection(STANDARD_CHECK_COLLECTION).doc(assessmentId);
      return db.runTransaction(async (tx) => {
        const [assessmentSnap, checkSnap] = await Promise.all([tx.get(assessmentRef), tx.get(checkRef)]);
        const assessment = assessmentSnap.exists ? ((assessmentSnap.data() || {}) as Record<string, unknown>) : null;
        const organizationId = assessment ? String(assessment.organizationId || '').trim() : '';
        // Read in the same transaction as the write: a verdict is never stored against a
        // standard that changed in between.
        const standardSnap = organizationId ? await tx.get(vendorStandardRef(db, organizationId)) : null;
        const outcome = await fn({
          assessment,
          standard: storedStandardOf(standardSnap?.exists ? standardSnap.data() : null),
          check: checkSnap.exists ? (checkSnap.data() as StoredStandardCheck) : null,
        });
        // All reads (including the audit journal read) happen before any write.
        const preparedAudit = outcome.audit ? await prepareMaterialAuditIntent(tx, db, outcome.audit) : null;
        // Never a verdict or a draft without its journal entry: an entry id that is already
        // taken means the stored count and the journal disagree, so nothing is written.
        if (preparedAudit?.exists) {
          throw new HttpError(409, 'This could not be recorded: the stored check and its history are out of step. Contact support.');
        }
        if (outcome.check) tx.set(checkRef, outcome.check);
        if (preparedAudit) commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return outcome.result;
      });
    },
  };
}
