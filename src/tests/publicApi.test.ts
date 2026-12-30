// @vitest-environment node
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  apiKeyRecordActive,
  apiKeySecretMatches,
  cleanApiKeyName,
  generateApiKey,
  hashApiKeySecret,
  parseApiKey,
  publicApiEnabled,
  type ApiKeyAdminStore,
} from '../../server/lib/publicApi/apiKeys';
import { authenticateApiKey, type ApiAuthDeps, type ApiCaller } from '../../server/lib/publicApi/apiAccess';
import {
  API_ASSESSMENT_FIELDS,
  API_VENDOR_FIELDS,
  apiAssessment,
  apiVendor,
  clampApiLimit,
  toApiPage,
  type ApiDataStore,
  type ApiListInput,
} from '../../server/lib/publicApi/resources';
import { createApiKeyAdminRouter, createPublicApiRouter } from '../../server/routes/publicApi';

type Data = Record<string, unknown>;
const NOW = new Date('2027-01-10T10:00:00.000Z');

describe('#529 the key itself', () => {
  it('is long, random, and only its hash and last four characters are kept', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.key).toMatch(/^gek_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/);
    expect(a.key).not.toBe(b.key);
    const parsed = parseApiKey(a.key)!;
    expect(parsed.keyId).toBe(a.keyId);
    expect(a.secretHash).toBe(hashApiKeySecret(a.keyId, parsed.secret));
    expect(a.secretHash).not.toContain(parsed.secret);
    expect(a.hint).toBe(parsed.secret.slice(-4));
    expect(apiKeySecretMatches(a.keyId, parsed.secret, a.secretHash)).toBe(true);
    expect(apiKeySecretMatches(a.keyId, parseApiKey(b.key)!.secret, a.secretHash)).toBe(false);
    // The hash is bound to the record id: a secret does not open another record that carries the same hash.
    expect(apiKeySecretMatches(b.keyId, parsed.secret, a.secretHash)).toBe(false);
  });

  it('refuses everything that is not exactly a key', () => {
    const { key } = generateApiKey();
    for (const bad of ['', 'gek_', key.slice(0, -1), `${key}x`, ` ${key}`, key.toUpperCase(), key.replace('gek_', 'xyz_'), 'x'.repeat(500), null, 5, {}, [key]]) {
      expect(parseApiKey(bad)).toBeNull();
    }
    for (const stored of [undefined, null, '', 'abc', 5, 'g'.repeat(64)]) {
      expect(apiKeySecretMatches('0'.repeat(32), 'x', stored)).toBe(false);
    }
  });

  it('a record works only when it is not revoked and not past its end date', () => {
    const ok = { revokedAt: null, expiresAt: '2027-06-01T00:00:00.000Z' };
    expect(apiKeyRecordActive(ok, NOW.getTime())).toBe(true);
    expect(apiKeyRecordActive({ ...ok, revokedAt: '2027-01-01T00:00:00.000Z' }, NOW.getTime())).toBe(false);
    expect(apiKeyRecordActive({ ...ok, revokedAt: '' }, NOW.getTime())).toBe(false);
    expect(apiKeyRecordActive({ ...ok, expiresAt: '2027-01-10T10:00:00.000Z' }, NOW.getTime())).toBe(false);
    for (const odd of [null, undefined, {}, { revokedAt: null }, { revokedAt: null, expiresAt: 'never' }, { revokedAt: null, expiresAt: 4102444800000 }]) {
      expect(apiKeyRecordActive(odd as Data, NOW.getTime())).toBe(false);
    }
  });

  it('switches: only an exact true turns anything on', () => {
    expect(publicApiEnabled({})).toBe(false);
    for (const v of ['1', 'yes', 'on', 'false', 'truee', '']) expect(publicApiEnabled({ PUBLIC_API_ENABLED: v })).toBe(false);
    expect(publicApiEnabled({ PUBLIC_API_ENABLED: ' TRUE ' })).toBe(true);
  });

  it('names: trimmed, one line, at most 60 characters', () => {
    expect(cleanApiKeyName('  Reporting\n system\u202e ')).toBe('Reporting system');
    expect(cleanApiKeyName('x'.repeat(60))).toHaveLength(60);
    for (const bad of ['', '   ', 'x'.repeat(61), 5, null, ['a']]) expect(cleanApiKeyName(bad)).toBe('');
  });
});

/* ------------------------------------------------------------------ */

function world() {
  const mk = (organizationId: string, createdBy: string, extra: Data = {}) => {
    const k = generateApiKey();
    return { ...k, record: { organizationId, createdBy, name: 'Key', hint: k.hint, secretHash: k.secretHash, createdAt: '2027-01-01T00:00:00.000Z', expiresAt: '2028-01-01T00:00:00.000Z', revokedAt: null, ...extra } as Data };
  };
  const keys = {
    customer: mk('cust1', 'custAdmin'),
    partner: mk('partner1', 'partnerAdmin'),
    other: mk('cust2', 'cust2Admin'),
  };
  const keyDocs = new Map<string, Data>(Object.values(keys).map((k) => [k.keyId, k.record]));
  const users = new Map<string, Data>(Object.entries({
    custAdmin: { organizationId: 'cust1', role: 'admin' },
    cust2Admin: { organizationId: 'cust2', role: 'admin' },
    partnerAdmin: { organizationId: 'partner1', role: 'admin' },
  }));
  const partnerApi = new Map<string, boolean>([['partner1', true]]);
  const access = new Map<string, boolean>(Object.entries({ cust1: true, cust2: true, partner1: true }));
  const memberships = new Map<string, Data>(Object.entries({
    partnerAdmin_client1: { uid: 'partnerAdmin', organizationId: 'client1', partnerOrgId: 'partner1', role: 'member', status: 'active' },
  }));
  const links = new Map<string, Data>(Object.entries({
    partner1_client1: { partnerOrgId: 'partner1', clientOrgId: 'client1', status: 'active' },
  }));
  const reads: string[] = [];
  const deps: ApiAuthDeps = {
    now: () => NOW,
    partnerEnabled: true,
    loadKey: async (id) => { reads.push(`key:${id}`); return keyDocs.get(id) || null; },
    loadUser: async (uid) => { reads.push(`user:${uid}`); return users.get(uid) || null; },
    loadApiAccess: async (org) => { reads.push(`access:${org}`); return access.get(org) as boolean; },
    loadPartnerApi: async (org) => { reads.push(`partnerApi:${org}`); return partnerApi.get(org) as boolean; },
    loadMembership: async (id) => { reads.push(`membership:${id}`); return memberships.get(id) || null; },
    loadPartnerLink: async (id) => { reads.push(`link:${id}`); return links.get(id) || null; },
  };
  const vendors: Record<string, Data> = {
    v1: { organizationId: 'cust1', name: 'Alpha', status: 'Active', criticality: 'High', primaryContactEmail: 'a@example.test', riskScore: 77 },
    v2: { organizationId: 'cust1', name: 'Beta', status: 'Active' },
    v3: { organizationId: 'cust1', name: 'Gamma', status: 'Archived' },
    w1: { organizationId: 'cust2', name: 'Other company vendor' },
    c1: { organizationId: 'client1', name: 'Client vendor' },
  };
  const assessments: Record<string, Data> = {
    a1: { organizationId: 'cust1', vendorId: 'v1', vendorName: 'Alpha', status: 'Completed', frameworks: ['iso27001'], decisionOutcome: 'approved', residualRiskLevel: 'Low', decidedAt: '2027-01-05T09:00:00.000Z', decisionNotes: 'private note', decidedByName: 'Ada', inviteEmail: 'v@example.test', answers: { q1: 'secret answer' } },
    a2: { organizationId: 'cust1', vendorId: 'v2', status: 'Sent', dueDate: '2027-02-01' },
    b1: { organizationId: 'cust2', vendorId: 'w1', status: 'Sent' },
    d1: { organizationId: 'client1', vendorId: 'c1', status: 'Under Review' },
  };
  const lists: ApiListInput[] = [];
  const list = (table: Record<string, Data>, input: ApiListInput) => {
    lists.push(input);
    return Object.entries(table)
      .filter(([id, row]) => row.organizationId === input.organizationId && (!input.vendorId || row.vendorId === input.vendorId) && id > input.after)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .slice(0, input.limit)
      .map(([id, data]) => ({ id, data }));
  };
  const data: ApiDataStore = {
    listVendors: async (input) => list(vendors, input),
    listAssessments: async (input) => list(assessments, input),
    getVendor: async (id) => vendors[id] || null,
    getAssessment: async (id) => assessments[id] || null,
    getOrganizationName: async (org) => ({ cust1: 'Customer One', client1: 'Client One' } as Record<string, string>)[org] || null,
  };
  const used: Array<{ keyId: string; tenant: string; via: string }> = [];
  const recordUse = async (caller: ApiCaller) => {
    used.push({ keyId: caller.keyId, tenant: caller.workspace.organizationId, via: caller.workspace.via });
  };
  return { keys, keyDocs, users, access, partnerApi, memberships, links, reads, deps, data, lists, used, recordUse };
}

describe('#529 who a key is', () => {
  it('a working key acts as its creator in the creator\'s workspace', async () => {
    const w = world();
    const r = await authenticateApiKey(w.keys.customer.key, '', w.deps);
    expect(r).toEqual({ ok: true, caller: { keyId: w.keys.customer.keyId, uid: 'custAdmin', workspace: { via: 'home', organizationId: 'cust1', role: 'admin', homeOrganizationId: 'cust1' } } });
  });

  it('every key that does not work gets the same answer, and nothing past the key record is read', async () => {
    const w = world();
    const good = w.keys.customer;
    const wrongSecret = `gek_${good.keyId}_${parseApiKey(generateApiKey().key)!.secret}`;
    w.keyDocs.set(w.keys.other.keyId, { ...w.keys.other.record, revokedAt: '2027-01-02T00:00:00.000Z' });
    const expired = generateApiKey();
    w.keyDocs.set(expired.keyId, { ...good.record, secretHash: expired.secretHash, expiresAt: '2027-01-09T00:00:00.000Z' });
    const noOwner = generateApiKey();
    w.keyDocs.set(noOwner.keyId, { ...good.record, secretHash: noOwner.secretHash, createdBy: '' });
    for (const presented of ['', 'nonsense', wrongSecret, generateApiKey().key, w.keys.other.key, expired.key, noOwner.key]) {
      w.reads.length = 0;
      const r = await authenticateApiKey(presented, '', w.deps);
      expect(r).toEqual({ ok: false, refusal: { status: 401, code: 'invalid_api_key', error: 'Invalid API key.' } });
      expect(w.reads.filter((x) => !x.startsWith('key:'))).toEqual([]);
    }
  });

  it('stops when the plan of the key\'s workspace does not include the API (only an exact true counts)', async () => {
    const w = world();
    for (const value of [undefined, false, 'true', 1, {}]) {
      if (value !== undefined) w.access.set('cust1', value as boolean); else w.access.delete('cust1');
      const r = await authenticateApiKey(w.keys.customer.key, '', w.deps);
      expect(r).toMatchObject({ ok: false, refusal: { status: 403, code: 'plan_feature_required' } });
    }
  });

  it('stops when its creator is removed, demoted, moved to another workspace or has an unclaimed seat', async () => {
    const w = world();
    for (const user of [null, { organizationId: 'cust1', role: 'member' }, { organizationId: 'cust2', role: 'admin' }, { organizationId: 'cust1', role: 'admin', seatCountApplied: false }, { role: 'admin' }]) {
      if (user) w.users.set('custAdmin', user); else w.users.delete('custAdmin');
      const r = await authenticateApiKey(w.keys.customer.key, '', w.deps);
      expect(r).toMatchObject({ ok: false, refusal: { status: 403, code: 'key_owner_inactive' } });
    }
  });

  it('a customer key cannot name another workspace', async () => {
    const w = world();
    for (const other of ['cust2', 'client1', 'partner1']) {
      const r = await authenticateApiKey(w.keys.customer.key, other, w.deps);
      expect(r).toMatchObject({ ok: false, refusal: { status: 403, code: 'workspace_access_denied' } });
    }
  });

  it('a partner key reads a client only through its creator\'s assignment and the client\'s link', async () => {
    const w = world();
    const ok = await authenticateApiKey(w.keys.partner.key, 'client1', w.deps);
    expect(ok).toMatchObject({ ok: true, caller: { uid: 'partnerAdmin', workspace: { via: 'partner', organizationId: 'client1', partnerOrgId: 'partner1', role: 'member' } } });
    // No assignment for another client.
    expect(await authenticateApiKey(w.keys.partner.key, 'cust1', w.deps)).toMatchObject({ ok: false, refusal: { status: 403 } });

    // A partner without the Elite partner plan reads its own workspace, not a client's.
    for (const value of [false, undefined, 'true']) {
      if (value === undefined) w.partnerApi.delete('partner1'); else w.partnerApi.set('partner1', value as boolean);
      expect(await authenticateApiKey(w.keys.partner.key, 'client1', w.deps)).toMatchObject({ ok: false, refusal: { status: 403, code: 'plan_feature_required' } });
      expect(await authenticateApiKey(w.keys.partner.key, '', w.deps)).toMatchObject({ ok: true, caller: { workspace: { via: 'home' } } });
    }
    w.partnerApi.set('partner1', true);

    // The assignment ends.
    w.memberships.set('partnerAdmin_client1', { ...w.memberships.get('partnerAdmin_client1')!, status: 'removed' });
    expect(await authenticateApiKey(w.keys.partner.key, 'client1', w.deps)).toMatchObject({ ok: false, refusal: { status: 403, code: 'workspace_access_denied' } });
    w.memberships.set('partnerAdmin_client1', { ...w.memberships.get('partnerAdmin_client1')!, status: 'active' });

    // The client removes the partner.
    w.links.set('partner1_client1', { ...w.links.get('partner1_client1')!, status: 'removed' });
    expect(await authenticateApiKey(w.keys.partner.key, 'client1', w.deps)).toMatchObject({ ok: false, refusal: { status: 403 } });
    w.links.set('partner1_client1', { ...w.links.get('partner1_client1')!, status: 'active' });

    // Partner workspaces switched off for the deployment.
    expect(await authenticateApiKey(w.keys.partner.key, 'client1', { ...w.deps, partnerEnabled: false })).toMatchObject({ ok: false, refusal: { status: 403 } });
    // Its own workspace still works.
    expect(await authenticateApiKey(w.keys.partner.key, '', { ...w.deps, partnerEnabled: false })).toMatchObject({ ok: true });
  });

  it('a failed read refuses: it never resolves to access', async () => {
    const w = world();
    const boom = async () => { throw new Error('database down'); };
    await expect(authenticateApiKey(w.keys.customer.key, '', { ...w.deps, loadKey: boom })).rejects.toThrow();
    await expect(authenticateApiKey(w.keys.customer.key, '', { ...w.deps, loadApiAccess: boom })).rejects.toThrow();
    await expect(authenticateApiKey(w.keys.customer.key, '', { ...w.deps, loadUser: boom })).rejects.toThrow();
    await expect(authenticateApiKey(w.keys.partner.key, 'client1', { ...w.deps, loadPartnerLink: boom })).rejects.toThrow();
  });
});

describe('#529 what is returned', () => {
  it('a vendor: the listed fields only, odd values left out', () => {
    expect(apiVendor('v1', { name: ' Alpha ', category: 'Cloud', criticality: 'High', status: 'Active', residualRiskLevel: 'Low', finalRating: 'Extreme', nextReviewAt: '2027-03-01', createdAt: 5, primaryContactEmail: 'a@example.test', primaryContactName: 'Ann', ownerName: 'Bo', riskScore: 77, briefing: 'text', attachments: [{ storagePath: 'x' }], organizationId: 'cust1' })).toEqual({
      id: 'v1', name: 'Alpha', category: 'Cloud', criticality: 'High', status: 'Active', residualRiskLevel: 'Low', impactLevel: null, finalRating: null, nextReviewAt: '2027-03-01', lastAssessmentAt: null, createdAt: null, updatedAt: null,
    });
  });

  it('an assessment: the decision without notes or names; no answers, files or addresses', () => {
    const out = apiAssessment('a1', { vendorId: 'v1', vendorName: 'Alpha', status: 'Completed', frameworks: ['iso27001', 'Bad Value', 7], dueAt: '2027-02-01T00:00:00.000Z', progressPct: 140, decisionOutcome: 'conditional', residualRiskLevel: 'Medium', approvalBasis: 'answers_only', decidedAt: '2027-01-05T09:00:00.000Z', remediationDueAt: '2027-03-01', decisionNotes: 'private', decidedBy: 'u1', decidedByName: 'Ada', remediationOwner: 'Bo', inviteEmail: 'v@example.test', answers: { q: 'a' }, evidenceByQuestion: { q: [] } });
    expect(out).toEqual({
      id: 'a1', vendorId: 'v1', vendorName: 'Alpha', frameworks: ['iso27001'], status: 'Completed', dueDate: '2027-02-01T00:00:00.000Z', progressPct: 100, createdAt: null, sentAt: null, completedAt: null,
      decision: { outcome: 'conditional', basis: 'answers_only', decidedAt: '2027-01-05T09:00:00.000Z', remediationDueAt: '2027-03-01' },
    });
    expect(JSON.stringify(out)).not.toMatch(/private|Ada|Bo|example\.test|"q"/);
    expect(apiAssessment('a2', { status: 'Sent', decisionOutcome: 'maybe', residualRiskLevel: 'High' }).decision).toBeNull();
    // The residual risk level of a decision is kept apart from the assessment record and is not asked for.
    expect(API_ASSESSMENT_FIELDS).not.toContain('residualRiskLevel');
    expect(JSON.stringify(out)).not.toContain('residualRiskLevel');
  });

  it('the database is asked for the listed fields only: no contact, note, answer or file field', () => {
    const all = [...API_VENDOR_FIELDS, ...API_ASSESSMENT_FIELDS].join(' ');
    expect(all).not.toMatch(/email|contact|notes|answers|evidence|attachment|owner|score|decidedBy|briefing/i);
  });

  it('pages: default 50, at most 100, a cursor only when more rows exist', () => {
    expect([undefined, '', '0', '-3', 'abc', '7', '100', '101', '1e9'].map(clampApiLimit)).toEqual([50, 50, 50, 50, 50, 7, 100, 100, 1]);
    const rows = ['a', 'b', 'c'].map((id) => ({ id, data: {} }));
    expect(toApiPage(rows, 2, (id) => id)).toEqual({ data: ['a', 'b'], nextCursor: 'b' });
    expect(toApiPage(rows, 3, (id) => id)).toEqual({ data: ['a', 'b', 'c'], nextCursor: null });
    expect(toApiPage([], 3, (id) => id)).toEqual({ data: [], nextCursor: null });
  });
});

/* ------------------------------------------------------------------ */

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

async function serve(router: express.Router, mount: string) {
  const app = express();
  app.use(express.json());
  app.use(mount, router);
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${mount}`;
  return async (path: string, init: { key?: string; workspace?: string; method?: string; body?: unknown } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method: init.method || 'GET',
      headers: {
        ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
        ...(init.workspace ? { 'X-Guardentra-Workspace': init.workspace } : {}),
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any, headers: res.headers };
  };
}

function api(w: ReturnType<typeof world>, extra: Parameters<typeof createPublicApiRouter>[0] = {}) {
  return serve(createPublicApiRouter({ enabled: () => true, auth: () => w.deps, data: () => w.data, recordUse: w.recordUse, now: () => NOW, ...extra }), '/api/v1');
}

describe('#529 /api/v1', () => {
  it('switched off: every path answers 404 before any key or database work', async () => {
    const w = world();
    const call = await api(w, { enabled: () => false });
    for (const path of ['/workspace', '/vendors', '/vendors/v1', '/assessments', '/assessments/a1', '/anything']) {
      expect((await call(path, { key: w.keys.customer.key })).status).toBe(404);
    }
    expect((await call('/vendors', { key: w.keys.customer.key, method: 'POST', body: {} })).status).toBe(404);
    expect(w.reads).toEqual([]);
    expect(w.used).toEqual([]);
  });

  it('no key or a bad key: 401, nothing read from the data, nothing journalled', async () => {
    const w = world();
    const call = await api(w);
    for (const key of [undefined, 'nonsense', generateApiKey().key]) {
      const r = await call('/vendors', { key });
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: 'Invalid API key.', code: 'invalid_api_key' });
      expect(r.headers.get('www-authenticate')).toBe('Bearer');
    }
    expect(w.lists).toEqual([]);
    expect(w.used).toEqual([]);
  });

  it('lists the caller\'s own vendors, page by page, and never another workspace\'s', async () => {
    const w = world();
    const call = await api(w);
    const first = await call('/vendors?limit=2', { key: w.keys.customer.key });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(first.body.data.map((v: Data) => v.name)).toEqual(['Alpha', 'Beta']);
    expect(first.body.nextCursor).toBe('v2');
    expect(JSON.stringify(first.body)).not.toMatch(/example\.test|riskScore|77/);
    const second = await call('/vendors?limit=2&cursor=v2', { key: w.keys.customer.key });
    expect(second.body).toMatchObject({ data: [{ id: 'v3', name: 'Gamma', status: 'Archived' }], nextCursor: null });
    // Every database read was bound to the caller's workspace.
    expect(new Set(w.lists.map((l) => l.organizationId))).toEqual(new Set(['cust1']));
  });

  it('one record of another workspace is answered like one that does not exist', async () => {
    const w = world();
    const call = await api(w);
    const missing = await call('/vendors/nope', { key: w.keys.customer.key });
    for (const path of ['/vendors/w1', '/vendors/c1', '/assessments/b1', '/assessments/d1']) {
      const r = await call(path, { key: w.keys.customer.key });
      expect(r.status).toBe(404);
      expect(r.body).toEqual(missing.body);
    }
    expect((await call('/vendors/v1', { key: w.keys.customer.key })).body).toMatchObject({ id: 'v1', name: 'Alpha' });
    expect((await call('/vendors/..%2Fusers', { key: w.keys.customer.key })).status).toBe(404);
  });

  it('assessments carry the recorded decision; a vendor filter narrows the list', async () => {
    const w = world();
    const call = await api(w);
    const all = await call('/assessments', { key: w.keys.customer.key });
    expect(all.body.data.map((a: Data) => a.id)).toEqual(['a1', 'a2']);
    expect(all.body.data[0].decision).toEqual({ outcome: 'approved', basis: null, decidedAt: '2027-01-05T09:00:00.000Z', remediationDueAt: null });
    expect(all.body.data[1].decision).toBeNull();
    expect(JSON.stringify(all.body)).not.toMatch(/private note|Ada|secret answer|example\.test/);
    expect((await call('/assessments?vendorId=v2', { key: w.keys.customer.key })).body.data.map((a: Data) => a.id)).toEqual(['a2']);
    expect((await call('/assessments/a1', { key: w.keys.customer.key })).body.decision.outcome).toBe('approved');
    for (const bad of ['/assessments?vendorId=a/b', '/assessments?cursor=%2F', '/vendors?cursor=a.b', '/vendors?cursor=x&cursor=y']) {
      expect((await call(bad, { key: w.keys.customer.key })).status).toBe(400);
    }
  });

  it('a partner key reads an assigned client with the workspace header, and the use is journalled for that client', async () => {
    const w = world();
    const call = await api(w);
    const own = await call('/workspace', { key: w.keys.partner.key });
    expect(own.body).toEqual({ id: 'partner1', name: null, access: 'own' });
    const client = await call('/workspace', { key: w.keys.partner.key, workspace: 'client1' });
    expect(client.body).toEqual({ id: 'client1', name: 'Client One', access: 'partner' });
    expect((await call('/vendors', { key: w.keys.partner.key, workspace: 'client1' })).body.data.map((v: Data) => v.id)).toEqual(['c1']);
    expect((await call('/vendors/v1', { key: w.keys.partner.key, workspace: 'client1' })).status).toBe(404);
    expect(w.used.filter((u) => u.via === 'partner').every((u) => u.tenant === 'client1')).toBe(true);
    expect(w.used.some((u) => u.tenant === 'client1')).toBe(true);

    // Not assigned: refused, with no data read and nothing journalled for that workspace.
    const before = w.lists.length;
    const refused = await call('/vendors', { key: w.keys.partner.key, workspace: 'cust1' });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('workspace_access_denied');
    expect(w.lists.length).toBe(before);
    expect(w.used.some((u) => u.tenant === 'cust1')).toBe(false);
    // A header that is not a plain id is refused, never guessed at.
    expect((await call('/vendors', { key: w.keys.partner.key, workspace: 'a/b' })).status).toBe(400);
  });

  it('a request that is refused for its own shape is not journalled as a read', async () => {
    const w = world();
    const call = await api(w);
    for (const path of ['/vendors?cursor=a.b', '/assessments?vendorId=a/b', '/vendors/__name__', '/assessments/__x__', '/vendors/a.b', '/nothing-here']) {
      expect([400, 404]).toContain((await call(path, { key: w.keys.customer.key })).status);
    }
    expect(w.used).toEqual([]);
    expect(w.lists).toEqual([]);
    expect((await call('/vendors?cursor=__name__', { key: w.keys.customer.key })).status).toBe(400);
  });

  it('every answered request of a working key leaves one log line, without the key', async () => {
    const w = world();
    const lines: Data[] = [];
    const call = await api(w, { log: (entry) => lines.push(entry) });
    await call('/vendors/v1?x=secret-looking', { key: w.keys.customer.key });
    await call('/vendors/w1', { key: w.keys.customer.key });
    await call('/assessments', { key: w.keys.partner.key, workspace: 'client1' });
    await call('/vendors', { key: generateApiKey().key });
    await new Promise((done) => setTimeout(done, 20));
    expect(lines.map((l) => [l.keyId, l.workspace, l.via, l.route, l.status])).toEqual([
      [w.keys.customer.keyId, 'cust1', 'home', '/vendors/:id', 200],
      [w.keys.customer.keyId, 'cust1', 'home', '/vendors/:id', 404],
      [w.keys.partner.keyId, 'client1', 'partner', '/assessments', 200],
    ]);
    expect(lines.every((l) => typeof l.address === 'string')).toBe(true);
    const all = JSON.stringify(lines);
    for (const k of Object.values(w.keys)) expect(all).not.toContain(parseApiKey(k.key)!.secret);
    expect(all).not.toMatch(/secret-looking|v1|w1/);
  });

  it('no journal entry, no data', async () => {
    const w = world();
    const call = await api(w, { recordUse: async () => { throw new Error('journal down'); } });
    const r = await call('/vendors', { key: w.keys.customer.key });
    expect(r.status).toBe(503);
    expect(r.body.data).toBeUndefined();
    expect(w.lists).toEqual([]);
  });

  it('a failed key check answers 503, never data', async () => {
    const w = world();
    const call = await api(w, { auth: () => ({ ...w.deps, loadUser: async () => { throw new Error('down'); } }) });
    expect((await call('/vendors', { key: w.keys.customer.key })).status).toBe(503);
    expect(w.lists).toEqual([]);
  });

  it('read only: anything but GET is refused, with or without a key', async () => {
    const w = world();
    const call = await api(w);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await call('/vendors/v1', { key: w.keys.customer.key, method, body: { name: 'x' } })).status).toBe(405);
    }
    expect(w.reads).toEqual([]);
  });

  it('limits: per key, and per address before any key is looked at', async () => {
    const w = world();
    const perKey = await api(w, { perKeyPerMinute: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await perKey('/workspace', { key: w.keys.customer.key })).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    // Another key has its own count.
    expect((await perKey('/workspace', { key: w.keys.partner.key })).status).toBe(200);

    const w2 = world();
    const perAddress = await api(w2, { perAddressPerMinute: 2 });
    const tries: number[] = [];
    for (let i = 0; i < 4; i += 1) tries.push((await perAddress('/workspace', { key: generateApiKey().key })).status);
    expect(tries).toEqual([401, 401, 429, 429]);
    expect(w2.reads.filter((x) => x.startsWith('key:'))).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ */

describe('#529 /api/org/api-keys', () => {
  /** Signed in two minutes before NOW. */
  const FRESH = NOW.getTime() / 1000 - 120;
  function admin(extra: Partial<ApiKeyAdminStore> = {}, options: { enabled?: boolean; principal?: Data | null } = {}) {
    const calls: Array<[string, Data]> = [];
    const store: ApiKeyAdminStore = {
      list: async (input) => { calls.push(['list', input]); return { outcome: 'ok', keys: [], maxActive: 5, canCreate: true }; },
      create: async (input) => { calls.push(['create', input]); return { outcome: 'created', key: 'gek_shown_once', view: { id: 'k1', name: input.name, hint: 'abcd', createdAt: input.at, expiresAt: input.at, revokedAt: null, lastUsedOn: null, mine: true, active: true, creatorActive: true } }; },
      revoke: async (input) => { calls.push(['revoke', input]); return { outcome: 'revoked' }; },
      ...extra,
    };
    const principal = options.principal === undefined ? { uid: 'u1', email_verified: true, auth_time: FRESH } : options.principal;
    const router = createApiKeyAdminRouter({
      enabled: () => options.enabled !== false,
      verifyIdToken: async (token) => {
        if (token !== 'good' || !principal) throw new Error('bad token');
        return principal;
      },
      store,
      now: () => NOW,
    });
    return { calls, call: serve(router, '/api/org/api-keys') };
  }
  const KEY_ID = 'a'.repeat(32);

  it('switched off: 404 for every route, before any token is checked', async () => {
    const { calls, call } = admin({}, { enabled: false });
    const c = await call;
    expect((await c('/', { key: 'good' })).status).toBe(404);
    expect((await c('/', { key: 'good', method: 'POST', body: { name: 'x' } })).status).toBe(404);
    expect((await c('/revoke', { key: 'good', method: 'POST', body: { keyId: KEY_ID } })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('needs a signed-in person; a vendor portal session learns nothing', async () => {
    const c = await admin().call;
    expect((await c('/')).status).toBe(401);
    expect((await c('/', { key: 'bad' })).status).toBe(401);
    const portal = admin({}, { principal: { uid: 'p1', portalAssessmentId: 'a1', email_verified: true } });
    expect((await (await portal.call)('/', { key: 'good' })).status).toBe(404);
    expect(portal.calls).toEqual([]);
  });

  it('creates a key for the signed-in person and shows it once', async () => {
    const { calls, call } = admin();
    const c = await call;
    const r = await c('/', { key: 'good', method: 'POST', body: { name: '  Reporting system ', organizationId: 'someone-else', createdBy: 'someone-else' } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ key: 'gek_shown_once', record: { id: 'k1', name: 'Reporting system' } });
    // Workspace and person come from the session, never from the request.
    expect(calls).toEqual([['create', { actorUid: 'u1', name: 'Reporting system', at: NOW.toISOString() }]]);
  });

  it('refuses a person whose email address is not confirmed, a bad name, and too many keys', async () => {
    const unverified = admin({}, { principal: { uid: 'u1', email_verified: false, auth_time: FRESH } });
    const r1 = await (await unverified.call)('/', { key: 'good', method: 'POST', body: { name: 'x' } });
    expect([r1.status, r1.body.code]).toEqual([403, 'email_unverified']);
    expect(unverified.calls).toEqual([]);

    const plain = admin();
    for (const name of ['', '   ', 'x'.repeat(61), 5, null]) {
      expect((await (await plain.call)('/', { key: 'good', method: 'POST', body: { name } })).status).toBe(400);
    }
    expect(plain.calls).toEqual([]);

    const full = admin({ create: async () => ({ outcome: 'too_many' }) });
    const r3 = await (await full.call)('/', { key: 'good', method: 'POST', body: { name: 'x' } });
    expect([r3.status, r3.body.code]).toEqual([409, 'too_many']);
  });

  it('a key is created only shortly after signing in: an old, missing or odd sign-in time is refused', async () => {
    const at = (auth_time: unknown) => admin({}, { principal: { uid: 'u1', email_verified: true, auth_time } });
    for (const old of [NOW.getTime() / 1000 - 16 * 60, 0, undefined, '1799575080', NOW.getTime() / 1000 + 3600]) {
      const a = at(old);
      const r = await (await a.call)('/', { key: 'good', method: 'POST', body: { name: 'x' } });
      expect([r.status, r.body.code]).toEqual([403, 'recent_sign_in_required']);
      expect(a.calls).toEqual([]);
    }
    const ok = at(NOW.getTime() / 1000 - 14 * 60);
    expect((await (await ok.call)('/', { key: 'good', method: 'POST', body: { name: 'x' } })).status).toBe(201);
    // Listing and revoking need no fresh sign-in: closing a key must never be made harder.
    const old = at(NOW.getTime() / 1000 - 86_400);
    const oc = await old.call;
    expect((await oc('/', { key: 'good' })).status).toBe(200);
    expect((await oc('/revoke', { key: 'good', method: 'POST', body: { keyId: KEY_ID } })).status).toBe(200);
  });

  it('passes on the store\'s refusals', async () => {
    const notAdmin = admin({ list: async () => ({ outcome: 'not_admin' }), create: async () => ({ outcome: 'not_admin' }), revoke: async () => ({ outcome: 'not_admin' }) });
    const c = await notAdmin.call;
    expect((await c('/', { key: 'good' })).body.code).toBe('not_admin');
    expect((await c('/', { key: 'good', method: 'POST', body: { name: 'x' } })).status).toBe(403);
    expect((await c('/revoke', { key: 'good', method: 'POST', body: { keyId: KEY_ID } })).status).toBe(403);
    const noPlan = admin({ list: async () => ({ outcome: 'ok', keys: [], maxActive: 5, canCreate: false }), create: async () => ({ outcome: 'no_api_access' }) });
    const nc = await noPlan.call;
    // Without API access the list still answers, so existing keys can be revoked; creating is refused.
    expect((await nc('/', { key: 'good' })).body).toEqual({ keys: [], maxActive: 5, canCreate: false });
    const r = await nc('/', { key: 'good', method: 'POST', body: { name: 'x' } });
    expect([r.status, r.body.code, r.body.feature, r.body.requiredPlan]).toEqual([403, 'plan_feature_required', 'apiIntegrations', 'enterprise']);
  });

  it('revokes; another workspace\'s key and a malformed id look the same as a missing one', async () => {
    const { calls, call } = admin();
    const c = await call;
    expect((await c('/revoke', { key: 'good', method: 'POST', body: { keyId: KEY_ID } })).body).toEqual({ revoked: true });
    expect(calls).toEqual([['revoke', { actorUid: 'u1', keyId: KEY_ID, at: NOW.toISOString() }]]);
    const foreign = admin({ revoke: async () => ({ outcome: 'not_found' }) });
    const fc = await foreign.call;
    const a = await fc('/revoke', { key: 'good', method: 'POST', body: { keyId: KEY_ID } });
    const b = await fc('/revoke', { key: 'good', method: 'POST', body: { keyId: '../users/u1' } });
    expect([a.status, b.status]).toEqual([404, 404]);
    expect(a.body).toEqual(b.body);
  });

  it('a store failure answers 503 and never a key', async () => {
    const broken = admin({ create: async () => { throw new Error('down'); } });
    const r = await (await broken.call)('/', { key: 'good', method: 'POST', body: { name: 'x' } });
    expect(r.status).toBe(503);
    expect(r.body.key).toBeUndefined();
  });
});
