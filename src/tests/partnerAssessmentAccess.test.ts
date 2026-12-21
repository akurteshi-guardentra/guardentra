import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HttpError,
  handleEvidenceDownload,
  handleOrgDecision,
  requireWorkspaceAssessmentAccess,
  type EvidenceDeps,
} from '../../server/lib/evidenceAccess';
import {
  WORKSPACE_REFUSED_MESSAGE,
  partnerPersonLabel,
  resolveCallerWorkspace,
} from '../../server/lib/partner/callerWorkspace';
import { encodeTrustMapKey } from '../lib/vendor/evidenceTrust';

/**
 * Partner workspaces, slice P2b data routes part 2 (#354): assigned partner
 * staff may record a decision on a client's assessment and open its evidence
 * files, as a plain member of that client. Nothing else in these handlers opens.
 */

// The transactional re-check reads the server switch from the environment.
let switchBefore: string | undefined;
beforeEach(() => {
  switchBefore = process.env.PARTNER_WORKSPACES_ENABLED;
  process.env.PARTNER_WORKSPACES_ENABLED = 'true';
});
afterEach(() => {
  if (switchBefore === undefined) delete process.env.PARTNER_WORKSPACES_ENABLED;
  else process.env.PARTNER_WORKSPACES_ENABLED = switchBefore;
});

const PARTNER = 'partner-co';
const CLIENT = 'client-co';
const OTHER = 'other-co';
const UID = 'staff1';

type Records = {
  user?: Record<string, unknown> | null;
  membership?: Record<string, unknown> | null;
  link?: Record<string, unknown> | null;
  enabled?: boolean;
};

const membership = () => ({ uid: UID, organizationId: CLIENT, partnerOrgId: PARTNER, role: 'member', status: 'active' });
const link = () => ({ partnerOrgId: PARTNER, clientOrgId: CLIENT, status: 'active' });

function gate(r: Records = {}): Pick<EvidenceDeps, 'getUser' | 'resolveWorkspace'> {
  const user = r.user === undefined ? { organizationId: PARTNER, role: 'admin' } : r.user;
  return {
    getUser: vi.fn(async () => user),
    resolveWorkspace: (args) =>
      resolveCallerWorkspace({
        ...args,
        enabled: r.enabled ?? true,
        loadMembership: async (id) => (id === `${UID}_${CLIENT}` ? (r.membership === undefined ? membership() : r.membership) : null),
        loadPartnerLink: async (id) => (id === `${PARTNER}_${CLIENT}` ? (r.link === undefined ? link() : r.link) : null),
      }),
  };
}

const headers = (workspace?: string | string[]) => ({
  headers: { authorization: 'Bearer t', ...(workspace ? { 'x-guardentra-workspace': workspace } : {}) },
});
const decoded = { uid: UID, email: 'pat@partner.example', name: 'Pat Partner' } as any;
const clientAssessment = { organizationId: CLIENT };

const refused = async (p: Promise<unknown>, label = '') => {
  await expect(p, label).rejects.toBeInstanceOf(HttpError);
  await expect(p, label).rejects.toMatchObject({ status: 403 });
};

describe('requireWorkspaceAssessmentAccess', () => {
  it('assigned staff reach an assessment of the named client and act as a plain member', async () => {
    const ws = await requireWorkspaceAssessmentAccess(headers(CLIENT) as any, decoded, clientAssessment, gate());
    expect(ws).toMatchObject({ via: 'partner', organizationId: CLIENT, role: 'member', homeOrganizationId: PARTNER });
  });

  it('without the header a client assessment stays cross-tenant, exactly as before', async () => {
    const p = requireWorkspaceAssessmentAccess(headers() as any, decoded, clientAssessment, gate());
    await expect(p).rejects.toMatchObject({ status: 403, message: 'Cross-tenant access denied' });
  });

  it('without the header, or naming the home organization, the home gate applies unchanged', async () => {
    for (const h of [headers(), headers(PARTNER)]) {
      expect(await requireWorkspaceAssessmentAccess(h as any, decoded, { organizationId: PARTNER }, gate())).toBeNull();
      await refused(requireWorkspaceAssessmentAccess(h as any, decoded, { organizationId: PARTNER }, gate({ user: { organizationId: PARTNER, role: 'viewer' } })));
      await refused(requireWorkspaceAssessmentAccess(h as any, decoded, { organizationId: PARTNER }, gate({ user: { organizationId: PARTNER, role: 'admin', seatCountApplied: false } })));
    }
  });

  it('naming the client does not open the caller\'s own assessments or a third company\'s', async () => {
    for (const org of [PARTNER, OTHER, '']) {
      const p = requireWorkspaceAssessmentAccess(headers(CLIENT) as any, decoded, { organizationId: org }, gate());
      await expect(p, org).rejects.toMatchObject({ status: 403, message: WORKSPACE_REFUSED_MESSAGE });
    }
  });

  it('every missing condition refuses with the same answer', async () => {
    const cases: Array<[string, Records, (string | string[])?]> = [
      ['switch off', { enabled: false }],
      ['no membership', { membership: null }],
      ['membership removed', { membership: { ...membership(), status: 'removed' } }],
      ['membership of another person', { membership: { ...membership(), uid: 'x' } }],
      ['membership with admin role', { membership: { ...membership(), role: 'admin' } }],
      ['no link', { link: null }],
      ['link removed', { link: { ...link(), status: 'removed' } }],
      ['home role viewer', { user: { organizationId: PARTNER, role: 'viewer' } }],
      ['unclaimed seat', { user: { organizationId: PARTNER, role: 'member', seatCountApplied: false } }],
      ['unassigned organization', {}, OTHER],
      ['bad header', {}, 'a/b'],
      ['repeated header', {}, [CLIENT, CLIENT]],
    ];
    for (const [name, records, target] of cases) {
      const assessment = { organizationId: typeof target === 'string' && target === OTHER ? OTHER : CLIENT };
      const p = requireWorkspaceAssessmentAccess(headers(target ?? CLIENT) as any, decoded, assessment, gate(records));
      await expect(p, name).rejects.toMatchObject({ status: 403, message: WORKSPACE_REFUSED_MESSAGE });
    }
  });

  it('refuses when no resolver is wired, a portal session, or a caller without a profile', async () => {
    await refused(requireWorkspaceAssessmentAccess(headers(CLIENT) as any, decoded, clientAssessment, { getUser: gate().getUser }));
    await refused(requireWorkspaceAssessmentAccess(headers(CLIENT) as any, { uid: 'portal_x', portalAssessmentId: 'x' } as any, clientAssessment, gate()));
    await refused(requireWorkspaceAssessmentAccess(headers(CLIENT) as any, decoded, clientAssessment, gate({ user: null })));
  });

  it('a failed record read is an error, not access', async () => {
    const deps = {
      getUser: gate().getUser,
      resolveWorkspace: async () => {
        throw new Error('firestore down');
      },
    };
    await expect(requireWorkspaceAssessmentAccess(headers(CLIENT) as any, decoded, clientAssessment, deps)).rejects.toThrow('firestore down');
  });
});

describe('partnerPersonLabel', () => {
  it('marks a chosen name as partner staff and never returns an address or the sign-up placeholder', () => {
    expect(partnerPersonLabel('Pat Partner')).toBe('Pat Partner (partner staff)');
    expect(partnerPersonLabel('  Pat   Partner ')).toBe('Pat Partner (partner staff)');
    // The mark is the server's: a name cannot drop it, and is not marked twice.
    expect(partnerPersonLabel('Pat Partner (Partner Staff)')).toBe('Pat Partner (Partner Staff)');
    expect(partnerPersonLabel('Client CISO')).toBe('Client CISO (partner staff)');
    expect(partnerPersonLabel('x'.repeat(300))).toBe(`${'x'.repeat(100)} (partner staff)`);
    // Invisible and text-direction characters cannot hide or reorder the mark; a cut never splits a character.
    expect(partnerPersonLabel('Pat\u202e Partner\u200b')).toBe('Pat Partner (partner staff)');
    expect(partnerPersonLabel('\u200b\u202e')).toBe('Partner staff');
    expect(partnerPersonLabel('😀'.repeat(150))).toBe(`${'😀'.repeat(100)} (partner staff)`);
    for (const v of ['pat@partner.example', 'New User', '', '   ', undefined, null, 42]) {
      expect(partnerPersonLabel(v)).toBe('Partner staff');
    }
  });
});

function mockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(n: number) {
      this.statusCode = n;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  return res;
}

const QUESTION = {
  id: 'q1',
  controlKey: 'q1',
  category: 'Access Control',
  question: 'MFA?',
  type: 'yesno',
  options: ['Yes', 'No'],
  required: true,
};

function decisionDeps(records: Records, token: Record<string, unknown>, organizationId = CLIENT, txRecords: Records = records) {
  const intents: Array<Record<string, any>> = [];
  const patches: Array<Record<string, unknown>> = [];
  const deps = {
    verifyIdToken: vi.fn(async () => token as any),
    ...gate(records),
    uploadsEnabled: vi.fn(async () => false),
    runAssessmentTransaction: vi.fn(async (_id: string, updater: any, auditFactory: any, _skip: any, prepareRelatedWrites: any) => {
      const current = {
        organizationId,
        vendorId: 'vendor-1',
        questions: [QUESTION],
        answers: { q1: 'No' },
        status: 'Under Review',
        submittedSnapshot: { submittedAt: '2026-12-20T12:00:00.000Z' },
      };
      const patch = await updater(current);
      const intent = auditFactory?.(current, patch);
      // The related-writes step reads through the transaction before any write.
      const rows: Record<string, Record<string, unknown> | null | undefined> = {
        [`users/${UID}`]: txRecords.user === undefined ? { organizationId: PARTNER, role: 'admin' } : txRecords.user,
        [`org_memberships/${UID}_${CLIENT}`]: txRecords.membership === undefined ? membership() : txRecords.membership,
        [`partner_links/${PARTNER}_${CLIENT}`]: txRecords.link === undefined ? link() : txRecords.link,
        'vendors/vendor-1': { organizationId },
      };
      const db = { collection: (c: string) => ({ doc: (id: string) => ({ key: `${c}/${id}` }) }) };
      const tx = {
        get: vi.fn(async (ref: { key: string }) => ({ exists: Boolean(rows[ref.key]), data: () => rows[ref.key] || undefined })),
        set: vi.fn(),
      };
      const commit = await prepareRelatedWrites?.(tx, db, current, patch);
      commit?.();
      if (intent) intents.push(intent);
      patches.push(patch);
      return patch;
    }),
  } as unknown as EvidenceDeps;
  return { deps, intents, patches };
}

const decisionReq = (workspace?: string) => ({
  ...headers(workspace),
  body: { assessmentId: 'asm1', outcome: 'rejected', decisionNotes: 'Not acceptable', residualRiskLevel: 'High' },
  query: {},
});

describe('decision by partner staff', () => {
  it('records the decision in the client trail with both companies and no email address', async () => {
    const { deps, intents, patches } = decisionDeps({}, { uid: UID, email: 'pat@partner.example', name: 'Pat Partner' });
    const res = mockRes();
    await handleOrgDecision(decisionReq(CLIENT) as any, res, deps);
    expect(res.statusCode).toBe(200);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ tenantId: CLIENT, actorId: UID, eventType: 'decision.finalized' });
    expect(intents[0].payload).toMatchObject({
      homeOrganizationId: PARTNER,
      actingOrganizationId: CLIENT,
      partnerOrgId: PARTNER,
    });
    expect(patches[0]).toMatchObject({ decidedBy: UID, decidedByName: 'Pat Partner (partner staff)' });
    expect(JSON.stringify([patches, intents])).not.toContain('@');
  });

  it('uses a neutral label when the session has no name or the name is an address', async () => {
    for (const name of [undefined, 'pat@partner.example']) {
      const { deps, patches } = decisionDeps({}, { uid: UID, email: 'pat@partner.example', name });
      const res = mockRes();
      await handleOrgDecision(decisionReq(CLIENT) as any, res, deps);
      expect(res.statusCode).toBe(200);
      expect(patches[0].decidedByName).toBe('Partner staff');
      expect(JSON.stringify(patches)).not.toContain('@');
    }
  });

  it('a home decision keeps its audit payload and name exactly as before', async () => {
    const { deps, intents, patches } = decisionDeps({}, { uid: UID, email: 'pat@partner.example' }, PARTNER);
    const res = mockRes();
    await handleOrgDecision(decisionReq() as any, res, deps);
    expect(res.statusCode).toBe(200);
    expect(intents[0].tenantId).toBe(PARTNER);
    expect(JSON.stringify(intents[0].payload)).not.toContain('actingOrganizationId');
    expect(patches[0].decidedByName).toBe('pat@partner.example');
  });

  it('refuses and records nothing without the header, with the switch off, or after the client removed the partner', async () => {
    for (const [workspace, records] of [
      [undefined, {}],
      [CLIENT, { enabled: false }],
      [CLIENT, { link: { ...link(), status: 'removed' } }],
      [CLIENT, { membership: { ...membership(), status: 'removed' } }],
      [OTHER, {}],
    ] as Array<[string | undefined, Records]>) {
      const { deps, intents, patches } = decisionDeps(records, { uid: UID, name: 'Pat Partner' });
      const res = mockRes();
      await handleOrgDecision(decisionReq(workspace) as any, res, deps);
      expect(res.statusCode).toBe(403);
      expect(intents).toHaveLength(0);
      expect(patches).toHaveLength(0);
    }
  });
});

describe('decision by partner staff: access taken away during the transaction', () => {
  it('stops the decision when membership, link or home organization changed before the writes', async () => {
    {
      for (const changed of [
        { membership: { ...membership(), status: 'removed' } },
        { link: { ...link(), status: 'removed' } },
        { link: null },
        { user: { organizationId: OTHER, role: 'admin' } },
      ] as Records[]) {
        const { deps, intents, patches } = decisionDeps({}, { uid: UID, name: 'Pat Partner' }, CLIENT, changed);
        const res = mockRes();
        await handleOrgDecision(decisionReq(CLIENT) as any, res, deps);
        expect(res.statusCode).toBe(403);
        expect(res.body).toMatchObject({ error: WORKSPACE_REFUSED_MESSAGE });
        expect(intents).toHaveLength(0);
        expect(patches).toHaveLength(0);
      }
      // Unchanged records: the same path records the decision.
      const ok = decisionDeps({}, { uid: UID, name: 'Pat Partner' });
      const res = mockRes();
      await handleOrgDecision(decisionReq(CLIENT) as any, res, ok.deps);
      expect(res.statusCode).toBe(200);
    }
  });

  it('stops the decision when the server switch is off at write time', async () => {
    const before = process.env.PARTNER_WORKSPACES_ENABLED;
    delete process.env.PARTNER_WORKSPACES_ENABLED;
    try {
      const { deps, patches } = decisionDeps({}, { uid: UID, name: 'Pat Partner' });
      const res = mockRes();
      await handleOrgDecision(decisionReq(CLIENT) as any, res, deps);
      expect(res.statusCode).toBe(403);
      expect(patches).toHaveLength(0);
    } finally {
      if (before !== undefined) process.env.PARTNER_WORKSPACES_ENABLED = before;
    }
  });
});

describe('evidence download by partner staff', () => {
  const downloadDeps = (records: Records, assessmentOrg = CLIENT) =>
    ({
      verifyIdToken: vi.fn(async () => ({ uid: UID, name: 'Pat Partner' }) as any),
      ...gate(records),
      getAssessment: vi.fn(async () => ({
        organizationId: assessmentOrg,
        portalOpen: true,
        evidenceTrustByStoragePath: {
          [encodeTrustMapKey('portal/asmA/a.pdf')]: { state: 'clean', storagePath: 'portal/asmA/a.pdf', generation: '1' },
        },
      })),
      getStorageMetadata: vi.fn(async () => ({ contentType: 'application/pdf', size: 1200, generation: '1' })),
      signReadUrl: vi.fn(async () => 'https://signed.example/tmp'),
      recordPartnerDownload: vi.fn(async () => undefined),
      clearDownloadToken: vi.fn(async () => undefined),
    }) as unknown as EvidenceDeps;
  const downloadReq = (workspace?: string) => ({
    ...headers(workspace),
    body: {},
    query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
  });

  it('never signs a link when access is missing', async () => {
    for (const [workspace, records, org] of [
      [undefined, {}, CLIENT],
      [CLIENT, { enabled: false }, CLIENT],
      [CLIENT, { link: null }, CLIENT],
      [CLIENT, { membership: null }, CLIENT],
      [CLIENT, {}, OTHER],
      [OTHER, {}, OTHER],
    ] as Array<[string | undefined, Records, string]>) {
      const deps = downloadDeps(records, org);
      const res = mockRes();
      await handleEvidenceDownload(downloadReq(workspace) as any, res, deps, 'org');
      expect(res.statusCode).toBe(403);
      expect(deps.signReadUrl).not.toHaveBeenCalled();
      expect(deps.getStorageMetadata).not.toHaveBeenCalled();
    }
  });

  it('assigned staff get a signed link for a clean file of the client\'s assessment', async () => {
    const deps = downloadDeps({});
    const res = mockRes();
    await handleEvidenceDownload(downloadReq(CLIENT) as any, res, deps, 'org');
    expect(res.statusCode).toBe(200);
    expect(deps.signReadUrl).toHaveBeenCalledTimes(1);
    expect(res.body).toMatchObject({ storagePath: 'portal/asmA/a.pdf', kind: 'org' });
  });

  it('naming the caller\'s own organization does not open the client\'s file', async () => {
    const deps = downloadDeps({});
    const res = mockRes();
    await handleEvidenceDownload(downloadReq(PARTNER) as any, res, deps, 'org');
    expect(res.statusCode).toBe(403);
    expect(deps.signReadUrl).not.toHaveBeenCalled();
  });
});
