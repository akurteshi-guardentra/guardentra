/**
 * Outside checks (#472, cover list #436 B3): what anyone can see about a
 * vendor from the internet, re-checked between two questionnaires.
 *
 * This file is the contract shared by the server (which runs the checks) and
 * the screens (which show them). It holds no network code.
 *
 * Outside checks never change a vendor's rating, risk level or review result.
 * They are stored in their own server-only record and shown beside the rating,
 * never inside it.
 */

export type OutsideCheckId = 'https' | 'cert_expiry' | 'hsts' | 'security_txt' | 'spf' | 'dmarc' | 'breach';

/**
 * - ok: nothing to look at
 * - note: worth knowing, common, not a weakness on its own
 * - warn: a weakness a reviewer may want to raise with the vendor
 * - alert: look at this now
 * - unknown: the check could not be completed (for example the site did not answer)
 */
export type OutsideCheckStatus = 'ok' | 'note' | 'warn' | 'alert' | 'unknown';

export interface OutsideCheckResult {
  id: OutsideCheckId;
  status: OutsideCheckStatus;
  /** Machine-readable outcome; the screens turn it into a sentence. */
  code: string;
  /** Small facts for the sentence: a day count, a date, a name. Never free text from the internet. */
  facts?: Record<string, string | number>;
}

export interface OutsideCheckChange {
  id: OutsideCheckId;
  from: OutsideCheckStatus;
  to: OutsideCheckStatus;
  /** ISO time of the check that saw the change. */
  at: string;
}

export const OUTSIDE_CHECK_ORDER: readonly OutsideCheckId[] = [
  'breach',
  'https',
  'cert_expiry',
  'hsts',
  'spf',
  'dmarc',
  'security_txt',
];

const RANK: Record<OutsideCheckStatus, number> = { ok: 0, unknown: 0, note: 1, warn: 2, alert: 3 };

/** The status that sums up a set of checks. `unknown` never outranks a real finding. */
export function worstStatus(checks: readonly OutsideCheckResult[]): OutsideCheckStatus {
  let worst: OutsideCheckStatus = 'ok';
  let sawKnown = false;
  for (const c of checks) {
    if (c.status !== 'unknown') sawKnown = true;
    if (RANK[c.status] > RANK[worst]) worst = c.status;
  }
  if (!sawKnown && checks.length > 0) return 'unknown';
  return worst;
}

/** Checks a person should look at: warnings and alerts. */
export function attentionCount(checks: readonly OutsideCheckResult[]): number {
  return checks.filter((c) => c.status === 'warn' || c.status === 'alert').length;
}

/** Changes kept on the record; older ones fall off. */
export const MAX_KEPT_CHANGES = 20;

/**
 * What changed between two runs. A check that could not be completed on
 * either side is not a change: a site that did not answer once must not look
 * like a weakness that came and went.
 */
export function diffChecks(
  previous: readonly OutsideCheckResult[],
  next: readonly OutsideCheckResult[],
  atIso: string,
): OutsideCheckChange[] {
  const before = new Map(previous.map((c) => [c.id, c]));
  const changes: OutsideCheckChange[] = [];
  for (const now of next) {
    const was = before.get(now.id);
    if (!was || was.status === 'unknown' || now.status === 'unknown') continue;
    if (was.status !== now.status) changes.push({ id: now.id, from: was.status, to: now.status, at: atIso });
  }
  return changes;
}

/** How long a last known answer stands in for a check that cannot be repeated. */
export const MAX_STALE_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * A check that could not be completed keeps the last known answer for a few
 * days, marked as such. Without this, one timeout would wipe a known finding
 * from the screen; without the limit, a site that went silent would look
 * fine for ever.
 */
export function mergeWithPrevious(
  previous: readonly OutsideCheckResult[],
  next: readonly OutsideCheckResult[],
  atIso: string,
): OutsideCheckResult[] {
  const before = new Map(previous.map((c) => [c.id, c]));
  const atMs = Date.parse(atIso);
  return next.map((now) => {
    const was = before.get(now.id);
    if (now.status !== 'unknown' || !was || was.status === 'unknown') return now;
    // A day count goes out of date by itself: never keep it.
    if (now.id === 'cert_expiry') return now;
    const since = typeof was.facts?.staleSince === 'string' ? was.facts.staleSince : atIso;
    // Kept only for a few days. After that nobody knows, and the screen says so.
    if (!(atMs - Date.parse(since) <= MAX_STALE_MS)) return now;
    return { ...was, facts: { ...(was.facts || {}), stale: 1, staleSince: since } };
  });
}

export type OutsideSummaryState = 'pending' | 'no_website' | 'checked';

/** One vendor's line in the vendor list. */
export interface OutsideSummary {
  vendorId: string;
  state: OutsideSummaryState;
  domain: string;
  worst: OutsideCheckStatus;
  attention: number;
  checkedAt: string | null;
  lastChangeAt: string | null;
}

export interface OutsideDetail extends OutsideSummary {
  domainSource: 'contact_email' | 'manual' | 'none';
  checks: OutsideCheckResult[];
  changes: OutsideCheckChange[];
}

export interface OutsideListResponse {
  enabled: boolean;
  items: OutsideSummary[];
}

const TITLES: Record<OutsideCheckId, string> = {
  breach: 'Public breach list',
  https: 'Website encryption',
  cert_expiry: 'Website certificate',
  hsts: 'Encryption always on',
  spf: 'Email sender list (SPF)',
  dmarc: 'Email spoofing protection (DMARC)',
  security_txt: 'Contact for security reports',
};

export function outsideCheckTitle(id: OutsideCheckId): string {
  return TITLES[id];
}

const n = (facts: OutsideCheckResult['facts'], key: string): number => {
  const v = facts?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
};
const s = (facts: OutsideCheckResult['facts'], key: string): string => {
  const v = facts?.[key];
  return typeof v === 'string' ? v : '';
};
const days = (count: number): string => (count === 1 ? '1 day' : `${count} days`);

/** One plain sentence for a result. Unknown codes fall back to a neutral sentence. */
export function outsideCheckSentence(check: OutsideCheckResult): string {
  const f = check.facts;
  switch (`${check.id}:${check.code}`) {
    case 'https:valid':
      return 'The website answers over an encrypted connection with a valid certificate.';
    case 'https:cert_expired':
      return 'The website’s certificate has expired. Browsers warn visitors about this site.';
    case 'https:cert_name_mismatch':
      return 'The website’s certificate was issued for a different address.';
    case 'https:cert_untrusted':
      return 'The website’s certificate is not from a trusted issuer.';
    case 'https:no_https':
      return 'The website did not accept an encrypted connection.';
    case 'https:unreachable':
      return 'The website did not answer, so this could not be checked.';
    case 'cert_expiry:plenty':
      return `The certificate is valid for another ${days(n(f, 'daysLeft'))}.`;
    case 'cert_expiry:soon':
      return `The certificate expires in ${days(n(f, 'daysLeft'))}. If it is not renewed, the site will show a warning.`;
    case 'cert_expiry:expired':
      return 'The certificate has expired.';
    case 'cert_expiry:not_checked':
      return 'Could not be checked because the website did not answer with a valid certificate.';
    case 'hsts:present':
      return 'The website tells browsers to always use an encrypted connection.';
    case 'hsts:missing':
      return 'The website does not tell browsers to always use an encrypted connection.';
    case 'hsts:no_normal_page':
    case 'security_txt:no_normal_page':
      return 'Could not be checked because the website answered our check with an error or a block page.';
    case 'hsts:not_checked':
      return 'Could not be checked because the website did not answer.';
    case 'spf:present':
      return 'The domain publishes which servers may send its email.';
    case 'spf:missing':
      return 'The domain does not publish which servers may send its email, so its address is easier to fake.';
    case 'spf:multiple':
      return 'The domain publishes more than one sender list. Mail servers ignore both, so its address is easier to fake.';
    case 'spf:lookup_failed':
      return 'The domain’s records could not be read this time.';
    case 'dmarc:enforced':
      return 'Email that fakes this domain is rejected or sent to spam.';
    case 'dmarc:monitor_only':
      return 'The domain watches for faked email but does not block it yet.';
    case 'dmarc:missing':
      return 'The domain has no protection against email that fakes its address.';
    case 'dmarc:lookup_failed':
      return 'The domain’s records could not be read this time.';
    case 'security_txt:present':
      return 'The website names a contact for reporting security problems.';
    case 'security_txt:missing':
      return 'The website does not name a contact for reporting security problems. Many sites do not.';
    case 'security_txt:not_checked':
      return 'Could not be checked because the website did not answer.';
    case 'breach:none':
      return 'The domain is not in the public breach list.';
    case 'breach:recent': {
      const count = n(f, 'count');
      return count > 1
        ? `The domain is in the public breach list ${count} times. The latest, ${s(f, 'latestTitle')}, happened in ${s(f, 'latestMonth')}.`
        : `The domain is in the public breach list: ${s(f, 'latestTitle')}, which happened in ${s(f, 'latestMonth')}.`;
    }
    case 'breach:older': {
      const count = n(f, 'count');
      return count > 1
        ? `The domain is in the public breach list ${count} times. The latest, ${s(f, 'latestTitle')}, happened in ${s(f, 'latestMonth')}.`
        : `The domain is in the public breach list for an older breach: ${s(f, 'latestTitle')}, ${s(f, 'latestMonth')}.`;
    }
    case 'breach:list_unavailable':
      return 'The public breach list could not be read this time.';
    default:
      return check.status === 'unknown' ? 'This could not be checked this time.' : 'Checked.';
  }
}

/** Short label for the vendor list. */
export function outsideSummaryLabel(summary: Pick<OutsideSummary, 'state' | 'worst' | 'attention'>): string {
  if (summary.state === 'no_website') return 'Outside checks: no website';
  if (summary.state === 'pending') return 'Outside checks: first check pending';
  if (summary.attention > 0) return `Outside checks: ${summary.attention} to look at`;
  if (summary.worst === 'unknown') return 'Outside checks: could not check';
  return 'Outside checks: nothing to look at';
}
