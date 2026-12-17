/**
 * Shared guard for "reload once after a stale chunk" (see public/boot-recovery.js).
 * Same storage key and window as the boot script, so the two never reload twice
 * in a row: at most one automatic reload per tab every RELOAD_WINDOW_MS.
 */
export const CHUNK_RELOAD_KEY = 'guardentra_chunk_reload_at';
export const RELOAD_WINDOW_MS = 5 * 60 * 1000;

const CHUNK_ERROR_RE =
  /ChunkLoadError|Loading chunk|Loading CSS chunk|dynamically imported module|Importing a module script failed|Unable to preload CSS|Expected a JavaScript module script/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'string') return CHUNK_ERROR_RE.test(error);
  const e = error as { name?: unknown; message?: unknown };
  return CHUNK_ERROR_RE.test(`${String(e.name ?? '')} ${String(e.message ?? '')}`);
}

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

/** True (and records the attempt) when an automatic reload is allowed now. */
export function claimChunkReload(storage: KeyValueStore | null | undefined, at: number = Date.now()): boolean {
  if (!storage) return false;
  let last = 0;
  try {
    const raw = storage.getItem(CHUNK_RELOAD_KEY);
    last = raw ? Number.parseInt(raw, 10) : 0;
    if (!Number.isFinite(last)) last = 0;
  } catch {
    last = 0;
  }
  if (last && at - last >= 0 && at - last < RELOAD_WINDOW_MS) return false;
  try {
    storage.setItem(CHUNK_RELOAD_KEY, String(at));
  } catch {
    return false;
  }
  return true;
}

function sessionStore(): KeyValueStore | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Reloads the page if the guard allows it. Returns true when a reload started. */
export function reloadOnceForChunkError(error: unknown): boolean {
  if (!isChunkLoadError(error)) return false;
  if (!claimChunkReload(sessionStore())) return false;
  window.location.reload();
  return true;
}
