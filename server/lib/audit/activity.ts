import { getAdminDb } from '../adminDb.ts';
import { getAuditPool } from './pool.ts';

/**
 * Readable activity history for one organization, newest first.
 *
 * Read-only view over the same `audit_events` rows that /verify and /export
 * use. It never returns the raw payload: only a short allow-list of plain
 * fields a person needs to understand the line ("which file", "what outcome").
 * Names are looked up in Firestore and returned only when the record belongs
 * to the same organization, so a stale or forged id can never reveal another
 * organization's vendor or person.
 */

export const ACTIVITY_PAGE_DEFAULT = 25;
export const ACTIVITY_PAGE_MAX = 100;

/** Filter name -> event_type patterns (SQL LIKE). `main` hides per-answer saves. */
export const ACTIVITY_FILTERS = {
  main: null,
  everything: null,
  vendors: ['vendor.%', 'triage.%'],
  assessments: ['assessment.%', 'answer.%', 'evidence.%'],
  decisions: ['decision.%', 'exception.%', 'standard_check.requirement_judged'],
  ai: ['ai_review.%', 'ai.%', 'standard_check.ai_drafted'],
  reports: ['report.%', 'audit.%'],
} as const satisfies Record<string, readonly string[] | null>;

export type ActivityFilter = keyof typeof ACTIVITY_FILTERS;

/** Event types left out of the default view: one row per saved answer drowns the rest. */
export const ACTIVITY_MAIN_HIDDEN = ['answer.saved', 'answer.proposed'] as const;

export function isActivityFilter(value: unknown): value is ActivityFilter {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ACTIVITY_FILTERS, value);
}

export interface ActivityCursor {
  at: string;
  eventId: string;
}

const CURSOR_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeActivityCursor(cursor: ActivityCursor): string {
  return Buffer.from(`${cursor.at}|${cursor.eventId}`, 'utf8').toString('base64url');
}

/** Returns null for anything that is not exactly a cursor this module issued. */
export function decodeActivityCursor(raw: string): ActivityCursor | null {
  if (!raw || raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  const text = Buffer.from(raw, 'base64url').toString('utf8');
  const [at, eventId, ...rest] = text.split('|');
  if (rest.length || !CURSOR_AT.test(at || '') || !UUID.test(eventId || '')) return null;
  // Shape alone lets "2026-99-99" through, which the database would reject.
  const parsed = new Date(at);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 19) !== at.slice(0, 19)) return null;
  return { at, eventId };
}

export function clampActivityLimit(raw: unknown): number {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n) || n < 1) return ACTIVITY_PAGE_DEFAULT;
  return Math.min(n, ACTIVITY_PAGE_MAX);
}

/** Payload fields that may be shown as plain text. Everything else stays in the export. */
const DETAIL_KEYS = ['outcome', 'decision', 'tier', 'triageTier', 'fileName', 'memberEmail', 'toRole', 'contactEmail', 'contactChange', 'impactLevel', 'validation', 'verdict', 'change'] as const;
export type ActivityDetail = Partial<Record<(typeof DETAIL_KEYS)[number], string>>;

export function activityDetail(payload: unknown): ActivityDetail {
  const out: ActivityDetail = {};
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return out;
  for (const key of DETAIL_KEYS) {
    const value = (payload as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.trim()) out[key] = value.trim().slice(0, 120);
  }
  return out;
}

export interface ActivityItem {
  eventId: string;
  eventType: string;
  /** When the event was written to the audit trail (normally seconds after the action). */
  at: string;
  actorType: string;
  /** Person's name, only for a current member of this organization. */
  actorName: string | null;
  objectType: string | null;
  /** Vendor name for a vendor or assessment of this organization. */
  objectName: string | null;
  detail: ActivityDetail;
  /**
   * True once the event has its link in the tamper-evident chain. The worker writes
   * the event and its link in one transaction, so this is normally always true; the
   * flag is kept so a row without a link is never shown as sealed.
   */
  sealed: boolean;
}

export interface ActivityPage {
  items: ActivityItem[];
  nextCursor: string | null;
}

interface ActivityRow {
  event_id: string;
  event_type: string;
  actor_id: string | null;
  actor_type: string;
  object_type: string | null;
  object_id: string | null;
  payload: unknown;
  at: string;
  seq: string | number | null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 160) : null;
}

type NameLookup = (collection: 'users' | 'vendors' | 'assessments', id: string) => Promise<string | null>;

/** One Firestore read per distinct id per page; ids of other organizations resolve to null. */
function tenantNameLookup(tenantId: string): NameLookup {
  const cache = new Map<string, Promise<string | null>>();
  return (collection, id) => {
    const key = `${collection}/${id}`;
    let hit = cache.get(key);
    if (!hit) {
      hit = (async () => {
        // Firestore ids cannot contain "/"; anything else is not a document id.
        if (!id || id.length > 200 || id.includes('/')) return null;
        try {
          const snap = await getAdminDb().collection(collection).doc(id).get();
          const data = snap.exists ? snap.data() || {} : null;
          if (!data || data.organizationId !== tenantId) return null;
          if (collection === 'users') return text(data.displayName) || text(data.email);
          if (collection === 'vendors') return text(data.name);
          return text(data.vendorName);
        } catch {
          return null;
        }
      })();
      cache.set(key, hit);
    }
    return hit;
  };
}

export async function listTenantActivity(
  tenantId: string,
  opts: { limit?: number; cursor?: ActivityCursor | null; filter?: ActivityFilter } = {},
): Promise<ActivityPage> {
  const db = getAuditPool();
  if (!db) throw new Error('Audit database unavailable');

  const limit = Math.min(Math.max(opts.limit ?? ACTIVITY_PAGE_DEFAULT, 1), ACTIVITY_PAGE_MAX);
  const filter: ActivityFilter = opts.filter ?? 'main';
  const params: unknown[] = [tenantId];
  const where = ['e.tenant_id = $1'];

  const patterns = ACTIVITY_FILTERS[filter];
  if (patterns) {
    params.push([...patterns]);
    where.push(`e.event_type LIKE ANY($${params.length}::text[])`);
  } else if (filter === 'main') {
    params.push([...ACTIVITY_MAIN_HIDDEN]);
    where.push(`NOT (e.event_type = ANY($${params.length}::text[]))`);
  }
  if (opts.cursor) {
    params.push(opts.cursor.at, opts.cursor.eventId);
    where.push(
      `(e.created_at, e.event_id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
    );
  }
  params.push(limit + 1);

  const { rows } = await db.query<ActivityRow>(
    `SELECT e.event_id, e.event_type, e.actor_id, e.actor_type, e.object_type, e.object_id,
            e.payload,
            to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
            c.seq
     FROM audit_events e
     LEFT JOIN audit_hash_chain c ON c.event_id = e.event_id
     WHERE ${where.join(' AND ')}
     ORDER BY e.created_at DESC, e.event_id DESC
     LIMIT $${params.length}`,
    params,
  );

  const page = rows.slice(0, limit);
  const lookup = tenantNameLookup(tenantId);
  const items = await Promise.all(
    page.map(async (row): Promise<ActivityItem> => {
      const payload = row.payload && typeof row.payload === 'object' ? (row.payload as Record<string, unknown>) : {};
      const actorName =
        row.actor_type === 'user' && row.actor_id ? await lookup('users', row.actor_id) : null;
      let objectName: string | null = null;
      if (row.object_id && row.object_type === 'vendor') objectName = await lookup('vendors', row.object_id);
      else if (row.object_id && row.object_type === 'assessment') {
        objectName = await lookup('assessments', row.object_id);
      }
      // The payload was written for this tenant, so its vendor name is safe to show
      // when the record itself is gone (for example an archived or deleted vendor).
      if (!objectName && (row.object_type === 'vendor' || row.object_type === 'assessment')) {
        objectName = text(payload.vendorName);
      }
      return {
        eventId: row.event_id,
        eventType: row.event_type,
        at: row.at,
        actorType: row.actor_type,
        actorName,
        objectType: row.object_type,
        objectName,
        detail: activityDetail(payload),
        sealed: row.seq != null,
      };
    }),
  );

  const last = page[page.length - 1];
  return {
    items,
    nextCursor:
      rows.length > limit && last ? encodeActivityCursor({ at: last.at, eventId: last.event_id }) : null,
  };
}
