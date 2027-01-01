// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { HttpError } from '../../server/lib/evidenceAccess';
import { PlanFeatureError } from '../../server/lib/planFeatures';
import { planAllowsFeature } from '../../server/lib/plans';
import { domainRecordValue, type SsoDomainRecord, type SsoSettings } from '../../server/lib/sso/ssoPolicy';
import type { SsoCompleteResult, SsoIdentityPlatform, SsoMemberView, SsoStore } from '../../server/lib/sso/ssoStore';
import type { SsoDeps } from '../../server/lib/sso/ssoHandlers';
import { createSsoRouter } from '../../server/routes/sso';
import { TEST_IDP_CERTIFICATE } from './fixtures/ssoCertificates';

const PROVIDER = 'saml.ge-00000000000000aa';
const ENTERPRISE = { planId: 'enterprise', subscriptionStatus: 'active', seatCount: 1, seatCap: 100 };
const providerBody = { idpEntityId: 'https://idp.example.test/entity', ssoUrl: 'https://idp.example.test/sso', certificate: TEST_IDP_CERTIFICATE };

/** Tokens in these tests are JSON; "bad" does not verify. */
const token = (claims: Record<string, unknown>) => `Bearer ${JSON.stringify(claims)}`;
const saml = (uid: string, email: string, extra: Record<string, unknown> = {}) =>
  token({ uid, email, firebase: { sign_in_provider: PROVIDER }, ...extra });

function setup(options: {
  views?: Record<string, SsoMemberView | null>;
  domains?: Record<string, SsoDomainRecord>;
  txt?: string[][] | Error;
  complete?: SsoCompleteResult;
  env?: Record<string, string>;
  /** What the account itself lists; by default the company provider alone, with the address of `saml()`. */
  methods?: { providerId: string; email: string | null }[];
  switchedOff?: boolean;
} = {}) {
  const calls: string[] = [];
  const views = options.views || {};
  const store: SsoStore = {
    readForMember: vi.fn(async (uid) => views[uid] ?? null),
    getDomainRecord: vi.fn(async (domain) => options.domains?.[domain] ?? null),
    setDomain: vi.fn(async ({ domain, token: t }) => {
      calls.push('store.setDomain');
      return { domain, domainToken: t, domainStatus: 'pending' } as SsoSettings;
    }),
    confirmDomain: vi.fn(async ({ domain, token: t, newProviderId }) => {
      calls.push('store.confirmDomain');
      return { domain, domainToken: t, domainStatus: 'verified', providerId: newProviderId, spEntityId: 'sp' } as SsoSettings;
    }),
    reserveProvider: vi.fn(async () => {
      calls.push('store.reserveProvider');
      return {
        providerId: PROVIDER, spEntityId: 'https://guardentra.com/sso/ge-00000000000000aa', domain: 'acme.example', organizationId: 'orgA',
        switchedOff: options.switchedOff === true,
      };
    }),
    saveProvider: vi.fn(async (input) => {
      calls.push('store.saveProvider');
      return {
        domain: 'acme.example', domainStatus: 'verified', providerId: input.providerId, idpEntityId: input.idpEntityId,
        ssoUrl: input.ssoUrl, certificates: input.certificates, state: 'ready',
      } as SsoSettings;
    }),
    setState: vi.fn(async ({ on }) => {
      calls.push(`store.setState:${on}`);
      return { domain: 'acme.example', domainStatus: 'verified', providerId: PROVIDER, idpEntityId: 'e', state: on ? 'on' : 'off' } as SsoSettings;
    }),
    complete: vi.fn(async (): Promise<SsoCompleteResult> => {
      calls.push('store.complete');
      return options.complete || ({ outcome: 'joined', organizationId: 'orgA' } satisfies SsoCompleteResult);
    }),
  };
  const identity: SsoIdentityPlatform = {
    upsertSamlProvider: vi.fn(async () => { calls.push('identity.upsert'); }),
    setProviderEnabled: vi.fn(async (_id, enabled) => { calls.push(`identity.enabled:${enabled}`); }),
    markEmailVerified: vi.fn(async () => { calls.push('identity.verified'); }),
    signInMethods: vi.fn(async () => options.methods || [{ providerId: PROVIDER, email: 'Dana@acme.example' }]),
  };
  const deps: SsoDeps = {
    verifyIdToken: vi.fn(async (raw: string) => {
      if (raw === 'bad') throw new Error('bad token');
      return JSON.parse(raw) as DecodedIdToken;
    }),
    store,
    identity,
    lookupTxt: vi.fn(async () => {
      if (options.txt instanceof Error) throw options.txt;
      return options.txt || [];
    }),
    now: () => new Date('2027-01-10T12:00:00.000Z'),
    env: { SSO_ENABLED: 'true', GOOGLE_CLOUD_PROJECT: 'demo-project', PUBLIC_APP_URL: 'https://guardentra.com', ...options.env },
  };
  return { deps, store, identity, calls };
}

const adminOf = (settings: SsoSettings = {}, organization: Record<string, unknown> = ENTERPRISE): SsoMemberView => ({
  role: 'admin', organizationId: 'orgA', organization, plan: planAllowsFeature(organization, 'singleSignOn'), settings,
});
const memberOf = (settings: SsoSettings = {}): SsoMemberView => ({
  role: 'member', organizationId: 'orgA', organization: ENTERPRISE, plan: planAllowsFeature(ENTERPRISE, 'singleSignOn'), settings,
});
const connected: SsoSettings = {
  domain: 'acme.example', domainToken: 't'.repeat(48), domainStatus: 'verified', providerId: PROVIDER,
  spEntityId: 'https://guardentra.com/sso/ge-00000000000000aa', idpEntityId: 'https://idp.example.test/entity',
  ssoUrl: 'https://idp.example.test/sso', certificates: [{ fingerprint: 'f', expiresAt: '2036-01-01T00:00:00.000Z' }], state: 'ready',
};

let close: (() => void) | null = null;
afterEach(() => {
  close?.();
  close = null;
});

async function serve(t: ReturnType<typeof setup>) {
  const app = express();
  app.use(express.json());
  app.use('/api/sso', createSsoRouter(t.deps));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  close = () => server.close();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sso`;
  return async (path: string, authorization?: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as any };
  };
}

describe('issue 532: the switch', () => {
  it('answers 404 on every path while off, before a token is read or anything is looked up', async () => {
    const t = setup({ env: { SSO_ENABLED: 'false' }, views: { a: adminOf(connected) }, domains: { 'acme.example': { organizationId: 'orgA', providerId: PROVIDER, open: true, verifiedAt: 'x' } } });
    const call = await serve(t);
    const a = token({ uid: 'a' });
    expect((await call('/discover', undefined, { email: 'dana@acme.example' })).status).toBe(404);
    expect((await call('/complete', saml('n', 'dana@acme.example'), {})).status).toBe(404);
    expect((await call('/settings', a)).status).toBe(404);
    expect((await call('/settings/domain', a, { domain: 'acme.example' })).status).toBe(404);
    expect((await call('/settings/domain/check', a, {})).status).toBe(404);
    expect((await call('/settings/provider', a, providerBody)).status).toBe(404);
    expect((await call('/settings/state', a, { on: true })).status).toBe(404);
    expect(t.deps.verifyIdToken).not.toHaveBeenCalled();
    expect(t.calls).toEqual([]);
    expect(t.store.getDomainRecord).not.toHaveBeenCalled();
  });
});

describe('issue 532: finding a company sign-in from the sign-in page', () => {
  const domains = {
    'acme.example': { organizationId: 'orgA', providerId: PROVIDER, open: true, verifiedAt: 'x' },
    'closed.example': { organizationId: 'orgB', providerId: 'saml.ge-00000000000000bb', open: false, verifiedAt: 'x' },
    'half.example': { organizationId: 'orgC', providerId: null, open: true, verifiedAt: 'x' },
  };

  it('names the provider entry only for a domain that has it switched on', async () => {
    const call = await serve(setup({ domains }));
    expect((await call('/discover', undefined, { email: 'Dana@ACME.example' })).body).toEqual({ available: true, providerId: PROVIDER });
    for (const email of ['x@closed.example', 'x@half.example', 'x@unknown.example', 'not-an-address', '', null, { a: 1 }]) {
      const r = await call('/discover', undefined, { email });
      expect(r.status).toBe(200);
      // Never the workspace, and nothing that tells "closed" from "unknown".
      expect(r.body, JSON.stringify(email)).toEqual({ available: false });
    }
  });
});

describe('issue 532: the settings an administrator and a member see', () => {
  it('refuses a missing or bad token, a vendor session and someone without a workspace', async () => {
    const call = await serve(setup({ views: { a: adminOf() } }));
    expect((await call('/settings')).status).toBe(401);
    expect((await call('/settings', 'Bearer bad')).status).toBe(401);
    expect((await call('/settings', token({ uid: 'portal_1', portalAssessmentId: 'as1' }))).status).toBe(404);
    expect((await call('/settings', token({ uid: 'nobody' }))).status).toBe(403);
  });

  it('shows an administrator the setup, with the DNS record and our two values', async () => {
    const call = await serve(setup({ views: { a: adminOf({ domain: 'acme.example', domainToken: 'abc', domainStatus: 'pending' }) } }));
    const r = await call('/settings', token({ uid: 'a' }));
    expect(r.body).toMatchObject({
      isAdmin: true, included: true, domain: 'acme.example', domainStatus: 'pending',
      dnsRecord: { type: 'TXT', host: 'acme.example', value: domainRecordValue('abc') },
      providerId: null, state: null, acsUrl: 'https://demo-project.firebaseapp.com/__/auth/handler',
    });
  });

  it('shows a workspace without the plan nothing that is stored, once it is switched off', async () => {
    const call = await serve(setup({ views: { a: adminOf({ ...connected, state: 'off' }, { planId: 'starter', subscriptionStatus: 'active' }) } }));
    const r = await call('/settings', token({ uid: 'a' }));
    expect(r.body).toMatchObject({ isAdmin: true, included: false, domain: null, providerId: null, idpEntityId: null, state: null, dnsRecord: null });
  });

  it('shows a member only whether it is on, and the entry to connect', async () => {
    const t = setup({ views: { on: memberOf({ ...connected, state: 'on' }), ready: memberOf(connected), off: memberOf({ ...connected, state: 'off' }) } });
    const call = await serve(t);
    expect((await call('/settings', token({ uid: 'on' }))).body).toEqual({ isAdmin: false, on: true, providerId: PROVIDER });
    expect((await call('/settings', token({ uid: 'ready' }))).body).toEqual({ isAdmin: false, on: false, providerId: null });
    expect((await call('/settings', token({ uid: 'off' }))).body).toEqual({ isAdmin: false, on: false, providerId: null });
  });
});

describe('issue 532: proving the domain', () => {
  it('refuses a domain that is not one before anything is stored', async () => {
    const t = setup({ views: { a: adminOf() } });
    const call = await serve(t);
    expect((await call('/settings/domain', token({ uid: 'a' }), { domain: 'gmail.com' })).status).toBe(400);
    expect((await call('/settings/domain', token({ uid: 'a' }), { domain: 'nope' })).status).toBe(400);
    expect((await call('/settings/domain', token({ uid: 'a' }), {})).status).toBe(400);
    expect(t.calls).toEqual([]);
  });

  it('passes the store its refusal on (not an administrator, not the plan)', async () => {
    const t = setup();
    (t.store.setDomain as any).mockRejectedValue(new HttpError(403, 'Administrator permission required'));
    const call = await serve(t);
    const r = await call('/settings/domain', token({ uid: 'm' }), { domain: 'acme.example' });
    expect(r.status).toBe(403);
  });

  it('stores a new random record value and returns it', async () => {
    const t = setup({ views: { a: adminOf() } });
    const call = await serve(t);
    const r = await call('/settings/domain', token({ uid: 'a' }), { domain: 'Acme.Example' });
    expect(r.status).toBe(200);
    expect(r.body.dnsRecord.host).toBe('acme.example');
    expect(r.body.dnsRecord.value).toMatch(/^guardentra-domain-verification=[0-9a-f]{48}$/);
    expect(t.store.setDomain).toHaveBeenCalledWith(expect.objectContaining({ actorUid: 'a', domain: 'acme.example' }));
  });

  const pending: SsoSettings = { domain: 'acme.example', domainToken: 'a'.repeat(48), domainStatus: 'pending' };

  it('confirms only when the exact record is in DNS', async () => {
    const missing = setup({ views: { a: adminOf(pending) }, txt: [['v=spf1 -all'], [domainRecordValue('b'.repeat(48))]] });
    expect((await (await serve(missing))('/settings/domain/check', token({ uid: 'a' }), {})).status).toBe(409);
    expect(missing.calls).toEqual([]);
    close?.();

    const present = setup({ views: { a: adminOf(pending) }, txt: [[domainRecordValue('a'.repeat(48))]] });
    const r = await (await serve(present))('/settings/domain/check', token({ uid: 'a' }), {});
    expect(r.status).toBe(200);
    expect(r.body.domainStatus).toBe('verified');
    expect(present.deps.lookupTxt).toHaveBeenCalledWith('acme.example');
    expect(present.store.confirmDomain).toHaveBeenCalledWith(
      expect.objectContaining({ actorUid: 'a', domain: 'acme.example', token: 'a'.repeat(48), newProviderId: expect.stringMatching(/^saml\.ge-[0-9a-f]{16}$/) }),
    );
  });

  it('asks DNS nothing for a member, a workspace without the plan, or before a domain is typed', async () => {
    const t = setup({
      views: { m: memberOf(pending), s: adminOf(pending, { planId: 'starter', subscriptionStatus: 'active' }), e: adminOf({}) },
      txt: [[domainRecordValue('a'.repeat(48))]],
    });
    const call = await serve(t);
    expect((await call('/settings/domain/check', token({ uid: 'm' }), {})).status).toBe(403);
    expect((await call('/settings/domain/check', token({ uid: 's' }), {})).status).toBe(403);
    expect((await call('/settings/domain/check', token({ uid: 'e' }), {})).status).toBe(409);
    expect(t.deps.lookupTxt).not.toHaveBeenCalled();
    expect(t.calls).toEqual([]);
  });

  it('says "try again" when DNS cannot be asked, and confirms nothing', async () => {
    const t = setup({ views: { a: adminOf(pending) }, txt: new Error('SERVFAIL') });
    const r = await (await serve(t))('/settings/domain/check', token({ uid: 'a' }), {});
    expect(r.status).toBe(503);
    expect(t.calls).toEqual([]);
  });
});

describe('issue 532: connecting the provider and switching on', () => {
  const verified: SsoSettings = { domain: 'acme.example', domainToken: 'a'.repeat(48), domainStatus: 'verified', providerId: PROVIDER, spEntityId: 'sp' };

  it('creates the entry at the identity service, then stores the public details only', async () => {
    const t = setup({ views: { a: adminOf(verified) } });
    const r = await (await serve(t))('/settings/provider', token({ uid: 'a' }), providerBody);
    expect(r.status).toBe(200);
    expect(t.calls).toEqual(['store.reserveProvider', 'identity.upsert', 'store.saveProvider']);
    expect(t.identity.upsertSamlProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: PROVIDER, enabled: true, idpEntityId: providerBody.idpEntityId, ssoUrl: providerBody.ssoUrl,
        spEntityId: 'https://guardentra.com/sso/ge-00000000000000aa',
        acsUrl: 'https://demo-project.firebaseapp.com/__/auth/handler',
      }),
    );
    const saved = (t.store.saveProvider as any).mock.calls[0][0];
    expect(saved.certificates[0]).toEqual({ fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), expiresAt: expect.any(String) });
    expect(JSON.stringify(saved)).not.toContain('BEGIN CERTIFICATE');
    // Saving never opens sign-in by itself.
    expect(r.body.state).toBe('ready');
  });

  it('calls the identity service for nobody but an administrator of an Enterprise workspace', async () => {
    const t = setup({ views: { m: memberOf(verified), s: adminOf(verified, { planId: 'business', subscriptionStatus: 'active' }) } });
    const call = await serve(t);
    expect((await call('/settings/provider', token({ uid: 'm' }), providerBody)).status).toBe(403);
    expect((await call('/settings/provider', token({ uid: 's' }), providerBody)).status).toBe(403);
    expect((await call('/settings/provider', token({ uid: 'x' }), providerBody)).status).toBe(403);
    expect((await call('/settings/state', token({ uid: 'm' }), { on: true })).status).toBe(403);
    expect((await call('/settings/state', token({ uid: 's' }), { on: true })).status).toBe(403);
    expect(t.calls).toEqual([]);
  });

  it('stores nothing when the identity service refuses the details', async () => {
    const t = setup({ views: { a: adminOf(verified) } });
    (t.identity.upsertSamlProvider as any).mockRejectedValue(Object.assign(new Error('secret detail'), { code: 'auth/invalid-config' }));
    const r = await (await serve(t))('/settings/provider', token({ uid: 'a' }), providerBody);
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.body)).not.toContain('secret detail');
    expect(t.calls).toEqual(['store.reserveProvider']);
  });

  it('says so when the service took the details and our record did not', async () => {
    const t = setup({ views: { a: adminOf(verified) } });
    (t.store.saveProvider as any).mockRejectedValue(new HttpError(409, 'The setup was changed in the meantime. Open Settings again.'));
    const r = await (await serve(t))('/settings/provider', token({ uid: 'a' }), providerBody);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('save the details once more');
    (t.store.saveProvider as any).mockRejectedValue(new Error('database down'));
    const again = await (await serve(t))('/settings/provider', token({ uid: 'a' }), providerBody);
    expect(again.status).toBe(503);
    expect(JSON.stringify(again.body)).not.toContain('database down');
  });

  it('new details do not re-enable an entry that was switched off', async () => {
    const off = setup({ views: { a: adminOf({ ...connected, state: 'off' }) }, switchedOff: true });
    await (await serve(off))('/settings/provider', token({ uid: 'a' }), providerBody);
    expect(off.identity.upsertSamlProvider).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    close?.();
    const ready = setup({ views: { a: adminOf(connected) } });
    await (await serve(ready))('/settings/provider', token({ uid: 'a' }), providerBody);
    expect(ready.identity.upsertSamlProvider).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  });

  it('a workspace that left Enterprise sees that sign-in is still on and can switch it off, nothing more', async () => {
    const starter = { planId: 'starter', subscriptionStatus: 'active' };
    const t = setup({ views: { a: adminOf({ ...connected, state: 'on' }, starter), r: adminOf(connected, starter), m: memberOf({ ...connected, state: 'on' }) } });
    const call = await serve(t);
    const seen = await call('/settings', token({ uid: 'a' }));
    expect(seen.body).toMatchObject({ included: false, state: 'on', domain: 'acme.example' });
    // Saved and never switched on: the entry is live at the service, so this is shown too.
    expect((await call('/settings', token({ uid: 'r' }))).body).toMatchObject({ included: false, state: 'ready', domain: 'acme.example' });
    // The shared refusal of every paid feature.
    expect(await call('/settings/state', token({ uid: 'a' }), { on: true })).toEqual({
      status: 403,
      body: { error: 'Single sign-on is part of the Enterprise plan.', code: 'plan_feature_required', feature: 'singleSignOn', requiredPlan: 'enterprise' },
    });
    expect((await call('/settings/provider', token({ uid: 'a' }), providerBody)).status).toBe(403);
    // The same answer when the refusal comes from the store's own check in its transaction.
    (t.store.setDomain as any).mockRejectedValueOnce(new PlanFeatureError(planAllowsFeature(starter, 'singleSignOn')));
    expect((await call('/settings/domain', token({ uid: 'a' }), { domain: 'acme.example' })).body.code).toBe('plan_feature_required');
    expect((await call('/settings/state', token({ uid: 'm' }), { on: false })).status).toBe(403);
    expect(t.calls).toEqual([]);
    const off = await call('/settings/state', token({ uid: 'a' }), { on: false });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ included: false, state: 'off' });
    expect(t.calls).toEqual(['store.setState:false', 'identity.enabled:false']);
  });

  it('a workspace without the plan sees nothing stored once it is off, or before a provider is connected', async () => {
    const starter = { planId: 'starter', subscriptionStatus: 'active' };
    const t = setup({ views: { o: adminOf({ ...connected, state: 'off' }, starter), v: adminOf(verified, starter) } });
    const call = await serve(t);
    for (const uid of ['o', 'v']) {
      expect((await call('/settings', token({ uid }))).body, uid).toMatchObject({ included: false, state: null, domain: null });
    }
  });

  it('a refused switch-on leaves an entry that was off disabled at the service', async () => {
    const t = setup({ views: { a: adminOf({ ...connected, state: 'off' }), r: adminOf(connected) } });
    (t.store.setState as any).mockRejectedValue(new HttpError(403, 'Company sign-in is part of the Enterprise plan.'));
    const call = await serve(t);
    expect((await call('/settings/state', token({ uid: 'a' }), { on: true })).status).toBe(403);
    expect(t.calls).toEqual(['identity.enabled:true', 'identity.enabled:false']);
    // An entry that was only saved was enabled before; it is left as it was.
    t.calls.length = 0;
    expect((await call('/settings/state', token({ uid: 'r' }), { on: true })).status).toBe(403);
    expect(t.calls).toEqual(['identity.enabled:true']);
  });

  it('refuses bad details before anything is called', async () => {
    const t = setup({ views: { a: adminOf(verified) } });
    const r = await (await serve(t))('/settings/provider', token({ uid: 'a' }), { ...providerBody, ssoUrl: 'http://idp.example.test' });
    expect(r.status).toBe(400);
    expect(t.calls).toEqual([]);
  });

  it('switches on: the entry first, then our record', async () => {
    const t = setup({ views: { a: adminOf(connected) } });
    const r = await (await serve(t))('/settings/state', token({ uid: 'a' }), { on: true });
    expect(r.status).toBe(200);
    expect(t.calls).toEqual(['identity.enabled:true', 'store.setState:true']);
    expect(r.body.state).toBe('on');
  });

  it('switches off: our record first, so nobody new gets in even if the service fails', async () => {
    const t = setup({ views: { a: adminOf({ ...connected, state: 'on' }) } });
    (t.identity.setProviderEnabled as any).mockRejectedValue(new Error('down'));
    const r = await (await serve(t))('/settings/state', token({ uid: 'a' }), { on: false });
    expect(r.status).toBe(502);
    expect(t.calls).toEqual(['store.setState:false']);
  });

  it('does not switch on when the service refuses, and takes only true or false', async () => {
    const t = setup({ views: { a: adminOf(connected), n: adminOf({ domain: 'acme.example', domainStatus: 'verified', providerId: PROVIDER }) } });
    (t.identity.setProviderEnabled as any).mockRejectedValueOnce(new Error('down'));
    const call = await serve(t);
    expect((await call('/settings/state', token({ uid: 'a' }), { on: true })).status).toBe(502);
    for (const on of ['true', 1, 'yes', null, undefined]) {
      expect((await call('/settings/state', token({ uid: 'a' }), { on })).status, String(on)).toBe(400);
    }
    // No provider details yet.
    expect((await call('/settings/state', token({ uid: 'n' }), { on: true })).status).toBe(409);
    expect(t.calls).toEqual([]);
  });
});

describe('issue 532: the first sign-in', () => {
  it('takes provider, address and name from the verified token only', async () => {
    const t = setup();
    const r = await (await serve(t))(
      '/complete',
      saml('new1', 'dana@acme.example', { name: 'Dana Lee' }),
      { email: 'boss@other.example', organizationId: 'orgZ', role: 'admin', signInProvider: 'saml.ge-00000000000000bb' },
    );
    expect(r).toEqual({ status: 200, body: { outcome: 'joined' } });
    expect(t.store.complete).toHaveBeenCalledWith({
      uid: 'new1', email: 'dana@acme.example', displayName: 'Dana Lee', signInProvider: PROVIDER, onlySignInMethod: true,
      at: '2027-01-10T12:00:00.000Z',
    });
    expect(t.identity.signInMethods).toHaveBeenCalledWith('new1');
    expect(t.calls).toEqual(['store.complete', 'identity.verified']);
  });

  it('refuses a password, Google or vendor session, and a session without an address, before the store', async () => {
    const t = setup();
    const call = await serve(t);
    const sessions = [
      token({ uid: 'p', email: 'dana@acme.example', firebase: { sign_in_provider: 'password' } }),
      token({ uid: 'g', email: 'dana@acme.example', firebase: { sign_in_provider: 'google.com' } }),
      token({ uid: 'o', email: 'dana@acme.example', firebase: { sign_in_provider: 'saml.other-project' } }),
      token({ uid: 'n', firebase: { sign_in_provider: PROVIDER } }),
      token({ uid: 'x', email: 'dana@acme.example' }),
    ];
    for (const session of sessions) {
      expect((await call('/complete', session, {})).status, session).toBe(409);
    }
    expect((await call('/complete', token({ uid: 'portal_1', portalAssessmentId: 'a', email: 'd@acme.example', firebase: { sign_in_provider: PROVIDER } }), {})).status).toBe(404);
    expect((await call('/complete', undefined, {})).status).toBe(401);
    expect(t.calls).toEqual([]);
  });

  it('refuses when the company provider did not itself state the account address', async () => {
    const cases: { providerId: string; email: string | null }[][] = [
      // The provider was attached to an account that carries a colleague's address.
      [{ providerId: 'password', email: 'dana@acme.example' }, { providerId: PROVIDER, email: 'intern@acme.example' }],
      // The address was changed after the provider created the account.
      [{ providerId: PROVIDER, email: 'intern@acme.example' }],
      // The provider gave no address, or the account does not list this provider at all.
      [{ providerId: PROVIDER, email: null }],
      [{ providerId: PROVIDER, email: '' }],
      [{ providerId: 'saml.ge-00000000000000bb', email: 'dana@acme.example' }],
      [{ providerId: 'password', email: 'dana@acme.example' }],
      [],
    ];
    for (const methods of cases) {
      const t = setup({ methods });
      const r = await (await serve(t))('/complete', saml('u', 'dana@acme.example'), {});
      expect(r, JSON.stringify(methods)).toEqual({ status: 409, body: { outcome: 'not_set_up' } });
      // Nobody is put in, and no address is marked as confirmed.
      expect(t.calls, JSON.stringify(methods)).toEqual([]);
      close?.();
    }
  });

  it('tells the store when the account has another way to sign in', async () => {
    const t = setup({ methods: [{ providerId: PROVIDER, email: 'dana@acme.example' }, { providerId: 'password', email: 'dana@acme.example' }] });
    await (await serve(t))('/complete', saml('u', 'dana@acme.example'), {});
    expect(t.store.complete).toHaveBeenCalledWith(expect.objectContaining({ onlySignInMethod: false }));
  });

  it('lets nobody in when the account cannot be read', async () => {
    const t = setup();
    (t.identity.signInMethods as any).mockRejectedValue(new Error('down'));
    const r = await (await serve(t))('/complete', saml('u', 'dana@acme.example'), {});
    expect(r.status).toBe(500);
    expect(t.calls).toEqual([]);
  });

  it('marks the address confirmed only for someone who is in, and not twice', async () => {
    for (const [outcome, status, verified] of [
      ['member', 200, true],
      ['no_seat', 409, false],
      ['not_open', 403, false],
      ['not_set_up', 403, false],
      ['other_workspace', 403, false],
    ] as const) {
      const t = setup({ complete: { outcome } });
      const r = await (await serve(t))('/complete', saml('u', 'dana@acme.example'), {});
      expect(r, outcome).toEqual({ status, body: { outcome } });
      expect(t.calls.includes('identity.verified'), outcome).toBe(verified);
      close?.();
    }
    const already = setup();
    await (await serve(already))('/complete', saml('u', 'dana@acme.example', { email_verified: true }), {});
    expect(already.calls).toEqual(['store.complete']);
  });

  it('still lets the person in when the address cannot be marked', async () => {
    const t = setup();
    (t.identity.markEmailVerified as any).mockRejectedValue(new Error('down'));
    const r = await (await serve(t))('/complete', saml('u', 'dana@acme.example'), {});
    expect(r).toEqual({ status: 200, body: { outcome: 'joined' } });
  });
});
