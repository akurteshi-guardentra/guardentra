import type pg from 'pg';

export interface AuditConnection {
  client: pg.PoolClient;
  /** Undoes the open transaction. A connection that cannot do that is not reused. */
  rollback: () => Promise<void>;
  /** True once the connection was lost, or could not undo its transaction. */
  isBroken: () => boolean;
  /** Always call this once, in a finally block. */
  release: () => void;
}

/**
 * Checks a connection out of the audit pool.
 *
 * The pool only listens for errors on idle connections. While a connection is
 * checked out, a connection the database drops is emitted as an 'error' event,
 * and without a listener Node ends the whole server process. The running query
 * rejects as well, so the caller still sees the failure.
 */
export async function checkoutAuditConnection(pool: pg.Pool): Promise<AuditConnection> {
  const client = await pool.connect();
  let broken: Error | undefined;
  const onError = (err: Error) => {
    broken = err;
    console.error('[audit-db] connection lost', err?.message || err);
  };
  client.on('error', onError);
  return {
    client,
    async rollback() {
      try {
        await client.query('ROLLBACK');
      } catch (err) {
        broken = broken ?? (err instanceof Error ? err : new Error(String(err)));
      }
    },
    isBroken: () => broken !== undefined,
    release() {
      client.removeListener('error', onError);
      // With an error the pool closes the connection instead of reusing it.
      client.release(broken);
    },
  };
}
