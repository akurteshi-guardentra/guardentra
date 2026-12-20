import { describe, expect, it } from 'vitest';
import {
  checkApproval,
  exceptionsForReviewDisplay,
  listAssessmentExceptions,
  noFileEvidenceNote,
  type AssessmentException,
} from '../lib/vendor/assessmentExceptions';
import { buildDecisionPacketHtml } from '../lib/vendor/reportExport';
import { buildVendorReportModel } from '../lib/vendor/vendorReportPdf';

const questions = [
  { id: 'q1', question: 'MFA enforced?', category: 'Access', required: true },
  { id: 'q2', question: 'Backups tested?', category: 'Resilience', required: true },
  { id: 'q3', question: 'Pen test in the last year?', category: 'Testing', required: true },
  { id: 'q4', question: 'Incident plan?', category: 'Response', required: true },
  { id: 'q5', question: 'Scan failed file?', category: 'Testing', required: true },
  { id: 'q6', question: 'Broken entry?', category: 'Testing', required: true },
  { id: 'q7', question: 'Pending file?', category: 'Testing', required: true },
  { id: 'q8', question: 'Empty list?', category: 'Testing', required: true },
];
const answers = { q1: 'Yes', q2: 'No', q3: 'Yes', q5: 'Yes', q6: 'Yes', q7: 'Yes', q8: 'Yes' };
const path = (id: string) => `orgs/o1/assessments/a1/${id}/file.pdf`;
const evidenceByQuestion: Record<string, unknown[]> = {
  q3: [{ fileName: 'file.pdf', storagePath: path('q3') }],
  q5: [{ fileName: 'file.pdf', storagePath: path('q5') }],
  q6: [null],
  q7: [{ fileName: 'file.pdf', storagePath: path('q7') }],
  q8: [],
};
// Trust comes from the stored map, keyed by storage path, never from the item.
const evidenceTrustByStoragePath = {
  [path('q3')]: { state: 'quarantined', storagePath: path('q3'), updatedAt: '2026-12-20T10:00:00.000Z' },
  [path('q5')]: { state: 'scan_failed', storagePath: path('q5'), updatedAt: '2026-12-20T10:00:00.000Z' },
} as never;

const all = listAssessmentExceptions({ questions, answers, evidenceByQuestion, evidenceTrustByStoragePath });
const status = (list: AssessmentException[], id: string) =>
  list.find((e) => e.id === id && e.reason === 'missing_evidence')?.evidenceStatus;

describe('exceptions shown to the reviewer', () => {
  it('starts from a list that flags every answered question without a trusted file', () => {
    expect(status(all, 'q1')).toBe('none');
    expect(status(all, 'q2')).toBe('none');
    expect(status(all, 'q3')).toBe('quarantined');
    expect(status(all, 'q5')).toBe('scan_failed');
    expect(status(all, 'q6')).toBe('unreadable');
    expect(status(all, 'q7')).toBe('pending');
    expect(status(all, 'q8')).toBe('none');
  });

  it('with uploads off, leaves out only the questions that have no file at all', () => {
    const shown = exceptionsForReviewDisplay(all, 'off');
    expect(shown.map((e) => `${e.id}:${e.reason}`).sort()).toEqual([
      'q2:negative',
      'q3:missing_evidence',
      'q4:unanswered',
      'q5:missing_evidence',
      'q6:missing_evidence',
      'q7:missing_evidence',
    ]);
    expect(all.length - shown.length).toBe(3);
  });

  it('keeps the full list while uploads are on or not yet known', () => {
    expect(exceptionsForReviewDisplay(all, 'on')).toBe(all);
    expect(exceptionsForReviewDisplay(all, 'unknown')).toBe(all);
  });

  it('keeps a missing-evidence row that carries no status', () => {
    const odd: AssessmentException[] = [
      { id: 'x', category: 'General', question: 'x', reason: 'missing_evidence' },
    ];
    expect(exceptionsForReviewDisplay(odd, 'off')).toHaveLength(1);
  });

  it('shows why the page must keep passing the full list to the approval guard', () => {
    const clean = listAssessmentExceptions({
      questions: questions.slice(0, 1),
      answers: { q1: 'Yes' },
      evidenceByQuestion: {},
    });
    const input = { questions: questions.slice(0, 1), evidenceByQuestion: {}, uploads: 'off' as const };
    // Full list: the approval is recorded as resting on answers only.
    expect(checkApproval({ ...input, exceptions: clean })).toEqual({ block: null, basis: 'answers_only' });
    // Filtered list: that basis would be lost.
    expect(checkApproval({ ...input, exceptions: exceptionsForReviewDisplay(clean, 'off') })).toEqual({ block: null });
  });
});

describe('note for rows left out', () => {
  it('is empty when nothing was left out', () => {
    expect(noFileEvidenceNote(0)).toBe('');
    expect(noFileEvidenceNote(-1)).toBe('');
  });

  it('says how many answers have no file, in singular and plural', () => {
    expect(noFileEvidenceNote(1)).toBe(
      'File uploads are off: 1 answered question has no evidence file and is not listed as an exception. This review rests on written answers.',
    );
    expect(noFileEvidenceNote(35)).toBe(
      'File uploads are off: 35 answered questions have no evidence file and are not listed as exceptions. This review rests on written answers.',
    );
  });
});

describe('exports say when no-file rows were left out', () => {
  const packet = {
    vendorName: 'Acme',
    assessmentId: 'a1',
    frameworksLabel: 'SOC 2',
    outcome: null,
    exceptions: [],
  };
  const note = noFileEvidenceNote(35);

  it('prints the note on the decision summary only when given', () => {
    expect(buildDecisionPacketHtml({ ...packet } as never)).not.toContain('File uploads are off');
    expect(buildDecisionPacketHtml({ ...packet, exceptionsNote: note } as never)).toContain(note);
  });

  it('prints the note on the PDF report above the exception list', () => {
    const input = { ...packet, answers: [], generatedAt: '2026-12-20T10:00:00.000Z' };
    const plain = buildVendorReportModel(input as never);
    expect(JSON.stringify(plain)).not.toContain('File uploads are off');
    const blocks = buildVendorReportModel({ ...input, exceptionsNote: note } as never);
    const heading = blocks.findIndex((b) => b.kind === 'heading' && b.text.startsWith('Exceptions'));
    expect(blocks[heading + 1]).toEqual({ kind: 'notice', tone: 'info', text: note });
  });
});
