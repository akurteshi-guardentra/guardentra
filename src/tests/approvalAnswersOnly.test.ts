import { describe, expect, it, vi } from 'vitest';
import {
  approvalBlockedByUntrustedEvidence,
  approvalReliesOnAnswersOnly,
  buildScannerTrustRecord,
  mergeTrustMapEntry,
  type EvidenceTrustMap,
} from '../lib/vendor/evidenceTrust';
import { evidenceGapStatus, listAssessmentExceptions } from '../lib/vendor/assessmentExceptions';
import {
  buildOrgCorrectionReopenPatch,
  buildOrgDecisionPatch,
  buildPortalSubmitPatch,
} from '../lib/vendor/assessmentLifecycle';
import { buildRecoverEmptyAssessmentPatch } from '../lib/vendor/emptyAssessmentRecovery';
import { buildDecisionPacketHtml, ANSWERS_ONLY_PACKET_LABEL } from '../lib/vendor/reportExport';
import { ANSWERS_ONLY_APPROVAL_NOTICE, ANSWERS_ONLY_LABEL, recoveryWrite } from '../lib/uploadsSwitch';
import { handleOrgDecision, type EvidenceDeps } from '../../server/lib/evidenceAccess';
import { readUploadsSwitchState } from '../../server/lib/uploadsSwitch';

/**
 * Answers-only Approve (Atdhe, Dec 14): while uploads are off, a reviewer may
 * Approve on the vendor's written answers alone. A file that is quarantined,
 * failed its scan, or is still waiting for one still blocks Approve, and the
 * approval is stamped approvalBasis: 'answers_only'.
 */

const question = { id: 'q1', required: true, question: 'Do you encrypt data at rest?' };
const noFiles = {
  organizationId: 'org1',
  vendorId: 'vendor-1',
  status: 'Under Review',
  questions: [question],
  answers: { q1: 'Yes' },
  evidenceByQuestion: {},
};

function withFile(state: 'scan_pending' | 'quarantined' | 'scan_failed' | 'uploaded') {
  const path = `portal/asmA/${state}.pdf`;
  const evidenceByQuestion = { q1: [{ storagePath: path, fileName: `${state}.pdf` }] };
  if (state === 'uploaded') return { ...noFiles, evidenceByQuestion };
  const record =
    state === 'scan_pending'
      ? { state, storagePath: path, generation: '1', updatedAt: '2026-12-01T00:00:00.000Z', validation: 'validated' as const }
      : buildScannerTrustRecord({
          storagePath: path,
          generation: '1',
          verdict: state === 'quarantined' ? 'infected' : 'error',
          engine: 'clamav',
        });
  return {
    ...noFiles,
    evidenceByQuestion,
    evidenceTrustByStoragePath: mergeTrustMapEntry({}, path, record as any) as EvidenceTrustMap,
  };
}


/** Entries that are present but unusable: never "no files" (Dot's #304 review, Dec 14). */
const BROKEN_EVIDENCE: Array<[string, unknown]> = [
  ['null entry', [null]],
  ['undefined entry', [undefined]],
  ['string entry', ['policy.pdf']],
  ['number entry', [42]],
  ['empty object entry', [{}]],
  ['mixed broken entries', [null, 'x', {}]],
  ['list is a string', 'policy.pdf'],
  ['list is an object', { storagePath: 'portal/asmA/p.pdf' }],
  ['list is a number', 7],
];

function withBrokenEvidence(value: unknown) {
  return { ...noFiles, evidenceByQuestion: { q1: value } };
}

/** q1 has no files; q2 has a scanner-clean file bound to generation 1. */
function mixedRecord() {
  const path = 'portal/asmA/soc2.pdf';
  const record = buildScannerTrustRecord({ storagePath: path, generation: '1', verdict: 'clean', engine: 'clamav' });
  return {
    ...noFiles,
    questions: [question, { id: 'q2', required: true, question: 'Do you have a SOC 2 report?' }],
    answers: { q1: 'Yes', q2: 'Yes' },
    evidenceByQuestion: {
      q2: [{ storagePath: path, fileName: 'soc2.pdf', contentType: 'application/pdf', sizeBytes: 100 }],
    },
    evidenceTrustByStoragePath: mergeTrustMapEntry({}, path, record as any) as EvidenceTrustMap,
  };
}

function exceptionsFor(a: Record<string, any>) {
  return listAssessmentExceptions({
    questions: a.questions,
    answers: a.answers,
    evidenceByQuestion: a.evidenceByQuestion,
    evidenceTrustByStoragePath: a.evidenceTrustByStoragePath,
  });
}

function mockRes() {
  return {
    statusCode: 200,
    body: null as any,
    status(n: number) {
      this.statusCode = n;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
}

function deps(
  assessment: Record<string, unknown>,
  switchState?: 'on' | 'off' | 'unknown',
): { d: EvidenceDeps; audits: Record<string, any>[] } {
  const audits: Record<string, any>[] = [];
  const d: EvidenceDeps = {
    verifyIdToken: vi.fn(async () => ({ uid: 'admin1' }) as any),
    getAssessment: vi.fn(async () => assessment),
    getUser: vi.fn(async () => ({ organizationId: 'org1', role: 'admin' })),
    getStorageMetadata: vi.fn(async () => ({ contentType: 'application/pdf', size: 100, generation: '1' })),
    clearDownloadToken: vi.fn(async () => undefined),
    writeTrustRecord: vi.fn(),
    signReadUrl: vi.fn(),
    uploadsEnabled: vi.fn(async () => switchState === 'on'),
    runAssessmentTransaction: vi.fn(async (_id, updater, auditFactory) => {
      const patch = await updater(assessment);
      const audit = auditFactory?.(assessment, patch);
      if (audit) audits.push(audit as Record<string, any>);
      return patch;
    }),
  };
  return { d, audits };
}

/**
 * The decision no longer reads the upload switch (22 Dec 2026, #73), so `switchState`
 * only sets the `uploadsEnabled` mock, which a decision must never call. The
 * "uploads on" and "uploads off" cases below pin that both give the same result.
 */
async function decide(
  assessment: Record<string, unknown>,
  switchState: 'on' | 'off' | 'unknown' | undefined,
  outcome = 'approved',
) {
  const { d, audits } = deps(assessment, switchState);
  const res = mockRes();
  const body: Record<string, unknown> = { assessmentId: 'asmA', outcome, residualRiskLevel: 'Low' };
  if (outcome === 'conditional' || outcome === 'remediate') {
    Object.assign(body, {
      decisionNotes: 'Provide the SOC 2 report at renewal.',
      remediationOwner: 'Security',
      remediationDueAt: '2027-03-31',
    });
  }
  await handleOrgDecision({ headers: { authorization: 'Bearer t' }, body } as any, res as any, d);
  return { res, d, audits };
}

describe('answers-only approval rule (pure)', () => {
  // Owner decision "Allow written answers" (22 Dec 2026, #73): the upload switch
  // no longer changes the rule, so the helpers take no switch at all.
  it('a required answer with no file does not block and counts as written answers', () => {
    const ex = exceptionsFor(noFiles);
    expect(ex.some((e) => e.reason === 'missing_evidence')).toBe(true);
    expect(approvalBlockedByUntrustedEvidence(ex)).toBe(false);
    expect(approvalReliesOnAnswersOnly(ex)).toBe(true);
  });

  it('still blocks when a file is quarantined, failed its scan, or is waiting for one', () => {
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const ex = exceptionsFor(withFile(state));
      expect(approvalBlockedByUntrustedEvidence(ex), state).toBe(true);
    }
  });

  it('stamps approvalBasis only on an approved outcome', () => {
    const base = { decidedBy: 'admin1', residualRiskLevel: 'Low' as const, approvalBasis: 'answers_only' as const };
    expect(buildOrgDecisionPatch({ ...base, outcome: 'approved' }).approvalBasis).toBe('answers_only');
    expect(
      buildOrgDecisionPatch({
        ...base,
        outcome: 'conditional',
        decisionNotes: 'n',
        remediationOwner: 'o',
        remediationDueAt: '2027-03-31',
      }).approvalBasis,
    ).toBeUndefined();
    expect(buildOrgDecisionPatch({ ...base, outcome: 'rejected' }).approvalBasis).toBeUndefined();
    expect(
      buildOrgDecisionPatch({ decidedBy: 'admin1', residualRiskLevel: 'Low', outcome: 'approved' }).approvalBasis,
    ).toBeUndefined();
  });
});


describe('written-answers exception applies only when a question truly has no files', () => {
  it('classifies an absent or empty file list as none', () => {
    expect(evidenceGapStatus(undefined)).toBe('none');
    expect(evidenceGapStatus(null)).toBe('none');
    expect(evidenceGapStatus([])).toBe('none');
    expect(exceptionsFor(noFiles).find((e) => e.reason === 'missing_evidence')?.evidenceStatus).toBe('none');
    const absent = { ...noFiles, evidenceByQuestion: { other: [] } };
    expect(exceptionsFor(absent).find((e) => e.reason === 'missing_evidence')?.evidenceStatus).toBe('none');
  });

  it.each(BROKEN_EVIDENCE)('classifies %s as unreadable, not none', (_label, value) => {
    expect(evidenceGapStatus(value)).toBe('unreadable');
    const gap = exceptionsFor(withBrokenEvidence(value)).find((e) => e.reason === 'missing_evidence');
    expect(gap?.evidenceStatus).toBe('unreadable');
  });

  it.each(BROKEN_EVIDENCE)('%s blocks Approve and is never answers-only', (_label, value) => {
    const ex = exceptionsFor(withBrokenEvidence(value));
    expect(approvalBlockedByUntrustedEvidence(ex)).toBe(true);
    expect(approvalReliesOnAnswersOnly(ex)).toBe(false);
  });

  it('a gap with a missing or unrecognised status blocks (defensive)', () => {
    for (const evidenceStatus of [undefined, '', 'NONE', 'unknown', 'clean']) {
      const ex = [{ reason: 'missing_evidence', evidenceStatus }];
      expect(approvalBlockedByUntrustedEvidence(ex), String(evidenceStatus)).toBe(true);
      expect(approvalReliesOnAnswersOnly(ex), String(evidenceStatus)).toBe(false);
    }
  });

  it('one truly empty question does not unblock a broken entry on another', () => {
    const two = {
      ...noFiles,
      questions: [question, { id: 'q2', required: true, question: 'Backups?' }],
      answers: { q1: 'Yes', q2: 'Yes' },
      evidenceByQuestion: { q2: [null] },
    };
    const ex = exceptionsFor(two);
    expect(ex.map((e) => e.evidenceStatus)).toEqual(['none', 'unreadable']);
    expect(approvalBlockedByUntrustedEvidence(ex)).toBe(true);
  });
});

describe('answers-only approval on the decision API', () => {
  it('uploads off: Approve without files succeeds and is stamped answers_only (patch and audit)', async () => {
    const { res, audits } = await decide(noFiles, 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.decisionOutcome).toBe('approved');
    expect(res.body.patch.approvalBasis).toBe('answers_only');
    expect(audits[0].payload.approvalBasis).toBe('answers_only');
  });

  it('uploads on: Approve without files succeeds and is stamped answers_only, without reading the switch', async () => {
    const { res, d, audits } = await decide(noFiles, 'on');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
    expect(audits[0].payload.approvalBasis).toBe('answers_only');
    expect(d.uploadsEnabled).not.toHaveBeenCalled();
  });

  it('uploads on: a mixed record (written answers on q1, clean file on q2) approves as answers_only', async () => {
    const { res, audits } = await decide(mixedRecord(), 'on');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
    expect(audits[0].payload.approvalBasis).toBe('answers_only');
  });

  it('uploads on: a quarantined, failed, pending or unscanned file still blocks Approve', async () => {
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const { res, audits } = await decide(withFile(state), 'on');
      expect(res.statusCode, state).toBe(409);
      expect(String(res.body.error), state).toMatch(/quarantined|malware scan|waiting/i);
      expect(audits, state).toHaveLength(0);
    }
  });

  it.each(BROKEN_EVIDENCE)('uploads on: %s is rejected 409 and nothing is stamped', async (_label, value) => {
    const { res, audits } = await decide(withBrokenEvidence(value), 'on');
    expect(res.statusCode).toBe(409);
    expect(audits).toHaveLength(0);
  });

  it('uploads off: a quarantined, failed, pending or unscanned file still blocks Approve', async () => {
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const { res } = await decide(withFile(state), 'off');
      expect(res.statusCode, state).toBe(409);
      expect(String(res.body.error), state).toMatch(/quarantined|malware scan|waiting/i);
    }
  });

  it('uploads off: other outcomes are unchanged and carry no basis', async () => {
    const { res, d, audits } = await decide(noFiles, 'off', 'conditional');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBeUndefined();
    expect(audits[0].payload.approvalBasis).toBeNull();
    expect(d.uploadsEnabled).not.toHaveBeenCalled();
  });

  it.each(BROKEN_EVIDENCE)('uploads off: %s is rejected 409 and nothing is stamped', async (_label, value) => {
    const { res, audits } = await decide(withBrokenEvidence(value), 'off');
    expect(res.statusCode).toBe(409);
    expect(String(res.body.error)).toMatch(/unreadable/i);
    expect(audits).toHaveLength(0);
  });

  it('uploads off: the no-file approval still works next to the new rule (regression)', async () => {
    const { res } = await decide({ ...noFiles, evidenceByQuestion: { q1: [] } }, 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
  });

  it('uploads off: a mixed record (written answers on q1, clean file on q2) approves as answers_only', async () => {
    const { res, audits } = await decide(mixedRecord(), 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
    expect(audits[0].payload.approvalBasis).toBe('answers_only');
  });

  it('an approval with no evidence gap is not stamped even with uploads off', async () => {
    const optional = { ...noFiles, questions: [{ ...question, required: false }] };
    const { res } = await decide(optional, 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBeUndefined();
  });
});

/** #304 third finding: drafts saved while uploads are off have no evidence map at all. */
describe('Approve with no evidence map', () => {
  const { evidenceByQuestion: _map, ...noMap } = noFiles;
  const ABSENT_OR_EMPTY: Array<[string, Record<string, unknown>]> = [
    ['absent map', noMap],
    ['null map', { ...noMap, evidenceByQuestion: null }],
    ['empty map', noFiles],
    ['empty list', { ...noMap, evidenceByQuestion: { q1: [] } }],
  ];

  it.each(ABSENT_OR_EMPTY)('%s, uploads off: approved and stamped answers_only (patch and audit)', async (_l, a) => {
    const { res, audits } = await decide(a, 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
    expect(audits[0].payload.approvalBasis).toBe('answers_only');
  });

  it.each(ABSENT_OR_EMPTY)('%s, uploads on: approved and stamped answers_only (patch and audit)', async (_l, a) => {
    const { res, audits } = await decide(a, 'on');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
    expect(audits[0].payload.approvalBasis).toBe('answers_only');
  });

  it('a draft approved before submit follows the same rule', async () => {
    const { res } = await decide({ ...noMap, status: 'In Progress', progressPct: 100 }, 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
  });

  it.each(['conditional', 'remediate', 'rejected'])('%s stays available with blank answers and no map', async (outcome) => {
    const { res, d, audits } = await decide({ ...noMap, answers: {} }, 'off', outcome);
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.decisionOutcome).toBe(outcome);
    expect(res.body.patch.approvalBasis).toBeUndefined();
    expect(audits[0].payload.approvalBasis).toBeNull();
    expect(d.uploadsEnabled).not.toHaveBeenCalled();
  });
});

describe('Approve on written answers needs the required answers', () => {
  const BLANK: Array<[string, unknown]> = [
    ['missing', {}],
    ['empty string', { q1: '' }],
    ['empty selection', { q1: [] }],
    ['no answers map', undefined],
  ];

  it.each(BLANK)('uploads off: required answer %s blocks Approve', async (_l, answers) => {
    for (const evidenceByQuestion of [undefined, {}]) {
      const { res, audits } = await decide({ ...noFiles, evidenceByQuestion, answers }, 'off');
      expect(res.statusCode).toBe(409);
      expect(String(res.body.error)).toMatch(/required question has no answer/i);
      expect(audits).toHaveLength(0);
    }
  });

  it('a failed switch read also blocks a blank required answer', async () => {
    const { res } = await decide({ ...noFiles, answers: {} }, 'unknown');
    expect(res.statusCode).toBe(409);
  });

  it('blanking the answer does not lift the block from an untrusted file', async () => {
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const { res } = await decide({ ...withFile(state), answers: {} }, 'off');
      expect(res.statusCode, state).toBe(409);
    }
  });

  it('a blank optional question does not block', async () => {
    const a = { ...noFiles, questions: [question, { id: 'q2', required: false, question: 'Notes?' }] };
    const { res } = await decide(a, 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
  });

  it('uploads on: a blank required answer blocks too', async () => {
    const { res, audits } = await decide({ ...noFiles, answers: {} }, 'on');
    expect(res.statusCode).toBe(409);
    expect(String(res.body.error)).toMatch(/required question has no answer/i);
    expect(audits).toHaveLength(0);
  });

  it('uploads on: blanking the answer does not lift the block from an untrusted file', async () => {
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const { res, audits } = await decide({ ...withFile(state), answers: {} }, 'on');
      expect(res.statusCode, state).toBe(409);
      expect(audits, state).toHaveLength(0);
    }
  });
});

describe('Approve after an empty questionnaire was rebuilt with uploads off', () => {
  /** Rebuild through the real patch and write helper, then answer everything. */
  function rebuilt(stored: Record<string, unknown>) {
    const before = { ...stored, questions: [], frameworkPackIds: ['soc2-lite'], frameworks: ['soc2'] } as any;
    const write = recoveryWrite(buildRecoverEmptyAssessmentPatch(before), before.evidenceByQuestion, false);
    const after = { ...before, ...write, status: 'Under Review' };
    after.answers = Object.fromEntries(after.questions.map((q: { id: string }) => [q.id, 'Yes']));
    return after;
  }

  it('keeps the stored entries, and an untrusted one no question uses still blocks', async () => {
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const stored = withFile(state);
      const after = rebuilt(stored);
      expect(after.questions.some((q: { id: string }) => q.id === 'q1')).toBe(false);
      expect(after.evidenceByQuestion).toEqual(stored.evidenceByQuestion);
      const { res, audits } = await decide(after, 'off');
      expect(res.statusCode, state).toBe(409);
      expect(String(res.body.error), state).toMatch(/no current question uses/i);
      expect(audits, state).toHaveLength(0);
    }
  });

  it.each(BROKEN_EVIDENCE)('an unlinked %s still blocks', async (_l, value) => {
    const { res } = await decide(rebuilt(withBrokenEvidence(value)), 'off');
    expect(res.statusCode).toBe(409);
  });

  it('an untrusted file under a question that is still there blocks too', async () => {
    const path = 'portal/asmA/bad.pdf';
    const id = rebuilt(noFiles).questions.find((q: { required?: boolean }) => q.required !== false).id;
    const { res } = await decide(
      rebuilt({ ...noFiles, evidenceByQuestion: { [id]: [{ storagePath: path, fileName: 'bad.pdf' }] } }),
      'off',
    );
    expect(res.statusCode).toBe(409);
  });

  it('nothing stored, an empty unlinked list, or a clean unlinked file does not block', async () => {
    const mixed = mixedRecord();
    for (const stored of [noFiles, { ...noFiles, evidenceByQuestion: { old: [] } }, mixed]) {
      const { res } = await decide(rebuilt(stored), 'off');
      expect(res.statusCode).toBe(200);
      expect(res.body.patch.approvalBasis).toBe('answers_only');
    }
  });

  it('a clean file in the same unlinked group does not lift the block from an unresolved one', async () => {
    const clean = mixedRecord();
    const [cleanItem] = clean.evidenceByQuestion.q2;
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const bad = withFile(state) as any;
      const [badItem] = bad.evidenceByQuestion.q1;
      for (const items of [[cleanItem, badItem], [badItem, cleanItem]]) {
        const stored = {
          ...noFiles,
          evidenceByQuestion: { old: items },
          evidenceTrustByStoragePath: { ...clean.evidenceTrustByStoragePath, ...bad.evidenceTrustByStoragePath },
        };
        for (const uploads of ['off', 'unknown'] as const) {
          const { res, audits } = await decide(rebuilt(stored), uploads);
          expect(res.statusCode, `${state} ${uploads}`).toBe(409);
          if (uploads === 'off') expect(String(res.body.error), state).toMatch(/no current question uses/i);
          expect(audits, state).toHaveLength(0);
        }
      }
    }
  });

  it.each([null, 'policy.pdf', 42, {}])('a clean file does not hide a broken entry (%j) in the same unlinked group', async (entry) => {
    const clean = mixedRecord();
    const stored = { ...clean, evidenceByQuestion: { old: [...clean.evidenceByQuestion.q2, entry] } };
    const { res } = await decide(rebuilt(stored), 'off');
    expect(res.statusCode).toBe(409);
    expect(String(res.body.error)).toMatch(/no current question uses/i);
  });

  it('an unlinked group where every file is clean does not block', async () => {
    const clean = mixedRecord();
    const [item] = clean.evidenceByQuestion.q2;
    const stored = { ...clean, evidenceByQuestion: { old: [item, { ...item }] } };
    const { res } = await decide(rebuilt(stored), 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch.approvalBasis).toBe('answers_only');
  });

  it('the other outcomes stay available with an untrusted unlinked file', async () => {
    for (const outcome of ['conditional', 'remediate', 'rejected']) {
      const { res } = await decide(rebuilt(withFile('quarantined')), 'off', outcome);
      expect(res.statusCode, outcome).toBe(200);
    }
  });
});

/** Dot's 17 Dec review of #306: any retained file must be clean, also under a current question. */
describe('a clean file on a current question does not vouch for another one next to it', () => {
  const BAD_STATES = ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const;

  /** q1 (current) has a clean file and, when given, a second file in `state`. */
  function currentQuestion(state?: (typeof BAD_STATES)[number], required = true) {
    const clean = mixedRecord();
    const [cleanItem] = clean.evidenceByQuestion.q2;
    const bad = (state ? withFile(state) : undefined) as any;
    return {
      ...noFiles,
      questions: required ? [question] : [question, { id: 'q2', required: false, question: 'Other reports?' }],
      evidenceByQuestion: { [required ? 'q1' : 'q2']: [cleanItem, ...(bad?.evidenceByQuestion.q1 ?? [])] },
      evidenceTrustByStoragePath: { ...clean.evidenceTrustByStoragePath, ...bad?.evidenceTrustByStoragePath },
    };
  }

  it.each(BAD_STATES)('uploads off or unconfirmed: clean next to %s blocks, nothing recorded', async (state) => {
    for (const uploads of ['off', 'unknown', undefined] as const) {
      const { res, audits } = await decide(currentQuestion(state), uploads);
      expect(res.statusCode, String(uploads)).toBe(409);
      expect(String(res.body.error), String(uploads)).toMatch(/not verified clean/i);
      expect(audits, String(uploads)).toHaveLength(0);
    }
  });

  it.each(BAD_STATES)('uploads off: %s on an optional question blocks too', async (state) => {
    const { res, audits } = await decide(currentQuestion(state, false), 'off');
    expect(res.statusCode).toBe(409);
    expect(String(res.body.error)).toMatch(/not verified clean/i);
    expect(audits).toHaveLength(0);
  });

  it('control: when every file on the question is clean, Approve works in every upload state', async () => {
    const a = currentQuestion();
    const [item] = a.evidenceByQuestion.q1;
    a.evidenceByQuestion.q1 = [item, { ...item }];
    for (const uploads of ['off', 'unknown', 'on'] as const) {
      const { res } = await decide(a, uploads);
      expect(res.statusCode, uploads).toBe(200);
      expect(res.body.patch.approvalBasis, uploads).toBeUndefined();
    }
  });

  it('uploads on: a clean file does not vouch for an untrusted one next to it either', async () => {
    for (const state of BAD_STATES) {
      const { res, audits } = await decide(currentQuestion(state), 'on');
      expect(res.statusCode, state).toBe(409);
      expect(String(res.body.error), state).toMatch(/not verified clean/i);
      expect(audits, state).toHaveLength(0);
    }
  });

  it.each(BAD_STATES)('uploads on: %s on an optional question blocks too', async (state) => {
    const { res, audits } = await decide(currentQuestion(state, false), 'on');
    expect(res.statusCode).toBe(409);
    expect(audits).toHaveLength(0);
  });

  it('the other outcomes stay available', async () => {
    for (const outcome of ['conditional', 'remediate', 'rejected']) {
      const { res } = await decide(currentQuestion('quarantined'), 'off', outcome);
      expect(res.statusCode, outcome).toBe(200);
      expect(res.body.patch.decisionOutcome, outcome).toBe(outcome);
    }
  });
});

describe('Approve needs a question snapshot', () => {
  const { questions: _questions, ...noQuestions } = noFiles;
  const EMPTY_SNAPSHOT: Array<[string, Record<string, unknown>]> = [
    ['missing', noQuestions],
    ['null', { ...noQuestions, questions: null }],
    ['empty', { ...noQuestions, questions: [] }],
    ['not a list', { ...noQuestions, questions: { q1: question } }],
    ['without any question id', { ...noQuestions, questions: [{ question: 'MFA?', required: true }] }],
  ];

  it.each(EMPTY_SNAPSHOT)('%s: Approve is refused in every upload state, nothing recorded', async (_l, a) => {
    for (const state of ['off', 'on', 'unknown', undefined] as const) {
      for (const status of ['Under Review', 'In Progress']) {
        const { res, audits } = await decide({ ...a, status, progressPct: 50 }, state);
        expect(res.statusCode, `${state} ${status}`).toBe(409);
        expect(String(res.body.error), `${state} ${status}`).toMatch(/has no questions/i);
        expect(audits, `${state} ${status}`).toHaveLength(0);
      }
    }
  });

  it.each(EMPTY_SNAPSHOT)('%s: the other outcomes are unchanged', async (_l, a) => {
    for (const outcome of ['conditional', 'remediate', 'rejected']) {
      const { res } = await decide(a, 'off', outcome);
      expect(res.statusCode, outcome).toBe(200);
      expect(res.body.patch.decisionOutcome, outcome).toBe(outcome);
    }
  });
});

describe('Approve after a correction was reopened with uploads off', () => {
  /** The real state after a reopen: In Progress, portal open, first submission kept. */
  function reopenedRecord(extra: Record<string, unknown> = {}) {
    const first = { ...noFiles, ...extra } as any;
    return {
      ...first,
      ...buildPortalSubmitPatch({
        answers: first.answers,
        comments: {},
        evidenceByQuestion: first.evidenceByQuestion,
      } as any),
      ...buildOrgCorrectionReopenPatch({ reopenedBy: 'admin1', reason: 'Clarify encryption' }),
    } as any;
  }

  it('is In Progress with the portal open and the first submission kept', () => {
    const a = reopenedRecord();
    expect(a.status).toBe('In Progress');
    expect(a.portalOpen).toBe(true);
    expect(a.submittedSnapshot.answers).toEqual({ q1: 'Yes' });
  });

  it('before resubmit, a complete record can still be approved: stamped, and the portal closes', async () => {
    const { res, audits } = await decide(reopenedRecord(), 'off');
    expect(res.statusCode).toBe(200);
    expect(res.body.patch).toMatchObject({
      decisionOutcome: 'approved',
      status: 'Completed',
      portalOpen: false,
      approvalBasis: 'answers_only',
    });
    expect(audits[0].payload).toMatchObject({ closesPortal: true, approvalBasis: 'answers_only' });
  });

  it('before resubmit, an answer blanked in the open portal blocks, whatever the first submission said', async () => {
    const a = { ...reopenedRecord(), answers: { q1: '' } };
    expect(a.submittedSnapshot.answers).toEqual({ q1: 'Yes' });
    const { res, audits } = await decide(a, 'off');
    expect(res.statusCode).toBe(409);
    expect(String(res.body.error)).toMatch(/required question has no answer/i);
    expect(audits).toHaveLength(0);
  });

  it('before resubmit, an untrusted file still blocks', async () => {
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const { res } = await decide(reopenedRecord(withFile(state)), 'off');
      expect(res.statusCode, state).toBe(409);
    }
  });

  it('before resubmit, uploads on: an untrusted file still blocks', async () => {
    for (const state of ['quarantined', 'scan_failed', 'scan_pending', 'uploaded'] as const) {
      const { res } = await decide(reopenedRecord(withFile(state)), 'on');
      expect(res.statusCode, state).toBe(409);
    }
  });

  it.each([
    ['conditional', false],
    ['remediate', true],
    ['rejected', false],
  ])('before resubmit, %s stays available even with a blank answer', async (outcome, portalOpen) => {
    const { res } = await decide({ ...reopenedRecord(), answers: {} }, 'off', outcome as string);
    expect(res.statusCode).toBe(200);
    expect(res.body.patch).toMatchObject({ decisionOutcome: outcome, portalOpen });
    expect(res.body.patch.approvalBasis).toBeUndefined();
  });

  it('reopen, blank an answer, answer again, resubmit: only the complete record is approved', async () => {
    const submitted = { ...noFiles, portalOpen: false } as any;
    const reopened = {
      ...submitted,
      ...buildOrgCorrectionReopenPatch({ reopenedBy: 'admin1', reason: 'Clarify encryption' }),
    } as any;
    expect(reopened.portalOpen).toBe(true);
    expect(reopened.answers).toEqual({ q1: 'Yes' });

    const blank = await decide({ ...reopened, status: 'Under Review', answers: { q1: '' } }, 'off');
    expect(blank.res.statusCode).toBe(409);

    const resubmitted = {
      ...reopened,
      ...buildPortalSubmitPatch({ answers: { q1: 'Yes' }, comments: {}, evidenceByQuestion: {} } as any),
    };
    const done = await decide(resubmitted, 'off');
    expect(done.res.statusCode).toBe(200);
    expect(done.res.body.patch.approvalBasis).toBe('answers_only');
  });
});

describe('answers-only approval in the decision PDF', () => {
  const packet = (approvalBasis?: string, outcome = 'approved') =>
    buildDecisionPacketHtml({
      assessmentId: 'asmA',
      vendorName: 'Vendor Co',
      frameworksLabel: 'SOC 2',
      outcome,
      approvalBasis,
      exceptions: [],
    } as any);

  it('names the basis on an answers-only approval', () => {
    expect(packet('answers_only')).toContain(ANSWERS_ONLY_PACKET_LABEL);
  });

  it('does not claim that no files were collected (mixed record)', () => {
    const html = buildDecisionPacketHtml({
      assessmentId: 'asmA',
      vendorName: 'Vendor Co',
      frameworksLabel: 'SOC 2',
      outcome: 'approved',
      approvalBasis: 'answers_only',
      exceptions: [{ question: 'Do you encrypt data at rest?', reason: 'Missing evidence', answer: 'Yes' }],
    } as any);
    expect(html).toContain('Written answers accepted for questions without evidence files.');
    // The wording must also hold for an approval recorded with uploads on (22 Dec 2026, #73).
    for (const text of [ANSWERS_ONLY_PACKET_LABEL, ANSWERS_ONLY_LABEL, ANSWERS_ONLY_APPROVAL_NOTICE]) {
      expect(text).not.toMatch(/uploads? (are|were) off|uploads off/i);
    }
    for (const text of [html, ANSWERS_ONLY_PACKET_LABEL, ANSWERS_ONLY_LABEL, ANSWERS_ONLY_APPROVAL_NOTICE]) {
      expect(text).not.toMatch(/no files were collected/i);
      expect(text).not.toMatch(/written answers only|answers from the vendor only/i);
    }
  });

  it('omits it otherwise', () => {
    expect(packet(undefined)).not.toContain(ANSWERS_ONLY_PACKET_LABEL);
    expect(packet('answers_only', 'conditional')).not.toContain(ANSWERS_ONLY_PACKET_LABEL);
  });
});

describe('three-state switch reader', () => {
  const db = (get: () => Promise<unknown>) =>
    ({ collection: vi.fn(() => ({ doc: vi.fn(() => ({ get })) })) }) as any;

  it('distinguishes off from a failed read', async () => {
    await expect(readUploadsSwitchState(db(async () => ({ exists: false, data: () => undefined })))).resolves.toBe('off');
    await expect(readUploadsSwitchState(db(async () => ({ exists: true, data: () => ({ enabled: true }) })))).resolves.toBe('on');
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(readUploadsSwitchState(db(async () => { throw new Error('unavailable'); }))).resolves.toBe('unknown');
    err.mockRestore();
  });
});
