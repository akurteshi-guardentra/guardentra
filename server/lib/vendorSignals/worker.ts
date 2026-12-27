/**
 * Outside checks, the part that keeps them fresh between reviews (#472).
 *
 * Every few minutes the worker takes the vendors whose next check is due,
 * oldest first, and checks a small number of them. A vendor is looked at about
 * once a day. Records are created when a workspace opens its vendor list
 * (service.ts), so a workspace nobody uses is never scanned.
 *
 * Off unless VENDOR_SIGNALS_ENABLED is true: then no timer runs, nothing is
 * read and no request leaves the server.
 */
import { getAdminDb } from '../adminDb.ts';
import type { CheckDeps } from './checks.ts';
import { SIGNALS_COLLECTION, checkVendor, dailyOnlyWebsiteSet, liveCheckDeps, vendorSignalsEnabled, type CheckOutcome } from './service.ts';

/** Vendors checked per pass, and how many at the same moment. */
export const BATCH_SIZE = 12;
export const CONCURRENCY = 3;

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

function pollMs(): number {
  return Math.max(60_000, parseInt(process.env.VENDOR_SIGNALS_POLL_MS || '300000', 10) || 300_000);
}

type Db = ReturnType<typeof getAdminDb>;

export async function processVendorSignals(
  nowMs: number = Date.now(),
  options: { db?: Db; deps?: CheckDeps; enabled?: boolean; onlyWebsiteSet?: boolean; clock?: () => number } = {},
): Promise<number> {
  if (!(options.enabled ?? vendorSignalsEnabled())) return 0;
  // A slow pass (many sites that do not answer) must not pile up behind itself.
  if (running) return 0;
  running = true;
  try {
    const db = options.db ?? getAdminDb();
    const deps = options.deps ?? liveCheckDeps();
    // `nextCheckAt` is an ISO string: a string range on its single-field index, no composite index.
    const due = await db
      .collection(SIGNALS_COLLECTION)
      .where('nextCheckAt', '<=', new Date(nowMs).toISOString())
      .orderBy('nextCheckAt')
      .limit(BATCH_SIZE)
      .get();
    const onlyWebsiteSet = options.onlyWebsiteSet ?? dailyOnlyWebsiteSet();
    const ids = due.docs.map((d) => d.id);
    const clock = options.clock ?? Date.now;
    const startedMs = clock();
    let checked = 0;
    let next = 0;
    const one = async (): Promise<void> => {
      while (next < ids.length) {
        const vendorId = ids[next];
        next += 1;
        try {
          // The time this vendor is reached, not the time the pass began: a
          // claim made late in a slow pass must still last its full length.
          const reachedMs = Math.max(nowMs, nowMs + (clock() - startedMs));
          const outcome: CheckOutcome = await checkVendor({ db, vendorId, deps, nowMs: reachedMs, onlyWebsiteSet, clock: () => nowMs + (clock() - startedMs) });
          if (outcome === 'checked') checked += 1;
        } catch (err) {
          // One vendor must not stop the ones behind it. Ids only in the log, never a domain.
          console.warn(`[outside-checks] vendor ${vendorId} skipped (non-fatal)`, err instanceof Error ? err.name : 'error');
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, one));
    if (checked) console.log(`[outside-checks] checked ${checked} vendor(s)`);
    if (ids.length === BATCH_SIZE) console.log('[outside-checks] more vendors are due; they follow in the next pass');
    return checked;
  } catch (err) {
    console.warn('[outside-checks] pass failed (non-fatal)', err instanceof Error ? err.name : 'error');
    return 0;
  } finally {
    running = false;
  }
}

export function startVendorSignalsWorker(): void {
  if (!vendorSignalsEnabled()) {
    console.log('[outside-checks] disabled (set VENDOR_SIGNALS_ENABLED=true)');
    return;
  }
  if (timer) return;
  console.log(`[outside-checks] starting poll every ${pollMs()}ms${dailyOnlyWebsiteSet() ? ', only vendors with a website set' : ''}`);
  void processVendorSignals();
  timer = setInterval(() => void processVendorSignals(), pollMs());
  timer.unref?.();
}
