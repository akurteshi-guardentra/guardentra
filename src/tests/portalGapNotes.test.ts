import { describe, expect, it } from 'vitest';
import {
  answerNeedsExplanation,
  exemptGapAnswers,
  explanationsStillNeeded,
  unexplainedGapAnswers,
} from '../lib/vendor/portalGapNotes';
import { listBankItems } from '../lib/vendor/questionBank';
import { listWhyWeAsk, whyWeAsk } from '../lib/vendor/questionRationale';

const q = (id: string, type = 'yesno') => ({ id, category: 'Access Control', question: `Question ${id}`, type });
const qs = [q('a'), q('b'), q('c'), q('d', 'single_choice')];

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => void data.set(key, value),
    data,
  };
}

describe('vendor questionnaire: "No" and "Partially" need an explanation', () => {
  it('only a yes/no question answered No or Partially needs one', () => {
    expect(answerNeedsExplanation(q('a'), 'No')).toBe(true);
    expect(answerNeedsExplanation(q('a'), 'Partially')).toBe(true);
    expect(answerNeedsExplanation(q('a'), 'Yes')).toBe(false);
    expect(answerNeedsExplanation(q('a'), 'Not Applicable')).toBe(false);
    expect(answerNeedsExplanation(q('a'), undefined)).toBe(false);
    // A choice question may offer "No" as one of its own options.
    expect(answerNeedsExplanation(q('d', 'single_choice'), 'No')).toBe(false);
    expect(answerNeedsExplanation(q('d', 'multiple_choice'), ['No'])).toBe(false);
  });

  it('a comment or an attached file counts as the explanation; blanks do not', () => {
    const answers = { a: 'No', b: 'Partially', c: 'No', d: 'No' };
    expect(unexplainedGapAnswers(qs, answers, {}, {}).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(
      unexplainedGapAnswers(qs, answers, { a: '  ', b: 'Planned for March' }, { c: [{ fileName: 'plan.pdf' }] }).map((x) => x.id),
    ).toEqual(['a']);
    expect(unexplainedGapAnswers(qs, answers, {}, { a: [] }).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('a questionnaire already in progress keeps its saved answers submittable', () => {
    const storage = memoryStorage();
    const saved = { a: 'No', b: 'Yes' };
    const exempt = exemptGapAnswers('asm1', qs, saved, {}, {}, storage);
    expect([...exempt]).toEqual(['a']);
    expect(explanationsStillNeeded(qs, saved, {}, {}, exempt)).toEqual([]);
    // An answer given from now on does need one.
    const later = { ...saved, c: 'Partially' };
    expect(explanationsStillNeeded(qs, later, {}, {}, exempt).map((x) => x.id)).toEqual(['c']);
  });

  it('the exempt list is fixed on the first visit and does not grow on later visits', () => {
    const storage = memoryStorage();
    exemptGapAnswers('asm1', qs, { a: 'No' }, {}, {}, storage);
    const second = exemptGapAnswers('asm1', qs, { a: 'No', b: 'No' }, {}, {}, storage);
    expect([...second]).toEqual(['a']);
    // Another questionnaire has its own list.
    expect([...exemptGapAnswers('asm2', qs, { b: 'No' }, {}, {}, storage)]).toEqual(['b']);
  });

  it('a new questionnaire has nothing exempt', () => {
    const storage = memoryStorage();
    expect(exemptGapAnswers('asm1', qs, {}, {}, {}, storage).size).toBe(0);
    expect(storage.data.get('guardentra_portal_gap_exempt_asm1')).toBe('[]');
  });

  it('never blocks an earlier answer when the browser cannot remember the list', () => {
    const answers = { a: 'No', b: 'Partially' };
    expect([...exemptGapAnswers('asm1', qs, answers, {}, {}, null)]).toEqual(['a', 'b']);
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect([...exemptGapAnswers('asm1', qs, answers, {}, {}, broken)]).toEqual(['a', 'b']);
    // An unreadable saved list is replaced, so the next visit works normally.
    const unreadable = memoryStorage({ guardentra_portal_gap_exempt_asm1: '{not json' });
    expect([...exemptGapAnswers('asm1', qs, answers, {}, {}, unreadable)]).toEqual(['a', 'b']);
    expect(unreadable.data.get('guardentra_portal_gap_exempt_asm1')).toBe('["a","b"]');
  });
});

describe('vendor questionnaire: "Why we ask" lines', () => {
  const lines = listWhyWeAsk();

  it('every line belongs to a question in the bank', () => {
    const keys = new Set(listBankItems().map((item) => item.controlKey));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(keys.has(line.controlKey), line.controlKey).toBe(true);
  });

  it('a question without a line gets none', () => {
    expect(whyWeAsk('is_security_posture_reported_to_executives_or_the_board_at_l')).toBeNull();
    expect(whyWeAsk(undefined)).toBeNull();
    expect(whyWeAsk('toString')).toBeNull();
    expect(whyWeAsk('is_a_unique_user_id_assigned_to_every_individual_with_system')).toContain('who did what');
    expect(whyWeAsk('how_frequently_does_your_organization_perform_third_party_pe')).toContain('how often');
  });

  it('the lines state no figures, no legal duty, no scoring and no promise', () => {
    const banned = [
      /\d/, /%/, /\bpercent/i, /\bmost\b/i, /\bstud(y|ies)\b/i, /\bresearch\b/i,
      /\brequired by\b/i, /\blaw\b/i, /\blegal/i, /\bregulat/i, /\bcomplian/i, /\bmust\b/i,
      /\bscor/i, /\bapprov/i, /\breject/i, /\bfail/i, /\bpass\b/i,
      /\bguarantee/i, /\bprevent/i, /\bensure/i, /\balways\b/i, /\bnever\b/i, /\bnobody\b/i,
      /Guardentra/i, /\bAI\b/, /—/,
    ];
    for (const line of lines) {
      for (const pattern of banned) expect(line.text, `${line.controlKey} ${pattern}`).not.toMatch(pattern);
      expect(line.text.length).toBeLessThanOrEqual(170);
      expect(line.text.endsWith('.')).toBe(true);
    }
  });
});
