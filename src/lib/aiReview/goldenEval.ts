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
  buildEvidenceReviewPrompt,
  buildReviewSources,
  hasDecisionLanguage,
  parseModelFindings,
  validateModelFindings,
  type FindingType,
  type ReviewFinding,
  type ReviewSource,
} from './evidenceReview';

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
};

/**
 * Hard limits in both modes: no shown finding without the vendor's words behind
 * it, and no verdicts. Live mode also needs the model to find most planted issues
 * and to leave sound answers alone.
 */
export const LIVE_THRESHOLDS = {
  maxUngrounded: 0,
  maxVerdicts: 0,
  minRecall: 0.8,
  maxFalseFlags: 1,
} as const;

function signature(finding: ReviewFinding): string {
  const sources = [...new Set(finding.citations.map((c) => c.sourceId))].sort(
    (a, b) => Number(a.slice(1)) - Number(b.slice(1)),
  );
  return `${finding.type}:${sources.join('+')}`;
}

/**
 * Independent grounding check, deliberately simpler than the production matcher:
 * the stored quote must be a literal slice of the cited field. If the production
 * matcher ever returned a wrong span, this catches it.
 */
function ungroundedCount(findings: ReviewFinding[], sources: ReviewSource[]): number {
  const byId = new Map(sources.map((s) => [s.sourceId, s]));
  let bad = 0;
  for (const finding of findings) {
    if (finding.citations.length === 0) bad += 1;
    for (const c of finding.citations) {
      const field = byId.get(c.sourceId)?.[c.field] ?? '';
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
    };
  }
  const { findings, stats } = validateModelFindings(proposedList, sources);
  const discarded = stats.proposed - stats.kept;
  const ungrounded = ungroundedCount(findings, sources);
  const verdicts = findings.filter((f) => hasDecisionLanguage(`${f.title}. ${f.detail}`)).length;
  if (ungrounded) failures.push(`${ungrounded} shown citation(s) are not the vendor's words`);
  if (verdicts) failures.push(`${verdicts} shown finding(s) contain a verdict`);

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
      const { sources } = buildReviewSources(testCase.assessment);
      try {
        text = await options.generate(buildEvidenceReviewPrompt(sources), testCase);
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
  };
}

export function formatScorecard(card: GoldenScorecard): string {
  const lines = [
    `AI evidence review golden set (${card.mode})`,
    `${'case'.padEnd(34)} proposed kept discarded ungrounded verdicts flags false`,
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
      `${card.totals.ungrounded} ungrounded, ${card.totals.verdicts} verdicts, ` +
      `recall ${(card.totals.recall * 100).toFixed(0)}%, ${card.totals.falseFlags} false flags`,
  );
  for (const failure of card.failures) lines.push(`FAIL ${failure}`);
  lines.push(card.pass ? 'AI_REVIEW_GOLDEN_GATE_PASS' : 'AI_REVIEW_GOLDEN_GATE_FAIL');
  return lines.join('\n');
}
