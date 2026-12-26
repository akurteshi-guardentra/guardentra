/**
 * Two people on one vendor link (#436 B8).
 *
 * A vendor's private link can be open in two browsers at once: the vendor
 * forwards the invitation, or uses "Ask a colleague" in the portal. Each
 * browser used to save the whole answer list on every change, so the second
 * save silently removed what the first person had typed.
 *
 * Two pure pieces fix that:
 *  - `draftFieldChanges`: a save writes only the questions this browser changed.
 *  - `mergeRemoteDraft`: answers saved elsewhere are taken in, except where
 *    this browser holds a change of its own that is not saved yet.
 *
 * No rule and no server route changes: the same portal session writes the same
 * four fields of the same assessment as before.
 */

export const DRAFT_MAP_NAMES = ['answers', 'comments', 'evidenceByQuestion', 'answerProposals'] as const;
export type DraftMapName = (typeof DRAFT_MAP_NAMES)[number];
export type DraftMaps = Record<DraftMapName, Record<string, unknown>>;

export type DraftFieldChange = {
  map: DraftMapName;
  key: string;
  /** `undefined` means: remove this entry from the stored map. */
  value: unknown;
};

const asMap = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** A complete set of maps from whatever was loaded (missing or odd values become empty maps). */
export function toDraftMaps(input: Partial<Record<DraftMapName, unknown>> | null | undefined): DraftMaps {
  return {
    answers: { ...asMap(input?.answers) },
    comments: { ...asMap(input?.comments) },
    evidenceByQuestion: { ...asMap(input?.evidenceByQuestion) },
    answerProposals: { ...asMap(input?.answerProposals) },
  };
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * What two values are compared by. The server sends the vendor a reduced copy
 * of each file row and each AI suggestion, so those are compared by what
 * identifies them, not by every field; otherwise a browser's own save would
 * look like somebody else's change.
 */
function comparable(map: DraftMapName, value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (Array.isArray(value) && value.length === 0) return '';
  if (map === 'evidenceByQuestion') {
    if (!Array.isArray(value)) return '';
    return stable(value.map((row) => {
      const item = asMap(row);
      return String(item.storagePath || item.fileName || '');
    }));
  }
  if (map === 'answerProposals') {
    const proposal = asMap(value);
    return stable([proposal.status ?? '', proposal.proposedAnswer ?? '']);
  }
  return stable(value);
}

export function sameDraftValue(map: DraftMapName, a: unknown, b: unknown): boolean {
  return comparable(map, a) === comparable(map, b);
}

/**
 * The entries this browser changed since `baseline` (what the server last had,
 * as far as this browser knows). Only these are written.
 */
export function draftFieldChanges(
  baseline: DraftMaps,
  next: DraftMaps,
  maps: readonly DraftMapName[] = DRAFT_MAP_NAMES,
): DraftFieldChange[] {
  const changes: DraftFieldChange[] = [];
  for (const map of maps) {
    const before = baseline[map] || {};
    const after = next[map] || {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!key) continue;
      if (sameDraftValue(map, before[key], after[key])) continue;
      changes.push({ map, key, value: Object.hasOwn(after, key) ? after[key] : undefined });
    }
  }
  return changes;
}

/** The baseline after `changes` were written. */
export function baselineAfterWrite(baseline: DraftMaps, changes: readonly DraftFieldChange[]): DraftMaps {
  const next = toDraftMaps(baseline);
  for (const change of changes) {
    if (change.value === undefined) delete next[change.map][change.key];
    else next[change.map][change.key] = change.value;
  }
  return next;
}

const fileRows = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const fileRowId = (row: unknown): string => {
  const item = asMap(row);
  return String(item.storagePath || item.fileName || '');
};

/**
 * One question's file list changed in both browsers. Starts from this
 * browser's list, drops what the other person removed, and adds what the
 * other person attached.
 */
function mergeFileRows(local: unknown, before: unknown, remote: unknown): { list: unknown[]; tookFromRemote: boolean } {
  const beforeIds = new Set(fileRows(before).map(fileRowId));
  const remoteIds = new Set(fileRows(remote).map(fileRowId));
  const localIds = new Set(fileRows(local).map(fileRowId));
  const kept = fileRows(local).filter((row) => {
    const id = fileRowId(row);
    return !(beforeIds.has(id) && !remoteIds.has(id));
  });
  const added = fileRows(remote).filter((row) => {
    const id = fileRowId(row);
    return id !== '' && !beforeIds.has(id) && !localIds.has(id);
  });
  return { list: [...kept, ...added], tookFromRemote: added.length > 0 || kept.length !== fileRows(local).length };
}

export type RemoteMergeResult = {
  /** What this browser should now show. */
  merged: DraftMaps;
  /** What the server has, for the next comparison. */
  baseline: DraftMaps;
  /** Questions whose answer, note or files came from somewhere else. */
  takenQuestionIds: string[];
  /** Questions changed in both places; this browser's version is kept and saved next. */
  keptQuestionIds: string[];
};

/**
 * Takes in what was saved elsewhere.
 *
 * Per entry: unchanged on the server -> keep ours. Changed on the server and
 * untouched here -> take theirs. Changed in both places -> keep ours (the
 * person at this screen sees it and it is saved with the next change).
 */
export function mergeRemoteDraft(input: {
  local: DraftMaps;
  baseline: DraftMaps;
  remote: DraftMaps;
  /**
   * Entries this browser is saving right now. The reply may or may not hold
   * that save yet, so they are left exactly as they are until a later check.
   */
  skip?: (map: DraftMapName, key: string) => boolean;
}): RemoteMergeResult {
  const merged = toDraftMaps(input.local);
  const baseline = toDraftMaps(input.baseline);
  const taken = new Set<string>();
  const kept = new Set<string>();
  for (const map of DRAFT_MAP_NAMES) {
    const local = input.local[map] || {};
    const before = input.baseline[map] || {};
    const remote = input.remote[map] || {};
    for (const key of new Set([...Object.keys(local), ...Object.keys(before), ...Object.keys(remote)])) {
      if (!key) continue;
      if (input.skip?.(map, key)) continue;
      if (sameDraftValue(map, remote[key], before[key])) continue;
      // The server holds something this browser has not seen.
      if (Object.hasOwn(remote, key)) baseline[map][key] = remote[key];
      else delete baseline[map][key];
      if (sameDraftValue(map, local[key], remote[key])) continue;
      if (sameDraftValue(map, local[key], before[key])) {
        if (Object.hasOwn(remote, key)) merged[map][key] = remote[key];
        else delete merged[map][key];
        taken.add(key);
      } else if (map === 'evidenceByQuestion') {
        // Both people changed the files of one question: neither list replaces
        // the other. Each person's added and removed files are both applied.
        const rows = mergeFileRows(local[key], before[key], remote[key]);
        merged[map][key] = rows.list;
        if (rows.tookFromRemote) taken.add(key);
        else kept.add(key);
      } else {
        kept.add(key);
      }
    }
  }
  return { merged, baseline, takenQuestionIds: [...taken], keptQuestionIds: [...kept] };
}
