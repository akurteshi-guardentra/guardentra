// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { canonicalize } from '../../server/lib/audit/canonicalize';
import { emitAuditIntent } from '../../server/lib/audit/emitIntent';
import { closeAuditPool, getAuditPool } from '../../server/lib/audit/pool';
import {
  liveTamperCheckDeps,
  runAuditTamperCheck,
  scheduledTamperCheck,
  type TamperCheckDeps,
} from '../../server/lib/audit/tamperCheck';
import { GENESIS_HASH, sha256Hex } from '../../server/lib/audit/types';
import { verifyTenantChain } from '../../server/lib/audit/verify';
import { processAuditOutboxBatch } from '../../server/lib/audit/worker';

/**
 * #15 (F4) tamper simulation on a disposable PostgreSQL 16.
 *
 * The app role cannot change audit rows, so every mutation here is made as the
 * database superuser: that is the attacker this alarm exists for.
 */

const FIXTURE = {
  host: '127.0.0.1',
  port: 5432,
  database: 'guardentra_audit_material_ci',
  user: 'postgres',
};
const APP_USER = 'ci_audit_login';

if (process.env.AUDIT_PG_INTEGRATION !== '1') {
  throw new Error('audit tamper PostgreSQL test requires AUDIT_PG_INTEGRATION=1');
}
if (
  process.env.PGHOST !== FIXTURE.host ||
  process.env.PGPORT !== String(FIXTURE.port) ||
  process.env.PGDATABASE !== FIXTURE.database ||
  process.env.PGUSER !== FIXTURE.user
) {
  throw new Error('Refusing tamper test outside the disposable PostgreSQL 16 fixture');
}
for (const key of ['PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS', 'PGHOSTADDR', 'PGPASSWORD']) {
  if (process.env[key]) throw new Error('Unexpected fixture override');
}

function adminClient(): pg.Client {
  return new pg.Client({ ...FIXTURE, connectionTimeoutMillis: 10000 });
}

async function asAdmin<T>(run: (admin: pg.Client) => Promise<T>): Promise<T> {
  const admin = adminClient();
  await admin.connect();
  try {
    return await run(admin);
  } finally {
    await admin.end();
  }
}

function migrationSql(name: string): string {
  return readFileSync(resolve(process.cwd(), 'migrations/audit', name), 'utf8');
}

async function resetDatabase(): Promise<void> {
  await closeAuditPool();
  await asAdmin(async (admin) => {
    await admin.query('DROP SCHEMA IF EXISTS public CASCADE');
    await admin.query('CREATE SCHEMA public AUTHORIZATION postgres');
    await admin.query(migrationSql('001_init.sql'));
    await admin.query(migrationSql('002_roles.sql'));
    await admin.query(migrationSql('003_harden_audit_app_nologin.sql'));
    await admin.query(`
      DROP ROLE IF EXISTS ${APP_USER};
      CREATE ROLE ${APP_USER} LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE;
      GRANT audit_app TO ${APP_USER};
    `);
  });
}

async function record(tenantId: string, count: number): Promise<void> {
  for (let i = 1; i <= count; i += 1) {
    await emitAuditIntent({
      tenantId,
      eventType: 'vendor.created',
      actorId: 'synthetic-user',
      actorType: 'user',
      objectType: 'vendor',
      objectId: `vendor-${tenantId}-${i}`,
      payload: { name: `Synthetic vendor ${i}`, step: i },
    });
  }
  while ((await processAuditOutboxBatch(20)) > 0) {
    // drain
  }
}

interface Harness {
  deps: TamperCheckDeps;
  checkpoints: Map<string, { seq: number; hash: string }>;
  logs: Array<Record<string, unknown>>;
  deadJournal: { value: number };
}

/** PostgreSQL side is the real code; the Firestore side is an in-memory stand-in. */
function harness(): Harness {
  const checkpoints = new Map<string, { seq: number; hash: string }>();
  const logs: Array<Record<string, unknown>> = [];
  const deadJournal = { value: 0 };
  const live = liveTamperCheckDeps({} as never);
  const deps: TamperCheckDeps = {
    ...live,
    readCheckpoint: async (tenantId) => checkpoints.get(tenantId) || null,
    writeCheckpoint: async (tenantId, head) => {
      checkpoints.set(tenantId, { ...head });
    },
    listCheckpointTenants: async () => [...checkpoints.keys()],
    countDeadJournal: async () => deadJournal.value,
    log: (line) => logs.push(line),
  };
  return { deps, checkpoints, logs, deadJournal };
}

describe('#15 scheduled tamper check on PostgreSQL 16', () => {
  beforeAll(() => {
    process.env.AUDIT_SPINE_ENABLED = 'true';
    process.env.AUDIT_DATABASE_URL = `postgres://${APP_USER}@${FIXTURE.host}:${FIXTURE.port}/${FIXTURE.database}`;
  });

  beforeEach(async () => {
    await resetDatabase();
    await record('org-a', 3);
    await record('org-b', 2);
  }, 30000);

  afterAll(async () => {
    delete process.env.AUDIT_SPINE_ENABLED;
    delete process.env.AUDIT_DATABASE_URL;
    await closeAuditPool();
  });

  it('a clean record passes and stores a checkpoint for each organization', async () => {
    const h = harness();
    const summary = await runAuditTamperCheck(h.deps);
    expect(summary).toMatchObject({ ok: true, tenantsChecked: 2, linksChecked: 5, findings: [] });
    expect(h.checkpoints.get('org-a')?.seq).toBe(3);
    expect(h.checkpoints.get('org-b')?.seq).toBe(2);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toMatchObject({ severity: 'INFO', event: 'audit_tamper_check', result: 'clean' });

    // New entries move the checkpoint forward.
    await record('org-a', 1);
    expect((await runAuditTamperCheck(h.deps)).ok).toBe(true);
    expect(h.checkpoints.get('org-a')?.seq).toBe(4);
  });

  it('an edited entry raises a critical alarm naming the organization and the sequence number', async () => {
    const h = harness();
    await runAuditTamperCheck(h.deps);
    const before = { ...h.checkpoints.get('org-a')! };

    await asAdmin((admin) =>
      admin.query(
        `UPDATE audit_events SET payload = jsonb_set(payload, '{name}', '"Edited afterwards"')
         WHERE event_id = (SELECT event_id FROM audit_hash_chain WHERE tenant_id = 'org-a' AND seq = 2)`,
      ),
    );

    h.logs.length = 0;
    const summary = await runAuditTamperCheck(h.deps);
    expect(summary.ok).toBe(false);
    expect(summary.findings).toEqual([
      expect.objectContaining({
        kind: 'chain_broken',
        severity: 'CRITICAL',
        tenantId: 'org-a',
        firstBreakSeq: 2,
      }),
    ]);
    // The other organization is still checked and still clean.
    expect(summary.tenantsChecked).toBe(2);
    // The checkpoint does not move after a finding.
    expect(h.checkpoints.get('org-a')).toEqual(before);

    const alarm = h.logs.find((line) => line.severity === 'CRITICAL');
    expect(alarm).toMatchObject({
      event: 'audit_tamper_check',
      result: 'finding',
      kind: 'chain_broken',
      tenantId: 'org-a',
      firstBreakSeq: 2,
    });
    // The alarm never carries what the entry said.
    expect(JSON.stringify(h.logs)).not.toContain('Edited afterwards');
    expect(JSON.stringify(h.logs)).not.toContain('Synthetic vendor');
  });

  it('a removed link in the middle is found', async () => {
    const h = harness();
    await runAuditTamperCheck(h.deps);
    await asAdmin((admin) =>
      admin.query(`DELETE FROM audit_hash_chain WHERE tenant_id = 'org-a' AND seq = 2`),
    );
    const summary = await runAuditTamperCheck(h.deps);
    expect(summary.findings).toEqual([
      expect.objectContaining({ kind: 'chain_broken', tenantId: 'org-a', firstBreakSeq: 3 }),
    ]);
  });

  it('cutting off the newest entries is found through the checkpoint, although the chain still verifies', async () => {
    const h = harness();
    await runAuditTamperCheck(h.deps);

    await asAdmin(async (admin) => {
      const last = await admin.query(
        `DELETE FROM audit_hash_chain WHERE tenant_id = 'org-a' AND seq = 3 RETURNING event_id`,
      );
      await admin.query(`DELETE FROM audit_events WHERE event_id = $1`, [last.rows[0].event_id]);
    });
    expect((await verifyTenantChain('org-a')).ok).toBe(true);

    const summary = await runAuditTamperCheck(h.deps);
    expect(summary.findings).toEqual([
      expect.objectContaining({
        kind: 'chain_rewritten_or_truncated',
        severity: 'CRITICAL',
        tenantId: 'org-a',
        checkpointSeq: 3,
      }),
    ]);
  });

  it('a whole record that was emptied is still found', async () => {
    const h = harness();
    await runAuditTamperCheck(h.deps);
    await asAdmin(async (admin) => {
      await admin.query(`DELETE FROM audit_hash_chain WHERE tenant_id = 'org-b'`);
      await admin.query(`DELETE FROM audit_events WHERE tenant_id = 'org-b'`);
    });
    const summary = await runAuditTamperCheck(h.deps);
    expect(summary.findings).toEqual([
      expect.objectContaining({
        kind: 'chain_rewritten_or_truncated',
        tenantId: 'org-b',
        checkpointSeq: 2,
      }),
    ]);
  });

  it('a rewrite with every hash recomputed is found through the checkpoint', async () => {
    const h = harness();
    await runAuditTamperCheck(h.deps);

    // The attacker edits entry 2 and then repairs every hash from there on.
    await asAdmin(async (admin) => {
      await admin.query(
        `UPDATE audit_events SET payload = jsonb_set(payload, '{name}', '"Rewritten"')
         WHERE event_id = (SELECT event_id FROM audit_hash_chain WHERE tenant_id = 'org-a' AND seq = 2)`,
      );
      const { rows } = await admin.query(
        `SELECT c.seq, e.event_id, e.tenant_id, e.event_type, e.actor_id, e.actor_type,
                e.object_type, e.object_id, e.payload, e.schema_version
         FROM audit_hash_chain c JOIN audit_events e ON e.event_id = c.event_id
         WHERE c.tenant_id = 'org-a' ORDER BY c.seq`,
      );
      let previous = GENESIS_HASH;
      for (const row of rows) {
        const hash = sha256Hex(
          `${previous}\n${canonicalize({
            eventId: row.event_id,
            tenantId: row.tenant_id,
            eventType: row.event_type,
            actorId: row.actor_id,
            actorType: row.actor_type,
            objectType: row.object_type,
            objectId: row.object_id,
            payload: row.payload,
            schemaVersion: row.schema_version,
            seq: Number(row.seq),
          })}`,
        );
        await admin.query(
          `UPDATE audit_hash_chain SET hash = $1, previous_hash = $2 WHERE tenant_id = 'org-a' AND seq = $3`,
          [hash, previous, row.seq],
        );
        previous = hash;
      }
    });

    // The on-demand check alone is fooled.
    expect((await verifyTenantChain('org-a')).ok).toBe(true);

    const summary = await runAuditTamperCheck(h.deps);
    expect(summary.findings).toEqual([
      expect.objectContaining({
        kind: 'chain_rewritten_or_truncated',
        severity: 'CRITICAL',
        tenantId: 'org-a',
        checkpointSeq: 3,
      }),
    ]);
  });

  it('entries that gave up are reported as an error, not as tampering', async () => {
    const h = harness();
    await asAdmin((admin) =>
      admin.query(
        `UPDATE audit_outbox SET status = 'dead' WHERE id = (SELECT min(id) FROM audit_outbox)`,
      ),
    );
    h.deadJournal.value = 2;
    const summary = await runAuditTamperCheck(h.deps);
    expect(summary.findings).toEqual([
      expect.objectContaining({
        kind: 'dead_entries',
        severity: 'ERROR',
        deadOutbox: 1,
        deadJournal: 2,
      }),
    ]);
  });

  it('the application login itself cannot edit or delete audit rows', async () => {
    const db = getAuditPool()!;
    await expect(db.query(`UPDATE audit_events SET payload = '{}'::jsonb`)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(db.query(`DELETE FROM audit_hash_chain`)).rejects.toMatchObject({ code: '42501' });
  });

  it('only one server instance checks at a time', async () => {
    const h = harness();
    const other = adminClient();
    await other.connect();
    try {
      await other.query('SELECT pg_advisory_lock(15004015)');
      expect(await scheduledTamperCheck(h.deps)).toBeNull();
      expect(h.logs).toHaveLength(0);
      await other.query('SELECT pg_advisory_unlock(15004015)');
      const summary = await scheduledTamperCheck(h.deps);
      expect(summary?.ok).toBe(true);
    } finally {
      await other.end();
    }
  });

  it('losing the lock connection during a run neither stops the server nor loses the result', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = harness();
    const other = adminClient();
    await other.connect();
    try {
      const verify = h.deps.verify;
      const summary = await scheduledTamperCheck({
        ...h.deps,
        verify: async (tenantId) => {
          await other.query(
            `SELECT pg_terminate_backend(pid) FROM pg_locks
              WHERE locktype = 'advisory' AND objid = 15004015 AND pid <> pg_backend_pid()`,
          );
          await new Promise((resolve) => setTimeout(resolve, 100));
          return verify(tenantId);
        },
      });
      expect(summary).not.toBeNull();
      expect(summary?.tenantsChecked).toBeGreaterThan(0);
      // The next round gets the lock again: the lost session did not keep it.
      expect(await scheduledTamperCheck(h.deps)).not.toBeNull();
    } finally {
      error.mockRestore();
      await other.end();
    }
  });
});
