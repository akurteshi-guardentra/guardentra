/**
 * Browser error reports (strategy review bet 8: know when the product breaks
 * for a user). No third-party service and no new spend: a report becomes one
 * structured log line, which the hosting platform already collects.
 *
 * Privacy, enforced here and not in the browser (the browser is not trusted):
 * the line carries no user id, organization id or IP address field, and the
 * free text (message, stack) goes through best-effort removal of email
 * addresses, ids, keys, tokens, long numbers, IP addresses and query strings.
 * The user agent header is the sender's own text: it is cut, not scrubbed.
 * Best effort means exactly that: an error message is free text and can still
 * hold a name or other words this code cannot recognise. The page path is
 * reduced to known route words; everything else becomes ":id".
 */

export const CLIENT_ERROR_MAX_BODY_BYTES = 8 * 1024;
const MAX_MESSAGE = 300;
const MAX_STACK = 4000;
const MAX_PATH = 200;
const MAX_UA = 200;
/** Nothing longer than this is even looked at (the route caps the body at 8 KB). */
const MAX_INPUT = 16 * 1024;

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

const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const QUERY_OR_HASH_RE = /[?#][^\s)'"]*/g;
/** Anything@anything, any script. Greedy on purpose: over-removal is fine. Bounded so it stays fast. */
// "name@https://…" is a Firefox or Safari stack frame, not an address: left alone here.
const EMAIL_RE = /[^\s@<>()"',;:]{1,64}@(?!(?:https?|file|blob|webpack|resource|[a-z]+-extension):)[^\s@<>()"',;:]{1,255}/g;
const UUID_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
const IPV4_RE = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
/** Phone, card and account numbers written with spaces, dots, dashes or brackets. */
const FORMATTED_NUMBER_RE = /\+?\d[\d ().-]{7,}\d/g;
/**
 * Collection names and id-carrying route words. The path segment after one of
 * them is an id, unless it is itself one of these words (as in
 * documents/organizations/<id>, where "organizations" must stay so that the
 * segment after it is caught).
 */
const ID_CARRYING_WORDS = [
  'organizations', 'orgs', 'users', 'members', 'vendors', 'vendor_assessments', 'vendor_invites',
  'vendor_triage', 'assessments', 'assessment_reviews', 'assessment_responses', 'portal',
  'org_invites', 'org_memberships', 'partner_links', 'evidence', 'evidence_reviews', 'risks',
  'policies', 'incidents', 'compliance', 'remediations', 'connectors', 'mail', 'audit_readiness',
  'audit_material_intents', 'calendar_events', 'contract_audits', 'executive_reports',
  'identities', 'versions', 'logo', 'system',
];
const ID_CARRYING_SET = new Set(ID_CARRYING_WORDS);
const ID_AFTER_WORD_RE = new RegExp(
  `(?<=\\b(?:${ID_CARRYING_WORDS.join('|')})\\/)(?!:id\\b)[^\\s/?#)'"]+`, 'gi');
/** Letters and digits only: "-", "_" and "." split tokens, so file names keep their words. */
const ALNUM_RUN_RE = /[A-Za-z0-9]+/g;

function redactRun(run: string): string {
  const hasLetter = /[A-Za-z]/.test(run);
  const hasDigit = /[0-9]/.test(run);
  // Ids, keys and token pieces mix letters and digits (a 20-character document
  // id, a JWT segment). Build hashes in file names are 8 characters and stay.
  if (hasLetter && hasDigit && run.length >= 12) return '[redacted]';
  // Long unbroken digit runs. Line and column numbers are shorter.
  if (!hasLetter && run.length >= 7) return '[number]';
  // Very long unbroken text is never a word.
  if (run.length >= 40) return '[redacted]';
  return run;
}

/** Cuts to max and drops a word that the cut split in half. Used before scrubbing only. */
function cutClean(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  if (/\s/.test(text[max])) return cut;
  const lastSpace = cut.search(/\s\S*$/);
  return lastSpace > 0 ? cut.slice(0, lastSpace) : '';
}

/**
 * Best-effort removal of personal data and secret-shaped text. Everything is
 * removed BEFORE the final length cut, so that cut can never expose half a
 * token: by then the text holds only what survived removal.
 */
export function scrubClientText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const scrubbed = cutClean(value, MAX_INPUT)
    .replace(CONTROL_RE, ' ')
    .replace(/%40/gi, '@')
    .replace(QUERY_OR_HASH_RE, '')
    .replace(EMAIL_RE, '[email]')
    .replace(UUID_RE, '[redacted]')
    .replace(IPV4_RE, '[ip]')
    .replace(ID_AFTER_WORD_RE, (segment) => (ID_CARRYING_SET.has(segment.toLowerCase()) ? segment : ':id'))
    .replace(FORMATTED_NUMBER_RE, '[number]')
    .replace(ALNUM_RUN_RE, redactRun);
  return scrubbed.slice(0, max).trim();
}

/** Every static route word in the app. Anything else in a path is treated as an id. */
const ROUTE_WORDS = new Set([
  'ai-assistant', 'assessments', 'new', 'triage', 'audit-readiness', 'calendar', 'compliance',
  'connectors', 'contract-negotiator', 'dashboard', 'devices', 'docs', 'executive-reports',
  'gmail-audit', 'gov-intel', 'health', 'incidents', 'login', 'onboarding', 'policies',
  'draftsman', 'portal', 'pricing', 'risks', 'settings', 'trust-intelligence', 'trust-vault',
  'vendors', 'impact', 'legacy', 'status',
]);

/** /vendors/Ab12 -> /vendors/:id, /vendors/acme-corp -> /vendors/:id, /portal/<token> -> /portal/:id. */
export function scrubClientPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '';
  const pathOnly = cutClean(value.split(/[?#]/)[0], MAX_PATH * 2);
  const segments = pathOnly.split('/').slice(0, 12).map((segment, index) => {
    if (index === 0 || segment === '') return segment;
    return ROUTE_WORDS.has(segment) ? segment : ':id';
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
    // Firefox and Safari stacks hold frames only: keep the error text on top.
    message: (stack ? (stack.startsWith(summary) ? stack : `${summary}\n${stack}`) : summary).slice(0, MAX_STACK),
    serviceContext: { service: 'guardentra-web', version },
    context: { reportLocation: { filePath: 'browser', functionName: kind } },
    clientError: {
      kind,
      summary,
      page: scrubClientPath(input.page),
      // Browser names and versions only need dots and digits; a user agent is
      // not scrubbed like free text, it is cut and stripped of control characters.
      userAgent: typeof ctx.userAgent === 'string'
        ? ctx.userAgent.replace(CONTROL_RE, ' ').replace(EMAIL_RE, '[email]').slice(0, MAX_UA)
        : '',
    },
  };
}
