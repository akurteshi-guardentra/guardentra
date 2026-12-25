import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '../adminDb.ts';
import { MATERIAL_AUDIT_COLLECTION } from './materialIntent.ts';
import { getAuditPool, isAuditSpineEnabled } from './pool.ts';
import { verifyTenantChain, type VerifyResult } from './verify.ts';

/**
 * #15 (F4) — scheduled tamper check for the audit record.
 *
 * Every run re-verifies each organization's whole hash chain with the same
 * `verifyTenantChain` the "Verify" button uses, and adds two things that button
 * cannot do on its own:
 *
 * 1. A checkpoint outside the audit database. After a clean run the last
 *    sequence number and hash of each chain are stored in Firestore
 *    (`audit_chain_checkpoints`, closed to every browser by the default deny in
 *    firestore.rules). The next run requires the chain to still hold that exact
 *    link. Someone who can rewrite PostgreSQL can make a chain consistent with
 *    itself again, or cut off its newest entries; they cannot make it match a
 *    checkpoint kept in another store.
 * 2. A count of journal and outbox entries that gave up ("dead"). Those are
 *    recorded actions that never reached the chain.
 *
 * The alarm is one structured log line per finding at severity CRITICAL (chain)
 * or ERROR (dead entries, check could not run). Cloud Logging turns severity
 * into an alert; see docs/release/AUDIT_TAMPER_ALARM.md. A log line carries
 * organization id, sequence number and counts only: no payload, no names, no
 * addresses.
 */

export const AUDIT_CHECKPOINT_COLLECTION = 'audit_chain_checkpoints';
export const TAMPER_LOG_EVENT = 'audit_tamper_check';

export type TamperFindingKind =
  | 'chain_broken'
  | 'chain_rewritten_or_truncated'
  | 'dead_entries'
  | 'check_failed';

export interface TamperFinding {
  kind: TamperFindingKind;
  severity: 'CRITICAL' | 'ERROR';
  tenantId?: string;
  firstBreakSeq?: number;
  checkpointSeq?: number;
  deadOutbox?: number;
  deadJournal?: number;
  message: string;
}

export interface TamperCheckSummary {
  ok: boolean;
  skipped?: 'disabled' | 'another_run_in_progress';
  tenantsChecked: number;
  linksChecked: number;
  findings: TamperFinding[];
  startedAt: string;
  finishedAt: string;
}

interface ChainHead {
  seq: number;
  hash: string;
}

export interface TamperCheckDeps {
  /** Organizations that have at least one chain link. */
  listTenants: () => Promise<string[]>;
  verify: (tenantId: string) => Promise<VerifyResult>;
  /** The link at `seq`, or the newest link when `seq` is omitted. */
  chainLink: (tenantId: string, seq?: number) => Promise<ChainHead | null>;
  readCheckpoint: (tenantId: string) => Promise<ChainHead | null>;
  writeCheckpoint: (tenantId: string, head: ChainHead, checkedAt: string) => Promise<void>;
  /** Organizations that have a checkpoint (so an emptied chain is still noticed). */
  listCheckpointTenants: () => Promise<string[]>;
  countDeadOutbox: () => Promise<number>;
  countDeadJournal: () => Promise<number>;
  now: () => Date;
  log: (line: Record<string, unknown>) => void;
}

function logLine(line: Record<string, unknown>): void {
  // One JSON object per line: Cloud Run / App Hosting parse `severity` and the
  // rest becomes jsonPayload, which the alert filter matches on.
  const text = JSON.stringify(line);
  if (line.severity === 'CRITICAL' || line.severity === 'ERROR') console.error(text);
  else console.log(text);
}

export function liveTamperCheckDeps(db: Firestore = getAdminDb()): TamperCheckDeps {
  const pool = () => {
    const p = getAuditPool();
    if (!p) throw new Error('Audit database unavailable');
    return p;
  };
  return {
    listTenants: async () => {
      const { rows } = await pool().query(
        'SELECT DISTINCT tenant_id FROM audit_hash_chain ORDER BY tenant_id',
      );
      return rows.map((row) => String(row.tenant_id));
    },
    verify: verifyTenantChain,
    chainLink: async (tenantId, seq) => {
      const { rows } =
        seq == null
          ? await pool().query(
              'SELECT seq, hash FROM audit_hash_chain WHERE tenant_id = $1 ORDER BY seq DESC LIMIT 1',
              [tenantId],
            )
          : await pool().query(
              'SELECT seq, hash FROM audit_hash_chain WHERE tenant_id = $1 AND seq = $2',
              [tenantId, seq],
            );
      if (!rows[0]) return null;
      return { seq: Number(rows[0].seq), hash: String(rows[0].hash) };
    },
    readCheckpoint: async (tenantId) => {
      const snap = await db.collection(AUDIT_CHECKPOINT_COLLECTION).doc(tenantId).get();
      if (!snap.exists) return null;
      const data = snap.data() as { seq?: unknown; hash?: unknown };
      const seq = Number(data.seq);
      if (!Number.isInteger(seq) || seq < 1 || typeof data.hash !== 'string') return null;
      return { seq, hash: data.hash };
    },
    writeCheckpoint: async (tenantId, head, checkedAt) => {
      await db
        .collection(AUDIT_CHECKPOINT_COLLECTION)
        .doc(tenantId)
        .set({ tenantId, seq: head.seq, hash: head.hash, checkedAt });
    },
    listCheckpointTenants: async () => {
      const snap = await db.collection(AUDIT_CHECKPOINT_COLLECTION).select().get();
      return snap.docs.map((doc) => doc.id);
    },
    countDeadOutbox: async () => {
      const { rows } = await pool().query(
        `SELECT count(*)::int AS dead FROM audit_outbox WHERE status = 'dead'`,
      );
      return Number(rows[0]?.dead || 0);
    },
    countDeadJournal: async () => {
      const snap = await db
        .collection(MATERIAL_AUDIT_COLLECTION)
        .where('state', '==', 'dead')
        .count()
        .get();
      return Number(snap.data().count || 0);
    },
    now: () => new Date(),
    log: logLine,
  };
}

async function checkTenant(
  tenantId: string,
  deps: TamperCheckDeps,
  checkedAt: string,
): Promise<{ links: number; finding: TamperFinding | null }> {
  // Read the newest link before verifying. The checkpoint is only ever moved to
  // this value, so a rewrite that lands while the check runs cannot be adopted
  // as the new checkpoint: the next run compares against what was seen here.
  const head = await deps.chainLink(tenantId);
  const result = await deps.verify(tenantId);
  if (!result.ok) {
    if (result.firstBreakSeq == null) {
      // The database could not be read. That is a failed check, not proof of tampering.
      throw new Error(result.message);
    }
    return {
      links: result.checked,
      finding: {
        kind: 'chain_broken',
        severity: 'CRITICAL',
        tenantId,
        firstBreakSeq: result.firstBreakSeq,
        message: result.message,
      },
    };
  }

  const checkpoint = await deps.readCheckpoint(tenantId);
  if (checkpoint) {
    const link = await deps.chainLink(tenantId, checkpoint.seq);
    if (!link || link.hash !== checkpoint.hash) {
      return {
        links: result.checked,
        finding: {
          kind: 'chain_rewritten_or_truncated',
          severity: 'CRITICAL',
          tenantId,
          checkpointSeq: checkpoint.seq,
          message: link
            ? `link ${checkpoint.seq} no longer matches the stored checkpoint`
            : `link ${checkpoint.seq} from the stored checkpoint is missing`,
        },
      };
    }
  }

  // Clean: move the checkpoint forward. It never moves after a finding, so the
  // evidence of what the chain looked like before stays in place.
  if (head && (!checkpoint || head.seq > checkpoint.seq)) {
    await deps.writeCheckpoint(tenantId, head, checkedAt);
  }
  return { links: result.checked, finding: null };
}

export async function runAuditTamperCheck(deps: TamperCheckDeps): Promise<TamperCheckSummary> {
  const startedAt = deps.now().toISOString();
  const findings: TamperFinding[] = [];
  let tenantsChecked = 0;
  let linksChecked = 0;

  try {
    const tenants = new Set(await deps.listTenants());
    // An organization whose chain was emptied has no links left to list, but
    // its checkpoint is still there.
    for (const tenantId of await deps.listCheckpointTenants()) tenants.add(tenantId);

    for (const tenantId of [...tenants].sort()) {
      try {
        const { links, finding } = await checkTenant(tenantId, deps, startedAt);
        tenantsChecked += 1;
        linksChecked += links;
        if (finding) findings.push(finding);
      } catch (err) {
        findings.push({
          kind: 'check_failed',
          severity: 'ERROR',
          tenantId,
          message: 'the chain could not be checked',
        });
        console.error('[audit-tamper-check] tenant check failed', tenantId, (err as Error)?.message || err);
      }
    }

    const [deadOutbox, deadJournal] = await Promise.all([
      deps.countDeadOutbox(),
      deps.countDeadJournal(),
    ]);
    if (deadOutbox > 0 || deadJournal > 0) {
      findings.push({
        kind: 'dead_entries',
        severity: 'ERROR',
        deadOutbox,
        deadJournal,
        message: 'recorded actions gave up before reaching the audit chain',
      });
    }
  } catch (err) {
    findings.push({
      kind: 'check_failed',
      severity: 'ERROR',
      message: 'the tamper check could not run',
    });
    console.error('[audit-tamper-check] run failed', (err as Error)?.message || err);
  }

  const finishedAt = deps.now().toISOString();
  for (const finding of findings) {
    deps.log({ event: TAMPER_LOG_EVENT, result: 'finding', checkedAt: startedAt, ...finding });
  }
  deps.log({
    severity: 'INFO',
    event: TAMPER_LOG_EVENT,
    result: findings.length ? 'completed_with_findings' : 'clean',
    tenantsChecked,
    linksChecked,
    findings: findings.length,
    checkedAt: startedAt,
    finishedAt,
  });

  return { ok: findings.length === 0, tenantsChecked, linksChecked, findings, startedAt, finishedAt };
}

// ── Scheduler ──────────────────────────────────────────────────────────────

const DEFAULT_INTERVAL_MINUTES = 60;
const MIN_INTERVAL_MINUTES = 5;
/** Arbitrary constant: one tamper check at a time across all server instances. */
const TAMPER_CHECK_LOCK_KEY = 15_004_015;

export function tamperCheckIntervalMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = parseInt(env.AUDIT_TAMPER_CHECK_INTERVAL_MINUTES || '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_INTERVAL_MINUTES;
  return Math.max(MIN_INTERVAL_MINUTES, Math.min(24 * 60, parsed));
}

export function tamperCheckEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isAuditSpineEnabled(env)) return false;
  const raw = (env.AUDIT_TAMPER_CHECK_ENABLED || 'true').toLowerCase();
  return raw !== 'false' && raw !== '0';
}

let timer: ReturnType<typeof setInterval> | null = null;
let firstRun: ReturnType<typeof setTimeout> | null = null;
let running = false;

/**
 * One scheduled run. A PostgreSQL advisory lock keeps several server instances
 * from checking at the same moment; the instance that does not get the lock
 * skips this round.
 */
export async function scheduledTamperCheck(
  injected?: TamperCheckDeps,
): Promise<TamperCheckSummary | null> {
  if (running) return null;
  running = true;
  try {
    const deps = injected ?? liveTamperCheckDeps();
    const pool = getAuditPool();
    if (!pool) return null;
    const client = await pool.connect();
    // The lock session is held for the whole run. Without a listener, a
    // connection the database drops in that time would end the server process.
    const onClientError = (err: Error) => {
      console.error('[audit-tamper-check] lock connection lost', err?.message || err);
    };
    client.on('error', onClientError);
    let unlockFailed = false;
    try {
      const lock = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [
        TAMPER_CHECK_LOCK_KEY,
      ]);
      if (!lock.rows[0]?.locked) return null;
      try {
        return await runAuditTamperCheck(deps);
      } finally {
        // A failed unlock must not hide the result of a finished run. The lock
        // is tied to the session and goes away with it.
        await client
          .query('SELECT pg_advisory_unlock($1)', [TAMPER_CHECK_LOCK_KEY])
          .catch((err) => {
            unlockFailed = true;
            console.error('[audit-tamper-check] unlock failed', (err as Error)?.message || err);
          });
      }
    } finally {
      client.removeListener('error', onClientError);
      // Do not hand a session that may still hold the lock back to the pool.
      client.release(unlockFailed ? true : undefined);
    }
  } catch (err) {
    logLine({
      severity: 'ERROR',
      event: TAMPER_LOG_EVENT,
      result: 'finding',
      kind: 'check_failed',
      message: 'the tamper check could not start',
    });
    console.error('[audit-tamper-check] could not start', (err as Error)?.message || err);
    return null;
  } finally {
    running = false;
  }
}

export function startAuditTamperCheck(): void {
  if (!tamperCheckEnabled()) {
    console.log('[audit-tamper-check] disabled');
    return;
  }
  if (timer) return;
  const minutes = tamperCheckIntervalMinutes();
  console.log(`[audit-tamper-check] every ${minutes} minute(s)`);
  // Shortly after start as well, so a freshly deployed or restarted server does
  // not wait a whole interval before its first check.
  firstRun = setTimeout(() => void scheduledTamperCheck(), 60_000);
  firstRun.unref?.();
  timer = setInterval(() => void scheduledTamperCheck(), minutes * 60_000);
  timer.unref?.();
}

export function stopAuditTamperCheck(): void {
  if (firstRun) clearTimeout(firstRun);
  if (timer) clearInterval(timer);
  firstRun = null;
  timer = null;
}
