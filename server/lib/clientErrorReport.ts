/**
 * Browser error reports (strategy review bet 8: know when the product breaks
 * for a user). No third-party service and no new spend: a report becomes one
 * structured log line on stdout, which the hosting platform already collects.
 *
 * Privacy rules, enforced here and not in the browser (the browser is not
 * trusted): no user id, no email address, no IP address, no query strings, no
 * id-like path segments (vendor ids, portal links), and hard length caps.
 */

export const CLIENT_ERROR_MAX_BODY_BYTES = 8 * 1024;
const MAX_MESSAGE = 300;
const MAX_STACK = 4000;
const MAX_PATH = 200;
const MAX_UA = 200;

export type ClientErrorKind = 'error' | 'unhandledrejection' | 'react';
const KINDS: readonly ClientErrorKind[] = ['error', 'unhandledrejection', 'react'];

export interface ClientErrorLogEntry {
  severity: 'ERROR';
  '@type': 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent';
  /** Stack when present, else the message: what an error grouper keys on. */
  message: string;
  serviceContext: { service: 'guardentra-web'; version: string };
  context: { reportLocation: { filePath: string; functionName: string } };
  clientError: {
    kind: ClientErrorKind;
    summary: string;
    page: string;
    userAgent: string;
  };
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** JWTs, portal tokens, API keys, document ids: any long unbroken token. */
const LONG_TOKEN_RE = /[A-Za-z0-9_\-]{24,}/g;
const QUERY_OR_HASH_RE = /[?#][^\s)'"]*/g;
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** Removes personal data and secrets-shaped text, then caps the length. */
export function scrubClientText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value
    .slice(0, max * 2)
    .replace(CONTROL_RE, ' ')
    .replace(QUERY_OR_HASH_RE, '')
    .replace(EMAIL_RE, '[email]')
    .replace(LONG_TOKEN_RE, '[redacted]')
    .slice(0, max)
    .trim();
}

/**
 * Keeps the route shape and drops anything id-like:
 * /vendors/Ab12Cd34Ef56 -> /vendors/:id, /portal/<token> -> /portal/:id.
 */
export function scrubClientPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return '';
  const pathOnly = value.split(/[?#]/)[0].slice(0, MAX_PATH * 2);
  const segments = pathOnly.split('/').map((segment, index) => {
    if (index === 0 || segment === '') return segment;
    // Route words are short lowercase words with dashes. Everything else is an id.
    return /^[a-z][a-z-]{0,30}$/.test(segment) ? segment : ':id';
  });
  return segments.join('/').slice(0, MAX_PATH);
}

/**
 * Turns an untrusted request body into one log entry, or null when the body is
 * not a usable report. Never throws.
 */
export function buildClientErrorLogEntry(
  body: unknown,
  ctx: { userAgent?: unknown; releaseVersion?: unknown },
): ClientErrorLogEntry | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const input = body as Record<string, unknown>;
  const kind = KINDS.find((k) => k === input.kind);
  if (!kind) return null;
  const summary = scrubClientText(input.message, MAX_MESSAGE);
  if (!summary) return null;
  const stack = scrubClientText(input.stack, MAX_STACK);
  const version =
    typeof ctx.releaseVersion === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(ctx.releaseVersion)
      ? ctx.releaseVersion
      : 'unknown';
  return {
    severity: 'ERROR',
    '@type': 'type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent',
    message: stack || summary,
    serviceContext: { service: 'guardentra-web', version },
    context: { reportLocation: { filePath: 'browser', functionName: kind } },
    clientError: {
      kind,
      summary,
      page: scrubClientPath(input.page),
      userAgent: scrubClientText(ctx.userAgent, MAX_UA),
    },
  };
}
