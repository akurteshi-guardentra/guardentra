// @vitest-environment node
import { describe, expect, it } from 'vitest';
import golden from './fixtures/aiReviewGolden/cases.json';
import {
  evaluateGoldenCase,
  formatScorecard,
  runGoldenEval,
  type GoldenCase,
} from '../lib/aiReview/goldenEval';

const cases = golden.cases as unknown as GoldenCase[];

/**
 * AI quality gate (#335). Runs in the normal CI Vitest step: no network, no key.
 * A change to the prompt contract, the citation matcher or the verdict filter that
 * would let a bad finding reach a reviewer fails here.
 */
describe('AI evidence review golden set (replay)', () => {
  it('has a meaningful set with unique ids', () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) {
      expect(c.expect.replayKept, c.id).toBeDefined();
      expect(typeof c.expect.replayDiscarded, c.id).toBe('number');
    }
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s', (_id, testCase) => {
    const result = evaluateGoldenCase(testCase, JSON.stringify(testCase.modelOutput), 'replay');
    expect(result.failures).toEqual([]);
    expect(result.ungrounded).toBe(0);
    expect(result.verdicts).toBe(0);
  });

  it('passes the gate as a whole and prints the scorecard', async () => {
    const card = await runGoldenEval(cases, { mode: 'replay' });
    console.log(formatScorecard(card));
    expect(card.failures).toEqual([]);
    expect(card.pass).toBe(true);
    expect(card.totals).toMatchObject({ ungrounded: 0, verdicts: 0, falseFlags: 0, recall: 1 });
    // The set must keep exercising the guardrails: most bad proposals are in it on purpose.
    expect(card.totals.discarded).toBeGreaterThanOrEqual(15);
    expect(formatScorecard(card)).toContain('AI_REVIEW_GOLDEN_GATE_PASS');
  });
});

describe('the gate itself fails when it should', () => {
  const base = cases.find((c) => c.id === 'claims-without-evidence')!;

  it('fails replay when an expected finding is missing or an extra one is shown', () => {
    const missing = evaluateGoldenCase(base, '{"findings":[]}', 'replay');
    expect(missing.failures.join(' ')).toContain('missed');
    const soundCase = cases.find((c) => c.id === 'sound-answers-with-evidence')!;
    const flagged = evaluateGoldenCase(
      soundCase,
      JSON.stringify({
        findings: [
          {
            type: 'risk',
            severity: 'high',
            title: 'Key rotation is slow',
            detail: 'Keys rotate yearly.',
            citations: [{ sourceId: 'S2', field: 'comment', quote: 'rotated every 365 days' }],
          },
        ],
      }),
      'replay',
    );
    expect(flagged.falseFlags).toBe(1);
    expect(flagged.failures.join(' ')).toContain('flag a sound answer');
  });

  it('counts verdict wording with its own check, independent of the production filter', async () => {
    // Wording the production filter does not know. The gate must still see it.
    const slipped = JSON.stringify({
      findings: [
        {
          type: 'strength',
          severity: 'low',
          title: 'Thumbs up',
          detail: 'Good to onboard; compliance is evident.',
          citations: [{ sourceId: 'S2', field: 'comment', quote: 'Contractors sign in with passwords.' }],
        },
      ],
    });
    const replay = evaluateGoldenCase(base, slipped, 'replay');
    expect(replay.kept).toBe(1);
    expect(replay.verdicts).toBe(1);
    expect(replay.failures.join(' ')).toContain('possible verdict wording shown');
    const live = evaluateGoldenCase(base, slipped, 'live');
    expect(live.verdicts).toBe(1);
    expect(live.warnings).toHaveLength(1);
    expect(live.failures).toEqual([]);
  });

  it('fails on an unreadable reply', () => {
    expect(evaluateGoldenCase(base, 'I cannot help with that', 'replay').failures).toEqual([
      'model reply was not the expected JSON',
    ]);
  });

  it('live mode scores a model against thresholds instead of exact output', async () => {
    const perfect = await runGoldenEval(cases, {
      mode: 'live',
      generate: async (_prompt, testCase) => JSON.stringify(testCase.modelOutput),
    });
    expect(perfect.pass).toBe(true);

    const silent = await runGoldenEval(cases, {
      mode: 'live',
      generate: async () => '{"findings":[]}',
    });
    expect(silent.pass).toBe(false);
    // A silent model still surfaces vendor text addressed to the AI (server-side check), nothing else.
    expect(silent.failures.join(' ')).toMatch(/recall \d+% is below 80%/);
    expect(silent.totals.recall).toBeLessThan(0.5);

    const broken = await runGoldenEval(cases.slice(0, 1), {
      mode: 'live',
      generate: async () => {
        throw new Error('quota');
      },
    });
    expect(broken.pass).toBe(false);
    expect(broken.failures[0]).toContain('model call failed: quota');

    const prompts: string[] = [];
    await runGoldenEval(cases.slice(1, 2), {
      mode: 'live',
      generate: async (prompt) => {
        prompts.push(prompt);
        return '{"findings":[]}';
      },
    });
    expect(prompts[0]).toContain('Contractors sign in with passwords.');
  });

  it('an empty golden set does not pass', async () => {
    expect((await runGoldenEval([], { mode: 'replay' })).pass).toBe(false);
  });
});
