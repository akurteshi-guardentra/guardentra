/**
 * Runs the outside checks for one domain and turns what was seen into results
 * (#472). Everything that touches the network comes in through `deps`, so the
 * verdicts are tested without it.
 */
import type { OutsideCheckResult } from '../../../src/lib/vendor/outsideChecks.ts';
import { breachesFor, isRecentBreach, type CatalogueLoader } from './breachCatalogue.ts';
import { mailDomainOf, selfAndParents } from './domain.ts';
import { isNoRecordError, type Resolve4 } from './netGuard.ts';
import { observeWebsite, type RawHttpsGet, type WebObservation } from './web.ts';

export const DAY_MS = 24 * 60 * 60 * 1000;
/** A certificate with fewer days left than this is worth a warning. */
export const CERT_SOON_DAYS = 14;

export type ResolveTxt = (name: string) => Promise<string[][]>;

export interface CheckDeps {
  resolve4: Resolve4;
  resolveTxt: ResolveTxt;
  rawGet: RawHttpsGet;
  loadBreachCatalogue: CatalogueLoader;
}

export function websiteResults(seen: WebObservation, nowMs: number): OutsideCheckResult[] {
  const out: OutsideCheckResult[] = [];
  switch (seen.reach) {
    case 'ok':
      out.push({ id: 'https', status: 'ok', code: 'valid' });
      break;
    case 'cert_expired':
      out.push({ id: 'https', status: 'alert', code: 'cert_expired' });
      break;
    case 'cert_name_mismatch':
      out.push({ id: 'https', status: 'alert', code: 'cert_name_mismatch' });
      break;
    case 'cert_untrusted':
      // Often a server that forgot to send its intermediate certificate, which
      // some browsers repair on their own: a warning, not an alarm.
      out.push({ id: 'https', status: 'warn', code: 'cert_untrusted' });
      break;
    case 'no_https':
      out.push({ id: 'https', status: 'warn', code: 'no_https' });
      break;
    default:
      out.push({ id: 'https', status: 'unknown', code: 'unreachable' });
  }

  if (seen.reach === 'cert_expired') {
    out.push({ id: 'cert_expiry', status: 'alert', code: 'expired' });
  } else if (seen.reach === 'ok' && seen.certValidToMs !== null) {
    const daysLeft = Math.floor((seen.certValidToMs - nowMs) / DAY_MS);
    if (daysLeft < 0) out.push({ id: 'cert_expiry', status: 'alert', code: 'expired' });
    else if (daysLeft < CERT_SOON_DAYS) out.push({ id: 'cert_expiry', status: 'warn', code: 'soon', facts: { daysLeft } });
    else out.push({ id: 'cert_expiry', status: 'ok', code: 'plenty', facts: { daysLeft } });
  } else {
    out.push({ id: 'cert_expiry', status: 'unknown', code: 'not_checked' });
  }

  if (seen.reach === 'ok' && seen.hsts !== null) {
    out.push(seen.hsts ? { id: 'hsts', status: 'ok', code: 'present' } : { id: 'hsts', status: 'warn', code: 'missing' });
  } else {
    out.push({ id: 'hsts', status: 'unknown', code: seen.noNormalPage?.front ? 'no_normal_page' : 'not_checked' });
  }

  if (seen.securityTxt === 'present') out.push({ id: 'security_txt', status: 'ok', code: 'present' });
  else if (seen.securityTxt === 'missing') out.push({ id: 'security_txt', status: 'note', code: 'missing' });
  else out.push({ id: 'security_txt', status: 'unknown', code: seen.noNormalPage?.securityTxt ? 'no_normal_page' : 'not_checked' });
  return out;
}

type TxtLookup = { ok: true; records: string[] } | { ok: false };

async function txt(name: string, resolveTxt: ResolveTxt): Promise<TxtLookup> {
  try {
    const rows = await resolveTxt(name);
    return { ok: true, records: rows.map((chunks) => chunks.join('')) };
  } catch (err) {
    // "No such record" is an answer; anything else is a failed lookup.
    return isNoRecordError(err) ? { ok: true, records: [] } : { ok: false };
  }
}

export async function spfResult(domain: string, resolveTxt: ResolveTxt): Promise<OutsideCheckResult> {
  const lookup = await txt(domain, resolveTxt);
  if (!lookup.ok) return { id: 'spf', status: 'unknown', code: 'lookup_failed' };
  const spf = lookup.records.filter((r) => /^v=spf1(\s|$)/i.test(r.trim()));
  if (spf.length === 0) return { id: 'spf', status: 'warn', code: 'missing' };
  if (spf.length > 1) return { id: 'spf', status: 'warn', code: 'multiple' };
  return { id: 'spf', status: 'ok', code: 'present' };
}

/** The policy a DMARC record sets; `sub` applies when the record sits on a parent name. */
export function dmarcPolicy(record: string, onParent: boolean): 'reject' | 'quarantine' | 'none' | null {
  const tags = new Map<string, string>();
  for (const part of record.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) tags.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim().toLowerCase());
  }
  if (tags.get('v') !== 'dmarc1') return null;
  const policy = (onParent && tags.get('sp')) || tags.get('p') || '';
  return policy === 'reject' || policy === 'quarantine' || policy === 'none' ? policy : null;
}

/** Names asked for a DMARC record at most: the name itself and its nearest-to-the-top parents. */
export const DMARC_MAX_NAMES = 8;

export async function dmarcResult(domain: string, resolveTxt: ResolveTxt, stopped: () => boolean = () => false): Promise<OutsideCheckResult> {
  const all = selfAndParents(domain);
  const names = all.length > DMARC_MAX_NAMES ? [all[0], ...all.slice(1 - DMARC_MAX_NAMES)] : all;
  let failed = false;
  for (let i = 0; i < names.length; i += 1) {
    if (stopped()) return { id: 'dmarc', status: 'unknown', code: 'lookup_failed' };
    const lookup = await txt(`_dmarc.${names[i]}`, resolveTxt);
    if (!lookup.ok) {
      failed = true;
      continue;
    }
    for (const record of lookup.records) {
      const policy = dmarcPolicy(record, i > 0);
      if (!policy) continue;
      return policy === 'none'
        ? { id: 'dmarc', status: 'note', code: 'monitor_only' }
        : { id: 'dmarc', status: 'ok', code: 'enforced' };
    }
  }
  // "Missing" is only said when every name could be read.
  return failed ? { id: 'dmarc', status: 'unknown', code: 'lookup_failed' } : { id: 'dmarc', status: 'warn', code: 'missing' };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function monthLabel(isoDay: string): string {
  const [year, month] = isoDay.split('-').map((part) => Number(part));
  return MONTHS[month - 1] ? `${MONTHS[month - 1]} ${year}` : String(year || '');
}

export async function breachResult(domain: string, loadCatalogue: CatalogueLoader, nowMs: number): Promise<OutsideCheckResult> {
  let catalogue;
  try {
    catalogue = await loadCatalogue(nowMs);
  } catch {
    catalogue = null;
  }
  if (!catalogue) return { id: 'breach', status: 'unknown', code: 'list_unavailable' };
  const found = breachesFor(domain, catalogue);
  if (found.length === 0) return { id: 'breach', status: 'ok', code: 'none' };
  const latest = found[0];
  const facts = { count: found.length, latestTitle: latest.title, latestMonth: monthLabel(latest.breachDate), latestDate: latest.breachDate };
  return isRecentBreach(latest.breachDate, nowMs)
    ? { id: 'breach', status: 'alert', code: 'recent', facts }
    : { id: 'breach', status: 'note', code: 'older', facts };
}

/** The answer, or `fallback` when the work fails or takes longer than `ms`. */
function within<T>(work: Promise<T>, fallback: T, ms: number | undefined): Promise<T> {
  return new Promise<T>((resolve) => {
    const stop = ms === undefined ? undefined : setTimeout(() => resolve(fallback), ms);
    stop?.unref?.();
    work.then((value) => resolve(value), () => resolve(fallback)).finally(() => clearTimeout(stop));
  });
}

/** All checks for one domain. Never throws: a part that fails comes back as "could not be checked". */
export async function runOutsideChecks(
  domain: string,
  deps: CheckDeps,
  nowMs: number,
  /**
   * `partMs`: each part has this long; a slow one comes back as "could not be
   * checked" and the others keep their answer. `stopAtMs`: no
   * further lookup or request starts at or after this time.
   */
  limit: { partMs?: number; stopAtMs?: number; clock?: () => number } = {},
): Promise<OutsideCheckResult[]> {
  const mailDomain = mailDomainOf(domain);
  const unknownSite: WebObservation = { reach: 'unreachable', answeredHost: domain, certValidToMs: null, hsts: null, securityTxt: 'unknown' };
  const web = { resolve4: deps.resolve4, rawGet: deps.rawGet, stopAtMs: limit.stopAtMs, clock: limit.clock };
  const [site, spf, dmarc, breach] = await Promise.all([
    within(observeWebsite(domain, web), unknownSite, limit.partMs),
    within<OutsideCheckResult>(spfResult(mailDomain, deps.resolveTxt), { id: 'spf', status: 'unknown', code: 'lookup_failed' }, limit.partMs),
    within<OutsideCheckResult>(dmarcResult(mailDomain, deps.resolveTxt, () => limit.stopAtMs !== undefined && (limit.clock ?? Date.now)() >= limit.stopAtMs), { id: 'dmarc', status: 'unknown', code: 'lookup_failed' }, limit.partMs),
    within<OutsideCheckResult>(breachResult(mailDomain, deps.loadBreachCatalogue, nowMs), { id: 'breach', status: 'unknown', code: 'list_unavailable' }, limit.partMs),
  ]);
  return [...websiteResults(site, nowMs), spf, dmarc, breach];
}
