const KEY_PREFIX = 'guardentra_overview_seen_at:';

/**
 * Returns when this person last opened the overview in this browser (ISO time, or
 * null on a first visit) and records now as the new time. Kept in the browser only:
 * nothing is written to the database.
 */
const thisPageLoad = new Map<string, string | null>();

export function readAndMarkOverviewVisit(uid: string, now: Date = new Date()): string | null {
  // The overview can load its data more than once per page load; every load must
  // compare against the same earlier visit, not against a moment ago.
  if (thisPageLoad.has(uid)) return thisPageLoad.get(uid) ?? null;
  let previous: string | null = null;
  try {
    const key = `${KEY_PREFIX}${uid}`;
    previous = localStorage.getItem(key);
    localStorage.setItem(key, now.toISOString());
  } catch {
    previous = null;
  }
  thisPageLoad.set(uid, previous);
  return previous;
}

/** Test hook: forget what this page load has seen. */
export function resetOverviewVisitForTests(): void {
  thisPageLoad.clear();
}
