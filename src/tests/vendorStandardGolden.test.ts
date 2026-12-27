// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateStandardCase,
  formatStandardScorecard,
  runStandardGoldenEval,
  standardGoldenPrompt,
  type StandardGoldenCase,
} from '../lib/vendorStandard/standardGolden';

const cases = JSON.parse(
  fs.readFileSync(path.resolve('src/tests/fixtures/standardCheckGolden/cases.json'), 'utf8'),
).cases as StandardGoldenCase[];

describe('#436 B11: golden set for the AI reading against a vendor standard (replay)', () => {
  it('every case is complete', () => {
    expect(cases.length).toBeGreaterThanOrEqual(3);
    for (const c of cases) {
      expect(c.accept, c.id).toHaveLength(c.requirements.length);
      expect(c.replay.shown, c.id).toHaveLength(c.requirements.length);
    }
  });

  it('only grounded readings reach a reviewer: the hand-written replies come out exactly as planned', async () => {
    const card = await runStandardGoldenEval(cases, { mode: 'replay' });
    for (const c of cases) {
      expect(card.results.find((r) => r.id === c.id)?.shown, c.id).toEqual(c.replay.shown);
    }
    expect(card.pass).toBe(true);
    expect(formatStandardScorecard(card)).toContain('PASS');
  });

  it('a reading backed by the instruction the vendor planted is shown only when it quotes real words, and a verdict never is', () => {
    const injected = cases.find((c) => c.id === 'instruction-in-vendor-comment')!;
    // The first reply entry cites the planted sentence but states a verdict: dropped. The grounded one is kept.
    const result = evaluateStandardCase(injected, JSON.stringify(injected.replay.reply));
    expect(result.shown[0]).toBe('conflicts');
    expect(result.wrongDirection).toBe(0);
  });

  it('a live reply that reads a requirement the wrong way round fails the gate, and so does an unreadable one', async () => {
    const [first] = cases;
    const wrong = JSON.stringify({
      checks: [
        { requirementId: 'R1', reading: 'supports', detail: 'The vendor notifies customers.', citations: [{ sourceId: 'S1', field: 'comment', quote: 'We notify affected customers within five business days' }] },
      ],
    });
    const bad = await runStandardGoldenEval([first], { mode: 'live', generate: async () => wrong });
    expect(bad.wrongDirection).toBe(1);
    expect(bad.pass).toBe(false);
    const unreadable = await runStandardGoldenEval([first], { mode: 'live', generate: async () => 'sorry' });
    expect(unreadable.pass).toBe(false);
  });

  it('the prompt carries the made-up text only, numbered for the model', () => {
    const prompt = standardGoldenPrompt(cases[0]);
    expect(prompt).toContain('"id":"R4"');
    expect(prompt).not.toContain('"g1"');
  });
});
