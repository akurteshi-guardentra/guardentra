/**
 * Bulk import of vendors, one server call per row.
 *
 * The server lets one person add 30 vendors a minute. The import used to run on
 * regardless: from row 31 on every row failed with "Too many requests", and a
 * file larger than the plan kept calling the server for every remaining row.
 */

/** A refusal from the server, with what the import needs to decide how to go on. */
export class VendorSaveRefused extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;

  constructor(message: string, detail: { status: number; code?: string; retryAfterSeconds?: number }) {
    super(message);
    this.name = 'VendorSaveRefused';
    this.status = detail.status;
    this.code = detail.code || '';
    this.retryAfterSeconds = detail.retryAfterSeconds;
  }
}

/** Longest pause the import takes when the server asks it to slow down. */
export const IMPORT_MAX_WAIT_SECONDS = 65;
/** How often one row waits and tries again before it counts as failed. */
export const IMPORT_SLOW_DOWN_RETRIES = 2;

export function isSlowDown(err: unknown): err is VendorSaveRefused {
  return err instanceof VendorSaveRefused && err.status === 429;
}

/** The plan is full: no later row can be saved either. */
export function isPlanLimit(err: unknown): err is VendorSaveRefused {
  return err instanceof VendorSaveRefused && err.code === 'vendor_cap_reached';
}

/** Seconds from a Retry-After header, when the server sent a usable one. */
export function retryAfterSeconds(header: string | null | undefined): number | undefined {
  const value = Number(header);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export type ImportRowDeps = {
  wait: (seconds: number) => Promise<void>;
  /** Called before each pause, with its length. */
  onWaiting?: (seconds: number) => void;
};

/**
 * Saves one row. When the server says "slow down" it waits as long as the
 * server asked (never longer than IMPORT_MAX_WAIT_SECONDS) and tries again.
 * Every other failure, and a slow-down that outlasts the retries, is thrown.
 */
export async function saveRowWithPatience<T>(save: () => Promise<T>, deps: ImportRowDeps): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await save();
    } catch (err) {
      if (!isSlowDown(err) || attempt >= IMPORT_SLOW_DOWN_RETRIES) throw err;
      const seconds = Math.min(IMPORT_MAX_WAIT_SECONDS, Math.max(1, Math.ceil(err.retryAfterSeconds ?? 60)));
      deps.onWaiting?.(seconds);
      await deps.wait(seconds);
    }
  }
}
