import { describe, expect, it } from 'vitest';
import {
  ANSWERS_COPY_CLOSED_NOTICE,
  ANSWERS_COPY_DRAFT_NOTICE,
  ANSWERS_COPY_SCOPE_NOTE,
  answersCopyFileName,
  buildAnswersCopyModel,
  buildAnswersCopyPdf,
  submissionTimeOnRecord,
  type AnswersCopyInput,
} from '../lib/vendor/portalAnswersCopy';
import { buildPortalAssessmentView } from '../../server/lib/portalAssessmentView';
import { VENDOR_PRIVATE_ASSESSMENT_FIELDS } from '../lib/vendor/vendorAssessmentPrivacy';

const input = (over: Partial<AnswersCopyInput> = {}): AnswersCopyInput => ({
  vendorName: 'Synthetic Vendor',
  requesterOrgName: 'Synthetic Org',
  assessmentId: 'assess_1',
  generatedAt: '2026-12-26T10:00:00.000Z',
  questions: [
    { id: 'q1', category: 'Access Control', question: 'MFA enabled?' },
    { id: 'q2', category: 'Access Control', question: 'Access reviewed?' },
    { id: 'q3', category: 'Company Profile', question: 'Which regions?' },
  ],
  answers: { q1: 'Yes', q3: ['EU', 'US'] },
  comments: { q1: 'Enforced for all staff' },
  evidenceByQuestion: { q1: [{ fileName: 'mfa-policy.pdf', storagePath: 'portal/assess_1/x' }] },
  ...over,
});

const text = (blocks: ReturnType<typeof buildAnswersCopyModel>) => JSON.stringify(blocks);

describe("vendor's copy of their answers (#436 B8)", () => {
  it('lists every question with the answer, the note and the file names', () => {
    const blocks = buildAnswersCopyModel(input());
    const tables = blocks.filter((b) => b.kind === 'table');
    expect(tables).toHaveLength(2);
    expect(tables[0].kind === 'table' && tables[0].rows).toEqual([
      ['MFA enabled?', 'Yes\nYour note: Enforced for all staff', 'mfa-policy.pdf'],
      ['Access reviewed?', 'Not answered', '-'],
    ]);
    expect(tables[1].kind === 'table' && tables[1].rows).toEqual([['Which regions?', 'EU, US', '-']]);
    const facts = blocks.find((b) => b.kind === 'facts');
    expect(facts?.kind === 'facts' && facts.rows).toContainEqual(['Questions answered', '2 of 3']);
  });

  it('says plainly when the questionnaire is not submitted yet', () => {
    const draft = buildAnswersCopyModel(input());
    expect(draft[0]).toMatchObject({ kind: 'title', text: 'Your questionnaire answers (not submitted yet)' });
    expect(text(draft)).toContain(ANSWERS_COPY_DRAFT_NOTICE);
    const sent = buildAnswersCopyModel(input({ submittedAt: '2026-12-25T09:30:00.000Z', attestedByName: 'Vendor Person' }));
    expect(sent[0]).toMatchObject({ kind: 'title', text: 'Your questionnaire answers' });
    expect(text(sent)).not.toContain(ANSWERS_COPY_DRAFT_NOTICE);
    expect(text(sent)).toContain('Vendor Person');
  });

  it('never claims a decision, and says so', () => {
    const all = text(buildAnswersCopyModel(input({ submittedAt: '2026-12-25T09:30:00.000Z' })));
    expect(all).toContain(ANSWERS_COPY_SCOPE_NOTE);
    expect(all).not.toMatch(/approved|rejected|risk|score|exception/i);
  });

  it("holds nothing from the customer's side: it is built from the vendor view, which has none of it", () => {
    const stored: Record<string, unknown> = {
      vendorName: 'Synthetic Vendor',
      status: 'Under Review',
      questions: [{ id: 'q1', category: 'Access Control', question: 'MFA enabled?' }],
      answers: { q1: 'Yes' },
      comments: { q1: 'Enforced' },
    };
    for (const field of VENDOR_PRIVATE_ASSESSMENT_FIELDS) stored[field] = `PRIVATE-${field}`;
    const view = buildPortalAssessmentView(stored) as Record<string, any>;
    const all = text(
      buildAnswersCopyModel({
        ...input(),
        questions: view.questions,
        answers: view.answers,
        comments: view.comments,
        evidenceByQuestion: view.evidenceByQuestion,
      }),
    );
    expect(VENDOR_PRIVATE_ASSESSMENT_FIELDS.length).toBeGreaterThan(0);
    expect(all).not.toContain('PRIVATE-');
  });

  it('survives odd stored values', () => {
    const blocks = buildAnswersCopyModel(
      input({
        answers: { q1: 42 as never, q3: [' ', 7 as never] },
        comments: { q1: { x: 1 } as never },
        evidenceByQuestion: { q1: 'nope' as never, q2: [null, { fileName: 5 }, { fileName: ' ok.pdf ' }] as never },
      }),
    );
    const rows = blocks.flatMap((b) => (b.kind === 'table' ? b.rows : []));
    expect(rows).toEqual([
      ['MFA enabled?', 'Not answered', '-'],
      ['Access reviewed?', 'Not answered', 'ok.pdf'],
      ['Which regions?', 'Not answered', '-'],
    ]);
    expect(buildAnswersCopyModel(input({ questions: [] })).some((b) => b.kind === 'paragraph')).toBe(true);
  });

  it('gets a safe file name', () => {
    expect(answersCopyFileName('Acme / Söhne <GmbH>', '2026-12-26T10:00:00.000Z')).toBe('my-answers-acme-sohne-gmbh-2026-12-26.pdf');
    expect(answersCopyFileName('', '2026-12-26T10:00:00.000Z')).toBe('my-answers-questionnaire-2026-12-26.pdf');
  });

  it('renders a real PDF, also with text the built-in font cannot draw', async () => {
    const bytes = await buildAnswersCopyPdf(input({ comments: { q1: 'Zażółć 日本語 "quoted" – ok' } }));
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(1000);
  });
});

describe('the time of the submission on record', () => {
  const sent = { status: 'Under Review', completedAt: '2026-12-01T09:00:00Z', attestations: { attestedAt: '2026-12-01T09:00:00Z' } };
  it.each([
    ['submitted', sent, '2026-12-01T09:00:00Z'],
    ['submitted, then decided', { ...sent, status: 'Completed', completedAt: '2026-12-20T09:00:00Z' }, '2026-12-01T09:00:00Z'],
    ['closed by the customer without a submission', { status: 'Completed', completedAt: '2026-12-20T09:00:00Z' }, undefined],
    ['reopened after the submission, then closed', { ...sent, status: 'Completed', correctionReopenedAt: '2026-12-05T09:00:00Z' }, undefined],
    ['reopened and submitted again', { ...sent, correctionReopenedAt: '2026-11-05T09:00:00Z' }, '2026-12-01T09:00:00Z'],
    ['an older record without attestations', { status: 'Under Review', completedAt: '2026-10-01T09:00:00Z' }, '2026-10-01T09:00:00Z'],
    ['nothing', null, undefined],
  ])('%s', (_name, record, expected) => {
    expect(submissionTimeOnRecord(record as Record<string, unknown> | null)).toBe(expected);
  });

  it('a closed questionnaire without a submission says closed, never submitted', () => {
    const all = JSON.stringify(buildAnswersCopyModel(input({ closed: true })));
    expect(all).toContain(ANSWERS_COPY_CLOSED_NOTICE);
    expect(all).not.toContain('Submitted ');
    expect(all).not.toContain('Not submitted yet');
  });
});
