// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  runAuditTamperCheck,
  tamperCheckEnabled,
  tamperCheckIntervalMinutes,
  type TamperCheckDeps,
} from '../../server/lib/audit/tamperCheck';

function fakeDeps(overrides: Partial<TamperCheckDeps> = {}) {
  const logs: Array<Record<string, unknown>> = [];
  const checkpoints = new Map<string, { seq: number; hash: string }>();
  const deps: TamperCheckDeps = {
    listTenants: async () => ['org-a'],
    verify: async (tenantId) => ({ ok: true, tenantId, checked: 2, message: 'Verified 2 link(s)' }),
    chainLink: async () => ({ seq: 2, hash: 'h2' }),
    readCheckpoint: async (tenantId) => checkpoints.get(tenantId) || null,
    writeCheckpoint: async (tenantId, head) => void checkpoints.set(tenantId, head),
    listCheckpointTenants: async () => [...checkpoints.keys()],
    countDeadOutbox: async () => 0,
    countDeadJournal: async () => 0,
    now: () => new Date('2026-12-23T12:00:00.000Z'),
    log: (line) => logs.push(line),
    ...overrides,
  };
  return { deps, logs, checkpoints };
}

describe('#15 scheduled tamper check', () => {
  it('runs only where the audit record is switched on, and can be switched off on its own', () => {
    expect(tamperCheckEnabled({})).toBe(false);
    expect(tamperCheckEnabled({ AUDIT_SPINE_ENABLED: 'true' })).toBe(true);
    expect(tamperCheckEnabled({ AUDIT_SPINE_ENABLED: 'true', AUDIT_TAMPER_CHECK_ENABLED: 'false' })).toBe(false);
  });

  it('checks every hour unless told otherwise, never more often than every five minutes', () => {
    expect(tamperCheckIntervalMinutes({})).toBe(60);
    expect(tamperCheckIntervalMinutes({ AUDIT_TAMPER_CHECK_INTERVAL_MINUTES: '15' })).toBe(15);
    expect(tamperCheckIntervalMinutes({ AUDIT_TAMPER_CHECK_INTERVAL_MINUTES: '1' })).toBe(5);
    expect(tamperCheckIntervalMinutes({ AUDIT_TAMPER_CHECK_INTERVAL_MINUTES: 'soon' })).toBe(60);
    expect(tamperCheckIntervalMinutes({ AUDIT_TAMPER_CHECK_INTERVAL_MINUTES: '100000' })).toBe(1440);
  });

  it('a database that cannot be read is a failed check, not a tamper alarm, and moves no checkpoint', async () => {
    const { deps, logs, checkpoints } = fakeDeps({
      verify: async (tenantId) => ({ ok: false, tenantId, checked: 0, message: 'Audit database unavailable' }),
    });
    const summary = await runAuditTamperCheck(deps);
    expect(summary.ok).toBe(false);
    expect(summary.findings).toEqual([
      expect.objectContaining({ kind: 'check_failed', severity: 'ERROR', tenantId: 'org-a' }),
    ]);
    expect(logs.some((line) => line.severity === 'CRITICAL')).toBe(false);
    expect(checkpoints.size).toBe(0);
  });

  it('a rewrite that lands while the check runs is not adopted as the new checkpoint; the next run reports it', async () => {
    let chain = new Map([[3, 'h3']]);
    const { deps, checkpoints } = fakeDeps({
      chainLink: async (_tenantId, seq) => {
        const at = seq ?? Math.max(...chain.keys());
        const hash = chain.get(at);
        return hash ? { seq: at, hash } : null;
      },
      verify: async (tenantId) => {
        // Every hash recomputed and one entry appended, after the newest link was read.
        chain = new Map([[3, 'x3'], [4, 'x4']]);
        return { ok: true, tenantId, checked: 4, message: 'Verified 4 link(s)' };
      },
    });

    const first = await runAuditTamperCheck(deps);
    expect(first.findings).toEqual([]);
    expect(checkpoints.get('org-a')).toEqual({ seq: 3, hash: 'h3' });

    const second = await runAuditTamperCheck(deps);
    expect(second.findings).toEqual([
      expect.objectContaining({
        kind: 'chain_rewritten_or_truncated',
        severity: 'CRITICAL',
        tenantId: 'org-a',
        checkpointSeq: 3,
      }),
    ]);
    expect(checkpoints.get('org-a')).toEqual({ seq: 3, hash: 'h3' });
  });

  it('one organization failing to load does not stop the others', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deps, checkpoints } = fakeDeps({
      listTenants: async () => ['org-a', 'org-b'],
      verify: async (tenantId) => {
        if (tenantId === 'org-a') throw new Error('connection reset');
        return { ok: true, tenantId, checked: 2, message: 'Verified 2 link(s)' };
      },
    });
    const summary = await runAuditTamperCheck(deps);
    expect(summary.tenantsChecked).toBe(1);
    expect(summary.findings).toHaveLength(1);
    expect(checkpoints.has('org-b')).toBe(true);
    error.mockRestore();
  });

  it('a run that cannot list organizations reports one error line', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { deps, logs } = fakeDeps({
      listTenants: async () => {
        throw new Error('password authentication failed for user "x"');
      },
    });
    const summary = await runAuditTamperCheck(deps);
    expect(summary.findings).toEqual([expect.objectContaining({ kind: 'check_failed', severity: 'ERROR' })]);
    // The alert line says what happened, not the raw database error.
    expect(JSON.stringify(logs)).not.toContain('password');
    error.mockRestore();
  });

  it('a checkpoint never moves backwards', async () => {
    const { deps, checkpoints } = fakeDeps();
    checkpoints.set('org-a', { seq: 2, hash: 'h2' });
    const write = vi.fn();
    await runAuditTamperCheck({ ...deps, writeCheckpoint: write });
    expect(write).not.toHaveBeenCalled();
  });
});
