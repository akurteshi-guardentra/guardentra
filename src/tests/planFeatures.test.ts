// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as clientPlans from '../lib/plans';
import * as serverPlans from '../../server/lib/plans';
import { currentPlanCard, planFeatureFromOrgData } from '../lib/usePlanFeature';
import { PlanFeatureError, planFeatureForOrgSnapshot, requirePlanFeature } from '../../server/lib/planFeatures';
import {
  activePartnerPlan,
  PartnerPlanFeatureError,
  partnerPlanFeature,
  partnerPoolsForClient,
  requirePartnerPlanFeature,
  vendorCountOf,
} from '../../server/lib/partner/partnerPlan';
import { assertPartnerPoolHasRoom, VendorMutationError } from '../../server/lib/vendorMutation';
import { confirmPartnerLink, partnerOverview, type PartnerStore } from '../../server/lib/partner/partnerAdmin';
import { parsePartnerOverview } from '../lib/partner/partnerClient';
import { PARTNER_PLANS as PAGE_PARTNER_PLANS } from '../lib/pricingPlans';

type Data = Record<string, unknown>;
const NEW = Date.parse('2027-02-01T00:00:00Z');
const OLD = Date.parse('2026-11-01T00:00:00Z');

describe('per-plan feature table', () => {
  it('is the same on the server and in the browser', () => {
    expect(serverPlans.PLAN_FEATURES).toEqual(clientPlans.PLAN_FEATURES);
    expect(serverPlans.PLAN_TIER_RANK).toEqual(clientPlans.PLAN_TIER_RANK);
    expect(serverPlans.PARTNER_PLANS).toEqual(clientPlans.PARTNER_PLANS);
  });

  it('takes nothing away that every workspace has today', () => {
    for (const feature of ['remediationTracking', 'automatedReminders', 'roleBasedAccess'] as const) {
      expect(serverPlans.PLAN_FEATURES[feature].enforced).toBe(false);
      for (const org of [
        { planId: 'starter', subscriptionStatus: 'none', createdAtMs: NEW }, // Free
        { planId: 'starter', subscriptionStatus: 'none', createdAtMs: OLD }, // workspace from before Free
        { planId: 'starter', subscriptionStatus: 'active', createdAtMs: NEW },
      ]) {
        expect(serverPlans.planAllowsFeature(org, feature).allowed).toBe(true);
        expect(clientPlans.planAllowsFeature(org, feature).allowed).toBe(true);
      }
    }
  });

  it('holds a new paid feature to its plan and the plans above it', () => {
    const paid = (planId: string) => ({ planId, subscriptionStatus: 'active', createdAtMs: NEW });
    const allowed = (org: Data, feature: serverPlans.PlanFeature) => serverPlans.planAllowsFeature(org, feature).allowed;
    const free = { planId: 'starter', subscriptionStatus: 'none', createdAtMs: NEW };
    expect(serverPlans.planAllowsFeature(free, 'customQuestionnaires')).toMatchObject({
      allowed: false, tier: 'free', requiredPlanId: 'professional', requiredPlanName: 'Professional', label: 'Custom questionnaires',
    });
    expect(allowed(paid('starter'), 'customQuestionnaires')).toBe(false);
    expect(allowed(paid('professional'), 'customQuestionnaires')).toBe(true);
    expect(allowed(paid('growth'), 'customQuestionnaires')).toBe(true); // retired plan ranks with Professional
    expect(allowed(paid('professional'), 'executiveReporting')).toBe(false);
    expect(allowed(paid('business'), 'executiveReporting')).toBe(true);
    expect(allowed(paid('business'), 'singleSignOn')).toBe(false);
    expect(allowed(paid('enterprise'), 'singleSignOn')).toBe(true);
    expect(allowed(paid('gov'), 'apiIntegrations')).toBe(true);
    // The plan id alone is not enough: it must be paid for.
    for (const subscriptionStatus of ['incomplete', 'paused', 'unpaid', 'canceled', undefined]) {
      for (const plans of [serverPlans, clientPlans]) {
        expect(plans.planAllowsFeature({ planId: 'enterprise', vendorCap: 25, subscriptionStatus, createdAtMs: OLD }, 'singleSignOn').allowed).toBe(false);
        expect(plans.planAllowsFeature({ planId: 'enterprise', subscriptionStatus, createdAtMs: OLD }, 'roleBasedAccess').allowed).toBe(true);
      }
    }
    expect(allowed({ ...paid('enterprise'), subscriptionStatus: 'past_due' }, 'singleSignOn')).toBe(true);
    expect(allowed({ ...paid('enterprise'), subscriptionStatus: 'trialing' }, 'singleSignOn')).toBe(true);
    // An unknown plan id is Starter, never more.
    expect(allowed(paid('platinum'), 'customQuestionnaires')).toBe(false);
    expect(serverPlans.isPlanFeature('constructor')).toBe(false);
    expect(clientPlans.isPlanFeature('singleSignOn')).toBe(true);
  });

  it('browser and server read the same decision from an org document', () => {
    const data = { planId: 'business', subscriptionStatus: 'active', createdAt: '2027-02-01T00:00:00.000Z' };
    expect(planFeatureFromOrgData(data, 'advancedAnalytics').allowed).toBe(true);
    expect(planFeatureFromOrgData(null, 'advancedAnalytics').allowed).toBe(false);
    const snap = { exists: true, data: () => data, createTime: { toMillis: () => NEW } };
    expect(planFeatureForOrgSnapshot(snap, 'advancedAnalytics').allowed).toBe(true);
    expect(planFeatureForOrgSnapshot({ exists: false, data: () => undefined }, 'advancedAnalytics').allowed).toBe(false);
  });

  it('requirePlanFeature refuses with a 403 the browser can show', async () => {
    const db = (org: Data | null) => ({
      collection: () => ({ doc: () => ({ get: async () => ({ exists: Boolean(org), data: () => org || undefined, createTime: { toMillis: () => NEW } }) }) }),
    }) as never;
    await expect(requirePlanFeature(db({ planId: 'enterprise', subscriptionStatus: 'active' }), 'o1', 'customWorkflows')).resolves.toMatchObject({ allowed: true });
    const refused = await requirePlanFeature(db({ planId: 'starter', subscriptionStatus: 'none' }), 'o1', 'customWorkflows').catch((e) => e);
    expect(refused).toBeInstanceOf(PlanFeatureError);
    expect(refused.status).toBe(403);
    expect(refused.body()).toEqual({
      error: 'Custom workflows is part of the Enterprise plan.', code: 'plan_feature_required', feature: 'customWorkflows', requiredPlan: 'enterprise',
    });
    await expect(requirePlanFeature(db(null), 'missing', 'customWorkflows')).rejects.toBeInstanceOf(PlanFeatureError);
  });
});

describe('partner program plans', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('the price page shows the numbers the server counts', () => {
    for (const plan of PAGE_PARTNER_PLANS) {
      const caps = serverPlans.PARTNER_PLANS[plan.id];
      expect(plan.features[0]).toBe(`${caps.pooledVendors.toLocaleString('en-US')} pooled vendors`);
      expect(plan.features[1]).toBe(`${caps.clientOrganizations ?? 'Unlimited'} client organizations`);
    }
  });

  it('partner extras follow the partner plan, and no plan means not included', async () => {
    expect(serverPlans.PARTNER_PLAN_FEATURES).toEqual(clientPlans.PARTNER_PLAN_FEATURES);
    expect(serverPlans.PARTNER_PLAN_RANK).toEqual(clientPlans.PARTNER_PLAN_RANK);
    const allowed = (planId: unknown, f: serverPlans.PartnerPlanFeature) => {
      const answer = serverPlans.partnerPlanAllowsFeature(planId, f).allowed;
      expect(clientPlans.partnerPlanAllowsFeature(planId, f).allowed).toBe(answer);
      return answer;
    };
    expect(['scale', 'elite'].map((p) => allowed(p, 'partnerApi'))).toEqual([false, true]);
    expect([serverPlans.isPartnerPlanFeature('partnerApi'), clientPlans.isPartnerPlanFeature('constructor')]).toEqual([true, false]);
    expect([null, 'launch', 'growth', 'scale', 'elite'].map((p) => allowed(p, 'cobrandedReports'))).toEqual([false, false, true, true, true]);
    expect([null, 'launch', 'growth', 'scale', 'elite'].map((p) => allowed(p, 'whiteLabelReports'))).toEqual([false, false, false, true, true]);
    expect([null, 'growth', 'scale', 'elite', 'toString'].map((p) => allowed(p, 'whiteLabelPlatform'))).toEqual([false, false, false, true, false]);
    const db = (record: Data | null) => ({
      collection: () => ({ doc: () => ({ get: async () => ({ exists: Boolean(record), data: () => record || undefined }) }) }),
    }) as never;
    expect(await partnerPlanFeature(db({ planId: 'scale', status: 'active' }), 'p1', 'whiteLabelReports')).toMatchObject({ allowed: true, planId: 'scale' });
    expect(await partnerPlanFeature(db({ planId: 'scale', status: 'ended' }), 'p1', 'cobrandedReports')).toMatchObject({ allowed: false, planId: null });
    expect((await partnerPlanFeature(db(null), 'p1', 'cobrandedReports')).allowed).toBe(false);
    expect((await partnerPlanFeature(db({ planId: 'elite', status: 'active' }), 'not a safe id!', 'partnerApi')).allowed).toBe(false);
    const refused = await requirePartnerPlanFeature(db({ planId: 'launch', status: 'active' }), 'p1', 'cobrandedReports').catch((e) => e);
    expect(refused).toBeInstanceOf(PartnerPlanFeatureError);
    expect(refused.body()).toEqual({
      error: 'Co-branded reports is part of the Growth partner plan.', code: 'plan_feature_required', feature: 'cobrandedReports', requiredPlan: 'growth',
    });
  });

  it('only an active record with a known plan counts', () => {
    expect(activePartnerPlan({ planId: 'launch', status: 'active' })?.pooledVendors).toBe(100);
    expect(activePartnerPlan({ planId: 'launch', status: 'ended' })).toBeNull();
    expect(activePartnerPlan({ planId: 'toString', status: 'active' })).toBeNull();
    expect(activePartnerPlan(null)).toBeNull();
    expect(vendorCountOf({ vendorCount: -3 })).toBe(0);
    expect(vendorCountOf({ vendorCount: 7 })).toBe(7);
  });

  // A small stand-in for the three collections the pool reads.
  function fakeDb(state: { links: Data[]; plans: Record<string, Data>; orgs: Record<string, Data> }) {
    const query = (filters: [string, unknown][] = []) => ({
      where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
      limit: () => query(filters),
      kind: 'query' as const,
      filters,
    });
    const db = {
      collection: (name: string) => ({ ...query(), doc: (id: string) => ({ kind: 'doc' as const, name, id }) }),
    };
    const snap = (data: Data | undefined) => ({ exists: Boolean(data), data: () => data });
    const tx = {
      get: async (ref: { kind: string; filters?: [string, unknown][]; name?: string; id?: string }) => {
        if (ref.kind === 'query') {
          return { docs: state.links.filter((l) => ref.filters!.every(([f, v]) => l[f] === v)).map((l) => ({ id: (l.id as string) || `${l.partnerOrgId}_${l.clientOrgId}`, data: () => l })) };
        }
        return snap(ref.name === 'partner_plans' ? state.plans[ref.id!] : state.orgs[ref.id!]);
      },
      getAll: async (...refs: { id: string }[]) => refs.map((r) => snap(state.orgs[r.id])),
    };
    return { db: db as never, tx: tx as never };
  }
  const link = (partnerOrgId: string, clientOrgId: string, status = 'active') => ({ partnerOrgId, clientOrgId, status });

  it('sums the vendors of every connected client into the partner pool', async () => {
    const { db, tx } = fakeDb({
      links: [
        link('p1', 'c1'), link('p1', 'c2'), link('p1', 'gone', 'declined'), link('p2', 'c1'), { ...link('p3', 'c1'), id: 'forged' },
        // Malformed rows a script could leave: an unsafe partner id, a company as its own partner, an unsafe client id.
        { ...link('bad id!', 'c1'), id: 'x1' }, { ...link('c1', 'c1'), id: 'c1_c1' }, { ...link('p1', 'bad id!'), id: 'x2' },
      ],
      plans: { p1: { planId: 'launch', status: 'active' }, p3: { planId: 'elite', status: 'active' } }, // p2 has no plan; p3's link id does not name the pair
      orgs: { c1: { vendorCount: 5 }, c2: { vendorCount: 60 }, gone: { vendorCount: 900 } },
    });
    expect(await partnerPoolsForClient(tx, db, 'c1')).toEqual([
      { partnerOrgId: 'p1', plan: serverPlans.PARTNER_PLANS.launch, used: 65 },
    ]);
    expect(await partnerPoolsForClient(tx, db, 'nobody')).toEqual([]);
    expect(await partnerPoolsForClient(tx, db, 'bad id!')).toEqual([]);
  });

  it('a full workspace may add vendors only while its partner pool has room', async () => {
    const world = (c2: number) => fakeDb({
      links: [link('p1', 'c1'), link('p1', 'c2')],
      plans: { p1: { planId: 'launch', status: 'active' } },
      orgs: { c1: { vendorCount: 5 }, c2: { vendorCount: c2 } },
    });
    const refusal = (w: ReturnType<typeof world>, org = 'c1') => assertPartnerPoolHasRoom(w.tx, w.db, org, 5, 'Free').catch((e) => e);

    // Switch off: partner records are not read at all, the own plan decides.
    const off = await refusal(world(0));
    expect(off).toBeInstanceOf(VendorMutationError);
    expect(off.message).toBe('Vendor limit reached (5 on Free). Upgrade your plan to add more vendors.');

    vi.stubEnv('PARTNER_WORKSPACES_ENABLED', 'true');
    await expect(assertPartnerPoolHasRoom(world(94).tx, world(94).db, 'c1', 5, 'Free')).resolves.toBeUndefined(); // 99 of 100
    const full = await refusal(world(95)); // 100 of 100
    expect(full).toMatchObject({ status: 409, code: 'vendor_cap_reached' });
    expect(full.message).toContain("your partner's pool of 100 is full");
    // A workspace with no partner is refused exactly as before.
    expect((await refusal(world(0), 'stranger')).message).toBe('Vendor limit reached (5 on Free). Upgrade your plan to add more vendors.');
  });

  function partnerStore(planId: string | null, activeClients: number) {
    const links = new Map<string, Data>();
    for (let i = 0; i < activeClients; i += 1) links.set(`p1_c${i}`, link('p1', `c${i}`));
    links.set('p1_next', link('p1', 'next', 'pending'));
    const orgs: Record<string, Data> = { p1: { name: 'Partner' }, next: { name: 'Next' } };
    for (let i = 0; i < activeClients; i += 1) orgs[`c${i}`] = { name: `Client ${i}`, vendorCount: 10 };
    const listBy = (field: string) => async (id: string, limit: number, status = 'active') =>
      [...links.values()].filter((l) => l[field] === id && l.status === status).slice(0, limit);
    const store: PartnerStore = {
      getUser: async (uid) => (uid === 'admin' ? { organizationId: 'p1', role: 'admin' } : null),
      getOrganization: async (id) => orgs[id] || null,
      getPartnerPlan: async (id) => (planId && id === 'p1' ? { planId, status: 'active' } : null),
      getLink: async (id) => links.get(id) || null,
      getMembership: async () => null,
      listLinksByClient: listBy('clientOrgId'),
      listLinksByPartner: listBy('partnerOrgId'),
      listActiveMembershipsByPair: async () => [],
      listMembershipsByUid: async () => [],
      transaction: (run) => run({
        audit: async () => {},
        getUser: async () => null,
        getLink: async (id) => links.get(id) || null,
        getMembership: async () => null,
        listActiveMembershipsByPair: async () => [],
        setLink: (id, data) => { links.set(id, data); },
        setMembership: () => {},
      }),
    };
    return { deps: { store, enabled: true }, links };
  }

  it('a partner cannot connect more clients than its plan includes', async () => {
    const full = partnerStore('launch', 5);
    const refused = await confirmPartnerLink({ uid: 'admin' }, { clientOrgId: 'next' }, full.deps);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'partner_client_limit' });
    expect(full.links.get('p1_next')?.status).toBe('pending');
    // Confirming a client that is already connected stays fine at the limit,
    // and a client that never asked gets the usual answer, not the limit.
    expect((await confirmPartnerLink({ uid: 'admin' }, { clientOrgId: 'c0' }, full.deps)).status).toBe(200);
    expect((await confirmPartnerLink({ uid: 'admin' }, { clientOrgId: 'stranger' }, full.deps)).body).toMatchObject({ code: 'no_partner_request' });
    full.links.set('p1_said-no', link('p1', 'said-no', 'declined'));
    full.links.set('p1_mixed', link('p9', 'mixed', 'pending')); // fields name another partner
    for (const clientOrgId of ['said-no', 'mixed']) {
      expect((await confirmPartnerLink({ uid: 'admin' }, { clientOrgId }, full.deps)).body).toMatchObject({ code: 'no_partner_request' });
    }

    const room = partnerStore('launch', 4);
    expect((await confirmPartnerLink({ uid: 'admin' }, { clientOrgId: 'next' }, room.deps)).status).toBe(200);
    expect(room.links.get('p1_next')?.status).toBe('active');

    // No plan on record, or a plan with no client limit: not counted, as before.
    for (const world of [partnerStore(null, 60), partnerStore('elite', 60)]) {
      expect((await confirmPartnerLink({ uid: 'admin' }, { clientOrgId: 'next' }, world.deps)).status).toBe(200);
    }
  });

  it('counts the connected clients inside the change, so two confirmations at once cannot both take the last place', async () => {
    // The plain read is out of date (4 connected); the read that belongs to the
    // transaction sees the client another request connected a moment ago (5).
    const world = partnerStore('launch', 4);
    const fresh = [...world.links.values()].filter((l) => l.status === 'active').concat(link('p1', 'just-now'));
    const inner = world.deps.store.transaction;
    world.deps.store.transaction = (run) =>
      inner((tx) => run({ ...tx, listLinksByPartner: async (id, limit) => fresh.filter((l) => l.partnerOrgId === id).slice(0, limit) }));
    const refused = await confirmPartnerLink({ uid: 'admin' }, { clientOrgId: 'next' }, world.deps);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'partner_client_limit' });
    expect(world.links.get('p1_next')?.status).toBe('pending');
  });

  it("marks the workspace's own plan on the price page only when it is Free or paid", () => {
    const at = '2027-02-01T00:00:00.000Z';
    expect(currentPlanCard({ planId: 'starter', subscriptionStatus: 'none', createdAt: at })).toBe('free');
    expect(currentPlanCard({ planId: 'starter', subscriptionStatus: 'active', vendorCap: 100, createdAt: at })).toBe('starter');
    expect(currentPlanCard({ planId: 'business', subscriptionStatus: 'past_due', createdAt: at })).toBe('business');
    // Chosen but not paid, or ended: no card is marked.
    expect(currentPlanCard({ planId: 'professional', subscriptionStatus: 'incomplete', createdAt: at })).toBeNull();
    expect(currentPlanCard({ planId: 'professional', subscriptionStatus: 'canceled', createdAt: at })).toBeNull();
    expect(currentPlanCard(null)).toBeNull();
    expect(currentPlanCard(undefined)).toBeNull();
  });

  it("shows the partner's own admins how much of the plan is used", async () => {
    const { deps } = partnerStore('launch', 3);
    const overview = (await partnerOverview({ uid: 'admin' }, deps)).body;
    expect(overview.partnerPlan).toEqual({
      name: 'Launch', clientOrganizations: { used: 3, limit: 5 }, pooledVendors: { used: 30, limit: 100 },
    });
    expect(parsePartnerOverview(overview).partnerPlan).toEqual({
      name: 'Launch', clientOrganizations: { used: 3, limit: 5 }, pooledVendors: { used: 30, limit: 100 },
    });
    expect((await partnerOverview({ uid: 'admin' }, partnerStore(null, 3).deps)).body.partnerPlan).toBeNull();
    // More clients than the list shows: use is counted over all of them, like the limits.
    expect((await partnerOverview({ uid: 'admin' }, partnerStore('elite', 120).deps)).body.partnerPlan).toEqual({
      name: 'Elite', clientOrganizations: { used: 120, limit: null }, pooledVendors: { used: 1200, limit: 1500 },
    });
    expect(parsePartnerOverview({}).partnerPlan).toBeNull();
  });
});
