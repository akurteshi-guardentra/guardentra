// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
const boundary = vi.hoisted(() => ({ verify: vi.fn(), mint: vi.fn(), read: vi.fn(), link: vi.fn(), write: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken: boundary.verify, createCustomToken: boundary.mint }) }));
vi.mock('../../server/middleware/requireFirebaseAuth', () => ({ ensureAdmin: vi.fn() }));
vi.mock('../../server/lib/adminDb', () => ({ getAdminDb: () => ({
  collection: (name: string) => ({ doc: (id: string) => ({
    get: () => (name === 'assessment_portal_links' ? boundary.link(name, id) : boundary.read(name, id)),
  }) }),
  runTransaction: (fn: any) => fn({ get: () => boundary.read('assessments', 'a'), update: (_ref: unknown, patch: unknown) => boundary.write(patch) }),
}) }));
import router from '../../server/routes/portal';
const handler = (path: string) => (router as any).stack.find((l: any) => l.route?.path === path).route.stack.at(-1).handle;
const legacy = { status: 'Completed', portalOpen: false, vendorName: 'Vendor', requesterOrgName: 'Org',
  completedAt: '2026-11-01T00:00:00Z', decisionOutcome: 'approved', decisionNotes: 'internal note', decidedByName: 'reviewer@example.com' };
beforeEach(() => {
  vi.clearAllMocks();
  boundary.verify.mockResolvedValue({ uid: 'portal_a', portalAssessmentId: 'a' });
  boundary.mint.mockResolvedValue('synthetic-custom-token');
  boundary.read.mockResolvedValue({ exists: true, data: () => legacy });
  boundary.link.mockResolvedValue({ exists: false, data: () => undefined });
});
async function call(path: string, id = 'a', authorization = 'Bearer synthetic', extra: Record<string, unknown> = {}) {
  const res = { statusCode: 200, body: null as any,
    status(n: number) { this.statusCode = n; return this; },
    json(body: unknown) { this.body = body; return this; } };
  await handler(path)({ headers: { authorization }, body: { assessmentId: id, ...extra } }, res);
  return res;
}
describe('vendor portal session needs the private link key', () => {
  const KEY = 'k'.repeat(43);
  const open = { status: 'Sent', portalOpen: true, requesterOrgName: 'Org', answers: { q1: 'Yes' } };
  beforeEach(() => {
    boundary.read.mockResolvedValue({ exists: true, data: () => open });
    boundary.link.mockResolvedValue({ exists: true, data: () => ({ organizationId: 'org-a', key: KEY }) });
  });

  it.each([
    ['no key (the id is all an org member knows)', {}],
    ['a wrong key', { key: 'x'.repeat(43) }],
    ['the assessment id as the key', { key: 'a' }],
    ['a non-string key', { key: { $ne: null } }],
  ])('refuses %s exactly like an unknown assessment and mints nothing', async (_label, extra) => {
    const res = await call('/session', 'a', 'Bearer synthetic', extra);
    boundary.read.mockResolvedValue({ exists: false });
    const unknown = await call('/session', 'missing');
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual(unknown.body);
    expect(boundary.mint).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain('Yes');
  });

  it('starts the session with the right key', async () => {
    const res = await call('/session', 'a', 'Bearer synthetic', { key: KEY });
    expect(res.statusCode).toBe(200);
    expect(res.body.token).toBe('synthetic-custom-token');
    expect(boundary.mint).toHaveBeenCalledWith('portal_a', { portalAssessmentId: 'a' });
    expect(JSON.stringify(res.body)).not.toContain(KEY);
  });

  it('a link record without a usable key refuses instead of falling back to the id', async () => {
    boundary.link.mockResolvedValue({ exists: true, data: () => ({ organizationId: 'org-a' }) });
    expect((await call('/session')).statusCode).toBe(404);
    expect(boundary.mint).not.toHaveBeenCalled();
  });

  it('a protected assessment whose link record is gone stays shut, with or without a key', async () => {
    boundary.read.mockResolvedValue({ exists: true, data: () => ({ ...open, portalLinkProtected: true }) });
    boundary.link.mockResolvedValue({ exists: false, data: () => undefined });
    expect((await call('/session')).statusCode).toBe(404);
    expect((await call('/session', 'a', 'Bearer synthetic', { key: KEY })).statusCode).toBe(404);
    expect(boundary.mint).not.toHaveBeenCalled();
  });
});
describe('opening the link of an assessment returned with "remediate" (#481)', () => {
  const KEY = 'k'.repeat(43);
  const returned = {
    status: 'Under Review', portalOpen: true, decisionOutcome: 'remediate', requesterOrgName: 'Org',
    completedAt: '2026-12-01T00:00:00Z', answers: { q1: 'No' },
  };
  beforeEach(() => {
    boundary.read.mockResolvedValue({ exists: true, data: () => returned });
    boundary.link.mockResolvedValue({ exists: true, data: () => ({ organizationId: 'org-a', key: KEY }) });
  });

  it('with the right key moves it to In Progress once and serves it editable', async () => {
    const res = await call('/session', 'a', 'Bearer synthetic', { key: KEY });
    expect(res.statusCode).toBe(200);
    expect(boundary.write.mock.calls).toEqual([[{ status: 'In Progress', updatedAt: expect.any(String) }]]);
    expect(boundary.mint).toHaveBeenCalledTimes(1);
  });

  it.each([['no key', {}], ['a wrong key', { key: 'x'.repeat(43) }]])('with %s changes nothing', async (_label, extra) => {
    expect((await call('/session', 'a', 'Bearer synthetic', extra)).statusCode).toBe(404);
    expect(boundary.write).not.toHaveBeenCalled();
  });

  it('still lets the vendor in when the change cannot be written', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    boundary.write.mockImplementationOnce(() => { throw new Error('unavailable'); });
    expect((await call('/session', 'a', 'Bearer synthetic', { key: KEY })).statusCode).toBe(200);
    quiet.mockRestore();
  });
});
describe('#124 actual portal projected routes', () => {
  it('serves a safe historical receipt from the existing session read', async () => {
    const res = await call('/session');
    expect(res.statusCode).toBe(200);
    expect(res.body.assessmentReadMode).toBe('projected');
    expect(res.body.assessment).toMatchObject({ vendorName: 'Vendor', status: 'Completed', decisionOutcome: 'approved' });
    expect(JSON.stringify(res.body)).not.toContain('internal note');
    expect(JSON.stringify(res.body)).not.toContain('reviewer@example.com');
    // One assessment read; the only other read is the no-upload launch switch.
    expect(boundary.read.mock.calls.filter(([name]) => name === 'assessments')).toEqual([['assessments', 'a']]);
    expect(boundary.read.mock.calls.filter(([name]) => name !== 'assessments')).toEqual([['system', 'uploads']]);
    expect(res.body.uploadsEnabled).toBe(false);
  });
  it('keeps direct scan reads available for documents without private fields', async () => {
    boundary.read.mockResolvedValue({ exists: true, data: () => ({ status: 'In Progress', portalOpen: true, requesterOrgName: 'Org' }) });
    expect((await call('/session')).body.assessmentReadMode).toBe('direct');
  });
  it('applies the same projection to a same-assessment authenticated refresh', async () => {
    const res = await call('/assessment-view');
    expect(res.statusCode).toBe(200);
    expect(res.body.assessment.completedAt).toBe(legacy.completedAt);
    expect(res.body.assessment).not.toHaveProperty('decisionNotes');
    expect(boundary.mint).not.toHaveBeenCalled();
  });
  it('refuses cross-assessment identity before database lookup', async () => {
    expect((await call('/assessment-view', 'other')).statusCode).toBe(403);
    expect(boundary.read).not.toHaveBeenCalled();
  });
  it('refuses an organization token and an unauthenticated request', async () => {
    boundary.verify.mockResolvedValue({ uid: 'org-admin' });
    expect((await call('/assessment-view')).statusCode).toBe(403);
    expect((await call('/assessment-view', 'a', '')).statusCode).toBe(401);
    expect(boundary.read).not.toHaveBeenCalled();
  });
  it('does not disclose missing or closed never-submitted documents', async () => {
    boundary.read.mockResolvedValue({ exists: false });
    expect((await call('/assessment-view')).statusCode).toBe(404);
    boundary.read.mockResolvedValue({ exists: true, data: () => ({ status: 'Not Started', portalOpen: false }) });
    expect((await call('/assessment-view')).statusCode).toBe(403);
  });
  it('reports persistence failure without returning an assessment', async () => {
    boundary.read.mockRejectedValue(new Error('synthetic failure'));
    const res = await call('/assessment-view');
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toHaveProperty('assessment');
  });
});
