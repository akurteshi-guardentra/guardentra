/**
 * Shared guard for "reload once after a stale chunk" (see public/boot-recovery.js).
 * Same storage key and window as the boot script, so the two never reload twice
 * in a row: at most one automatic reload per tab every RELOAD_WINDOW_MS.
 */
export const CHUNK_RELOAD_KEY = 'guardentra_chunk_reload_at';
export const RELOAD_WINDOW_MS = 5 * 60 * 1000;

const CHUNK_ERROR_RE =
  /ChunkLoadError|Loading chunk|Loading CSS chunk|dynamically imported module|Importing a module script failed|Unable to preload CSS|does not provide an export named|ambiguous indirect export|Importing binding name|import not found: \S/i;

/**
 * A script file that arrived cut off (connection dropped mid-response) fails to parse
 * with one of these (Chrome, Safari, Firefox wording). Seen on staging 19 Dec 2026:
 * the lazy page then showed the error card because no reload was tried.
 */
const CUT_OFF_MODULE_RE =
  /Unexpected end of (?:input|script)|Unexpected EOF|got end of script|Invalid or unexpected token|unterminated (?:string|template|regular expression) literal/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const e = error as { name?: unknown; message?: unknown };
  const text = typeof error === 'string' ? error : `${String(e.name ?? '')} ${String(e.message ?? '')}`;
  if (CHUNK_ERROR_RE.test(text)) return true;
  // Unparseable module under a chunk URL (see public/boot-recovery.js). JSON parse
  // errors are app/API errors and stay out.
  if (!/SyntaxError/.test(text) || /JSON/i.test(text)) return false;
  return /Unexpected token '?</.test(text) || CUT_OFF_MODULE_RE.test(text);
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

/** Test hook: forget an in-page reload (a real reload discards this module). */
export function __resetChunkReloadForTests(): void {
  reloadStarted = false;
}

function sessionStore(): KeyValueStore | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** True while the boot script (public/boot-recovery.js) has a reload in flight. */
export function isReloadInFlight(): boolean {
  try {
    const api = (window as unknown as { __guardentraBootRecovery?: { isReloading?: () => boolean } })
      .__guardentraBootRecovery;
    return Boolean(api?.isReloading?.());
  } catch {
    return false;
  }
}

/**
 * True for a few seconds after this page started to unload (typed address, bookmark,
 * browser reload). Safari then cancels chunk downloads that are still running and
 * reports each as "Importing a module script failed". That is not a stale chunk:
 * reloading for it would cancel the person's own navigation (see public/boot-recovery.js,
 * which keeps the clock).
 */
export function isLeavingPage(): boolean {
  try {
    const api = (window as unknown as { __guardentraBootRecovery?: { isLeaving?: () => boolean } })
      .__guardentraBootRecovery;
    return Boolean(api?.isLeaving?.());
  } catch {
    return false;
  }
}

let reloadStarted = false;

/** Reloads the page if the guard allows it. Returns true when a reload started. */
export function reloadOnceForChunkError(error: unknown): boolean {
  if (!isChunkLoadError(error)) return false;
  if (reloadStarted || isReloadInFlight()) return true;
  // Checked before the guard is claimed, so the one automatic reload is not spent.
  if (isLeavingPage()) return false;
  if (!claimChunkReload(sessionStore())) return false;
  reloadStarted = true;
  reloadFresh();
  return true;
}

/**
 * Reloads after replacing the browser's cached /assets copies (see reloadFresh in
 * public/boot-recovery.js): a plain reload would reuse a broken "immutable" copy.
 */
export function reloadFresh(): void {
  try {
    const api = (window as unknown as { __guardentraBootRecovery?: { reloadFresh?: () => void } })
      .__guardentraBootRecovery;
    if (typeof api?.reloadFresh === 'function') {
      api.reloadFresh();
      return;
    }
  } catch {
    // fall through to a plain reload
  }
  window.location.reload();
}
