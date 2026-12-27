/**
 * Outside checks: the stored record and the steps around it (#472).
 *
 * One record per vendor in `vendor_signals/{vendorId}`. No rule in
 * firestore.rules names the collection, so a browser can neither read nor
 * write it; the screens get it through /api/org/vendor-signals. Nothing here
 * writes to the vendor itself: the rating, the risk level and the review
 * result stay exactly as the review left them.
 *
 * Switch: VENDOR_SIGNALS_ENABLED. Off (the default) means no record is read or
 * written and no request leaves the server.
 */
import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  MAX_KEPT_CHANGES,
  attentionCount,
  diffChecks,
  mergeWithPrevious,
  worstStatus,
  type OutsideCheckChange,
  type OutsideCheckResult,
  type OutsideDetail,
  type OutsideSummary,
} from '../../../src/lib/vendor/outsideChecks.ts';
import { makeCatalogueLoader, type FetchLike } from './breachCatalogue.ts';
import { DAY_MS, runOutsideChecks, type CheckDeps } from './checks.ts';
import { normalizeHost, resolveVendorDomain, type DomainSource } from './domain.ts';
import { makeResolver } from './netGuard.ts';
import { makeRawHttpsGet, REQUEST_HARD_STOP_MS, USER_AGENT } from './web.ts';

export const SIGNALS_COLLECTION = 'vendor_signals';
/** How often a vendor is looked at again. */
export const RECHECK_MS = DAY_MS;
/** Spread, so vendors enrolled together are not all checked in the same minute for ever. */
export const RECHECK_JITTER_MS = 60 * 60 * 1000;
/** A check that never reported back frees its claim after this long. */
export const CLAIM_MS = 3 * 60 * 1000;
/** "Check now" is refused when the last check is younger than this. */
export const MANUAL_CHECK_MIN_GAP_MS = 10 * 60 * 1000;
/** Vendors one workspace list covers. */
export const LIST_LIMIT = 1000;

export function vendorSignalsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.VENDOR_SIGNALS_ENABLED || '').toLowerCase();
  return raw === 'true' || raw === '1';
}

/**
 * `VENDOR_SIGNALS_DAILY=website_set`: the daily job only looks at vendors whose
 * website an administrator set, never at a contact address's domain. For
 * staging, where old test vendors carry addresses of real companies' domains.
 */
export function dailyOnlyWebsiteSet(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.VENDOR_SIGNALS_DAILY || '').trim().toLowerCase() === 'website_set';
}

export class VendorSignalsError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'VendorSignalsError';
  }
}

type Data = Record<string, unknown>;
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Vendors that left the register are not looked at. */
export function vendorIsMonitored(vendor: Data | null | undefined): boolean {
  if (!vendor) return false;
  const status = str(vendor.status);
  return status !== 'Archived' && status !== 'Terminated';
}

const STATUSES = new Set(['ok', 'note', 'warn', 'alert', 'unknown']);

function readChecks(value: unknown): OutsideCheckResult[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (c): c is OutsideCheckResult =>
      Boolean(c) && typeof c === 'object' && typeof (c as Data).id === 'string' && STATUSES.has(str((c as Data).status)),
  );
}

function readChanges(value: unknown): OutsideCheckChange[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (c): c is OutsideCheckChange => Boolean(c) && typeof c === 'object' && typeof (c as Data).id === 'string' && typeof (c as Data).at === 'string',
  );
}

/** What the screens get for one vendor, from its vendor record and its (possibly missing) signals record. */
export function toDetail(vendorId: string, vendor: Data, record: Data | null): OutsideDetail {
  const resolved = resolveVendorDomain({ manualDomain: record?.manualDomain, contactEmail: vendor.primaryContactEmail });
  // Results count only for the domain they were made for.
  const current = Boolean(record) && str(record?.domain) === resolved.domain && resolved.domain !== '';
  const checks = current ? readChecks(record?.checks) : [];
  const changes = current ? readChanges(record?.changes) : [];
  const checkedAt = current ? str(record?.checkedAt) || null : null;
  return {
    vendorId,
    domain: resolved.domain,
    domainSource: resolved.source,
    state: resolved.domain === '' ? 'no_website' : checkedAt ? 'checked' : 'pending',
    worst: worstStatus(checks),
    attention: attentionCount(checks),
    checkedAt,
    lastChangeAt: changes.length ? changes[0].at : null,
    checks,
    changes,
  };
}

export function toSummary(detail: OutsideDetail): OutsideSummary {
  const { vendorId, state, domain, worst, attention, checkedAt, lastChangeAt } = detail;
  return { vendorId, state, domain, worst, attention, checkedAt, lastChangeAt };
}

function stub(organizationId: string, vendorId: string, nowIso: string): Data {
  return {
    organizationId,
    vendorId,
    manualDomain: '',
    domain: '',
    domainSource: 'none' satisfies DomainSource,
    checks: [],
    changes: [],
    checkedAt: null,
    nextCheckAt: nowIso,
    claimId: null,
    claimUntil: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * The workspace's vendors with their outside-check state. A vendor seen here
 * for the first time is enrolled: it gets a record that is due at once, and
 * the worker picks it up. Enrolment is the only write, and it never touches a
 * record that exists.
 */
export async function listForOrganization(db: Firestore, organizationId: string, nowMs: number): Promise<OutsideSummary[]> {
  const [vendorsSnap, signalsSnap] = await Promise.all([
    db.collection('vendors').where('organizationId', '==', organizationId).limit(LIST_LIMIT).get(),
    db.collection(SIGNALS_COLLECTION).where('organizationId', '==', organizationId).limit(LIST_LIMIT).get(),
  ]);
  const records = new Map<string, Data>(signalsSnap.docs.map((d) => [d.id, d.data() || {}]));
  const nowIso = new Date(nowMs).toISOString();
  const monitored = vendorsSnap.docs.filter((d) => vendorIsMonitored(d.data() || {}));
  // Both reads above stop at LIST_LIMIT, so in a very large workspace a record
  // can exist without being among them: ask for those by name before enrolling.
  const unseen = monitored.filter((d) => !records.has(d.id)).map((d) => db.collection(SIGNALS_COLLECTION).doc(d.id));
  const toEnrol: string[] = [];
  if (unseen.length > 0) {
    for (const snap of await db.getAll(...unseen)) {
      if (snap.exists) records.set(snap.id, snap.data() || {});
      else toEnrol.push(snap.id);
    }
  }
  const out = monitored.map((d) => {
    const record = records.get(d.id);
    // A record under another organization's name is never shown.
    return toSummary(toDetail(d.id, d.data() || {}, record && str(record.organizationId) === organizationId ? record : null));
  });
  for (let i = 0; i < toEnrol.length; i += 400) {
    const batch = db.batch();
    for (const vendorId of toEnrol.slice(i, i + 400)) {
      batch.create(db.collection(SIGNALS_COLLECTION).doc(vendorId), stub(organizationId, vendorId, nowIso));
    }
    try {
      await batch.commit();
    } catch (err) {
      // Another request enrolled the same vendors a moment ago; the next list call sorts out the rest.
      console.warn('[outside-checks] enrolment skipped', (err as { code?: unknown } | null)?.code ?? 'error');
    }
  }
  return out;
}

async function vendorOfOrganization(db: Firestore, organizationId: string, vendorId: string): Promise<Data> {
  const snap = await db.collection('vendors').doc(vendorId).get();
  const vendor = snap.exists ? snap.data() || {} : null;
  // One answer for "does not exist" and "belongs to someone else".
  if (!vendor || str(vendor.organizationId) !== organizationId) {
    throw new VendorSignalsError(404, 'vendor_missing', 'Vendor not found.');
  }
  return vendor;
}

export async function detailForVendor(db: Firestore, organizationId: string, vendorId: string): Promise<OutsideDetail> {
  const vendor = await vendorOfOrganization(db, organizationId, vendorId);
  const snap = await db.collection(SIGNALS_COLLECTION).doc(vendorId).get();
  const record = snap.exists ? snap.data() || {} : null;
  // A record under another organization's name is never shown.
  return toDetail(vendorId, vendor, record && str(record.organizationId) === organizationId ? record : null);
}

/**
 * An administrator sets, corrects or clears the website the checks look at.
 * '' goes back to the contact email's domain. Who set it and when is kept on
 * the record, which only the server can write.
 */
export async function setVendorWebsite(input: {
  db: Firestore;
  organizationId: string;
  actorId: string;
  vendorId: string;
  website: string;
  nowMs: number;
}): Promise<OutsideDetail> {
  const { db, organizationId, actorId, vendorId, nowMs } = input;
  const raw = input.website.trim();
  const manualDomain = raw === '' ? '' : normalizeHost(raw);
  if (manualDomain === null) {
    throw new VendorSignalsError(400, 'invalid_website', 'Enter the vendor’s public website, for example vendor.com.');
  }
  const nowIso = new Date(nowMs).toISOString();
  const vendorRef = db.collection('vendors').doc(vendorId);
  const ref = db.collection(SIGNALS_COLLECTION).doc(vendorId);
  return db.runTransaction(async (tx) => {
    const vendorSnap = await tx.get(vendorRef);
    const vendor = vendorSnap.exists ? vendorSnap.data() || {} : null;
    if (!vendor || str(vendor.organizationId) !== organizationId) {
      throw new VendorSignalsError(404, 'vendor_missing', 'Vendor not found.');
    }
    if (!vendorIsMonitored(vendor)) {
      throw new VendorSignalsError(409, 'vendor_archived', 'This vendor is no longer in the register.');
    }
    const snap = await tx.get(ref);
    const existing = snap.exists ? snap.data() || {} : null;
    const base = existing && str(existing.organizationId) === organizationId ? existing : stub(organizationId, vendorId, nowIso);
    const next: Data = {
      ...base,
      manualDomain,
      manualSetBy: actorId,
      manualSetAt: nowIso,
      // Due at once, and any running check for the old name loses its claim.
      nextCheckAt: nowIso,
      claimId: null,
      claimUntil: null,
      updatedAt: nowIso,
    };
    tx.set(ref, next);
    return toDetail(vendorId, vendor, next);
  });
}

/** The longest one vendor's check may take; must stay well under CLAIM_MS. */
export const CHECK_DEADLINE_MS = 60 * 1000;

const ALL_UNKNOWN: OutsideCheckResult[] = [
  { id: 'https', status: 'unknown', code: 'unreachable' },
  { id: 'cert_expiry', status: 'unknown', code: 'not_checked' },
  { id: 'hsts', status: 'unknown', code: 'not_checked' },
  { id: 'security_txt', status: 'unknown', code: 'not_checked' },
  { id: 'spf', status: 'unknown', code: 'lookup_failed' },
  { id: 'dmarc', status: 'unknown', code: 'lookup_failed' },
  { id: 'breach', status: 'unknown', code: 'list_unavailable' },
];

/** The checks, or "could not be checked" for all of them when they take too long. */
export function withDeadline(run: Promise<OutsideCheckResult[]>, ms: number): Promise<OutsideCheckResult[]> {
  return new Promise((resolve) => {
    const stop = setTimeout(() => resolve(ALL_UNKNOWN.map((c) => ({ ...c }))), ms);
    stop.unref?.();
    run.then(
      (results) => { clearTimeout(stop); resolve(results); },
      () => { clearTimeout(stop); resolve(ALL_UNKNOWN.map((c) => ({ ...c }))); },
    );
  });
}

/**
 * The website part starts nothing new this long before the end, so that the
 * last request, which stops itself, is over when the check ends.
 */
export const WEB_STOP_MARGIN_MS = REQUEST_HARD_STOP_MS + 3 * 1000;

/** Checks running in this server process at one time, worker and "Check now" together. */
export const MAX_CHECKS_IN_FLIGHT = 6;
/** Of those, how many "Check now" may use, so that the daily job always has room; and how many one workspace may use. */
export const MAX_MANUAL_IN_FLIGHT = 3;
export const MAX_MANUAL_PER_WORKSPACE = 2;
let checksInFlight = 0;
let manualInFlight = 0;
const manualByWorkspace = new Map<string, number>();

export type CheckOutcome = 'checked' | 'no_website' | 'removed' | 'busy' | 'full' | 'skipped' | 'too_soon' | 'superseded';

/**
 * Checks one vendor now. Safe to call from several server instances at once:
 * the record is claimed in a transaction, the requests run outside it, and the
 * result is only written if the claim is still ours.
 */
export async function checkVendor(input: {
  db: Firestore;
  vendorId: string;
  deps: CheckDeps;
  nowMs: number;
  /** Set by "Check now": the caller's organization, and a minimum gap since the last check. */
  manual?: { organizationId: string };
  /** The daily job's narrower scope, see `dailyOnlyWebsiteSet`. "Check now" ignores it. */
  onlyWebsiteSet?: boolean;
  random?: () => number;
  clock?: () => number;
}): Promise<CheckOutcome> {
  const workspace = input.manual?.organizationId;
  const ofWorkspace = workspace === undefined ? 0 : manualByWorkspace.get(workspace) ?? 0;
  if (checksInFlight >= MAX_CHECKS_IN_FLIGHT) return 'full';
  if (workspace !== undefined && (manualInFlight >= MAX_MANUAL_IN_FLIGHT || ofWorkspace >= MAX_MANUAL_PER_WORKSPACE)) return 'full';
  checksInFlight += 1;
  if (workspace !== undefined) {
    manualInFlight += 1;
    manualByWorkspace.set(workspace, ofWorkspace + 1);
  }
  try {
    return await checkVendorNow(input);
  } finally {
    checksInFlight -= 1;
    if (workspace !== undefined) {
      manualInFlight -= 1;
      const left = (manualByWorkspace.get(workspace) ?? 1) - 1;
      if (left > 0) manualByWorkspace.set(workspace, left);
      else manualByWorkspace.delete(workspace);
    }
  }
}

async function checkVendorNow(input: Parameters<typeof checkVendor>[0]): Promise<CheckOutcome> {
  const { db, vendorId, deps, nowMs, manual } = input;
  const clock = input.clock ?? Date.now;
  const random = input.random ?? Math.random;
  const ref = db.collection(SIGNALS_COLLECTION).doc(vendorId);
  const vendorRef = db.collection('vendors').doc(vendorId);
  const claimId = randomUUID();
  const nowIso = new Date(nowMs).toISOString();
  const nextIso = (fromMs: number) => new Date(fromMs + RECHECK_MS + Math.floor(random() * RECHECK_JITTER_MS)).toISOString();

  const claim = await db.runTransaction(async (tx) => {
    const [snap, vendorSnap] = await Promise.all([tx.get(ref), tx.get(vendorRef)]);
    const vendor = vendorSnap.exists ? vendorSnap.data() || {} : null;
    let record = snap.exists ? snap.data() || {} : null;
    if (manual) {
      if (!vendor || str(vendor.organizationId) !== manual.organizationId) {
        throw new VendorSignalsError(404, 'vendor_missing', 'Vendor not found.');
      }
      if (!vendorIsMonitored(vendor)) {
        throw new VendorSignalsError(409, 'vendor_archived', 'This vendor is no longer in the register.');
      }
      if (!record || str(record.organizationId) !== manual.organizationId) record = stub(manual.organizationId, vendorId, nowIso);
    }
    if (!record) return { outcome: 'removed' as const };
    // The vendor left the register, was deleted or moved: stop looking at it.
    if (!vendor || !vendorIsMonitored(vendor) || str(vendor.organizationId) !== str(record.organizationId)) {
      if (snap.exists) tx.delete(ref);
      return { outcome: 'removed' as const };
    }
    const claimUntil = Date.parse(str(record.claimUntil));
    if (Number.isFinite(claimUntil) && claimUntil > nowMs) return { outcome: 'busy' as const };
    const resolved = resolveVendorDomain({ manualDomain: record.manualDomain, contactEmail: vendor.primaryContactEmail });
    if (input.onlyWebsiteSet && !manual && resolved.source !== 'manual') {
      tx.update(ref, { nextCheckAt: nextIso(nowMs), updatedAt: nowIso });
      return { outcome: 'skipped' as const };
    }
    const sameDomain = str(record.domain) === resolved.domain;
    if (manual && sameDomain) {
      const last = Date.parse(str(record.checkedAt));
      if (Number.isFinite(last) && nowMs - last < MANUAL_CHECK_MIN_GAP_MS) return { outcome: 'too_soon' as const };
    }
    if (resolved.domain === '') {
      tx.set(ref, {
        ...record,
        domain: '',
        domainSource: 'none',
        checks: [],
        changes: [],
        checkedAt: null,
        nextCheckAt: nextIso(nowMs),
        claimId: null,
        claimUntil: null,
        updatedAt: nowIso,
      });
      return { outcome: 'no_website' as const };
    }
    tx.set(ref, { ...record, claimId, claimUntil: new Date(nowMs + CLAIM_MS).toISOString(), updatedAt: nowIso });
    return {
      outcome: 'claimed' as const,
      domain: resolved.domain,
      source: resolved.source,
      previous: sameDomain ? readChecks(record.checks) : [],
      previousChanges: sameDomain ? readChanges(record.changes) : [],
    };
  });
  if (claim.outcome !== 'claimed') return claim.outcome;

  // One check has a hard end well inside the claim, so a claim never runs out under a live check.
  const startedMs = Date.now();
  const fresh = await withDeadline(
    runOutsideChecks(claim.domain, deps, nowMs, {
      partMs: CHECK_DEADLINE_MS - 1000,
      stopAtMs: startedMs + CHECK_DEADLINE_MS - WEB_STOP_MARGIN_MS,
    }),
    CHECK_DEADLINE_MS,
  );
  const doneMs = Math.max(nowMs, clock());
  const doneIso = new Date(doneMs).toISOString();
  const checks = mergeWithPrevious(claim.previous, fresh, doneIso);
  const changes = [...diffChecks(claim.previous, fresh, doneIso), ...claim.previousChanges].slice(0, MAX_KEPT_CHANGES);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const record = snap.exists ? snap.data() || {} : null;
    // The website was changed, or the claim ran out and another check took over: this result is for nobody.
    if (!record || record.claimId !== claimId) return 'superseded' as const;
    tx.set(ref, {
      ...record,
      domain: claim.domain,
      domainSource: claim.source,
      checks,
      changes,
      checkedAt: doneIso,
      nextCheckAt: nextIso(doneMs),
      claimId: null,
      claimUntil: null,
      updatedAt: doneIso,
    });
    return 'checked' as const;
  });
}

let live: CheckDeps | null = null;

/**
 * For the local demo, which must never reach the internet: every lookup fails
 * at once, so every check comes back as "could not be checked". The local
 * guard blocks connections, but not name lookups, so they are cut off here.
 */
export function offlineCheckDeps(): CheckDeps {
  const offline = async (): Promise<never> => {
    throw Object.assign(new Error('offline'), { code: 'OUTSIDE_CHECKS_OFFLINE' });
  };
  return {
    resolve4: offline,
    resolveTxt: offline,
    rawGet: async () => ({ ok: false, failure: 'network' }),
    loadBreachCatalogue: async () => null,
  };
}

/** The real network, built once: one DNS resolver and one copy of the breach list for the whole process. */
export function liveCheckDeps(env: NodeJS.ProcessEnv = process.env): CheckDeps {
  if (env.GUARDENTRA_LOCAL_DEMO === '1') return offlineCheckDeps();
  if (live) return live;
  const resolver = makeResolver();
  live = {
    resolve4: (host) => resolver.resolve4(host),
    resolveTxt: (name) => resolver.resolveTxt(name),
    rawGet: makeRawHttpsGet(),
    loadBreachCatalogue: makeCatalogueLoader(fetch as unknown as FetchLike, USER_AGENT),
  };
  return live;
}
