// @vitest-environment node
/**
 * Activity history (GET /api/audit/activity): the readable, read-only view over
 * the audit trail. Covers access (same rule as verify/export), tenant scoping of
 * the query and of every looked-up name, the payload allow-list, paging and
 * cursor validation, and the "audit trail off" answer.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

const h = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  enabled: true,
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  rows: [] as Array<Record<string, unknown>>,
  failQuery: false,
}));

vi.mock('../../server/lib/adminDb.ts', () => ({
  getAdminDb: () => ({
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => {
          const data = h.docs.get(`${name}/${id}`);
          return { exists: Boolean(data), data: () => data };
        },
      }),
    }),
  }),
}));

vi.mock('../../server/lib/audit/pool.ts', () => ({
  isAuditSpineEnabled: () => h.enabled,
  getAuditPool: () => ({
    query: async (sql: string, params: unknown[]) => {
      h.queries.push({ sql, params });
      if (h.failQuery) throw new Error('connect ECONNREFUSED 10.0.0.5:5432');
      return { rows: h.rows };
    },
  }),
}));

vi.mock('../../server/lib/audit/emitIntent.ts', () => ({ emitAuditIntent: vi.fn() }));
vi.mock('../../server/lib/audit/verify.ts', () => ({
  verifyTenantChain: vi.fn(),
  auditVerifyHttpStatus: () => 200,
}));
vi.mock('../../server/lib/audit/export.ts', () => ({ exportTenantAudit: vi.fn() }));

import auditRoutes from '../../server/routes/audit.ts';
import {
  ACTIVITY_PAGE_DEFAULT,
  ACTIVITY_PAGE_MAX,
  activityDetail,
  clampActivityLimit,
  decodeActivityCursor,
  encodeActivityCursor,
} from '../../server/lib/audit/activity.ts';

const E1 = '11111111-1111-4111-8111-111111111111';
const E2 = '22222222-2222-4222-8222-222222222222';
const E3 = '33333333-3333-4333-8333-333333333333';

function row(overrides: Record<string, unknown> = {}) {
  return {
    event_id: E1,
    event_type: 'vendor.created',
    actor_id: 'u1',
    actor_type: 'user',
    object_type: 'vendor',
    object_id: 'v1',
    payload: {},
    at: '2026-12-20T10:00:00.000001Z',
    seq: '7',
    ...overrides,
  };
}

let server: Server;
let base: string;
let uidCounter = 0;

/** A fresh member per test so the router's rate limiter never bleeds across tests. */
function member(org = 'org-1') {
  uidCounter += 1;
  const uid = `member-${uidCounter}`;
  h.docs.set(`users/${uid}`, { organizationId: org, role: 'admin', displayName: 'Dana Reviewer' });
  return { 'x-test-uid': uid };
}

async function get(path: string, headers: Record<string, string>) {
  const res = await fetch(`${base}${path}`, { headers });
  return { status: res.status, body: (await res.json()) as any, headers: res.headers };
}

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => {
    const uid = req.header('x-test-uid');
    const portal = req.header('x-test-portal');
    if (uid) (req as any).user = { uid, ...(portal ? { portalAssessmentId: portal } : {}) };
    next();
  });
  app.use('/api/audit', auditRoutes);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  h.docs.clear();
  h.docs.set('users/u1', { organizationId: 'org-1', displayName: 'Ada Admin', email: 'ada@example.test' });
  h.docs.set('users/u-other', { organizationId: 'org-2', displayName: 'Other Org Person' });
  h.docs.set('vendors/v1', { organizationId: 'org-1', name: 'Acme Hosting' });
  h.docs.set('vendors/v-other', { organizationId: 'org-2', name: 'Secret Vendor Of Org 2' });
  h.docs.set('assessments/a1', { organizationId: 'org-1', vendorName: 'Acme Hosting' });
  h.enabled = true;
  h.queries = [];
  h.rows = [];
  h.failQuery = false;
});

describe('GET /api/audit/activity access', () => {
  it('answers 503 without touching the database when the audit trail is off', async () => {
    h.enabled = false;
    const res = await get('/api/audit/activity?tenantId=org-1', member());
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('audit_spine_disabled');
    expect(h.queries).toEqual([]);
  });

  it('refuses a member of another organization, a vendor portal session and a missing tenant', async () => {
    expect((await get('/api/audit/activity?tenantId=org-1', member('org-2'))).status).toBe(403);
    const portal = await get('/api/audit/activity?tenantId=org-1', { ...member(), 'x-test-portal': 'a1' });
    expect(portal.status).toBe(403);
    expect(portal.body.code).toBe('portal_audit_read_forbidden');
    expect((await get('/api/audit/activity', member())).status).toBe(400);
    expect(h.queries).toEqual([]);
  });

  it('refuses an unknown filter and a cursor it did not issue', async () => {
    expect((await get('/api/audit/activity?tenantId=org-1&filter=all', member())).status).toBe(400);
    expect((await get('/api/audit/activity?tenantId=org-1&filter=__proto__', member())).status).toBe(400);
    const forged = Buffer.from("2026-12-20T10:00:00.000001Z' OR 1=1 --|x").toString('base64url');
    expect((await get(`/api/audit/activity?tenantId=org-1&cursor=${forged}`, member())).status).toBe(400);
    const impossible = Buffer.from(`2026-99-99T10:00:00.000000Z|${E1}`).toString('base64url');
    expect((await get(`/api/audit/activity?tenantId=org-1&cursor=${impossible}`, member())).status).toBe(400);
    expect(h.queries).toEqual([]);
  });

  it('refuses a request with no signed-in user and a member with an unclaimed invite seat', async () => {
    expect((await get('/api/audit/activity?tenantId=org-1', {})).status).toBe(401);
    h.docs.set('users/pending', { organizationId: 'org-1', role: 'analyst', seatCountApplied: false });
    const res = await get('/api/audit/activity?tenantId=org-1', { 'x-test-uid': 'pending' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('seat_unclaimed');
    expect(h.queries).toEqual([]);
  });

  it('hides database errors from the caller', async () => {
    h.failQuery = true;
    const res = await get('/api/audit/activity?tenantId=org-1', member());
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
  });
});

describe('GET /api/audit/activity content', () => {
  it('queries only the caller tenant, newest first, and hides per-answer saves by default', async () => {
    h.rows = [row()];
    const res = await get('/api/audit/activity?tenantId=org-1', member());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const q = h.queries[0];
    expect(q.sql).toMatch(/WHERE e\.tenant_id = \$1/);
    expect(q.sql).toMatch(/ORDER BY e\.created_at DESC, e\.event_id DESC/);
    expect(q.params[0]).toBe('org-1');
    expect(q.params[1]).toEqual(['answer.saved', 'answer.proposed']);
    expect(q.params[q.params.length - 1]).toBe(ACTIVITY_PAGE_DEFAULT + 1);
  });

  it('passes a category as bound patterns and leaves "everything" unfiltered', async () => {
    await get('/api/audit/activity?tenantId=org-1&filter=decisions', member());
    expect(h.queries[0].sql).toMatch(/LIKE ANY\(\$2::text\[\]\)/);
    expect(h.queries[0].params[1]).toEqual(['decision.%', 'exception.%', 'standard_check.requirement_judged']);
    await get('/api/audit/activity?tenantId=org-1&filter=everything', member());
    expect(h.queries[1].params).toEqual(['org-1', ACTIVITY_PAGE_DEFAULT + 1]);
  });

  it('returns names for this organization only and never the raw payload', async () => {
    h.rows = [
      row({ payload: { vendorId: 'v1', sourceHash: 'abc', primaryContactPresent: true } }),
      row({
        event_id: E2,
        event_type: 'decision.finalized',
        actor_id: 'u-other',
        object_type: 'vendor',
        object_id: 'v-other',
        payload: { outcome: 'approved_with_conditions', hasNotes: true },
        seq: null,
      }),
      row({
        event_id: E3,
        event_type: 'evidence.uploaded',
        actor_id: 'portal-uid',
        actor_type: 'portal',
        object_type: 'assessment',
        object_id: 'a-gone',
        payload: { fileName: 'soc2.pdf', vendorName: 'Old Vendor' },
      }),
    ];
    const res = await get('/api/audit/activity?tenantId=org-1', member());
    expect(res.status).toBe(200);
    const [first, second, third] = res.body.items;
    expect(first).toEqual({
      eventId: E1,
      eventType: 'vendor.created',
      at: '2026-12-20T10:00:00.000001Z',
      actorType: 'user',
      actorName: 'Ada Admin',
      objectType: 'vendor',
      objectName: 'Acme Hosting',
      detail: {},
      sealed: true,
    });
    // Ids that belong to another organization resolve to no name at all.
    expect(second.actorName).toBeNull();
    expect(second.objectName).toBeNull();
    expect(second.detail).toEqual({ outcome: 'approved_with_conditions' });
    expect(second.sealed).toBe(false);
    // A portal actor is never looked up as a person; a removed record falls back to the tenant's own payload name.
    expect(third.actorName).toBeNull();
    expect(third.objectName).toBe('Old Vendor');
    expect(third.detail).toEqual({ fileName: 'soc2.pdf' });
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/Secret Vendor Of Org 2|Other Org Person|sourceHash|payload|u-other|portal-uid|v-other/);
    expect(res.body.nextCursor).toBeNull();
  });

  it('pages with a cursor built from the last row shown', async () => {
    h.rows = [row(), row({ event_id: E2, at: '2026-12-20T09:00:00.000002Z' }), row({ event_id: E3 })];
    const first = await get('/api/audit/activity?tenantId=org-1&limit=2', member());
    expect(first.body.items.map((i: any) => i.eventId)).toEqual([E1, E2]);
    expect(decodeActivityCursor(first.body.nextCursor)).toEqual({ at: '2026-12-20T09:00:00.000002Z', eventId: E2 });

    h.rows = [row({ event_id: E3 })];
    const second = await get(
      `/api/audit/activity?tenantId=org-1&limit=2&cursor=${first.body.nextCursor}`,
      member(),
    );
    expect(second.status).toBe(200);
    const q = h.queries[1];
    expect(q.sql).toMatch(/\(e\.created_at, e\.event_id\) < \(\$3::timestamptz, \$4::uuid\)/);
    expect(q.params.slice(2)).toEqual(['2026-12-20T09:00:00.000002Z', E2, 3]);
    expect(second.body.nextCursor).toBeNull();
  });
});

describe('activity helpers', () => {
  it('clamps the page size', () => {
    expect(clampActivityLimit(undefined)).toBe(ACTIVITY_PAGE_DEFAULT);
    expect(clampActivityLimit('0')).toBe(ACTIVITY_PAGE_DEFAULT);
    expect(clampActivityLimit('abc')).toBe(ACTIVITY_PAGE_DEFAULT);
    expect(clampActivityLimit('5000')).toBe(ACTIVITY_PAGE_MAX);
    expect(clampActivityLimit('10')).toBe(10);
  });

  it('round-trips its own cursor and rejects everything else', () => {
    const cursor = { at: '2026-12-20T10:00:00.123456Z', eventId: E1 };
    expect(decodeActivityCursor(encodeActivityCursor(cursor))).toEqual(cursor);
    for (const bad of ['', 'x', '%%%', Buffer.from(`2026-12-20|${E1}`).toString('base64url'),
      Buffer.from(`${cursor.at}|not-a-uuid`).toString('base64url'),
      Buffer.from(`${cursor.at}|${E1}|extra`).toString('base64url'), 'a'.repeat(300)]) {
      expect(decodeActivityCursor(bad)).toBeNull();
    }
  });

  it('keeps only short plain text from the allow-list', () => {
    expect(
      activityDetail({
        outcome: ' approved ',
        fileName: 'x'.repeat(500),
        format: 'pdf',
        residualRiskLevel: 'high',
        tier: { nested: true },
        token: 'secret',
        reasons: ['a'],
      }),
    ).toEqual({ outcome: 'approved', fileName: 'x'.repeat(120) });
    expect(activityDetail(null)).toEqual({});
    expect(activityDetail(['outcome'])).toEqual({});
  });
});
