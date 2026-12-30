// @vitest-environment node
import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { PartnerStore } from '../../server/lib/partner/partnerAdmin';
import {
  ownReportBranding,
  partnerReportBrandingEnabled,
  reportBrandingFor,
  reportBrandMode,
  setReportBranding,
  type BrandingStore,
  type ReportBrandingDeps,
} from '../../server/lib/partner/reportBranding';
import { orgMembershipDocId, partnerLinkDocId } from '../../server/lib/partner/workspaceAccess';
import { createPartnerRouter } from '../../server/routes/partner';

type Data = Record<string, unknown>;

const LOGO = (org: string) => `/api/branding/logo/${org}/0123456789abcdef.png`;

function setup(enabled = true) {
  const users: Record<string, Data> = {
    clientAdmin: { organizationId: 'client1', role: 'admin' },
    clientMember: { organizationId: 'client1', role: 'member' },
    partnerAdmin: { organizationId: 'partner1', role: 'admin' },
    partnerStaff: { organizationId: 'partner1', role: 'member' },
    partnerUnassigned: { organizationId: 'partner1', role: 'member' },
    partner2Admin: { organizationId: 'partner2', role: 'admin' },
    partner2Staff: { organizationId: 'partner2', role: 'member' },
    stranger: { organizationId: 'elsewhere', role: 'admin' },
    unclaimed: { organizationId: 'partner1', role: 'admin', seatCountApplied: false },
  };
  const orgs: Record<string, Data> = {
    client1: { name: 'Client One', logoUrl: LOGO('client1') },
    partner1: { name: 'Northwind MSP', logoUrl: LOGO('partner1') },
    // A logo address that belongs to another company is never handed out.
    partner2: { name: 'Contoso Partners', logoUrl: LOGO('partner1') },
    elsewhere: { name: 'Elsewhere' },
  };
  const links = new Map<string, Data>();
  const memberships = new Map<string, Data>();
  const brandingDocs = new Map<string, Data>();
  // Both partners hold a plan that includes every style unless a test says otherwise.
  const plans = new Map<string, Data>([
    ['partner1', { planId: 'elite', status: 'active' }],
    ['partner2', { planId: 'scale', status: 'active' }],
  ]);
  const link = (partnerOrgId: string, clientOrgId: string, status = 'active') =>
    links.set(partnerLinkDocId(partnerOrgId, clientOrgId), { partnerOrgId, clientOrgId, status });
  const assign = (uid: string, partnerOrgId: string, organizationId: string, status = 'active') =>
    memberships.set(orgMembershipDocId(uid, organizationId), { uid, organizationId, partnerOrgId, role: 'member', status });
  link('partner1', 'client1');
  assign('partnerStaff', 'partner1', 'client1');
  const store = {
    getUser: async (uid: string) => users[uid] || null,
    getOrganization: async (id: string) => orgs[id] || null,
    getLink: async (id: string) => links.get(id) || null,
    getMembership: async (id: string) => memberships.get(id) || null,
    getPartnerPlan: async (id: string) => plans.get(id) || null,
    listLinksByClient: async (c: string, limit: number, status = 'active') =>
      [...links.values()].filter((l) => l.clientOrgId === c && l.status === status).slice(0, limit),
  } as unknown as PartnerStore;
  const branding: BrandingStore = {
    getBranding: async (id) => brandingDocs.get(id) || null,
    setBranding: async (id, data) => void brandingDocs.set(id, data),
  };
  const deps: ReportBrandingDeps = { store, branding, enabled, now: () => new Date('2026-12-30T10:00:00.000Z') };
  return { deps, orgs, links, memberships, brandingDocs, plans, link, assign };
}
const as = (uid: string) => ({ uid });
const NONE = { mode: 'none', partnerName: null, logoPath: null };

describe('report branding switch and modes', () => {
  it('is off unless the variable says true', () => {
    expect(partnerReportBrandingEnabled({})).toBe(false);
    expect(partnerReportBrandingEnabled({ PARTNER_REPORT_BRANDING_ENABLED: 'false' })).toBe(false);
    expect(partnerReportBrandingEnabled({ PARTNER_REPORT_BRANDING_ENABLED: ' TRUE ' })).toBe(true);
  });

  it('reads anything unknown as no brand', () => {
    expect(reportBrandMode('cobranded')).toBe('cobranded');
    expect(reportBrandMode('whitelabel')).toBe('whitelabel');
    for (const odd of [undefined, null, '', 'platform', 'WHITELABEL', 1, {}]) expect(reportBrandMode(odd)).toBe('none');
  });

  it('answers 404 everywhere while off, and writes nothing', async () => {
    const t = setup(false);
    expect((await ownReportBranding(as('partnerAdmin'), t.deps)).status).toBe(404);
    expect((await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps)).status).toBe(404);
    expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).status).toBe(404);
    expect(t.brandingDocs.size).toBe(0);
  });
});

describe('a partner admin sets the report style', () => {
  it('starts as none, saves a choice for the own organization only, and reads it back', async () => {
    const t = setup();
    expect(await ownReportBranding(as('partnerAdmin'), t.deps)).toEqual({ status: 200, body: { mode: 'none', needsPlan: {}, hasLogo: true } });
    const saved = await setReportBranding(as('partnerAdmin'), { mode: 'cobranded', organizationId: 'partner2' } as never, t.deps);
    expect(saved).toEqual({ status: 200, body: { mode: 'cobranded' } });
    expect([...t.brandingDocs.keys()]).toEqual(['partner1']);
    expect(t.brandingDocs.get('partner1')).toEqual({
      organizationId: 'partner1',
      reportMode: 'cobranded',
      updatedAt: '2026-12-30T10:00:00.000Z',
      updatedBy: 'partnerAdmin',
    });
    expect((await ownReportBranding(as('partnerAdmin'), t.deps)).body).toEqual({ mode: 'cobranded', needsPlan: {}, hasLogo: true });
    // A logo address of another company does not count as having a logo.
    expect((await ownReportBranding(as('partner2Admin'), t.deps)).body).toEqual({ mode: 'none', needsPlan: {}, hasLogo: false });
  });

  it('refuses members, unknown people, unclaimed seats, vendor sessions and unknown modes', async () => {
    const t = setup();
    expect((await setReportBranding(as('partnerStaff'), { mode: 'whitelabel' }, t.deps)).status).toBe(403);
    expect((await ownReportBranding(as('partnerStaff'), t.deps)).status).toBe(403);
    expect((await setReportBranding(as('nobody'), { mode: 'whitelabel' }, t.deps)).status).toBe(403);
    expect((await setReportBranding(as('unclaimed'), { mode: 'whitelabel' }, t.deps)).status).toBe(403);
    expect((await setReportBranding({}, { mode: 'whitelabel' }, t.deps)).status).toBe(401);
    expect((await setReportBranding({ uid: 'partnerAdmin', portalAssessmentId: 'a1' }, { mode: 'whitelabel' }, t.deps)).status).toBe(403);
    for (const mode of [undefined, '', 'platform', 'Whitelabel', 3, ['whitelabel']]) {
      expect((await setReportBranding(as('partnerAdmin'), { mode }, t.deps)).status).toBe(400);
    }
    expect(t.brandingDocs.size).toBe(0);
  });
});

describe('whose brand a report carries', () => {
  const brand = (mode: string) => ({ mode, partnerName: 'Northwind MSP', logoPath: LOGO('partner1') });

  it('no partner choice: no brand, for the client and for partner staff', async () => {
    const t = setup();
    expect(await reportBrandingFor(as('clientAdmin'), {}, t.deps)).toEqual({ status: 200, body: NONE });
    expect((await reportBrandingFor(as('partnerStaff'), { organizationId: 'client1' }, t.deps)).body).toEqual(NONE);
  });

  it("the client's own people and assigned partner staff get the partner's brand", async () => {
    const t = setup();
    await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps);
    expect((await reportBrandingFor(as('clientAdmin'), { organizationId: 'client1' }, t.deps)).body).toEqual(brand('whitelabel'));
    expect((await reportBrandingFor(as('clientMember'), {}, t.deps)).body).toEqual(brand('whitelabel'));
    expect((await reportBrandingFor(as('partnerStaff'), { organizationId: 'client1' }, t.deps)).body).toEqual(brand('whitelabel'));
    await setReportBranding(as('partnerAdmin'), { mode: 'cobranded' }, t.deps);
    expect((await reportBrandingFor(as('clientMember'), {}, t.deps)).body).toEqual(brand('cobranded'));
  });

  it("the partner's own workspace is not branded by its own choice", async () => {
    const t = setup();
    await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps);
    expect((await reportBrandingFor(as('partnerAdmin'), {}, t.deps)).body).toEqual(NONE);
  });

  it('refuses anyone who may not act in the organization, without saying why', async () => {
    const t = setup();
    await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps);
    for (const uid of ['stranger', 'partnerUnassigned', 'partnerAdmin', 'partner2Staff']) {
      const r = await reportBrandingFor(as(uid), { organizationId: 'client1' }, t.deps);
      expect(r).toEqual({ status: 403, body: { error: 'You do not have access to that workspace.', code: 'workspace_refused' } });
    }
    expect((await reportBrandingFor(as('clientAdmin'), { organizationId: 'partner1' }, t.deps)).status).toBe(403);
    expect((await reportBrandingFor(as('clientAdmin'), { organizationId: '../client1' }, t.deps)).status).toBe(403);
    expect((await reportBrandingFor({}, { organizationId: 'client1' }, t.deps)).status).toBe(401);
  });

  it('a removed or pending link carries no brand and ends partner staff access', async () => {
    for (const status of ['removed', 'pending', 'declined']) {
      const t = setup();
      await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps);
      t.link('partner1', 'client1', status);
      expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).body).toEqual(NONE);
      expect((await reportBrandingFor(as('partnerStaff'), { organizationId: 'client1' }, t.deps)).status).toBe(403);
    }
  });

  it('two branded partners: the client report stays plain, each partner sees its own', async () => {
    const t = setup();
    t.link('partner2', 'client1');
    t.assign('partner2Staff', 'partner2', 'client1');
    await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps);
    // The second partner has no branding on: the first one's still applies.
    expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).body).toEqual(brand('whitelabel'));
    expect((await reportBrandingFor(as('partner2Staff'), { organizationId: 'client1' }, t.deps)).body).toEqual(NONE);
    await setReportBranding(as('partner2Admin'), { mode: 'cobranded' }, t.deps);
    expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).body).toEqual(NONE);
    expect((await reportBrandingFor(as('partnerStaff'), { organizationId: 'client1' }, t.deps)).body).toEqual(brand('whitelabel'));
    // Its stored logo address points at another company: the name is given, the logo is not.
    expect((await reportBrandingFor(as('partner2Staff'), { organizationId: 'client1' }, t.deps)).body).toEqual({
      mode: 'cobranded', partnerName: 'Contoso Partners', logoPath: null,
    });
  });

  it('a stored value nobody could have chosen reads as no brand; a partner that cannot be read is not named', async () => {
    const t = setup();
    t.brandingDocs.set('partner1', { reportMode: 'platform' });
    expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).body).toEqual(NONE);
    t.brandingDocs.set('partner1', { reportMode: 'whitelabel' });
    for (const name of ['   ', '', 7, undefined]) {
      t.orgs.partner1 = { name, logoUrl: LOGO('partner1') };
      expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).body).toEqual(NONE);
      expect((await reportBrandingFor(as('partnerStaff'), { organizationId: 'client1' }, t.deps)).body).toEqual(NONE);
    }
    delete t.orgs.partner1;
    expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).body).toEqual(NONE);
  });
});

describe('partner plans decide which styles a partner may use', () => {
  const brand = (mode: string) => ({ mode, partnerName: 'Northwind MSP', logoPath: LOGO('partner1') });
  const refusal = (feature: string, plan: string, name: string, label: string) => ({
    status: 403,
    body: { error: `${label} is part of the ${name} partner plan.`, code: 'plan_feature_required', feature, requiredPlan: plan },
  });

  it('no plan, an ended plan or an unknown plan: only "Guardentra only" can be saved', async () => {
    for (const record of [null, { planId: 'elite', status: 'ended' }, { planId: 'platinum', status: 'active' }, { planId: 'elite' }]) {
      const t = setup();
      if (record) t.plans.set('partner1', record);
      else t.plans.delete('partner1');
      expect(await setReportBranding(as('partnerAdmin'), { mode: 'cobranded' }, t.deps)).toEqual(
        refusal('cobrandedReports', 'growth', 'Growth', 'Co-branded reports'),
      );
      expect(await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps)).toEqual(
        refusal('whiteLabelReports', 'scale', 'Scale', 'White-label reporting'),
      );
      expect(t.brandingDocs.size).toBe(0);
      expect((await setReportBranding(as('partnerAdmin'), { mode: 'none' }, t.deps)).status).toBe(200);
      expect((await ownReportBranding(as('partnerAdmin'), t.deps)).body).toEqual({
        mode: 'none', needsPlan: { cobranded: 'Growth', whitelabel: 'Scale' }, hasLogo: true,
      });
    }
  });

  it('Launch: neither style. Growth: co-branded only. Scale and Elite: both', async () => {
    const saves = async (planId: string) => {
      const t = setup();
      t.plans.set('partner1', { planId, status: 'active' });
      return [
        (await setReportBranding(as('partnerAdmin'), { mode: 'cobranded' }, t.deps)).status,
        (await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps)).status,
      ];
    };
    expect(await saves('launch')).toEqual([403, 403]);
    expect(await saves('growth')).toEqual([200, 403]);
    expect(await saves('scale')).toEqual([200, 200]);
    expect(await saves('elite')).toEqual([200, 200]);
    const t = setup();
    t.plans.set('partner1', { planId: 'growth', status: 'active' });
    expect((await ownReportBranding(as('partnerAdmin'), t.deps)).body).toEqual({
      mode: 'none', needsPlan: { whitelabel: 'Scale' }, hasLogo: true,
    });
  });

  it('a stored style the plan no longer covers falls back when a report is made, without an error', async () => {
    const t = setup();
    await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps);
    const made = async () => (await reportBrandingFor(as('clientMember'), {}, t.deps)).body;
    expect(await made()).toEqual(brand('whitelabel'));
    t.plans.set('partner1', { planId: 'growth', status: 'active' });
    expect(await made()).toEqual(brand('cobranded'));
    expect((await reportBrandingFor(as('partnerStaff'), { organizationId: 'client1' }, t.deps)).body).toEqual(brand('cobranded'));
    // The admin still sees what was picked, and why it is not used.
    expect((await ownReportBranding(as('partnerAdmin'), t.deps)).body).toEqual({
      mode: 'whitelabel', needsPlan: { whitelabel: 'Scale' }, hasLogo: true,
    });
    for (const record of [{ planId: 'launch', status: 'active' }, { planId: 'elite', status: 'paused' }, null]) {
      if (record) t.plans.set('partner1', record);
      else t.plans.delete('partner1');
      expect(await made()).toEqual(NONE);
    }
    // The plan comes back: so does the stored style.
    t.plans.set('partner1', { planId: 'scale', status: 'active' });
    expect(await made()).toEqual(brand('whitelabel'));
  });

  it('a partner whose plan dropped no longer counts as a second branded partner', async () => {
    const t = setup();
    t.link('partner2', 'client1');
    await setReportBranding(as('partnerAdmin'), { mode: 'whitelabel' }, t.deps);
    await setReportBranding(as('partner2Admin'), { mode: 'cobranded' }, t.deps);
    expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).body).toEqual(NONE);
    t.plans.delete('partner2');
    expect((await reportBrandingFor(as('clientAdmin'), {}, t.deps)).body).toEqual(brand('whitelabel'));
  });

  it('a store that cannot read plans counts as no plan', async () => {
    const t = setup();
    delete (t.deps.store as { getPartnerPlan?: unknown }).getPartnerPlan;
    expect((await setReportBranding(as('partnerAdmin'), { mode: 'cobranded' }, t.deps)).status).toBe(403);
    t.brandingDocs.set('partner1', { reportMode: 'whitelabel' });
    expect((await reportBrandingFor(as('clientMember'), {}, t.deps)).body).toEqual(NONE);
  });
});

describe('/api/partner branding routes', () => {
  let server: ReturnType<express.Express['listen']> | null = null;
  afterEach(() => server?.close());

  function listen(switches: { partner: boolean; branding: boolean }, perMinute = 1000, reportBrandingPerMinute = 1000) {
    const t = setup();
    const app = express();
    app.use(express.json());
    app.use(
      '/api/partner',
      createPartnerRouter({
        verifyIdToken: async (token) => {
          if (token === 'bad') throw new Error('bad token');
          return { uid: token };
        },
        deps: () => ({ store: t.deps.store, enabled: switches.partner }),
        branding: () => ({ store: t.deps.branding, enabled: switches.branding }),
        perMinute,
        reportBrandingPerMinute,
      }),
    );
    server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/partner`;
    const call = (path: string, uid?: string, body?: unknown) =>
      fetch(`${base}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { ...(uid ? { Authorization: `Bearer ${uid}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    return { ...t, call };
  }

  it('saves and serves over HTTP, never cached', async () => {
    const t = listen({ partner: true, branding: true });
    const saved = await t.call('/branding', 'partnerAdmin', { mode: 'whitelabel' });
    expect(saved.status).toBe(200);
    const res = await t.call('/report-branding?organizationId=client1', 'clientMember');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      mode: 'whitelabel', partnerName: 'Northwind MSP', logoPath: LOGO('partner1'),
    });
    expect((await t.call('/branding', 'partnerAdmin')).status).toBe(200);
    expect((await t.call('/report-branding?organizationId=client1', 'stranger')).status).toBe(403);
    expect((await t.call('/report-branding?organizationId=client1&organizationId=x', 'clientMember')).status).toBe(403);
    expect((await t.call('/report-branding')).status).toBe(401);
    expect((await t.call('/report-branding', 'bad')).status).toBe(401);
  });

  it('either switch off: 404 and nothing saved', async () => {
    for (const switches of [{ partner: true, branding: false }, { partner: false, branding: true }]) {
      const t = listen(switches);
      expect((await t.call('/branding', 'partnerAdmin', { mode: 'whitelabel' })).status).toBe(404);
      expect((await t.call('/branding', 'partnerAdmin')).status).toBe(404);
      expect((await t.call('/report-branding?organizationId=client1', 'clientMember')).status).toBe(404);
      expect(t.brandingDocs.size).toBe(0);
      server?.close();
    }
  });

  it('report branding off: report downloads get their 404 without a token and outside the request limit', async () => {
    const t = listen({ partner: true, branding: false }, 2);
    for (let i = 0; i < 6; i += 1) {
      const res = await t.call('/report-branding?organizationId=client1', i % 2 ? 'clientMember' : undefined);
      expect(res.status).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    // The other partner routes still have their limit.
    expect((await t.call('/overview', 'bad')).status).toBe(401);
    expect((await t.call('/overview', 'bad')).status).toBe(401);
    expect((await t.call('/overview', 'bad')).status).toBe(429);
  });

  it('report branding on: report downloads have a request limit of their own, counted per person', async () => {
    const t = listen({ partner: true, branding: true }, 2, 3);
    // More than the settings routes allow, and they do not count against those.
    for (let i = 0; i < 3; i += 1) expect((await t.call('/report-branding', 'clientMember')).status).toBe(200);
    expect((await t.call('/report-branding', 'clientMember')).status).toBe(429);
    // Another person at the same address still gets a report, and so does one more.
    expect((await t.call('/report-branding', 'clientAdmin')).status).toBe(200);
    expect((await t.call('/report-branding', 'partnerAdmin')).status).toBe(200);
    // Callers without a sign-in are turned away before the limit and use up nobody's budget.
    for (let i = 0; i < 6; i += 1) expect((await t.call('/report-branding', i % 2 ? 'bad' : undefined)).status).toBe(401);
    expect((await t.call('/report-branding', 'clientAdmin')).status).toBe(200);
    expect((await t.call('/overview', 'bad')).status).toBe(401);
    expect((await t.call('/overview', 'bad')).status).toBe(401);
    expect((await t.call('/overview', 'bad')).status).toBe(429);
    // And a spent settings budget does not stop a report.
    server?.close();
    const u = listen({ partner: true, branding: true }, 1, 3);
    expect((await u.call('/overview', 'bad')).status).toBe(401);
    expect((await u.call('/overview', 'bad')).status).toBe(429);
    const res = await u.call('/report-branding', 'clientMember');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

});
