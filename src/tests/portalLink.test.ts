import { describe, expect, it, vi } from 'vitest';
import {
  buildPortalUrl,
  newPortalLinkKey,
  portalLinkAllowsSession,
  portalLinkKeyMatches,
  storedPortalLinkKey,
} from '../../server/lib/portalLink';
import { handleOrgPortalLink, type PortalLinkIssueStore } from '../../server/lib/portalLinkIssue';
import { resolveNotificationIntent, type NotificationAuthorityStore } from '../../server/lib/notificationIntent';
import { portalLinkKeyFromLocation } from '../lib/vendor/portalLinkKey';

describe('vendor portal private link key', () => {
  it('issues a different 256-bit URL-safe key each time', () => {
    const a = newPortalLinkKey();
    const b = newPortalLinkKey();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('matches only the exact key', () => {
    const key = newPortalLinkKey();
    expect(portalLinkKeyMatches(key, key)).toBe(true);
    expect(portalLinkKeyMatches(key, key.slice(0, -1))).toBe(false);
    expect(portalLinkKeyMatches(key, `${key}x`)).toBe(false);
    expect(portalLinkKeyMatches(key, '')).toBe(false);
    expect(portalLinkKeyMatches(key, undefined)).toBe(false);
    expect(portalLinkKeyMatches(key, { key })).toBe(false);
    expect(portalLinkKeyMatches(key, 'x'.repeat(5000))).toBe(false);
  });

  it('a session needs the key once a link record exists', () => {
    const key = newPortalLinkKey();
    const record = { organizationId: 'org-a', key, createdAt: 'now' };
    expect(portalLinkAllowsSession({ exists: true, record }, key)).toBe(true);
    expect(portalLinkAllowsSession({ exists: true, record }, undefined)).toBe(false);
    expect(portalLinkAllowsSession({ exists: true, record }, 'guess')).toBe(false);
    // The assessment id is what a member of the organization knows.
    expect(portalLinkAllowsSession({ exists: true, record }, 'asm_0123456789abcdef')).toBe(false);
  });

  it('a damaged link record refuses every key instead of falling back to the id', () => {
    expect(portalLinkAllowsSession({ exists: true, record: {} }, '')).toBe(false);
    expect(portalLinkAllowsSession({ exists: true, record: { key: '' } }, '')).toBe(false);
    expect(portalLinkAllowsSession({ exists: true, record: undefined }, undefined)).toBe(false);
    expect(storedPortalLinkKey({ key: 7 })).toBeNull();
  });

  it('an assessment created before private links keeps its id-only link', () => {
    expect(portalLinkAllowsSession({ exists: false }, undefined)).toBe(true);
  });

  it('puts the key in the fragment and reads it back', () => {
    const key = newPortalLinkKey();
    const url = new URL(buildPortalUrl('https://app.guardentra.test', 'asm_1', key));
    expect(url.pathname).toBe('/portal/asm_1');
    expect(url.search).toBe('');
    expect(portalLinkKeyFromLocation(url)).toBe(key);
    expect(buildPortalUrl('https://app.guardentra.test', 'asm_1', null)).toBe(
      'https://app.guardentra.test/portal/asm_1',
    );
    expect(portalLinkKeyFromLocation({ hash: '', search: `?k=${key}` })).toBe(key);
    expect(portalLinkKeyFromLocation({ hash: '', search: '' })).toBe('');
  });
});

describe('vendor emails carry the private link', () => {
  const store = (key: string | null): NotificationAuthorityStore => ({
    getUser: async () => ({ organizationId: 'org-a', role: 'member' }),
    getVendor: async () => ({ organizationId: 'org-a', name: 'Vendor One', primaryContactEmail: 'vendor@example.com' }),
    getAssessment: async () => ({ organizationId: 'org-a', vendorId: 'vendor-1', status: 'Sent' }),
    getOrganization: async () => ({ name: 'Customer Co' }),
    getPortalLinkKey: async () => key,
  });

  for (const intentType of ['assessment_invite', 'assessment_reminder'] as const) {
    it(`${intentType} includes the key from the server-only store`, async () => {
      const resolved = await resolveNotificationIntent({
        uid: 'user-1',
        intent: { intentType, objectId: 'assessment-1' },
        store: store('KEY_abc-123'),
        publicAppUrl: 'https://app.guardentra.test',
      });
      expect(resolved.text).toContain('https://app.guardentra.test/portal/assessment-1#k=KEY_abc-123');
    });
  }

  it('an assessment without a private link keeps the id-only link', async () => {
    const resolved = await resolveNotificationIntent({
      uid: 'user-1',
      intent: { intentType: 'assessment_reminder', objectId: 'assessment-1' },
      store: store(null),
      publicAppUrl: 'https://app.guardentra.test',
    });
    expect(resolved.text).toContain('https://app.guardentra.test/portal/assessment-1\n');
    expect(resolved.text).not.toContain('#k=');
  });
});

describe('POST /api/org/portal-link', () => {
  function mockRes() {
    const res: any = {
      statusCode: 200,
      body: null as any,
      headers: {} as Record<string, string>,
      status(n: number) { this.statusCode = n; return this; },
      json(body: unknown) { this.body = body; return this; },
      setHeader(k: string, v: string) { this.headers[k] = v; },
    };
    return res;
  }
  const env = { APP_ENV: 'production', PUBLIC_APP_URL: 'https://app.guardentra.test' } as NodeJS.ProcessEnv;
  const req = (assessmentId = 'asm_1') =>
    ({ headers: { authorization: 'Bearer t' }, body: { assessmentId } }) as any;
  function setup(opts: {
    user?: Record<string, unknown> | null;
    token?: Record<string, unknown>;
    link?: { exists: boolean; key: string | null };
    assessmentOrg?: string;
  }) {
    const recordIssue = vi.fn(async () => {});
    const linkStore: PortalLinkIssueStore = {
      readKey: vi.fn(async () => opts.link ?? { exists: true, key: 'PRIVATE' }),
      recordIssue,
    };
    const deps = {
      verifyIdToken: async () => ({ uid: 'u1', ...(opts.token || {}) }) as any,
      getAssessment: async () => ({ organizationId: opts.assessmentOrg ?? 'org-a' }),
      getUser: async () =>
        opts.user === undefined ? { organizationId: 'org-a', role: 'admin' } : opts.user,
    };
    return { deps, linkStore, recordIssue };
  }
  const now = () => new Date('2026-12-20T12:00:00.000Z');

  it('gives an administrator the private link and records who and when first', async () => {
    const { deps, linkStore, recordIssue } = setup({});
    const res = mockRes();
    await handleOrgPortalLink(req(), res, deps, linkStore, env, now);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ url: 'https://app.guardentra.test/portal/asm_1#k=PRIVATE', privateLink: true });
    expect(recordIssue).toHaveBeenCalledWith('asm_1', { uid: 'u1', at: '2026-12-20T12:00:00.000Z' });
    expect(res.headers['Cache-Control']).toBe('no-store');
  });

  it('does not hand out the link when the record cannot be written', async () => {
    const { deps, linkStore } = setup({});
    (linkStore.recordIssue as any).mockRejectedValueOnce(new Error('write failed'));
    const res = mockRes();
    await handleOrgPortalLink(req(), res, deps, linkStore, env, now);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE');
  });

  it.each([
    ['an ordinary member', { user: { organizationId: 'org-a', role: 'member' } }, 403],
    ['an administrator of another organization', { user: { organizationId: 'org-b', role: 'admin' } }, 403],
    ['an invite that has not claimed its seat', { user: { organizationId: 'org-a', role: 'admin', seatCountApplied: false } }, 403],
    ['an account with no profile', { user: null }, 403],
    ['a vendor portal session', { token: { portalAssessmentId: 'asm_1' } }, 403],
  ])('refuses %s and reads no key', async (_who, opts, status) => {
    const { deps, linkStore, recordIssue } = setup(opts as any);
    const res = mockRes();
    await handleOrgPortalLink(req(), res, deps, linkStore, env, now);
    expect(res.statusCode).toBe(status);
    expect(linkStore.readKey).not.toHaveBeenCalled();
    expect(recordIssue).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE');
  });

  it('refuses a missing token', async () => {
    const { deps, linkStore } = setup({});
    const res = mockRes();
    await handleOrgPortalLink({ headers: {}, body: { assessmentId: 'asm_1' } } as any, res, deps, linkStore, env, now);
    expect(res.statusCode).toBe(401);
  });

  it('returns the id-only link, unrecorded, for an assessment that predates private links', async () => {
    const { deps, linkStore, recordIssue } = setup({ link: { exists: false, key: null } });
    const res = mockRes();
    await handleOrgPortalLink(req(), res, deps, linkStore, env, now);
    expect(res.body).toEqual({ url: 'https://app.guardentra.test/portal/asm_1', privateLink: false });
    expect(recordIssue).not.toHaveBeenCalled();
  });

  it('a damaged link record is an error, never an id-only link', async () => {
    const { deps, linkStore } = setup({ link: { exists: true, key: null } });
    const res = mockRes();
    await handleOrgPortalLink(req(), res, deps, linkStore, env, now);
    expect(res.statusCode).toBe(409);
    expect(res.body.url).toBeUndefined();
  });
});
