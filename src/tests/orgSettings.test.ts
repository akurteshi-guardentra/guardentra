// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { FRAMEWORK_PACKS } from '../lib/vendor/frameworkPacks';
import {
  cleanFrameworkPackDefaults,
  handleOrgSettings,
  parseOrgSettingsInput,
  type OrgSettingsStore,
} from '../../server/lib/orgSettings';

const pack = FRAMEWORK_PACKS[0];
const otherFrameworkPack = FRAMEWORK_PACKS.find((p) => p.frameworkId !== pack.frameworkId)!;

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; return res; };
  res.setHeader = () => undefined;
  return res as Response & { statusCode: number; body: any };
}
const req = (body: unknown, authorization: string | null = 'Bearer t') =>
  ({ headers: authorization ? { authorization } : {}, body }) as unknown as Request;
const status = (fn: () => unknown) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return (err as { status?: number }).status;
  }
};

describe('#436 B4: what the settings route accepts', () => {
  it('a cleaned name and industry', () => {
    expect(parseOrgSettingsInput({ profile: { name: '  Acme\u202e  Corp \n', industry: ' SaaS ' } })).toEqual({
      profile: { name: 'Acme Corp', industry: 'SaaS' },
    });
  });

  it('refuses plan, limits, counters, region and anything else', () => {
    for (const body of [
      { planId: 'gov' },
      { profile: { name: 'A', industry: 'SaaS' }, seatCap: 100 },
      { profile: { name: 'A', industry: 'SaaS', vendorCap: 9999 } },
      { profile: { name: 'A', industry: 'SaaS', dataRegion: 'us' } },
      { frameworkPackDefaults: {}, vendorCount: 0 },
      { logoUrl: 'https://outside.example/logo.png' },
      { subscriptionStatus: 'active' },
    ]) {
      expect(status(() => parseOrgSettingsInput(body)), JSON.stringify(body)).toBe(400);
    }
  });

  it('refuses an empty or oversized name, a missing industry and an empty request', () => {
    for (const body of [
      {},
      null,
      [],
      'x',
      { profile: null },
      { profile: { name: ' ', industry: 'SaaS' } },
      { profile: { name: 'x'.repeat(121), industry: 'SaaS' } },
      { profile: { name: 'A', industry: '' } },
      { profile: { name: 'A', industry: 'x'.repeat(81) } },
      { profile: { name: 5, industry: 'SaaS' } },
      { frameworkPackDefaults: 'all' },
      { frameworkPackDefaults: [] },
    ]) {
      expect(status(() => parseOrgSettingsInput(body)), JSON.stringify(body)).toBe(400);
    }
  });

  it('keeps only question sets that exist, each under its own framework', () => {
    expect(
      cleanFrameworkPackDefaults({
        [pack.frameworkId]: pack.packId,
        [otherFrameworkPack.frameworkId]: pack.packId, // a set of another framework
        made_up: 'made-up-pack',
        soc2: 7,
      }),
    ).toEqual({ [pack.frameworkId]: pack.packId });
    expect(cleanFrameworkPackDefaults(null)).toEqual({});
    expect(parseOrgSettingsInput({ frameworkPackDefaults: { x: 'y' } })).toEqual({ frameworkPackDefaults: {} });
  });
});

describe('#436 B4: POST /api/org/settings', () => {
  function setup(result: any = { outcome: 'changed', changed: ['name'] }, token: Record<string, unknown> = {}) {
    const store: OrgSettingsStore = { apply: vi.fn(async () => result) };
    const deps = {
      verifyIdToken: vi.fn(async () => ({ uid: 'a1', ...token }) as any),
      getUser: vi.fn(async () => ({ organizationId: 'org-a', role: 'admin' })),
    };
    return { store, deps };
  }
  const now = () => new Date('2026-12-23T12:00:00.000Z');
  const good = { profile: { name: 'Acme', industry: 'SaaS' } };

  it('passes only the caller and the cleaned settings to the store', async () => {
    const { store, deps } = setup();
    const res = mockRes();
    await handleOrgSettings(req(good), res, deps, store, now);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ changed: true, profile: { name: 'Acme', industry: 'SaaS' } });
    expect(store.apply).toHaveBeenCalledWith({ actorUid: 'a1', settings: good, at: '2026-12-23T12:00:00.000Z' });
  });

  it('answers unchanged, not an administrator and a missing organization', async () => {
    for (const [result, code, body] of [
      [{ outcome: 'unchanged' }, 200, { changed: false }],
      [{ outcome: 'not_admin' }, 403, { code: 'not_admin' }],
      [{ outcome: 'not_found' }, 404, { code: 'not_found' }],
    ] as const) {
      const { store, deps } = setup(result);
      const res = mockRes();
      await handleOrgSettings(req(good), res, deps, store, now);
      expect(res.statusCode).toBe(code);
      expect(res.body).toMatchObject(body);
    }
  });

  it('refuses bad input, no sign-in and a vendor portal session before touching the store', async () => {
    const a = setup();
    const resA = mockRes();
    await handleOrgSettings(req({ planId: 'gov' }), resA, a.deps, a.store, now);
    expect(resA.statusCode).toBe(400);
    const resB = mockRes();
    await handleOrgSettings(req(good, null), resB, a.deps, a.store, now);
    expect(resB.statusCode).toBe(401);
    const c = setup(undefined, { portalAssessmentId: 'asm_1' });
    const resC = mockRes();
    await handleOrgSettings(req(good), resC, c.deps, c.store, now);
    expect(resC.statusCode).toBe(404);
    expect(a.store.apply).not.toHaveBeenCalled();
    expect(c.store.apply).not.toHaveBeenCalled();
  });

  it('answers a store failure with a plain error and no detail', async () => {
    const { store, deps } = setup();
    (store.apply as any).mockRejectedValueOnce(new Error('secret internal detail'));
    const res = mockRes();
    await handleOrgSettings(req(good), res, deps, store, now);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });
});
