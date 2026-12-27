import { assertOutboxProvenance, canonicalUuidText } from './eventIdentity.ts';
import { checkoutAuditConnection } from './connection.ts';
import { getAuditPool, isAuditSpineEnabled } from './pool.ts';
import { persistOutboxPayload } from './hashChain.ts';
import { processMaterialAuditIntentBatch } from './materialIntent.ts';
import type { AuditEmitEnvelope } from './types.ts';

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

function maxAttempts(): number {
  return Math.max(1, parseInt(process.env.AUDIT_OUTBOX_MAX_ATTEMPTS || '8', 10) || 8);
}

function pollMs(): number {
  return Math.max(500, parseInt(process.env.AUDIT_WORKER_POLL_MS || '2000', 10) || 2000);
}

function leaseSeconds(): number {
  const parsed = parseInt(process.env.AUDIT_OUTBOX_LEASE_SECONDS || '60', 10) || 60;
  return Math.max(5, Math.min(3600, parsed));
}

function workerEnabled(): boolean {
  if (!isAuditSpineEnabled()) return false;
  const raw = (process.env.AUDIT_WORKER_ENABLED || 'true').toLowerCase();
  return raw !== 'false' && raw !== '0';
}

export async function reclaimStaleAuditOutbox(
  dbOverride: ReturnType<typeof getAuditPool> = getAuditPool(),
): Promise<number> {
  const db = dbOverride;
  if (!db) return 0;

  const result = await db.query(
    `UPDATE audit_outbox
     SET status = CASE WHEN attempts + 1 >= $2 THEN 'dead' ELSE 'pending' END,
         attempts = attempts + 1,
         next_attempt_at = CASE WHEN attempts + 1 >= $2 THEN next_attempt_at ELSE now() END,
         last_error = 'stale processing lease reclaimed',
         updated_at = now()
     WHERE status = 'processing'
       AND updated_at <= now() - ($1 || ' seconds')::interval`,
    [String(leaseSeconds()), maxAttempts()],
  );
  return Number(result.rowCount || 0);
}

/** Arbitrary, stable key: one server instance claims outbox rows at a time. */
const OUTBOX_CLAIM_LOCK_KEY = 15_004_036;

interface OutboxRow {
  id: string;
  event_id: string;
  tenant_id: string;
  payload: unknown;
  attempts: number;
}

/**
 * Claims the oldest due rows, oldest first.
 *
 * A row's position in the hash chain is final, so a workspace's rows must be
 * chained in id order:
 * - a row is not claimed while an older row of the same workspace is backing off
 *   or is held by another instance (dead rows do not block);
 * - claims are serialized, so an instance always sees what another one just took.
 *   The lock covers only this short transaction, not the chaining;
 * - UPDATE ... RETURNING gives no order (a new, empty table really returns a
 *   scrambled one), so the rows are sorted here. id is BIGINT and arrives as text.
 */
async function claimOutboxRows(
  db: NonNullable<ReturnType<typeof getAuditPool>>,
  limit: number,
): Promise<OutboxRow[]> {
  // The worker polls every few seconds and the queue is nearly always empty:
  // look first, without a transaction or the lock.
  const due = await db.query(
    `SELECT 1 FROM audit_outbox WHERE status = 'pending' AND next_attempt_at <= now() LIMIT 1`,
  );
  if (!due.rows.length) return [];

  const max = Math.max(1, Math.trunc(Number(limit)) || 1);
  const { client, rollback, release } = await checkoutAuditConnection(db);
  try {
    // One message for the whole transaction. The host pauses an instance's CPU
    // between requests; sent step by step, a paused instance would keep the
    // transaction and its lock open. This way the database finishes on its own.
    // A message with several statements takes no parameters; max is an integer.
    const results = (await client.query(
      `BEGIN;
       SET LOCAL lock_timeout = '5s';
       SELECT pg_advisory_xact_lock(${OUTBOX_CLAIM_LOCK_KEY});
       UPDATE audit_outbox
       SET status = 'processing', updated_at = now()
       WHERE id IN (
         SELECT due.id FROM audit_outbox due
         WHERE due.status = 'pending' AND due.next_attempt_at <= now()
           AND NOT EXISTS (
             SELECT 1 FROM audit_outbox older
             WHERE older.tenant_id = due.tenant_id
               AND older.id < due.id
               AND (older.status = 'processing'
                 OR (older.status = 'pending' AND older.next_attempt_at > now()))
           )
         ORDER BY due.id
         FOR UPDATE OF due SKIP LOCKED
         LIMIT ${max}
       )
       RETURNING id, event_id, tenant_id, payload, attempts;
       COMMIT`,
    )) as unknown as Array<{ command: string; rows: OutboxRow[] }>;
    const claimed = results.find((result) => result.command === 'UPDATE');
    if (!claimed) throw new Error('audit outbox claim returned no result');
    return claimed.rows.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  } catch (err) {
    await rollback();
    throw err;
  } finally {
    release();
  }
}

/** The connection or a wait limit failed, not the entry itself. */
function isConnectionFailure(err: unknown): boolean {
  const code = String((err as { code?: unknown } | null)?.code || '');
  // lock_timeout, idle-in-transaction limit, server shutting down, connection class
  return code === '55P03' || code === '25P03' || code.startsWith('57P') || code.startsWith('08');
}

export async function processAuditOutboxBatch(limit = 20): Promise<number> {
  const db = getAuditPool();
  if (!db) return 0;

  await reclaimStaleAuditOutbox(db);

  const rows = await claimOutboxRows(db, limit);

  // Workspaces whose oldest entry failed in this batch: their later entries wait.
  const held = new Set<string>();
  let ok = 0;
  for (const row of rows) {
    if (held.has(row.tenant_id)) continue;
    const { client, rollback, release, isBroken } = await checkoutAuditConnection(db);
    try {
      // An instance paused in here must not hold up the others without limit.
      await client.query(
        `BEGIN;
         SET LOCAL idle_in_transaction_session_timeout = '15s';
         SET LOCAL lock_timeout = '10s'`,
      );
      const envelope = row.payload as AuditEmitEnvelope & { eventId?: string };
      // Validate the claimed row in place. Do not derive a second id or rewrite
      // the stored outbox payload. The canonical column UUID is used only for
      // the event insert so verification reads the same value PostgreSQL stores.
      assertOutboxProvenance(row);
      const columnEventId = canonicalUuidText(row.event_id);
      if (!columnEventId) throw new Error('audit event identity conflict');
      await persistOutboxPayload(client, { ...envelope, eventId: columnEventId });
      await client.query(
        `UPDATE audit_outbox SET status = 'acked', updated_at = now(), last_error = NULL WHERE id = $1`,
        [row.id]
      );
      await client.query('COMMIT');
      ok += 1;
    } catch (err: any) {
      await rollback();
      // A lost connection says nothing about the entry: try again, uncounted.
      // What still counts is a lease that ran out (reclaimStaleAuditOutbox): the
      // instance stopped for longer than the lease, or could not even write this
      // result. That keeps an entry that crashes the process from looping forever.
      const counted = !isBroken() && !isConnectionFailure(err);
      const attempts = Number(row.attempts || 0) + (counted ? 1 : 0);
      const dead = counted && attempts >= maxAttempts();
      const backoffSec = Math.min(3600, 2 ** Math.min(Math.max(1, attempts), 10));
      await db.query(
        `UPDATE audit_outbox
         SET status = $2,
             attempts = $3,
             next_attempt_at = now() + ($4 || ' seconds')::interval,
             last_error = $5,
             updated_at = now()
         WHERE id = $1`,
        [row.id, dead ? 'dead' : 'pending', attempts, String(backoffSec), String(err?.message || err).slice(0, 2000)]
      );
      if (!dead) {
        held.add(row.tenant_id);
        // Hand the workspace's later rows back untouched: no attempt was made.
        await db.query(
          `UPDATE audit_outbox
           SET status = 'pending', updated_at = now()
           WHERE id = ANY($1::bigint[]) AND status = 'processing'`,
          [rows.filter((other) => other.tenant_id === row.tenant_id && BigInt(other.id) > BigInt(row.id)).map((other) => other.id)],
        );
      }
      console.error('[audit-worker] persist failed', row.event_id, err?.message || err);
    } finally {
      release();
    }
  }
  return ok;
}

async function tick() {
  if (running) return;
  running = true;
  try {
    await processMaterialAuditIntentBatch();
    await processAuditOutboxBatch();
  } catch (err) {
    console.error('[audit-worker] tick error', err);
  } finally {
    running = false;
  }
}

export function startAuditWorker(): void {
  if (!workerEnabled()) {
    console.log('[audit-worker] disabled');
    return;
  }
  if (timer) return;
  console.log(`[audit-worker] starting poll every ${pollMs()}ms`);
  void tick();
  timer = setInterval(() => void tick(), pollMs());
}

export function stopAuditWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
