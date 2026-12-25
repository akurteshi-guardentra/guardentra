// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { evidencePathHash, evidenceTrustAuditIntent } from '../../server/lib/audit/evidenceJournal';
import { countStoredEvidence } from '../../server/lib/evidenceAccess';
import { activityDetail } from '../../server/lib/audit/activity';

describe('#436 B4: journal entry for an uploaded file', () => {
  const base = {
    tenantId: 'org1',
    assessmentId: 'asm1',
    storagePath: 'portal/asm1/SECRET-FILE-NAME.pdf',
  };
  const record = {
    state: 'scan_pending' as const,
    storagePath: base.storagePath,
    contentType: 'application/pdf',
    sizeBytes: 10,
    generation: '7',
    updatedAt: '2026-12-24T10:00:00.000Z',
    validation: 'validated' as const,
  };

  it('names the file only by a hash of its path and its version', () => {
    const intent = evidenceTrustAuditIntent({ ...base, record, source: 'validation', actorId: 'p1' });
    expect(intent.eventType).toBe('evidence.registered');
    expect(intent.payload).toEqual({
      pathHash: evidencePathHash(base.storagePath),
      generation: '7',
      state: 'scan_pending',
      sizeBytes: 10,
      contentType: 'application/pdf',
      validation: 'validated',
    });
    expect(intent.payload?.pathHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(intent)).not.toContain('SECRET-FILE-NAME');
    expect(intent.eventId).toMatch(/^mat_/);
  });

  it('gives another id to another tenant, assessment, file, version or state', () => {
    const id = (over: Record<string, unknown>, rec: Record<string, unknown> = {}) =>
      evidenceTrustAuditIntent({ ...base, ...over, record: { ...record, ...rec } as any, source: 'validation' }).eventId;
    const ids = [
      id({}),
      id({ tenantId: 'org2' }),
      id({ assessmentId: 'asm2' }),
      id({ storagePath: 'portal/asm1/other.pdf' }),
      id({}, { generation: '8' }),
      id({}, { state: 'quarantined' }),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(id({}, { updatedAt: '2026-12-25T00:00:00.000Z' })).toBe(ids[0]);
  });

  it('a scanner entry is the system\'s and refuses a state the scanner cannot write', () => {
    const clean = evidenceTrustAuditIntent({
      ...base,
      record: { ...record, state: 'clean', scanner: { engine: 'clamav', verdict: 'clean', signature: 'x', scannedAt: 't' } },
      source: 'scanner',
      actorId: 'ignored',
    });
    expect(clean).toMatchObject({ eventType: 'evidence.scan_recorded', actorId: null, actorType: 'system' });
    expect(clean.payload).toMatchObject({ verdict: 'clean', engine: 'clamav', state: 'clean' });
    const withAddress = evidenceTrustAuditIntent({
      ...base,
      record: { ...record, state: 'scan_failed', scanner: { engine: 'clamav:10.1.2.3:3310', verdict: 'error', scannedAt: 't' } },
      source: 'scanner',
    });
    expect(withAddress.payload?.engine).toBe('clamav');
    expect(JSON.stringify(withAddress)).not.toContain('10.1.2.3');
    expect(() => evidenceTrustAuditIntent({ ...base, record, source: 'scanner' })).toThrow();
  });

  it('counts stored files and the questions that hold one', () => {
    expect(countStoredEvidence(undefined)).toEqual({ evidenceFileCount: 0, evidenceQuestionCount: 0 });
    expect(countStoredEvidence('x')).toEqual({ evidenceFileCount: 0, evidenceQuestionCount: 0 });
    expect(
      countStoredEvidence({
        q1: [{ storagePath: 'portal/a/1' }, { storagePath: 'portal/a/2' }],
        q2: [],
        q3: [{ fileName: 'no-path.pdf' }, null],
        q4: 'not a list',
        q5: [{ storagePath: 'portal/a/3' }],
      }),
    ).toEqual({ evidenceFileCount: 3, evidenceQuestionCount: 2 });
  });

  it('the activity history may show the validation result and the verdict, nothing else of the entry', () => {
    expect(activityDetail({ pathHash: 'abc', generation: '7', validation: 'rejected', verdict: 'infected', contentType: 'x' })).toEqual({
      validation: 'rejected',
      verdict: 'infected',
    });
  });
});
