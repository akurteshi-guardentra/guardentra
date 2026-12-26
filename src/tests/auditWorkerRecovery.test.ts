import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  query: vi.fn(),
  connect: vi.fn(),
}));

vi.mock('../../server/lib/audit/pool.ts', () => ({
  getAuditPool: () => ({ query: h.query, connect: h.connect }),
  isAuditSpineEnabled: () => true,
}));

vi.mock('../../server/lib/audit/hashChain.ts', () => ({
  persistOutboxPayload: vi.fn(),
}));

import {
  processAuditOutboxBatch,
  reclaimStaleAuditOutbox,
} from '../../server/lib/audit/worker';

describe('#74 audit outbox stale lease recovery', () => {
  beforeEach(() => {
    h.query.mockReset();
    h.connect.mockReset();
    vi.stubEnv('AUDIT_OUTBOX_LEASE_SECONDS', '45');
    vi.stubEnv('AUDIT_OUTBOX_MAX_ATTEMPTS', '8');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reclaims stale processing rows with a bounded lease and attempt budget', async () => {
    h.query.mockResolvedValueOnce({ rowCount: 2 });
    await expect(reclaimStaleAuditOutbox()).resolves.toBe(2);
    const [sql, args] = h.query.mock.calls[0];
    expect(sql).toContain("WHERE status = 'processing'");
    expect(sql).toContain('attempts + 1');
    expect(sql).toContain('stale processing lease reclaimed');
    expect(args).toEqual(['45', 8]);
  });

  it('runs stale recovery before claiming pending rows', async () => {
    const release = vi.fn();
    const claim = vi.fn(async (sql: string) =>
      sql.includes('UPDATE audit_outbox') ? { rows: [] } : {},
    );
    h.query.mockResolvedValueOnce({ rowCount: 1 });
    h.connect.mockResolvedValueOnce({ query: claim, release });

    await expect(processAuditOutboxBatch(5)).resolves.toBe(0);
    expect(h.query).toHaveBeenCalledTimes(1);
    expect(String(h.query.mock.calls[0][0])).toContain("status = 'processing'");
    expect(h.query.mock.invocationCallOrder[0]).toBeLessThan(claim.mock.invocationCallOrder[0]);
    const statements = claim.mock.calls as unknown as Array<[string, unknown[]?]>;
    expect(statements.map(([sql]) => sql.trim().split(/\s+/)[0])).toEqual([
      'BEGIN',
      'SELECT',
      'UPDATE',
      'COMMIT',
    ]);
    expect(statements[2][1]).toEqual([5]);
    expect(release).toHaveBeenCalledWith(undefined);
  });

  it('drops the connection when a claim fails', async () => {
    const release = vi.fn();
    const failure = new Error('claim failed');
    h.query.mockResolvedValueOnce({ rowCount: 0 });
    h.connect.mockResolvedValueOnce({
      query: vi.fn(async (sql: string) => {
        if (sql.includes('UPDATE audit_outbox')) throw failure;
        return {};
      }),
      release,
    });

    await expect(processAuditOutboxBatch(5)).rejects.toThrow('claim failed');
    expect(release).toHaveBeenCalledWith(failure);
  });
});
