/**
 * Public breach list for the outside checks (#472).
 *
 * Source: the breach catalogue of Have I Been Pwned, which is public, needs no
 * key, and is licensed CC BY 4.0. The screens name the source and link to it
 * wherever the result is shown.
 *
 * The whole catalogue is downloaded (a few hundred entries) and matched here.
 * No vendor name or domain is ever sent to the source: it cannot learn which
 * vendors our customers work with.
 */

export const BREACH_CATALOGUE_URL = 'https://haveibeenpwned.com/api/v3/breaches';
export const BREACH_SOURCE_NAME = 'Have I Been Pwned';
export const BREACH_SOURCE_LINK = 'https://haveibeenpwned.com/';

/** A fresh copy is fetched once a day. */
export const CATALOGUE_TTL_MS = 24 * 60 * 60 * 1000;
/** When the source cannot be reached, a copy this old still answers. */
export const CATALOGUE_STALE_MS = 7 * 24 * 60 * 60 * 1000;
/** After a failed download, wait before trying again. */
export const CATALOGUE_RETRY_MS = 30 * 60 * 1000;
export const CATALOGUE_FETCH_TIMEOUT_MS = 15_000;
export const CATALOGUE_MAX_BYTES = 12 * 1024 * 1024;
/** A breach this recent is an alert; an older one is a note. */
export const RECENT_BREACH_MONTHS = 24;

export interface BreachEntry {
  title: string;
  domain: string;
  /** YYYY-MM-DD, as published. */
  breachDate: string;
}

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, max) : '';

/**
 * Entries that say "this company's own systems were breached". Left out:
 * unverified and fabricated entries, spam lists, and collections gathered by
 * malware from many people's devices, which say nothing about the named site.
 */
export function parseCatalogue(raw: unknown): BreachEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: BreachEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const b = item as Record<string, unknown>;
    if (b.IsVerified !== true) continue;
    if (b.IsFabricated === true || b.IsSpamList === true || b.IsMalware === true || b.IsStealerLog === true) continue;
    const domain = text(b.Domain, 253).toLowerCase();
    const breachDate = text(b.BreachDate, 10);
    if (!domain || !/^\d{4}-\d{2}-\d{2}$/.test(breachDate)) continue;
    out.push({ title: text(b.Title, 80) || text(b.Name, 80) || domain, domain, breachDate });
  }
  return out;
}

/**
 * Breaches listed under exactly this name (with or without "www."), newest
 * first. Parent names are not matched: a vendor whose site sits under a shared
 * platform's name must not inherit a breach of that platform.
 */
export function breachesFor(domain: string, catalogue: readonly BreachEntry[]): BreachEntry[] {
  const bare = domain.startsWith('www.') ? domain.slice(4) : domain;
  const names = new Set([bare, `www.${bare}`]);
  return catalogue.filter((b) => names.has(b.domain)).sort((a, b) => b.breachDate.localeCompare(a.breachDate));
}

export function isRecentBreach(breachDate: string, nowMs: number): boolean {
  const at = Date.parse(`${breachDate}T00:00:00Z`);
  if (!Number.isFinite(at)) return false;
  const cutoff = new Date(nowMs);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - RECENT_BREACH_MONTHS);
  return at >= cutoff.getTime();
}

export type CatalogueLoader = (nowMs: number) => Promise<BreachEntry[] | null>;

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; redirect: 'error' },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

/**
 * A loader that keeps one copy in memory. Returns null only when there is no
 * usable copy at all; the check then says "could not be read", not "clean".
 */
export function makeCatalogueLoader(fetchImpl: FetchLike, userAgent: string): CatalogueLoader {
  let entries: BreachEntry[] | null = null;
  let fetchedAt = 0;
  let lastAttempt = 0;
  let inFlight: Promise<void> | null = null;

  const refresh = async (nowMs: number): Promise<void> => {
    lastAttempt = nowMs;
    const controller = new AbortController();
    const stop = setTimeout(() => controller.abort(), CATALOGUE_FETCH_TIMEOUT_MS);
    try {
      const res = await fetchImpl(BREACH_CATALOGUE_URL, {
        headers: { 'User-Agent': userAgent, Accept: 'application/json' },
        signal: controller.signal,
        redirect: 'error',
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const body = await res.text();
      if (body.length > CATALOGUE_MAX_BYTES) throw new Error('catalogue too large');
      const parsed = parseCatalogue(JSON.parse(body));
      // An empty list is a broken download, not "no breaches anywhere".
      if (parsed.length === 0) throw new Error('catalogue empty');
      entries = parsed;
      fetchedAt = nowMs;
    } catch (err) {
      console.warn('[outside-checks] breach list download failed', err instanceof Error ? err.message : 'error');
    } finally {
      clearTimeout(stop);
    }
  };

  return async (nowMs) => {
    const age = nowMs - fetchedAt;
    const outOfDate = !entries || age > CATALOGUE_TTL_MS;
    const mayTry = lastAttempt === 0 || nowMs - lastAttempt >= CATALOGUE_RETRY_MS;
    if (outOfDate && mayTry) {
      if (!inFlight) inFlight = refresh(nowMs).finally(() => { inFlight = null; });
      await inFlight;
    } else if (inFlight) {
      await inFlight;
    }
    if (entries && nowMs - fetchedAt <= CATALOGUE_STALE_MS) return entries;
    return null;
  };
}
