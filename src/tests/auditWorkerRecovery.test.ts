import { EventEmitter } from 'node:events';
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
    const claim = vi.fn(async (_sql: string) => [
      { command: 'BEGIN', rows: [] },
      { command: 'UPDATE', rows: [] },
      { command: 'COMMIT', rows: [] },
    ]);
    h.query
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}] });
    h.connect.mockResolvedValueOnce({ query: claim, release, on: vi.fn(), removeListener: vi.fn() });

    await expect(processAuditOutboxBatch(5)).resolves.toBe(0);
    expect(String(h.query.mock.calls[0][0])).toContain("status = 'processing'");
    expect(h.query.mock.invocationCallOrder[0]).toBeLessThan(claim.mock.invocationCallOrder[0]);
    // One message: a paused instance cannot leave the transaction and lock open.
    expect(claim).toHaveBeenCalledTimes(1);
    const sql = claim.mock.calls[0][0].trim();
    expect(sql).toMatch(/^BEGIN;[\s\S]*lock_timeout[\s\S]*pg_advisory_xact_lock[\s\S]*LIMIT 5[\s\S]*COMMIT$/);
    expect(release).toHaveBeenCalledWith(undefined);
  });

  it('opens no transaction while the queue is empty', async () => {
    h.query
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rows: [] });
    await expect(processAuditOutboxBatch(5)).resolves.toBe(0);
    expect(h.connect).not.toHaveBeenCalled();
  });

  it('survives a connection the database drops during a claim, and does not reuse it', async () => {
    const lost = new Error('read ECONNRESET');
    const release = vi.fn();
    // A real emitter: 'error' without a listener throws, as it would in the server.
    const client = Object.assign(new EventEmitter(), {
      release,
      query: vi.fn(async (sql: string) => {
        if (sql.includes('UPDATE audit_outbox')) {
          client.emit('error', lost);
          throw lost;
        }
        if (sql === 'ROLLBACK') throw new Error('Client has encountered a connection error');
        return {};
      }),
    });
    h.query.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rows: [{}] });
    h.connect.mockResolvedValueOnce(client);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(processAuditOutboxBatch(5)).rejects.toThrow('ECONNRESET');
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(lost);
    expect(client.listenerCount('error')).toBe(0);
    log.mockRestore();
  });

  it('keeps a healthy connection after a failed claim that rolled back', async () => {
    const release = vi.fn();
    h.query.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rows: [{}] });
    h.connect.mockResolvedValueOnce({
      query: vi.fn(async (sql: string) => {
        if (sql.includes('pg_advisory_xact_lock')) throw new Error('lock timeout');
        return {};
      }),
      release,
      on: vi.fn(),
      removeListener: vi.fn(),
    });

    await expect(processAuditOutboxBatch(5)).rejects.toThrow('lock timeout');
    expect(release).toHaveBeenCalledWith(undefined);
  });
});
