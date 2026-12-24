import { describe, expect, it, vi } from 'vitest';
import {
  buildPortalUrl,
  newPortalLinkKey,
  buildPortalLinkRecord,
  portalLinkAllowsSession,
  portalLinkKeyMatches,
  portalLinkMailDecision,
  storedPortalLinkKey,
} from '../../server/lib/portalLink';
import {
  decidePortalLinkReaddress,
  handleOrgPortalLink,
  handleOrgPortalLinkRecipient,
  type PortalLinkIssueStore,
  type PortalLinkReaddressResult,
} from '../../server/lib/portalLinkIssue';
import { resolveNotificationIntent, type NotificationAuthorityStore } from '../../server/lib/notificationIntent';
import { requirePortalAssessment } from '../../server/lib/evidenceAccess';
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
    expect(portalLinkAllowsSession({ exists: false, assessmentProtected: false }, undefined)).toBe(true);
  });

  it('a protected assessment whose link record is gone stays shut', () => {
    expect(portalLinkAllowsSession({ exists: false, assessmentProtected: true }, undefined)).toBe(false);
    expect(portalLinkAllowsSession({ exists: false, assessmentProtected: true }, 'anything')).toBe(false);
  });

  it('fixes the recipient on the link record, normalized', () => {
    const record = buildPortalLinkRecord({
      organizationId: 'org-a', key: 'K', createdAt: 'now', createdBy: 'u1', recipientEmail: '  Vendor@Example.com ',
    });
    expect(record.recipientEmail).toBe('vendor@example.com');
    expect(record.createdBy).toBe('u1');
    expect(buildPortalLinkRecord({ organizationId: 'org-a', key: 'K', createdAt: 'now' }).recipientEmail).toBeNull();
  });

  it('a changed address is refused for a member and needs confirmation from an administrator', () => {
    const fixed = 'vendor@example.com';
    expect(portalLinkMailDecision({ storedRecipient: fixed, currentRecipient: 'Vendor@Example.com', senderIsAdmin: false })).toBe('send');
    expect(portalLinkMailDecision({ storedRecipient: fixed, currentRecipient: 'Vendor@Example.com', senderIsAdmin: true })).toBe('send');
    expect(portalLinkMailDecision({ storedRecipient: fixed, currentRecipient: 'member@example.com', senderIsAdmin: false })).toBe('refuse');
    expect(portalLinkMailDecision({ storedRecipient: null, currentRecipient: 'member@example.com', senderIsAdmin: false })).toBe('refuse');
    expect(portalLinkMailDecision({ storedRecipient: fixed, currentRecipient: 'new@example.com', senderIsAdmin: true })).toBe('confirm');
    expect(portalLinkMailDecision({ storedRecipient: null, currentRecipient: 'new@example.com', senderIsAdmin: true })).toBe('confirm');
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
    // A key in the query string would reach server logs; it is not accepted.
    expect(portalLinkKeyFromLocation({ hash: '', search: `?k=${key}` } as { hash: string })).toBe('');
    expect(portalLinkKeyFromLocation({ hash: '' })).toBe('');
  });
});

describe('vendor emails carry the private link', () => {
  const store = (
    key: string | null,
    opts: { role?: string; fixed?: string | null; current?: string; status?: string; version?: number } = {},
  ): NotificationAuthorityStore => ({
    getUser: async () => ({ organizationId: 'org-a', role: opts.role ?? 'member' }),
    getVendor: async () => ({
      organizationId: 'org-a',
      name: 'Vendor One',
      primaryContactEmail: opts.current ?? 'vendor@example.com',
    }),
    getAssessment: async () => ({ organizationId: 'org-a', vendorId: 'vendor-1', status: opts.status ?? 'Sent' }),
    getInvite: async () => null,
    getOrganization: async () => ({ name: 'Customer Co' }),
    getPortalLink: async () =>
      key
        ? { key, recipientEmail: opts.fixed === undefined ? 'vendor@example.com' : opts.fixed, version: opts.version ?? 0 }
        : null,
  });
  const send = (s: NotificationAuthorityStore, intentType: 'assessment_invite' | 'assessment_reminder' = 'assessment_reminder') =>
    resolveNotificationIntent({
      uid: 'user-1',
      senderEmailVerified: true,
      intent: { intentType, objectId: 'assessment-1' },
      store: s,
      publicAppUrl: 'https://app.guardentra.test',
      now: new Date('2026-12-20T12:00:00.000Z'),
    });

  for (const intentType of ['assessment_invite', 'assessment_reminder'] as const) {
    it(`${intentType}: a member cannot have the link emailed to a changed contact address`, async () => {
      const err = await send(store('KEY_secret', { current: 'member@example.com' }), intentType).catch((e) => e);
      expect(err).toMatchObject({ status: 403, code: 'recipient_changed' });
      expect(err.details).toBeUndefined();
      expect(String(err.message)).not.toContain('KEY_secret');
    });

    it(`${intentType}: an administrator's send to a changed address sends nothing and asks for confirmation`, async () => {
      const err = await send(store('KEY_secret', { role: 'admin', current: 'New@Example.com' }), intentType).catch((e) => e);
      expect(err).toMatchObject({
        status: 409,
        code: 'recipient_confirmation_required',
        details: { recipientChange: { from: 'vendor@example.com', to: 'new@example.com' } },
      });
      expect(JSON.stringify(err.details) + err.message).not.toContain('KEY_secret');
    });
  }

  it('a member cannot have the link emailed when no recipient was fixed', async () => {
    await expect(send(store('KEY', { fixed: null }))).rejects.toMatchObject({ status: 403, code: 'recipient_changed' });
  });

  it('the resolver has no way to change the link record', () => {
    expect(Object.keys(store('KEY')).sort()).toEqual(
      ['getAssessment', 'getInvite', 'getOrganization', 'getPortalLink', 'getUser', 'getVendor'],
    );
  });

  it('after a confirmed re-address the message is not dropped as a duplicate of the old one', async () => {
    const before = await send(store('KEY', { role: 'admin' }));
    const after = await send(store('KEY2', { role: 'admin', version: 1 }));
    expect(after.queueId).toBe(`${before.queueId}_v1`);
    const invite = await send(store('KEY2', { version: 2 }), 'assessment_invite');
    expect(invite.queueId).toBe('notify_assessment_invite_assessment-1_v2');
  });

  it('a protected assessment whose link record is gone sends nothing', async () => {
    const s = store(null);
    s.getAssessment = async () => ({ organizationId: 'org-a', vendorId: 'vendor-1', status: 'Sent', portalLinkProtected: true });
    await expect(send(s)).rejects.toMatchObject({ status: 409, code: 'portal_link_unavailable' });
  });

  it('an assessment without a private link is sent as before, whatever the address', async () => {
    const resolved = await send(store(null, { current: 'other@example.com' }));
    expect(resolved.recipient).toBe('other@example.com');
  });

  for (const intentType of ['assessment_invite', 'assessment_reminder'] as const) {
    it(`${intentType} includes the key from the server-only store`, async () => {
      const resolved = await resolveNotificationIntent({
        uid: 'user-1',
        senderEmailVerified: true,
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
      senderEmailVerified: true,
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
    assessmentProtected?: boolean;
  }) {
    const recordIssue = vi.fn(async () => {});
    const linkStore: PortalLinkIssueStore = {
      readKey: vi.fn(async () => opts.link ?? { exists: true, key: 'PRIVATE' }),
      recordIssue,
    };
    const deps = {
      verifyIdToken: async () => ({ uid: 'u1', ...(opts.token || {}) }) as any,
      getAssessment: async () => ({
        organizationId: opts.assessmentOrg ?? 'org-a',
        ...(opts.assessmentProtected ? { portalLinkProtected: true } : {}),
      }),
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
    expect(recordIssue).toHaveBeenCalledWith('asm_1', {
      uid: 'u1',
      at: '2026-12-20T12:00:00.000Z',
      organizationId: 'org-a',
      vendorId: null,
    });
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
    ['an administrator of another organization (same answer as an unknown id)', { user: { organizationId: 'org-b', role: 'admin' } }, 404],
    ['an invite that has not claimed its seat', { user: { organizationId: 'org-a', role: 'admin', seatCountApplied: false } }, 403],
    ['an account with no profile (same answer as an unknown id)', { user: null }, 404],
    ['a vendor portal session (same answer as an unknown id)', { token: { portalAssessmentId: 'asm_1' } }, 404],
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

  it('a protected assessment whose record is gone is an error, never an id-only link', async () => {
    const { deps, linkStore } = setup({ link: { exists: false, key: null }, assessmentProtected: true });
    const res = mockRes();
    await handleOrgPortalLink(req(), res, deps, linkStore, env, now);
    expect(res.statusCode).toBe(409);
    expect(res.body.url).toBeUndefined();
  });

  it('a damaged link record is an error, never an id-only link', async () => {
    const { deps, linkStore } = setup({ link: { exists: true, key: null } });
    const res = mockRes();
    await handleOrgPortalLink(req(), res, deps, linkStore, env, now);
    expect(res.statusCode).toBe(409);
    expect(res.body.url).toBeUndefined();
  });
});

describe('POST /api/org/portal-link-recipient', () => {
  function mockRes() {
    const res: any = {
      statusCode: 200,
      body: null as any,
      status(n: number) { this.statusCode = n; return this; },
      json(body: unknown) { this.body = body; return this; },
      setHeader() {},
    };
    return res;
  }
  const req = (body: Record<string, unknown> = { assessmentId: 'asm_1', recipientEmail: 'New@Example.com' }) =>
    ({ headers: { authorization: 'Bearer t' }, body }) as any;
  function setup(opts: {
    user?: Record<string, unknown> | null;
    token?: Record<string, unknown>;
    result?: PortalLinkReaddressResult;
  } = {}) {
    const readdress = vi.fn(async () => opts.result ?? ({ outcome: 'changed', previousRecipientEmail: 'vendor@example.com' } as const));
    const deps = {
      verifyIdToken: async () => ({ uid: 'u1', ...(opts.token || {}) }) as any,
      getAssessment: async () => ({ organizationId: 'org-a' }),
      getUser: async () => (opts.user === undefined ? { organizationId: 'org-a', role: 'admin' } : opts.user),
    };
    return { deps, readdress };
  }
  const now = () => new Date('2026-12-20T12:00:00.000Z');

  it('an administrator re-addresses the link to the confirmed address and earlier sessions are ended', async () => {
    const { deps, readdress } = setup();
    const res = mockRes();
    const endSessions = vi.fn(async () => {});
    await handleOrgPortalLinkRecipient(req(), res, deps, { readdress }, now, endSessions);
    expect(endSessions).toHaveBeenCalledWith('asm_1');
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ changed: true });
    expect(readdress).toHaveBeenCalledWith({
      assessmentId: 'asm_1',
      organizationId: 'org-a',
      recipientEmail: 'new@example.com',
      uid: 'u1',
      at: '2026-12-20T12:00:00.000Z',
    });
  });

  it.each([
    ['an ordinary member', { user: { organizationId: 'org-a', role: 'member' } }, 403],
    ['an administrator of another organization', { user: { organizationId: 'org-b', role: 'admin' } }, 404],
    ['an account with no profile', { user: null }, 404],
    ['a vendor portal session (same answer as an unknown id)', { token: { portalAssessmentId: 'asm_1' } }, 404],
  ])('refuses %s and changes nothing', async (_who, opts, status) => {
    const { deps, readdress } = setup(opts as any);
    const res = mockRes();
    await handleOrgPortalLinkRecipient(req(), res, deps, { readdress }, now, async () => {});
    expect(res.statusCode).toBe(status);
    expect(readdress).not.toHaveBeenCalled();
  });

  it.each([
    [{ assessmentId: 'asm_1' }],
    [{ assessmentId: 'asm_1', recipientEmail: 'not-an-address' }],
    [{ assessmentId: 'asm_1', recipientEmail: { $ne: null } }],
    // Cyrillic letters that look like Latin ones.
    [{ assessmentId: 'asm_1', recipientEmail: 'vendor@ex\u0430mple.com' }],
    [{ assessmentId: 'asm_1', recipientEmail: 'v\u0435ndor@example.com' }],
    [{ recipientEmail: 'new@example.com' }],
  ])('refuses a request without an explicit, valid address: %j', async (body) => {
    const { deps, readdress } = setup();
    const res = mockRes();
    await handleOrgPortalLinkRecipient(req(body as any), res, deps, { readdress }, now, async () => {});
    expect(res.statusCode).toBe(400);
    expect(readdress).not.toHaveBeenCalled();
  });

  it.each([
    [{ outcome: 'contact_differs' }, 409],
    [{ outcome: 'closed' }, 409],
    [{ outcome: 'no_private_link' }, 409],
  ])('reports %j without a change', async (result, status) => {
    const { deps, readdress } = setup({ result: result as PortalLinkReaddressResult });
    const res = mockRes();
    await handleOrgPortalLinkRecipient(req(), res, deps, { readdress }, now, async () => {});
    expect(res.statusCode).toBe(status);
    expect(res.body.changed).toBeUndefined();
  });

  describe('decision', () => {
    const base = {
      assessment: { organizationId: 'org-a', status: 'Sent' },
      organizationId: 'org-a',
      linkRecord: { key: 'K', recipientEmail: 'vendor@example.com' },
      vendorContactEmail: 'New@Example.com',
      requestedRecipient: 'new@example.com',
    };
    it('changes only when the confirmed address is the vendor\'s current address', () => {
      expect(decidePortalLinkReaddress(base)).toBe('changed');
      expect(decidePortalLinkReaddress({ ...base, requestedRecipient: 'other@example.com' })).toBe('contact_differs');
      expect(decidePortalLinkReaddress({ ...base, vendorContactEmail: '' })).toBe('contact_differs');
    });
    it('does nothing when the address is already the fixed one', () => {
      expect(decidePortalLinkReaddress({ ...base, vendorContactEmail: 'vendor@example.com', requestedRecipient: 'vendor@example.com' })).toBe('unchanged');
    });
    it('refuses another organization, a missing record and a submitted assessment', () => {
      expect(decidePortalLinkReaddress({ ...base, organizationId: 'org-b' })).toBe('no_private_link');
      expect(decidePortalLinkReaddress({ ...base, assessment: null })).toBe('no_private_link');
      expect(decidePortalLinkReaddress({ ...base, linkRecord: null })).toBe('no_private_link');
      expect(decidePortalLinkReaddress({ ...base, assessment: { organizationId: 'org-a', status: 'Under Review' } })).toBe('closed');
      expect(decidePortalLinkReaddress({ ...base, assessment: { organizationId: 'org-a', status: 'Completed' } })).toBe('closed');
    });
  });
});

describe('a portal session is bound to the version of its link', () => {
  const token = (extra: Record<string, unknown> = {}) => ({ uid: 'portal_a', portalAssessmentId: 'a', ...extra }) as any;
  it('accepts the session whose version is current', async () => {
    await expect(requirePortalAssessment(token(), 'a', async () => 0)).resolves.toBeUndefined();
    await expect(requirePortalAssessment(token({ portalLinkVersion: 2 }), 'a', async () => 2)).resolves.toBeUndefined();
  });
  it('refuses a session opened with an earlier link', async () => {
    await expect(requirePortalAssessment(token(), 'a', async () => 1)).rejects.toMatchObject({ status: 403 });
    await expect(requirePortalAssessment(token({ portalLinkVersion: 1 }), 'a', async () => 2)).rejects.toMatchObject({ status: 403 });
  });
  it('refuses a forged or malformed version', async () => {
    await expect(requirePortalAssessment(token({ portalLinkVersion: '1' }), 'a', async () => 1)).rejects.toMatchObject({ status: 403 });
    await expect(requirePortalAssessment(token({ portalLinkVersion: 3 }), 'a', async () => 1)).rejects.toMatchObject({ status: 403 });
  });
  it('still refuses another assessment before reading any version', async () => {
    const reader = vi.fn(async () => 0);
    await expect(requirePortalAssessment(token(), 'b', reader)).rejects.toMatchObject({ status: 403 });
    expect(reader).not.toHaveBeenCalled();
  });
});
