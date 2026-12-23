import { describe, expect, it, vi } from 'vitest';
import {
  ORG_LOGO_MAX_VERSIONS,
  ORG_LOGO_UPLOADS_PER_MINUTE,
  handleOrgLogoRemove,
  handleOrgLogoServe,
  handleOrgLogoUpload,
} from '../../server/lib/orgLogo';
import { buildPortalAssessmentView } from '../../server/lib/portalAssessmentView';
import { orgLogoPath, parseOrgLogoPath, safeOrgLogoPath } from '../lib/orgLogo';
import { parsePng, solidPng } from './orgLogoPngFixture';
import { fakeDb } from './orgLogoFakeDb';

function mockRes() {
  const res: any = { statusCode: 200, headers: {} as Record<string, string>, body: undefined };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: unknown) => {
    res.body = body;
    return res;
  };
  res.setHeader = (name: string, value: string) => {
    res.headers[name.toLowerCase()] = value;
  };
  res.end = (body: unknown) => {
    res.body = body;
  };
  return res;
}

function pngBytes(width = 32, height = 16, seed = 7): Buffer {
  return solidPng(width, height, [seed, 90, 200, 255]);
}

function upload(body: unknown, token: string | null = 'good', extraHeaders: Record<string, string> = {}) {
  return {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extraHeaders },
    body,
  } as any;
}

const seed = () => ({
  'users/admin-1': { organizationId: 'org-1', role: 'admin' },
  'users/member-1': { organizationId: 'org-1', role: 'member' },
  'users/pending-1': { organizationId: 'org-1', role: 'admin', seatCountApplied: false },
  'users/admin-2': { organizationId: 'org-2', role: 'admin' },
  'organizations/org-1': { name: 'Customer Co', logoUrl: 'https://outside.example/pixel.png' },
  'organizations/org-2': { name: 'Other Co' },
});

const asUser = (uid: string) => ({
  verifyIdToken: vi.fn(async () => ({ uid } as any)),
  now: () => new Date('2026-12-20T12:00:00.000Z'),
  // The per-company allowance has its own test; the others must not share its counter.
  allowUpload: () => true,
});

describe('#359 logo addresses', () => {
  it('accepts only an address this application serves', () => {
    const own = orgLogoPath('org-1', '0123456789abcdef');
    expect(safeOrgLogoPath(own)).toBe(own);
    expect(parseOrgLogoPath(own)).toEqual({ organizationId: 'org-1', version: '0123456789abcdef' });
    for (const bad of [
      'https://outside.example/logo.png',
      `https://outside.example${own}`,
      `//outside.example${own}`,
      `${own}?next=https://outside.example`,
      `${own}#x`,
      '/api/branding/logo/org-1/../../secret.png',
      '/api/branding/logo/org-1/0123456789ABCDEF.png',
      '/api/branding/logo/org-1/0123456789abcdef.svg',
      'data:image/png;base64,AAAA',
      'javascript:alert(1)',
      '',
      null,
      undefined,
      42,
      {},
    ]) {
      expect(safeOrgLogoPath(bad)).toBeNull();
    }
  });

  it("refuses another company's logo when the company is known", () => {
    const other = orgLogoPath('org-2', '0123456789abcdef');
    expect(safeOrgLogoPath(other, 'org-1')).toBeNull();
    expect(safeOrgLogoPath(other, 'org-2')).toBe(other);
  });

  it('never sends the vendor portal an outside image address', () => {
    const base = { organizationId: 'org-1', requesterOrgName: 'Customer Co' };
    expect(
      buildPortalAssessmentView({ ...base, requesterLogoUrl: 'https://outside.example/pixel.png' })
        .requesterLogoUrl,
    ).toBeNull();
    expect(
      buildPortalAssessmentView({
        ...base,
        requesterLogoUrl: orgLogoPath('org-2', '0123456789abcdef'),
      }).requesterLogoUrl,
    ).toBeNull();
    const own = orgLogoPath('org-1', '0123456789abcdef');
    expect(buildPortalAssessmentView({ ...base, requesterLogoUrl: own }).requesterLogoUrl).toBe(own);
  });
});

describe('#359 logo upload', () => {
  it('stores a re-encoded PNG for the caller company and points the company at it', async () => {
    const { db, rows } = fakeDb(seed());
    const res = mockRes();
    const source = pngBytes();
    await handleOrgLogoUpload(upload(source), res, { db, ...asUser('admin-1') });

    expect(res.statusCode).toBe(200);
    const parsed = parseOrgLogoPath(res.body.logoUrl);
    expect(parsed?.organizationId).toBe('org-1');
    expect(rows.get('organizations/org-1')).toMatchObject({
      logoUrl: res.body.logoUrl,
      logoUpdatedBy: 'admin-1',
    });
    const stored = rows.get(`org_logos/org-1/versions/${parsed?.version}`);
    expect(stored).toMatchObject({ organizationId: 'org-1', uploadedBy: 'admin-1', width: 32 });
    expect(Buffer.isBuffer(stored?.png)).toBe(true);
    // What is stored is the server's own encoding, not the uploaded bytes object.
    expect(stored?.png).not.toBe(source);
    expect(rows.get('organizations/org-2')?.logoUrl).toBeUndefined();
  });

  it('ignores any company named by the request and uses the caller membership', async () => {
    const { db, rows } = fakeDb(seed());
    const res = mockRes();
    await handleOrgLogoUpload(
      upload(pngBytes(), 'good', { 'x-org-id': 'org-1' }),
      res,
      { db, ...asUser('admin-2') },
    );
    expect(res.statusCode).toBe(200);
    expect(parseOrgLogoPath(res.body.logoUrl)?.organizationId).toBe('org-2');
    expect(rows.get('organizations/org-1')?.logoUrl).toBe('https://outside.example/pixel.png');
    expect([...rows.keys()].some((key) => key.startsWith('org_logos/org-1/'))).toBe(false);
  });

  it.each([
    ['no token', upload(pngBytes(), null), {}, 401, 'authentication_required'],
    [
      'a bad token',
      upload(pngBytes()),
      { verifyIdToken: vi.fn(async () => Promise.reject(new Error('bad'))) },
      401,
      'invalid_token',
    ],
    [
      'a vendor portal session',
      upload(pngBytes()),
      { verifyIdToken: vi.fn(async () => ({ uid: 'portal_a', portalAssessmentId: 'a' } as any)) },
      403,
      'org_session_required',
    ],
    ['a member', upload(pngBytes()), asUser('member-1'), 403, 'admin_required'],
    ['an unclaimed seat', upload(pngBytes()), asUser('pending-1'), 403, 'seat_unclaimed'],
    ['a user with no company', upload(pngBytes()), asUser('nobody'), 403, 'membership_required'],
  ])('refuses %s and writes nothing', async (_label, req, deps, status, code) => {
    const { db, rows } = fakeDb(seed());
    const before = JSON.stringify([...rows.entries()]);
    const res = mockRes();
    await handleOrgLogoUpload(req, res, { db, ...deps });
    expect(res.statusCode).toBe(status);
    expect(res.body.code).toBe(code);
    expect(JSON.stringify([...rows.entries()])).toBe(before);
  });

  it.each([
    ['a JSON body', { logoUrl: 'https://outside.example/pixel.png' }, 415, 'unsupported_type'],
    ['an empty body', Buffer.alloc(0), 415, 'unsupported_type'],
    ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 415, 'unsupported_type'],
    ['a truncated PNG', pngBytes().subarray(0, 30), 415, 'invalid_image'],
    ['a JPG', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]), 415, 'unsupported_type'],
    ['a picture over 512 pixels', pngBytes(513, 4), 413, 'image_too_large'],
    ['an oversized body', Buffer.concat([pngBytes(), Buffer.alloc(1536 * 1024)]), 413, 'file_too_large'],
  ])('refuses %s and writes nothing', async (_label, body, status, code) => {
    const { db, rows } = fakeDb(seed());
    const before = JSON.stringify([...rows.entries()]);
    const res = mockRes();
    await handleOrgLogoUpload(upload(body), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(status);
    expect(res.body.code).toBe(code);
    expect(JSON.stringify([...rows.entries()])).toBe(before);
  });

  it('asks for a smaller picture when the result is too big to store', async () => {
    const { db, rows } = fakeDb(seed());
    const before = JSON.stringify([...rows.entries()]);
    // Random pixels do not compress: about 1 MB at 512 x 512.
    const noise = Buffer.alloc((1 + 512 * 4) * 512);
    let state = 0x9e3779b9;
    for (let i = 0; i < noise.length; i += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      noise[i] = state & 0xff;
    }
    for (let y = 0; y < 512; y += 1) noise[y * (1 + 512 * 4)] = 0;
    const { pngChunk, pngFile, pngHeader } = await import('./orgLogoPngFixture');
    const { deflateSync } = await import('node:zlib');
    const file = pngFile([pngHeader(512, 512), pngChunk('IDAT', deflateSync(noise)), pngChunk('IEND')]);
    const res = mockRes();
    await handleOrgLogoUpload(upload(file), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(413);
    expect(res.body.code).toBe('image_too_detailed');
    expect(JSON.stringify([...rows.entries()])).toBe(before);
  });

  it('limits how many images one company can have re-encoded per minute', async () => {
    const { db } = fakeDb({
      ...seed(),
      'users/admin-3': { organizationId: 'org-limit', role: 'admin' },
      'organizations/org-limit': { name: 'Limit Co' },
    });
    const deps = { db, verifyIdToken: vi.fn(async () => ({ uid: 'admin-3' } as any)) };
    const statuses: number[] = [];
    for (let i = 0; i < ORG_LOGO_UPLOADS_PER_MINUTE + 2; i += 1) {
      const res = mockRes();
      await handleOrgLogoUpload(upload(pngBytes(8, 8, i)), res, deps);
      statuses.push(res.statusCode);
    }
    expect(statuses.slice(0, ORG_LOGO_UPLOADS_PER_MINUTE).every((code) => code === 200)).toBe(true);
    expect(statuses.slice(ORG_LOGO_UPLOADS_PER_MINUTE)).toEqual([429, 429]);
    // Another company is not affected.
    const other = mockRes();
    await handleOrgLogoUpload(upload(pngBytes()), other, {
      db,
      verifyIdToken: vi.fn(async () => ({ uid: 'admin-2' } as any)),
    });
    expect(other.statusCode).toBe(200);
  });

  it('never prunes a version that a sent assessment was created with', async () => {
    const { db, rows } = fakeDb(seed());
    const first = mockRes();
    await handleOrgLogoUpload(upload(pngBytes(32, 16, 200)), first, {
      db,
      verifyIdToken: vi.fn(async () => ({ uid: 'admin-1' } as any)),
      now: () => new Date(Date.UTC(2026, 11, 19)),
    });
    const kept = parseOrgLogoPath(first.body.logoUrl)!;
    rows.set('assessments/sent', { organizationId: 'org-1', requesterLogoUrl: first.body.logoUrl });
    for (let i = 0; i < ORG_LOGO_MAX_VERSIONS + 2; i += 1) {
      await handleOrgLogoUpload(upload(pngBytes(32, 16, i)), mockRes(), {
        db,
        verifyIdToken: vi.fn(async () => ({ uid: 'admin-1' } as any)),
        now: () => new Date(Date.UTC(2026, 11, 20, 12, 0, i)),
        allowUpload: () => true,
      });
    }
    expect(rows.has(`org_logos/org-1/versions/${kept.version}`)).toBe(true);
    const versions = [...rows.keys()].filter((key) => key.startsWith('org_logos/org-1/versions/'));
    expect(versions).toHaveLength(ORG_LOGO_MAX_VERSIONS + 1);
  });

  it('keeps earlier versions up to the cap and prunes the oldest', async () => {
    const { db, rows } = fakeDb(seed());
    for (let i = 0; i < ORG_LOGO_MAX_VERSIONS + 3; i += 1) {
      const res = mockRes();
      await handleOrgLogoUpload(upload(pngBytes(32, 16, i)), res, {
        db,
        verifyIdToken: vi.fn(async () => ({ uid: 'admin-1' } as any)),
        now: () => new Date(Date.UTC(2026, 11, 20, 12, 0, i)),
        allowUpload: () => true,
      });
      expect(res.statusCode).toBe(200);
    }
    const versions = [...rows.keys()].filter((key) => key.startsWith('org_logos/org-1/versions/'));
    expect(versions).toHaveLength(ORG_LOGO_MAX_VERSIONS);
    const current = parseOrgLogoPath(rows.get('organizations/org-1')?.logoUrl);
    expect(versions).toContain(`org_logos/org-1/versions/${current?.version}`);
  });
});

describe('#359 logo serving and removal', () => {
  async function uploaded() {
    const state = fakeDb(seed());
    const res = mockRes();
    await handleOrgLogoUpload(upload(pngBytes()), res, { db: state.db, ...asUser('admin-1') });
    const parsed = parseOrgLogoPath(res.body.logoUrl)!;
    return { ...state, parsed };
  }
  const serveReq = (organizationId: string, file: string) =>
    ({ params: { organizationId, file }, headers: {} }) as any;

  it('serves the stored PNG as an image that browsers will not reinterpret', async () => {
    const { db, parsed } = await uploaded();
    const res = mockRes();
    await handleOrgLogoServe(serveReq('org-1', `${parsed.version}.png`), res, { db });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
    expect(parsePng(res.body).width).toBe(32);
  });

  it.each([
    ['an unknown version', 'org-1', '0000000000000000.png'],
    ['another company', 'org-2', 'VERSION.png'],
    ['a company that does not exist', 'org-missing', 'VERSION.png'],
    ['a malformed file name', 'org-1', 'VERSION.svg'],
    ['a path that climbs out', 'org-1', '../../users/admin-1'],
  ])('answers 404 for %s', async (_label, organizationId, file) => {
    const { db, parsed } = await uploaded();
    const res = mockRes();
    await handleOrgLogoServe(
      serveReq(organizationId, file.replace('VERSION', parsed.version)),
      res,
      { db },
    );
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toBeUndefined();
  });

  it('removal takes the image down when no sent assessment carries it', async () => {
    const { db, rows, parsed } = await uploaded();
    // Another company's assessment that names this address must not keep it alive.
    rows.set('assessments/other', {
      organizationId: 'org-2',
      requesterLogoUrl: orgLogoPath('org-1', parsed.version),
    });
    const res = mockRes();
    await handleOrgLogoRemove(upload(undefined), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(200);
    expect(rows.get('organizations/org-1')?.logoUrl).toBeNull();
    expect(rows.has(`org_logos/org-1/versions/${parsed.version}`)).toBe(false);
    const served = mockRes();
    await handleOrgLogoServe(serveReq('org-1', `${parsed.version}.png`), served, { db });
    expect(served.statusCode).toBe(404);
  });

  it('removal keeps the image while the in-use check cannot run', async () => {
    const { db, rows, parsed } = await uploaded();
    const collection = db.collection.bind(db);
    db.collection = (name: string) => {
      if (name === 'assessments') throw new Error('synthetic query failure');
      return collection(name);
    };
    const res = mockRes();
    await handleOrgLogoRemove(upload(undefined), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(200);
    expect(rows.get('organizations/org-1')?.logoUrl).toBeNull();
    expect(rows.has(`org_logos/org-1/versions/${parsed.version}`)).toBe(true);
  });

  it('removal clears the company logo but keeps the version sent assessments point at', async () => {
    const { db, rows, parsed } = await uploaded();
    rows.set('assessments/sent', {
      organizationId: 'org-1',
      requesterLogoUrl: orgLogoPath('org-1', parsed.version),
    });
    const res = mockRes();
    await handleOrgLogoRemove(upload(undefined), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(200);
    expect(rows.get('organizations/org-1')?.logoUrl).toBeNull();
    expect(rows.has(`org_logos/org-1/versions/${parsed.version}`)).toBe(true);
  });

  it('a member cannot remove the logo', async () => {
    const { db, rows } = await uploaded();
    const before = rows.get('organizations/org-1')?.logoUrl;
    const res = mockRes();
    await handleOrgLogoRemove(upload(undefined), res, { db, ...asUser('member-1') });
    expect(res.statusCode).toBe(403);
    expect(rows.get('organizations/org-1')?.logoUrl).toBe(before);
  });
});

describe('#436 B4: a logo change is recorded with the change', () => {
  const entries = (rows: Map<string, Record<string, unknown>>) =>
    [...rows.entries()]
      .filter(([key]) => key.startsWith('audit_material_intents/'))
      .map(([, data]) => data as { eventId: string; state: string; envelope: Record<string, any> });

  it('an upload writes one entry for the caller company, without the image', async () => {
    const { db, rows } = fakeDb(seed());
    const res = mockRes();
    await handleOrgLogoUpload(upload(pngBytes()), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(200);
    const version = parseOrgLogoPath(res.body.logoUrl)?.version;
    const list = entries(rows);
    expect(list).toHaveLength(1);
    expect(list[0].state).toBe('pending');
    expect(list[0].envelope).toMatchObject({
      tenantId: 'org-1',
      eventType: 'organization.logo_changed',
      actorId: 'admin-1',
      actorType: 'user',
      objectType: 'organization',
      objectId: 'org-1',
      payload: { change: 'uploaded', logoVersion: version, previousLogoVersion: null },
    });
    expect(Object.keys(list[0].envelope.payload).sort()).toEqual(['change', 'logoVersion', 'previousLogoVersion']);
  });

  it('a removal writes its own entry that names the version taken down', async () => {
    const { db, rows } = fakeDb(seed());
    const up = mockRes();
    await handleOrgLogoUpload(upload(pngBytes()), up, { db, ...asUser('admin-1') });
    const version = parseOrgLogoPath(up.body.logoUrl)?.version;
    const res = mockRes();
    await handleOrgLogoRemove(upload(undefined), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(200);
    const removed = entries(rows).filter((e) => e.envelope.payload.change === 'removed');
    expect(removed).toHaveLength(1);
    expect(removed[0].envelope.payload).toEqual({ change: 'removed', logoVersion: null, previousLogoVersion: version });
    expect(entries(rows)).toHaveLength(2);
  });

  it('a removal that had to be retried still writes one entry', async () => {
    const { db, rows } = fakeDb(seed());
    await handleOrgLogoUpload(upload(pngBytes()), mockRes(), { db, ...asUser('admin-1') });
    const collection = db.collection.bind(db);
    db.collection = (name: string) => {
      if (name === 'assessments') throw new Error('synthetic query failure');
      return collection(name);
    };
    const res = mockRes();
    await handleOrgLogoRemove(upload(undefined), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(200);
    expect(entries(rows).filter((e) => e.envelope.payload.change === 'removed')).toHaveLength(1);
  });

  it('removing when there is no logo records nothing', async () => {
    const { db, rows } = fakeDb(seed());
    const res = mockRes();
    await handleOrgLogoRemove(upload(undefined), res, { db, ...asUser('admin-1') });
    expect(res.statusCode).toBe(200);
    expect(entries(rows)).toHaveLength(0);
  });

  it('a refused upload or removal records nothing', async () => {
    const { db, rows } = fakeDb(seed());
    const res = mockRes();
    await handleOrgLogoUpload(upload(pngBytes()), res, { db, ...asUser('member-1') });
    expect(res.statusCode).toBe(403);
    const bad = mockRes();
    await handleOrgLogoUpload(upload(Buffer.from('not an image')), bad, { db, ...asUser('admin-1') });
    expect(bad.statusCode).toBe(415);
    const remove = mockRes();
    await handleOrgLogoRemove(upload(undefined), remove, { db, ...asUser('member-1') });
    expect(remove.statusCode).toBe(403);
    expect(entries(rows)).toHaveLength(0);
  });
});
