/**
 * Lets writes that change the same organization record run one after another in
 * this process. Every new or archived vendor updates one counter on that record;
 * run at the same moment they collide, and Firestore makes all but one start over
 * until some give up. The transaction stays the guard for the count: turns only
 * keep colleagues from colliding, and other server processes still can. In a burst
 * that lasts longer than the wait below, the writes left over go ahead together and
 * rely on Firestore's own retries, as they did before turns existed.
 */
export const MAX_TURN_WAIT_MS = 10_000;

const lastTurn = new Map<string, Promise<unknown>>();

export async function inOrganizationTurn<T>(
  organizationId: string,
  work: () => Promise<T>,
  maxWaitMs: number = MAX_TURN_WAIT_MS,
): Promise<T> {
  const previous = lastTurn.get(organizationId);
  const run = (async () => {
    if (previous) {
      // A write that hangs must not hold the workspace up: past the wait this one goes ahead.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
        timer.unref?.();
      });
      await Promise.race([previous.catch(() => undefined), waited]);
      clearTimeout(timer);
    }
    return work();
  })();
  lastTurn.set(organizationId, run);
  try {
    return await run;
  } finally {
    if (lastTurn.get(organizationId) === run) lastTurn.delete(organizationId);
  }
}

/** Firestore gave up because other writes kept changing the same record. Nothing was saved. */
export function isWriteConflict(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 10 || code === 'aborted';
}
