import { afterEach, describe, expect, it, vi } from 'vitest';
import * as serverPlans from '../../server/lib/plans';
import * as clientPlans from '../lib/plans';
import {
  createVendorWithDurableAudit,
  deterministicVendorId,
  type VendorCreateInput,
} from '../../server/lib/vendorMutation';

// The boundary itself is on Free; one millisecond earlier is not.
const AFTER = Date.parse(serverPlans.FREE_PLAN_STARTS_AT);
const BEFORE = AFTER - 1;

/** In-memory Firestore double; `createTimes` carries the service-set create time. */
function fakeFirestore(
  initial: Record<string, Record<string, any>>,
  createTimes: Record<string, number | undefined> = {},
) {
  const rows = new Map<string, Record<string, any>>(Object.entries(initial));
  const key = (collection: string, id: string) => `${collection}/${id}`;
  const db = {
    collection(collection: string) {
      return { doc: (id: string) => ({ collection, id, path: key(collection, id) }) };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      return fn({
        async get(ref: { collection: string; id: string }) {
          const k = key(ref.collection, ref.id);
          const value = rows.get(k);
          const ms = createTimes[k];
          return {
            exists: Boolean(value),
            data: () => (value ? { ...value } : undefined),
            ...(typeof ms === 'number' ? { createTime: { toMillis: () => ms } } : {}),
          };
        },
        create(ref: { collection: string; id: string }, data: Record<string, unknown>) {
          const k = key(ref.collection, ref.id);
          if (rows.has(k)) throw new Error('already exists');
          rows.set(k, { ...data });
        },
        set(
          ref: { collection: string; id: string },
          data: Record<string, unknown>,
          options?: { merge?: boolean },
        ) {
          const k = key(ref.collection, ref.id);
          rows.set(k, options?.merge ? { ...(rows.get(k) || {}), ...data } : { ...data });
        },
      });
    },
  };
  return { db: db as any, rows };
}

const vendor: VendorCreateInput = {
  name: 'Acme Cloud',
  category: 'SaaS',
  criticality: 'High',
  primaryContactName: 'Vera',
  primaryContactEmail: 'vendor@example.com',
  source: 'create',
};

function create(db: any, actorRole?: string) {
  return createVendorWithDurableAudit({
    db,
    organizationId: 'org1',
    actorId: 'user1',
    actorRole,
    ownerName: 'Owner One',
    vendor,
    nowIso: '2026-12-21T10:00:00.000Z',
  });
}

const starterOrg = { planId: 'starter', vendorCap: 25, seatCap: 3, subscriptionStatus: 'none' };

describe('Free plan: effective vendor limit', () => {
  it('a new workspace with no paid subscription is on Free with 5 vendors', () => {
    expect(serverPlans.effectiveVendorEntitlement({ ...starterOrg, createdAtMs: AFTER })).toEqual({
      tier: 'free',
      name: 'Free',
      vendorCap: 5,
      free: true,
    });
  });

  it('a workspace created before the Free plan started keeps its stored caps', () => {
    expect(serverPlans.effectiveVendorEntitlement({ ...starterOrg, createdAtMs: BEFORE })).toEqual({
      tier: 'starter',
      name: 'Starter',
      vendorCap: 25,
      free: false,
    });
  });

  it('an unknown creation time never lowers the limit', () => {
    for (const createdAtMs of [null, undefined, Number.NaN]) {
      expect(
        serverPlans.effectiveVendorEntitlement({ ...starterOrg, createdAtMs }).vendorCap,
      ).toBe(25);
    }
  });

  it('paid statuses keep the paid cap; ended ones fall back to Free', () => {
    for (const status of ['active', 'trialing', 'past_due']) {
      expect(
        serverPlans.effectiveVendorEntitlement({
          ...starterOrg,
          subscriptionStatus: status,
          createdAtMs: AFTER,
        }),
      ).toMatchObject({ tier: 'starter', vendorCap: 25, free: false });
    }
    for (const status of ['none', 'canceled', 'unpaid', 'incomplete', '', undefined, 7]) {
      expect(
        serverPlans.effectiveVendorEntitlement({
          ...starterOrg,
          subscriptionStatus: status,
          createdAtMs: AFTER,
        }),
      ).toMatchObject({ tier: 'free', vendorCap: 5 });
    }
  });

  it('Growth and Gov are never treated as Free', () => {
    expect(
      serverPlans.effectiveVendorEntitlement({
        planId: 'growth',
        vendorCap: 150,
        subscriptionStatus: 'none',
        createdAtMs: AFTER,
      }),
    ).toMatchObject({ tier: 'growth', vendorCap: 150, free: false });
    expect(
      serverPlans.effectiveVendorEntitlement({ planId: 'gov', createdAtMs: AFTER }).vendorCap,
    ).toBe(10_000);
  });

  it('Free never raises a stored cap that is already lower', () => {
    expect(
      serverPlans.effectiveVendorEntitlement({ ...starterOrg, vendorCap: 2, createdAtMs: AFTER })
        .vendorCap,
    ).toBe(2);
  });

  it('browser and server apply the same rule', () => {
    expect(clientPlans.FREE_PLAN).toEqual(serverPlans.FREE_PLAN);
    expect(clientPlans.FREE_PLAN_STARTS_AT).toBe(serverPlans.FREE_PLAN_STARTS_AT);
    const plans = ['starter', 'growth', 'gov', 'nope', undefined];
    const caps = [25, 2, 150, undefined, 'x'];
    const statuses = ['none', 'active', 'trialing', 'past_due', 'canceled', undefined];
    const times = [BEFORE, AFTER, null, undefined];
    for (const planId of plans)
      for (const vendorCap of caps)
        for (const subscriptionStatus of statuses)
          for (const createdAtMs of times) {
            const input = { planId, vendorCap, subscriptionStatus, createdAtMs };
            expect(clientPlans.effectiveVendorEntitlement(input)).toEqual(
              serverPlans.effectiveVendorEntitlement(input),
            );
          }
  });

  it('the browser reads the creation time from the org document', () => {
    expect(
      clientPlans.vendorEntitlementFromOrgData({
        ...starterOrg,
        createdAt: new Date(AFTER + 86_400_000).toISOString(),
      }),
    ).toMatchObject({ tier: 'free', vendorCap: 5 });
    expect(
      clientPlans.vendorEntitlementFromOrgData({ ...starterOrg, createdAt: '2026-11-01T08:00:00.000Z' }),
    ).toMatchObject({ tier: 'starter', vendorCap: 25 });
    expect(clientPlans.vendorEntitlementFromOrgData({ ...starterOrg }).vendorCap).toBe(25);
    expect(clientPlans.vendorEntitlementFromOrgData(null).vendorCap).toBe(25);
  });
});

describe('Free plan: when it starts', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('starts at the fixed release time on hosted environments, same in browser and server', () => {
    expect(serverPlans.freePlanStartsAtMs()).toBe(Date.parse(serverPlans.FREE_PLAN_STARTS_AT));
    expect(clientPlans.freePlanStartsAtMs()).toBe(Date.parse(clientPlans.FREE_PLAN_STARTS_AT));
    expect(Number.isFinite(serverPlans.freePlanStartsAtMs())).toBe(true);
  });

  it('treats every workspace as new on the local emulator stack only', () => {
    const old = { ...starterOrg, createdAtMs: Date.parse('2026-01-01T00:00:00.000Z') };
    expect(serverPlans.effectiveVendorEntitlement(old).vendorCap).toBe(25);
    expect(clientPlans.effectiveVendorEntitlement(old).vendorCap).toBe(25);

    vi.stubEnv('GUARDENTRA_LOCAL_DEMO', '1');
    vi.stubEnv('VITE_USE_LOCAL_EMULATORS', '1');
    expect(serverPlans.effectiveVendorEntitlement(old).vendorCap).toBe(5);
    expect(clientPlans.effectiveVendorEntitlement(old).vendorCap).toBe(5);
    // Still never without a known creation time.
    expect(serverPlans.effectiveVendorEntitlement({ ...starterOrg, createdAtMs: null }).vendorCap).toBe(25);

    vi.stubEnv('GUARDENTRA_LOCAL_DEMO', 'true');
    vi.stubEnv('VITE_USE_LOCAL_EMULATORS', '0');
    expect(serverPlans.effectiveVendorEntitlement(old).vendorCap).toBe(25);
    expect(clientPlans.effectiveVendorEntitlement(old).vendorCap).toBe(25);
  });

  it('accepts an explicit start time', () => {
    const org = { ...starterOrg, createdAtMs: 1_000 };
    expect(serverPlans.effectiveVendorEntitlement({ ...org, startsAtMs: 1_000 }).free).toBe(true);
    expect(serverPlans.effectiveVendorEntitlement({ ...org, startsAtMs: 1_001 }).free).toBe(false);
  });
});

describe('Free plan: server vendor limit', () => {
  it('refuses the 6th vendor in a new unpaid workspace', async () => {
    const { db, rows } = fakeFirestore(
      { 'organizations/org1': { ...starterOrg, vendorCount: 5 } },
      { 'organizations/org1': AFTER },
    );
    await expect(create(db)).rejects.toMatchObject({
      status: 409,
      code: 'vendor_cap_reached',
      message: 'Vendor limit reached (5 on Free). Upgrade your plan to add more vendors.',
    });
    expect(rows.get('organizations/org1')?.vendorCount).toBe(5);
    expect(rows.size).toBe(1);
  });

  it('allows the 5th vendor in a new unpaid workspace', async () => {
    const { db, rows } = fakeFirestore(
      { 'organizations/org1': { ...starterOrg, vendorCount: 4 } },
      { 'organizations/org1': AFTER },
    );
    await expect(create(db)).resolves.toMatchObject({ deduplicated: false });
    expect(rows.get('organizations/org1')?.vendorCount).toBe(5);
  });

  it('ignores a backdated createdAt field: only the service create time counts', async () => {
    const { db } = fakeFirestore(
      {
        'organizations/org1': {
          ...starterOrg,
          vendorCount: 5,
          createdAt: '2020-01-01T00:00:00.000Z',
        },
      },
      { 'organizations/org1': AFTER },
    );
    await expect(create(db)).rejects.toMatchObject({ code: 'vendor_cap_reached' });
  });

  it('keeps 25 vendors for a workspace that existed before the Free plan', async () => {
    const { db, rows } = fakeFirestore(
      { 'organizations/org1': { ...starterOrg, vendorCount: 5 } },
      { 'organizations/org1': BEFORE },
    );
    await expect(create(db)).resolves.toMatchObject({ deduplicated: false });
    expect(rows.get('organizations/org1')?.vendorCount).toBe(6);
  });

  it('keeps the stored cap when the create time is unavailable', async () => {
    const { db } = fakeFirestore({ 'organizations/org1': { ...starterOrg, vendorCount: 5 } });
    await expect(create(db)).resolves.toMatchObject({ deduplicated: false });
  });

  it('a paid Starter subscription lifts a new workspace to 25', async () => {
    const { db } = fakeFirestore(
      { 'organizations/org1': { ...starterOrg, subscriptionStatus: 'active', vendorCount: 24 } },
      { 'organizations/org1': AFTER },
    );
    await expect(create(db)).resolves.toMatchObject({ deduplicated: false });
    const full = fakeFirestore(
      { 'organizations/org1': { ...starterOrg, subscriptionStatus: 'active', vendorCount: 25 } },
      { 'organizations/org1': AFTER },
    );
    await expect(create(full.db)).rejects.toMatchObject({
      message: 'Vendor limit reached (25 on Starter). Upgrade your plan to add more vendors.',
    });
  });

  it('restoring an archived vendor also respects the Free limit', async () => {
    const vendorId = deterministicVendorId('org1', vendor);
    const seed = (vendorCount: number) =>
      fakeFirestore(
        {
          'organizations/org1': { ...starterOrg, vendorCount },
          [`vendors/${vendorId}`]: { organizationId: 'org1', name: 'Acme Cloud', status: 'Archived' },
        },
        { 'organizations/org1': AFTER },
      );
    await expect(create(seed(5).db, 'admin')).rejects.toMatchObject({ code: 'vendor_cap_reached' });
    const ok = seed(4);
    await expect(create(ok.db, 'admin')).resolves.toMatchObject({ deduplicated: false });
    expect(ok.rows.get(`vendors/${vendorId}`)?.status).toBe('Active');
  });
});
