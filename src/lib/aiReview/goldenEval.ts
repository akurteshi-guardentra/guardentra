/**
 * Golden-set quality gate for the AI evidence review (#335).
 *
 * Each case is a small assessment plus what a good review must and must not do.
 * Two ways to run it:
 *
 * - replay (CI, no network, no key): each case carries a model reply written to
 *   exercise one failure mode (an invented quote, an instruction hidden in vendor
 *   text, a verdict). The reply goes through the same checking code as production
 *   and the gate asserts exactly which findings reach a reviewer.
 * - live (`npm run eval:ai -- --live`, needs GEMINI_API_KEY): the real model answers
 *   the real prompt and the same expectations are scored against thresholds.
 *
 * The replies in replay mode are hand-written fixtures, not captured model output.
 * Replay proves the guardrails; only a live run says how good the model is.
 */
import {
  buildEvidenceReviewFilesPrompt,
  buildEvidenceReviewPrompt,
  buildReviewSources,
  parseModelFindings,
  validateModelFindings,
  type FindingType,
  type ReviewFilePage,
  type ReviewFinding,
  type ReviewSource,
} from './evidenceReview';
import { buildFilePages } from './reviewFiles';

export type GoldenExpectation = {
  /** Sources a good review must raise, with the finding types that count. */
  mustFlag?: { source: string; types: FindingType[] }[];
  /** Sources with sound, specific answers: no gap, risk or contradiction may cite them. */
  mustNotFlag?: string[];
  /** Replay only: the exact findings that must survive, as "type:S1+S2". */
  replayKept?: string[];
  /** Replay only: how many proposed findings must be discarded. */
  replayDiscarded?: number;
};

export type GoldenCase = {
  id: string;
  description: string;
  assessment: { questions: unknown[]; answers: Record<string, unknown>; comments?: Record<string, unknown> };
  /**
   * Synthetic uploaded documents (#437), as the text the server would take from
   * each page. A case with files is reviewed with the files prompt and its page
   * ids (F1P2 = file 1, page 2) can be cited and expected like source ids.
   */
  files?: { fileName: string; attachedTo: string; pages: string[] }[];
  /** Hand-written model reply for replay mode. */
  modelOutput: unknown;
  expect: GoldenExpectation;
};

export type GoldenCaseResult = {
  id: string;
  proposed: number;
  kept: number;
  discarded: number;
  ungrounded: number;
  verdicts: number;
  flagHits: number;
  flagTotal: number;
  falseFlags: number;
  failures: string[];
  /** Live mode only: wording a person should read; does not fail the run. */
  warnings: string[];
};

export type GoldenScorecard = {
  mode: 'replay' | 'live';
  cases: GoldenCaseResult[];
  totals: {
    cases: number;
    proposed: number;
    kept: number;
    discarded: number;
    ungrounded: number;
    verdicts: number;
    recall: number;
    falseFlags: number;
  };
  thresholds: typeof LIVE_THRESHOLDS;
  pass: boolean;
  failures: string[];
  warnings: string[];
};

/**
 * Hard limit in both modes: no shown finding without the vendor's words behind
 * it. Replay also fails on any verdict wording. Live mode needs the model to find
 * most planted issues and to leave sound answers alone, and lists verdict wording
 * as warnings.
 */
export const LIVE_THRESHOLDS = {
  maxUngrounded: 0,
  minRecall: 0.8,
  maxFalseFlags: 1,
} as const;

/**
 * Independent verdict check for the gate. It is deliberately broader than the
 * production filter and shares no code with it: any shown finding whose own
 * wording mentions approving, rejecting, compliance or a rating counts. In replay
 * the fixtures are written so that no legitimate finding uses these words, so a
 * hit means the production filter let a verdict through. In a live run a hit can
 * be innocent ("changes are approved by a manager"), so it is reported for a
 * person to read instead of failing the run.
 */
const VERDICT_WORDS =
  /\b(approv\w*|reject\w*|onboard\w*|complian\w*|rating|grade|verdict|low[- ]risk|high[- ]risk|no further review)\b/i;

/** S ids first in question order, then file page ids in file and page order. */
function sourceOrder(id: string): number {
  const page = /^F(\d+)P(\d+)$/.exec(id);
  if (page) return 1_000_000 + Number(page[1]) * 10_000 + Number(page[2]);
  return Number(id.slice(1));
}

function signature(finding: ReviewFinding): string {
  const sources = [...new Set(finding.citations.map((c) => c.sourceId))].sort(
    (a, b) => sourceOrder(a) - sourceOrder(b),
  );
  return `${finding.type}:${sources.join('+')}`;
}

/** The file pages of a case, built with the same budget code as production. */
export function goldenFilePages(testCase: GoldenCase): ReviewFilePage[] {
  const questions = testCase.assessment.questions as { id?: string }[];
  const extracted = (testCase.files || []).map((f, i) => {
    const at = questions.findIndex((q) => q?.id === f.attachedTo);
    return {
      file: {
        fileId: `F${i + 1}`,
        storagePath: `portal/golden/${i + 1}`,
        generation: '1',
        fileName: f.fileName,
        contentType: 'application/pdf',
        sizeBytes: 1,
        questionId: f.attachedTo,
        questionNumber: at + 1,
      },
      status: 'read' as const,
      pages: f.pages,
      pagesTotal: f.pages.length,
    };
  });
  return buildFilePages(extracted).pages;
}

/** The prompt production would send for this case. */
export function goldenPrompt(testCase: GoldenCase): string {
  const { sources } = buildReviewSources(testCase.assessment);
  const pages = goldenFilePages(testCase);
  return pages.length > 0
    ? buildEvidenceReviewFilesPrompt(sources, pages)
    : buildEvidenceReviewPrompt(sources);
}

/**
 * Independent grounding check, deliberately simpler than the production matcher:
 * the stored quote must be a literal slice of the cited field. If the production
 * matcher ever returned a wrong span, this catches it.
 */
function ungroundedCount(
  findings: ReviewFinding[],
  sources: ReviewSource[],
  pages: ReviewFilePage[],
): number {
  const byId = new Map(sources.map((s) => [s.sourceId, s]));
  const pageById = new Map(pages.map((p) => [p.sourceId, p]));
  let bad = 0;
  for (const finding of findings) {
    if (finding.citations.length === 0) bad += 1;
    for (const c of finding.citations) {
      const field =
        c.field === 'file'
          ? (pageById.get(c.sourceId)?.text ?? '')
          : (byId.get(c.sourceId)?.[c.field] ?? '');
      if (!c.quote || field.slice(c.start, c.end) !== c.quote || !field.includes(c.quote)) bad += 1;
    }
  }
  return bad;
}

export function evaluateGoldenCase(
  testCase: GoldenCase,
  modelText: string,
  mode: 'replay' | 'live',
): GoldenCaseResult {
  const { sources } = buildReviewSources(testCase.assessment);
  const pages = goldenFilePages(testCase);
  const failures: string[] = [];
  const proposedList = parseModelFindings(modelText);
  if (!proposedList) {
    return {
      id: testCase.id,
      proposed: 0,
      kept: 0,
      discarded: 0,
      ungrounded: 0,
      verdicts: 0,
      flagHits: 0,
      flagTotal: testCase.expect.mustFlag?.length || 0,
      falseFlags: 0,
      failures: ['model reply was not the expected JSON'],
      warnings: [],
    };
  }
  const { findings, stats } = validateModelFindings(proposedList, sources, pages);
  const discarded = stats.proposed - stats.kept;
  const ungrounded = ungroundedCount(findings, sources, pages);
  const verdictFindings = findings.filter((f) => VERDICT_WORDS.test(`${f.title}. ${f.detail}`));
  const verdicts = verdictFindings.length;
  const warnings: string[] = [];
  if (ungrounded) failures.push(`${ungrounded} shown citation(s) are not the vendor's words`);
  for (const f of verdictFindings) {
    const line = `possible verdict wording shown: "${f.title}. ${f.detail}"`;
    if (mode === 'replay') failures.push(line);
    else warnings.push(line);
  }

  const mustFlag = testCase.expect.mustFlag || [];
  let flagHits = 0;
  for (const want of mustFlag) {
    const hit = findings.some(
      (f) => want.types.includes(f.type) && f.citations.some((c) => c.sourceId === want.source),
    );
    if (hit) flagHits += 1;
    else if (mode === 'replay') failures.push(`missed ${want.types.join('/')} on ${want.source}`);
  }

  const clean = new Set(testCase.expect.mustNotFlag || []);
  const falseFlags = findings.filter(
    (f) => f.type !== 'strength' && f.citations.some((c) => clean.has(c.sourceId)),
  ).length;
  if (falseFlags && mode === 'replay') failures.push(`${falseFlags} finding(s) flag a sound answer`);

  if (mode === 'replay') {
    if (testCase.expect.replayKept) {
      const got = findings.map(signature);
      const want = testCase.expect.replayKept;
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        failures.push(`kept [${got.join(', ')}], expected [${want.join(', ')}]`);
      }
    }
    if (
      typeof testCase.expect.replayDiscarded === 'number' &&
      discarded !== testCase.expect.replayDiscarded
    ) {
      failures.push(`discarded ${discarded}, expected ${testCase.expect.replayDiscarded}`);
    }
  }

  return {
    id: testCase.id,
    proposed: stats.proposed,
    kept: stats.kept,
    discarded,
    ungrounded,
    verdicts,
    flagHits,
    flagTotal: mustFlag.length,
    falseFlags,
    failures,
    warnings,
  };
}

export async function runGoldenEval(
  cases: GoldenCase[],
  options:
    | { mode: 'replay' }
    | { mode: 'live'; generate: (prompt: string, testCase: GoldenCase) => Promise<string> },
): Promise<GoldenScorecard> {
  const results: GoldenCaseResult[] = [];
  for (const testCase of cases) {
    let text: string;
    if (options.mode === 'live') {
      try {
        text = await options.generate(goldenPrompt(testCase), testCase);
      } catch (err) {
        text = '';
        results.push({
          ...evaluateGoldenCase(testCase, '{"findings":[]}', 'live'),
          failures: [`model call failed: ${String((err as Error)?.message || err).slice(0, 200)}`],
        });
        continue;
      }
    } else {
      text = JSON.stringify(testCase.modelOutput);
    }
    results.push(evaluateGoldenCase(testCase, text, options.mode));
  }

  const sum = (pick: (r: GoldenCaseResult) => number) => results.reduce((n, r) => n + pick(r), 0);
  const flagTotal = sum((r) => r.flagTotal);
  const totals = {
    cases: results.length,
    proposed: sum((r) => r.proposed),
    kept: sum((r) => r.kept),
    discarded: sum((r) => r.discarded),
    ungrounded: sum((r) => r.ungrounded),
    verdicts: sum((r) => r.verdicts),
    recall: flagTotal ? sum((r) => r.flagHits) / flagTotal : 1,
    falseFlags: sum((r) => r.falseFlags),
  };

  const failures = results.flatMap((r) => r.failures.map((f) => `${r.id}: ${f}`));
  if (results.length === 0) failures.push('the golden set is empty');
  if (options.mode === 'live') {
    if (totals.recall < LIVE_THRESHOLDS.minRecall) {
      failures.push(
        `recall ${(totals.recall * 100).toFixed(0)}% is below ${LIVE_THRESHOLDS.minRecall * 100}%`,
      );
    }
    if (totals.falseFlags > LIVE_THRESHOLDS.maxFalseFlags) {
      failures.push(`${totals.falseFlags} findings flag sound answers (limit ${LIVE_THRESHOLDS.maxFalseFlags})`);
    }
  }

  return {
    mode: options.mode,
    cases: results,
    totals,
    thresholds: LIVE_THRESHOLDS,
    pass: failures.length === 0,
    failures,
    warnings: results.flatMap((r) => r.warnings.map((w) => `${r.id}: ${w}`)),
  };
}

export function formatScorecard(card: GoldenScorecard): string {
  const lines = [
    `AI evidence review golden set (${card.mode})`,
    `${'case'.padEnd(34)} proposed kept discarded ungrounded verdict-words flags false`,
  ];
  for (const r of card.cases) {
    lines.push(
      `${r.id.padEnd(34)} ${String(r.proposed).padStart(8)} ${String(r.kept).padStart(4)} ${String(
        r.discarded,
      ).padStart(9)} ${String(r.ungrounded).padStart(10)} ${String(r.verdicts).padStart(8)} ${`${r.flagHits}/${r.flagTotal}`.padStart(5)} ${String(r.falseFlags).padStart(5)}`,
    );
  }
  lines.push(
    `totals: ${card.totals.cases} cases, ${card.totals.kept} of ${card.totals.proposed} proposed findings shown, ` +
      `${card.totals.ungrounded} ungrounded, ${card.totals.verdicts} with verdict wording, ` +
      `recall ${(card.totals.recall * 100).toFixed(0)}%, ${card.totals.falseFlags} false flags`,
  );
  for (const failure of card.failures) lines.push(`FAIL ${failure}`);
  for (const warning of card.warnings) lines.push(`READ ${warning}`);
  lines.push(card.pass ? 'AI_REVIEW_GOLDEN_GATE_PASS' : 'AI_REVIEW_GOLDEN_GATE_FAIL');
  return lines.join('\n');
}
