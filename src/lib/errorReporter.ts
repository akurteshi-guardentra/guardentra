/**
 * Tells the server when a page breaks in someone's browser, so a failure is
 * seen without the person having to write in. One small POST to
 * /api/client-errors; the server scrubs and logs it (server/lib/clientErrorReport.ts).
 *
 * Sends only: the kind of failure, the error message, the stack, and the page
 * path. Never the signed-in user, form contents, the query string, or the
 * contents of a rejected non-error value. The server then removes ids, email
 * addresses and token-shaped text on a best-effort basis; a browser cannot be
 * trusted to do that.
 *
 * Not covered: a failure while the main bundle itself is loading happens
 * before this is installed (public/boot-recovery.js handles that case).
 *
 * Reporting must never break the page: every path here swallows its own errors.
 */
import { isChunkLoadError } from './chunkReload';

export type ClientErrorKind = 'error' | 'unhandledrejection' | 'react';

export const CLIENT_ERROR_ENDPOINT = '/api/client-errors';
/** A page that keeps failing reports the first few only. */
export const MAX_REPORTS_PER_PAGE_LOAD = 5;
const MAX_MESSAGE = 300;
const MAX_STACK = 4000;

const seen = new Set<string>();
let sent = 0;

/** Test hook. */
export function resetErrorReporterForTests(): void {
  seen.clear();
  sent = 0;
  installed = false;
}

/** Cuts to max and drops a word the cut split in half, so no half token is sent. */
function cutClean(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  if (/\s/.test(text[max])) return cut;
  const lastSpace = cut.search(/\s\S*$/);
  // One unbroken run longer than the limit is not prose: say so, send none of it.
  return lastSpace > 0 ? cut.slice(0, lastSpace) : '[long unbroken text]';
}

const SAFE_LABEL = /^[A-Za-z][\w./-]{0,59}$/;

function describe(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    return { message: `${error.name}: ${error.message}`, stack: error.stack || '' };
  }
  if (typeof error === 'string') return { message: error, stack: '' };
  // A rejected promise can carry any object (an API response, a user record).
  // Its contents are never sent: only its type and a short code or name.
  const type = error === null ? 'null' : Array.isArray(error) ? 'Array' : typeof error;
  const labels: string[] = [];
  if (error && typeof error === 'object') {
    for (const key of ['code', 'name'] as const) {
      const value = (error as Record<string, unknown>)[key];
      if (typeof value === 'string' && SAFE_LABEL.test(value)) labels.push(`${key}=${value}`);
    }
  }
  return { message: `Non-error value: ${type}${labels.length ? ` (${labels.join(', ')})` : ''}`, stack: '' };
}

/** Browser noise that says nothing about the app. */
const IGNORED_RE = /^(?:Error: )?Script error\.?$|ResizeObserver loop|^AbortError\b|The user aborted a request|^(?:chrome|moz|safari(?:-web)?)-extension:/i;

export function buildClientErrorReport(kind: ClientErrorKind, error: unknown, pathname: string) {
  const { message, stack } = describe(error);
  return {
    kind,
    message: cutClean(message, MAX_MESSAGE),
    stack: cutClean(stack, MAX_STACK),
    // Path only. The query string and hash can carry tokens and are never sent.
    page: pathname,
  };
}

/**
 * Reports one failure. Returns true when a report was handed to the browser.
 * Skipped: stale-file errors after a deploy (the app reloads itself for those),
 * repeats of the same failure, and anything past the per-page cap.
 */
export function reportClientError(kind: ClientErrorKind, error: unknown): boolean {
  try {
    if (typeof window === 'undefined') return false;
    if (isChunkLoadError(error)) return false;
    if (sent >= MAX_REPORTS_PER_PAGE_LOAD) return false;
    const report = buildClientErrorReport(kind, error, window.location?.pathname || '/');
    if (!report.message) return false;
    if (IGNORED_RE.test(report.message) || /(?:chrome|moz|safari(?:-web)?)-extension:\/\//.test(report.stack)) return false;
    const key = `${report.message}\n${report.stack.slice(0, 300)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    sent += 1;
    const body = JSON.stringify(report);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const queued = navigator.sendBeacon(CLIENT_ERROR_ENDPOINT, new Blob([body], { type: 'application/json' }));
        if (queued) return true;
      }
    } catch {
      // Fall through to fetch.
    }
    if (typeof fetch === 'function') {
      void fetch(CLIENT_ERROR_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
        credentials: 'omit',
      }).catch(() => undefined);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

let installed = false;

/** Listens for uncaught errors and unhandled promise rejections. Safe to call twice. */
export function installErrorReporter(target: Pick<Window, 'addEventListener'> | undefined =
  typeof window === 'undefined' ? undefined : window): void {
  if (installed || !target) return;
  installed = true;
  try {
    target.addEventListener('error', (event) => {
      const e = event as ErrorEvent;
      // Resource load failures (an image, a script tag) have no error object;
      // script failures are handled by the stale-file recovery.
      if (!e.error && !e.message) return;
      reportClientError('error', e.error ?? e.message);
    });
    target.addEventListener('unhandledrejection', (event) => {
      reportClientError('unhandledrejection', (event as PromiseRejectionEvent).reason);
    });
  } catch {
    // Never break start-up over reporting.
  }
}
