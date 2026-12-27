// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { emitAuditIntent } from '../../server/lib/audit/emitIntent';
import { closeAuditPool, getAuditPool } from '../../server/lib/audit/pool';
import { verifyTenantChain } from '../../server/lib/audit/verify';
import { processAuditOutboxBatch } from '../../server/lib/audit/worker';

/**
 * #436: a chain position is final, so entries must be chained in the order they
 * were queued. Runs on a disposable PostgreSQL 16; every test starts with a new,
 * empty database, which is the state of a first production replay.
 */

const FIXTURE = {
  host: '127.0.0.1',
  port: 5432,
  database: 'guardentra_audit_material_ci',
  user: 'postgres',
};
const APP_USER = 'ci_audit_login';

if (process.env.AUDIT_PG_INTEGRATION !== '1') {
  throw new Error('audit outbox order PostgreSQL test requires AUDIT_PG_INTEGRATION=1');
}
if (
  process.env.PGHOST !== FIXTURE.host ||
  process.env.PGPORT !== String(FIXTURE.port) ||
  process.env.PGDATABASE !== FIXTURE.database ||
  process.env.PGUSER !== FIXTURE.user
) {
  throw new Error('Refusing outbox order test outside the disposable PostgreSQL 16 fixture');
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

async function queue(tenantId: string, from: number, to: number): Promise<void> {
  for (let i = from; i <= to; i += 1) {
    await emitAuditIntent({
      tenantId,
      eventType: 'vendor.created',
      actorId: 'synthetic-user',
      actorType: 'user',
      objectType: 'vendor',
      objectId: String(i),
      payload: { step: i },
    });
  }
}

/** Object ids of a workspace's chained entries, by chain position. */
async function chained(tenantId: string): Promise<number[]> {
  const result = await getAuditPool()!.query(
    `SELECT e.object_id FROM audit_hash_chain c JOIN audit_events e USING (event_id)
     WHERE c.tenant_id = $1 ORDER BY c.seq`,
    [tenantId],
  );
  return result.rows.map((row) => Number(row.object_id));
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** Makes one queued row fail its provenance check; returns a function that repairs it. */
async function breakRow(tenantId: string, step: number): Promise<() => Promise<void>> {
  const key = [tenantId, String(step)];
  await asAdmin((admin) =>
    admin.query(
      `UPDATE audit_outbox SET payload = jsonb_set(payload, '{tenantId}', '"someone-else"')
       WHERE tenant_id = $1 AND payload->>'objectId' = $2`,
      key,
    ),
  );
  return () =>
    asAdmin(async (admin) => {
      await admin.query(
        `UPDATE audit_outbox
         SET payload = jsonb_set(payload, '{tenantId}', to_jsonb($1::text)), next_attempt_at = now()
         WHERE tenant_id = $1 AND payload->>'objectId' = $2`,
        key,
      );
    });
}

describe('#436 outbox entries are chained in queue order on PostgreSQL 16', () => {
  beforeAll(() => {
    process.env.AUDIT_SPINE_ENABLED = 'true';
    process.env.AUDIT_DATABASE_URL = `postgres://${APP_USER}@${FIXTURE.host}:${FIXTURE.port}/${FIXTURE.database}`;
  });

  beforeEach(resetDatabase, 30000);

  afterAll(async () => {
    delete process.env.AUDIT_SPINE_ENABLED;
    delete process.env.AUDIT_DATABASE_URL;
    delete process.env.AUDIT_OUTBOX_MAX_ATTEMPTS;
    await closeAuditPool();
  });

  it('keeps the order of a backlog in a new, empty database', async () => {
    await queue('org-a', 1, 45);
    while ((await processAuditOutboxBatch(20)) > 0) {
      // drain
    }
    expect(await chained('org-a')).toEqual(range(1, 45));
    expect((await verifyTenantChain('org-a')).ok).toBe(true);
  });

  it('holds back only the workspace whose entry failed, and resumes in order', async () => {
    await queue('org-a', 1, 6);
    await queue('org-b', 1, 3);
    const repair = await breakRow('org-a', 3);

    await processAuditOutboxBatch(20);
    expect(await chained('org-a')).toEqual([1, 2]);
    expect(await chained('org-b')).toEqual([1, 2, 3]);

    const waiting = await getAuditPool()!.query(
      `SELECT payload->>'objectId' AS step, status, attempts FROM audit_outbox
       WHERE tenant_id = 'org-a' AND status <> 'acked' ORDER BY id`,
    );
    expect(waiting.rows).toEqual([
      { step: '3', status: 'pending', attempts: 1 },
      { step: '4', status: 'pending', attempts: 0 },
      { step: '5', status: 'pending', attempts: 0 },
      { step: '6', status: 'pending', attempts: 0 },
    ]);

    // Still backing off: nothing newer passes it, not even entries queued later.
    await queue('org-a', 7, 7);
    expect(await processAuditOutboxBatch(20)).toBe(0);
    expect(await chained('org-a')).toEqual([1, 2]);

    await repair();
    await processAuditOutboxBatch(20);
    expect(await chained('org-a')).toEqual(range(1, 7));
    expect((await verifyTenantChain('org-a')).ok).toBe(true);
  });

  it('an entry that gave up does not block the ones after it', async () => {
    process.env.AUDIT_OUTBOX_MAX_ATTEMPTS = '1';
    try {
      await queue('org-a', 1, 4);
      await breakRow('org-a', 2);
      await processAuditOutboxBatch(20);
      expect(await chained('org-a')).toEqual([1, 3, 4]);
    } finally {
      delete process.env.AUDIT_OUTBOX_MAX_ATTEMPTS;
    }
  });

  it('several workers at once do not mix up the order', async () => {
    await queue('org-a', 1, 60);
    for (let round = 0; round < 20; round += 1) {
      await Promise.all([
        processAuditOutboxBatch(7),
        processAuditOutboxBatch(7),
        processAuditOutboxBatch(7),
      ]);
    }
    expect(await chained('org-a')).toEqual(range(1, 60));
    expect((await verifyTenantChain('org-a')).ok).toBe(true);
  }, 30000);

  it('gives up on a held claim lock after a while and goes on once it is free', async () => {
    await queue('org-a', 1, 3);
    const holder = new pg.Client({ ...FIXTURE, user: APP_USER });
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(15004036)');
      await expect(processAuditOutboxBatch(20)).rejects.toThrow('lock timeout');
      expect(await chained('org-a')).toEqual([]);
    } finally {
      await holder.end();
    }
    await processAuditOutboxBatch(20);
    expect(await chained('org-a')).toEqual([1, 2, 3]);
  }, 15000);

  it('a connection lost while chaining costs no attempt and keeps the order', async () => {
    process.env.AUDIT_OUTBOX_MAX_ATTEMPTS = '1';
    try {
      await queue('org-a', 1, 3);
      await asAdmin((admin) =>
        admin.query(`
          CREATE FUNCTION drop_connection() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
          BEGIN
            IF NEW.object_id = '2' THEN PERFORM pg_terminate_backend(pg_backend_pid()); END IF;
            RETURN NEW;
          END $$;
          CREATE TRIGGER drop_connection BEFORE INSERT ON audit_events
            FOR EACH ROW EXECUTE FUNCTION drop_connection();
        `),
      );
      expect(await processAuditOutboxBatch(20)).toBe(1);
      const rows = await getAuditPool()!.query(
        `SELECT payload->>'objectId' AS step, status, attempts FROM audit_outbox ORDER BY id`,
      );
      expect(rows.rows).toEqual([
        { step: '1', status: 'acked', attempts: 0 },
        { step: '2', status: 'pending', attempts: 0 },
        { step: '3', status: 'pending', attempts: 0 },
      ]);

      await asAdmin(async (admin) => {
        await admin.query('DROP TRIGGER drop_connection ON audit_events');
        await admin.query('UPDATE audit_outbox SET next_attempt_at = now()');
      });
      await processAuditOutboxBatch(20);
      expect(await chained('org-a')).toEqual([1, 2, 3]);
      expect((await verifyTenantChain('org-a')).ok).toBe(true);
    } finally {
      delete process.env.AUDIT_OUTBOX_MAX_ATTEMPTS;
    }
  });

  it('chains with a limit on waiting and on an open, idle transaction', async () => {
    await queue('org-a', 1, 1);
    await asAdmin((admin) =>
      admin.query(`
        CREATE FUNCTION need_limits() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF current_setting('idle_in_transaction_session_timeout') <> '15s'
            OR current_setting('lock_timeout') <> '10s' THEN
            RAISE EXCEPTION 'limits missing';
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER need_limits BEFORE INSERT ON audit_events
          FOR EACH ROW EXECUTE FUNCTION need_limits();
      `),
    );
    expect(await processAuditOutboxBatch(20)).toBe(1);
    // The limits end with the transaction and do not stay on the pooled connection.
    const after = await getAuditPool()!.query(`SHOW idle_in_transaction_session_timeout`);
    expect(after.rows[0].idle_in_transaction_session_timeout).toBe('0');
  });

  it('queues with the same limits', async () => {
    await asAdmin((admin) =>
      admin.query(`
        CREATE FUNCTION need_limits() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF current_setting('idle_in_transaction_session_timeout') <> '15s'
            OR current_setting('lock_timeout') <> '10s' THEN
            RAISE EXCEPTION 'limits missing';
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER need_limits BEFORE INSERT ON audit_outbox
          FOR EACH ROW EXECUTE FUNCTION need_limits();
      `),
    );
    await queue('org-a', 1, 1);
    expect(await processAuditOutboxBatch(20)).toBe(1);
  });
});
