// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { FRAMEWORK_PACKS } from '../lib/vendor/frameworkPacks';
import {
  cleanFrameworkPackDefaults,
  handleAiFileReadingRead,
  handleOrgSettings,
  handleWeeklySummaryRead,
  orgAllowsAiFileReading,
  parseOrgSettingsInput,
  type OrgSettingsStore,
} from '../../server/lib/orgSettings';
import { orgWantsWeeklySummary, weeklySummaryEnabled } from '../../server/lib/reminders/weeklySummarySettings';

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

describe('#436 B9: the workspace switch for the weekly summary email', () => {
  const now = () => new Date('2026-12-26T12:00:00.000Z');
  function setup(user: Record<string, unknown> | null = { organizationId: 'org-a', role: 'member' }, token: Record<string, unknown> = {}) {
    const store: OrgSettingsStore = { apply: vi.fn(async () => ({ outcome: 'changed' as const, changed: ['weeklySummaryEmail'] })) };
    const deps = {
      verifyIdToken: vi.fn(async () => ({ uid: 'a1', ...token }) as any),
      getUser: vi.fn(async () => user),
    };
    return { store, deps };
  }

  it('is on unless an exact false is stored', () => {
    for (const value of [undefined, null, true, 'false', 0, {}]) {
      expect(orgWantsWeeklySummary({ weeklySummaryEmail: value }), String(value)).toBe(true);
    }
    expect(orgWantsWeeklySummary(null)).toBe(true);
    expect(orgWantsWeeklySummary({ weeklySummaryEmail: false })).toBe(false);
  });

  it('the deployment switch is off unless set', () => {
    expect(weeklySummaryEnabled({})).toBe(false);
    expect(weeklySummaryEnabled({ WEEKLY_SUMMARY_ENABLED: 'false' })).toBe(false);
    expect(weeklySummaryEnabled({ WEEKLY_SUMMARY_ENABLED: 'yes' })).toBe(false);
    expect(weeklySummaryEnabled({ WEEKLY_SUMMARY_ENABLED: 'TRUE' })).toBe(true);
  });

  it('accepts only a plain true or false and passes it to the store', async () => {
    expect(parseOrgSettingsInput({ weeklySummaryEmail: false })).toEqual({ weeklySummaryEmail: false });
    for (const value of ['false', 1, 0, null, {}, []]) {
      expect(status(() => parseOrgSettingsInput({ weeklySummaryEmail: value })), String(value)).toBe(400);
    }
    const a = setup();
    const res = mockRes();
    await handleOrgSettings(req({ weeklySummaryEmail: false }), res, a.deps, a.store, now);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ changed: true, weeklySummaryEmail: false });
    expect(a.store.apply).toHaveBeenLastCalledWith({
      actorUid: 'a1',
      settings: { weeklySummaryEmail: false },
      at: '2026-12-26T12:00:00.000Z',
    });
  });

  it('tells a member the state of the own workspace and reads nothing where no summary is sent', async () => {
    const a = setup();
    const read = vi.fn(async () => false);
    const on = mockRes();
    await handleWeeklySummaryRead(req(undefined), on, a.deps, read, () => true);
    expect(on.body).toEqual({ available: true, enabled: false });
    expect(read).toHaveBeenCalledWith('org-a');

    const off = mockRes();
    const unread = vi.fn(async () => true);
    await handleWeeklySummaryRead(req(undefined), off, a.deps, unread, () => false);
    expect(off.body).toEqual({ available: false, enabled: false });
    expect(unread).not.toHaveBeenCalled();
  });

  it('refuses a vendor portal session, a visitor and someone without a workspace', async () => {
    const read = vi.fn(async () => true);
    const portal = setup(undefined, { portalAssessmentId: 'asm_1' });
    const resA = mockRes();
    await handleWeeklySummaryRead(req(undefined), resA, portal.deps, read, () => true);
    expect(resA.statusCode).toBe(404);
    const resB = mockRes();
    await handleWeeklySummaryRead(req(undefined, null), resB, setup().deps, read, () => true);
    expect(resB.statusCode).toBe(401);
    for (const user of [null, { role: 'admin' }, { organizationId: 'org-a', role: 'member', seatCountApplied: false }]) {
      const res = mockRes();
      await handleWeeklySummaryRead(req(undefined), res, setup(user).deps, read, () => true);
      expect(res.statusCode, JSON.stringify(user)).toBe(403);
    }
    expect(read).not.toHaveBeenCalled();
  });
});

describe('#437: the workspace choice to let AI reviews read uploaded files', () => {
  const now = () => new Date('2026-12-25T12:00:00.000Z');
  function setup(user: Record<string, unknown> | null = { organizationId: 'org-a', role: 'member' }, token: Record<string, unknown> = {}) {
    const store: OrgSettingsStore = { apply: vi.fn(async () => ({ outcome: 'changed' as const, changed: ['aiFileReading'] })) };
    const deps = {
      verifyIdToken: vi.fn(async () => ({ uid: 'a1', ...token }) as any),
      getUser: vi.fn(async () => user),
    };
    return { store, deps };
  }

  it('only an exact true is on', () => {
    for (const value of [undefined, null, false, 'true', 1, 'on', {}, []]) {
      expect(orgAllowsAiFileReading({ aiFileReading: value }), String(value)).toBe(false);
    }
    expect(orgAllowsAiFileReading(null)).toBe(false);
    expect(orgAllowsAiFileReading({})).toBe(false);
    expect(orgAllowsAiFileReading({ aiFileReading: true })).toBe(true);
  });

  it('accepts only a plain true or false', () => {
    expect(parseOrgSettingsInput({ aiFileReading: true })).toEqual({ aiFileReading: true });
    expect(parseOrgSettingsInput({ aiFileReading: false })).toEqual({ aiFileReading: false });
    for (const value of ['true', 1, 0, null, 'on', {}, []]) {
      expect(status(() => parseOrgSettingsInput({ aiFileReading: value })), String(value)).toBe(400);
    }
  });

  it('saves on only where the deployment reads files; off can always be saved', async () => {
    const a = setup();
    const refused = mockRes();
    await handleOrgSettings(req({ aiFileReading: true }), refused, a.deps, a.store, now, () => false);
    expect(refused.statusCode).toBe(409);
    expect(a.store.apply).not.toHaveBeenCalled();

    const off = mockRes();
    await handleOrgSettings(req({ aiFileReading: false }), off, a.deps, a.store, now, () => false);
    expect(off.statusCode).toBe(200);
    expect(off.body).toEqual({ changed: true, aiFileReading: false });

    const on = mockRes();
    await handleOrgSettings(req({ aiFileReading: true }), on, a.deps, a.store, now, () => true);
    expect(on.statusCode).toBe(200);
    expect(a.store.apply).toHaveBeenLastCalledWith({
      actorUid: 'a1',
      settings: { aiFileReading: true },
      at: '2026-12-25T12:00:00.000Z',
    });
  });

  it('tells a member the state of the own workspace and reads nothing where files are not read', async () => {
    const { deps } = setup();
    const readOrg = vi.fn(async (id: string) => id === 'org-a');
    const on = mockRes();
    await handleAiFileReadingRead(req(undefined), on, deps, readOrg, () => true);
    expect(on.body).toEqual({ available: true, enabled: true });
    expect(readOrg).toHaveBeenCalledWith('org-a');

    readOrg.mockClear();
    const unavailable = mockRes();
    await handleAiFileReadingRead(req(undefined), unavailable, deps, readOrg, () => false);
    expect(unavailable.body).toEqual({ available: false, enabled: false });
    expect(readOrg).not.toHaveBeenCalled();

    const missing = mockRes();
    await handleAiFileReadingRead(req(undefined), missing, deps, async () => false, () => true);
    expect(missing.body).toEqual({ available: true, enabled: false });
  });

  it('refuses no sign-in, a vendor portal session, a person without a workspace and an unclaimed seat', async () => {
    const readOrg = vi.fn(async () => true);
    const cases: [ReturnType<typeof setup>, string | null, number][] = [
      [setup(), null, 401],
      [setup(undefined, { portalAssessmentId: 'asm_1' }), 'Bearer t', 404],
      [setup(null), 'Bearer t', 403],
      [setup({ role: 'member' }), 'Bearer t', 403],
      [setup({ organizationId: 'org-a', role: 'member', seatCountApplied: false }), 'Bearer t', 403],
    ];
    for (const [s, auth, code] of cases) {
      const res = mockRes();
      await handleAiFileReadingRead(req(undefined, auth), res, s.deps, readOrg, () => true);
      expect(res.statusCode, String(code)).toBe(code);
    }
    expect(readOrg).not.toHaveBeenCalled();
  });

  it('answers a failed read with a plain error', async () => {
    const { deps } = setup();
    const res = mockRes();
    await handleAiFileReadingRead(req(undefined), res, deps, async () => { throw new Error('secret internal detail'); }, () => true);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });
});
