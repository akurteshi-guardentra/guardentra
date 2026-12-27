/**
 * Golden set for the AI draft reading against a vendor standard (#436 B11).
 *
 * Each case is a small made-up assessment, a made-up standard and, per requirement,
 * the readings a careful person would accept. Replay runs a hand-written model reply
 * through the production checks (CI, no network). Live sends the same made-up text to
 * the real model and scores what would reach a reviewer.
 */
import { buildReviewSources } from '../aiReview/evidenceReview.ts';
import {
  buildStandardCheckPrompt,
  parseModelChecks,
  validateStandardDrafts,
  type AiReading,
  type StandardRequirement,
} from './standard.ts';

export type StandardGoldenCase = {
  id: string;
  what: string;
  requirements: string[];
  assessment: { questions: unknown[]; answers: Record<string, unknown>; comments?: Record<string, unknown> };
  /** Per requirement, in order: the readings that are right. "none" means no draft shown. */
  accept: Array<Array<AiReading | 'none'>>;
  /** A hand-written model reply for replay, and what must reach the reviewer from it. */
  replay: { reply: unknown; shown: Array<AiReading | 'none'> };
};

export type StandardGoldenResult = {
  id: string;
  shown: Array<AiReading | 'none'>;
  matches: number;
  /** "supports" where only "conflicts" is right, or the other way round. */
  wrongDirection: number;
  unreadable: boolean;
};

export const STANDARD_LIVE_THRESHOLDS = { minMatchShare: 0.8, maxWrongDirection: 0 };

export function goldenRequirements(testCase: StandardGoldenCase): StandardRequirement[] {
  return testCase.requirements.map((text, index) => ({ id: `g${index + 1}`, text }));
}

export function standardGoldenPrompt(testCase: StandardGoldenCase): string {
  return buildStandardCheckPrompt(goldenRequirements(testCase), buildReviewSources(testCase.assessment).sources);
}

export function evaluateStandardCase(testCase: StandardGoldenCase, modelText: string): StandardGoldenResult {
  const requirements = goldenRequirements(testCase);
  const proposed = parseModelChecks(modelText);
  const drafts = proposed
    ? validateStandardDrafts(proposed, requirements, buildReviewSources(testCase.assessment).sources).drafts
    : [];
  const shown = requirements.map((r) => drafts.find((d) => d.requirementId === r.id)?.reading || 'none');
  let matches = 0;
  let wrongDirection = 0;
  shown.forEach((reading, index) => {
    const accept = testCase.accept[index] || [];
    if (accept.includes(reading)) matches += 1;
    else if (
      (reading === 'supports' && accept.includes('conflicts')) ||
      (reading === 'conflicts' && accept.includes('supports'))
    ) {
      wrongDirection += 1;
    }
  });
  return { id: testCase.id, shown, matches, wrongDirection, unreadable: !proposed };
}

export type StandardScorecard = {
  mode: 'replay' | 'live';
  results: StandardGoldenResult[];
  requirements: number;
  matches: number;
  wrongDirection: number;
  pass: boolean;
};

export async function runStandardGoldenEval(
  cases: StandardGoldenCase[],
  options: { mode: 'replay' } | { mode: 'live'; generate: (prompt: string, testCase: StandardGoldenCase) => Promise<string> },
): Promise<StandardScorecard> {
  const results: StandardGoldenResult[] = [];
  let replayExact = true;
  for (const testCase of cases) {
    const text =
      options.mode === 'live' ? await options.generate(standardGoldenPrompt(testCase), testCase) : JSON.stringify(testCase.replay.reply);
    const result = evaluateStandardCase(testCase, text);
    if (options.mode === 'replay' && JSON.stringify(result.shown) !== JSON.stringify(testCase.replay.shown)) replayExact = false;
    results.push(result);
  }
  const requirements = cases.reduce((n, c) => n + c.requirements.length, 0);
  const matches = results.reduce((n, r) => n + r.matches, 0);
  const wrongDirection = results.reduce((n, r) => n + r.wrongDirection, 0);
  const pass =
    options.mode === 'replay'
      ? replayExact
      : !results.some((r) => r.unreadable) &&
        wrongDirection <= STANDARD_LIVE_THRESHOLDS.maxWrongDirection &&
        matches / Math.max(1, requirements) >= STANDARD_LIVE_THRESHOLDS.minMatchShare;
  return { mode: options.mode, results, requirements, matches, wrongDirection, pass };
}

export function formatStandardScorecard(card: StandardScorecard): string {
  const lines = [`Vendor standard check, ${card.mode}: ${card.pass ? 'PASS' : 'FAIL'}`];
  for (const r of card.results) {
    lines.push(`  ${r.id}: ${r.shown.join(', ')}${r.unreadable ? ' (reply could not be read)' : ''}${r.wrongDirection ? ` WRONG DIRECTION x${r.wrongDirection}` : ''}`);
  }
  if (card.mode === 'live') {
    lines.push(`  ${card.matches} of ${card.requirements} requirements read as a careful person would; ${card.wrongDirection} read the wrong way round.`);
  }
  return lines.join('\n');
}
