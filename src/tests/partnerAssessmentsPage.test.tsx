import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';

/**
 * The assessments page inside a client workspace (partner staff): it reads the
 * client, sends the workspace header on the decision, and leaves mail, the
 * vendor's private link, AI review and the client's organization record alone.
 * At home nothing changes: no header, AI review asked as before.
 */
const ws = vi.hoisted(() => ({ acting: false }));
const seen = vi.hoisted(() => ({ assessmentsOrg: [] as unknown[], vendorsOrg: [] as unknown[] }));
const packs = vi.hoisted(() => ({ load: vi.fn(async () => ({})) }));
const audit = vi.hoisted(() => ({ emit: vi.fn(async () => undefined) }));

vi.mock('../lib/partner/activeWorkspace', () => ({
  useWorkspace: () =>
    ws.acting
      ? {
          organizationId: 'org-client',
          homeOrganizationId: 'org-home',
          acting: true,
          name: 'Acme Ltd',
          headers: { 'X-Guardentra-Workspace': 'org-client' },
        }
      : { organizationId: 'org-home', homeOrganizationId: 'org-home', acting: false, name: '', headers: {} },
  workspaceHeaders: () => (ws.acting ? { 'X-Guardentra-Workspace': 'org-client' } : {}),
}));
vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'reviewer-1' },
    profile: { organizationId: 'org-home', displayName: 'Pat Partner', role: 'member' },
    loading: false,
  }),
}));
vi.mock('../lib/uploadsSwitch', async (original) => ({
  ...(await original<typeof import('../lib/uploadsSwitch')>()),
  useUploadsSwitchState: () => 'off',
}));
vi.mock('../lib/vendor/useOrgAssessments', () => ({
  useOrgAssessments: (orgId: unknown) => {
    seen.assessmentsOrg.push(orgId);
    return {
      assessments: [
        {
          id: 'asm-1',
          vendorId: 'v1',
          vendorName: 'Visible Vendor',
          organizationId: orgId,
          frameworkName: 'SOC 2',
          status: 'Under Review',
          progressPct: 100,
          portalOpen: false,
          questions: [{ id: 'q1', question: 'MFA?', required: true }],
          answers: { q1: 'Yes' },
        } as unknown as StoredAssessment,
      ],
      mode: 'firestore',
      loading: false,
      reviewOverlay: 'ready',
      refreshLocal: vi.fn(),
      retryFirestore: vi.fn(),
    };
  },
}));
vi.mock('../lib/vendor/useOrgVendors', () => ({
  useOrgVendors: (orgId: unknown) => {
    seen.vendorsOrg.push(orgId);
    return { vendors: [] };
  },
}));
vi.mock('../lib/vendor/orgFrameworkPacks', () => ({ loadOrgFrameworkPackDefaults: packs.load }));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: vi.fn(async (extra: Record<string, string> = {}) => ({ Authorization: 'Bearer test', ...extra })),
}));
vi.mock('../lib/auditClient', () => ({ emitAuditBestEffort: audit.emit }));

import { Assessments } from '../pages/Assessments';

type Call = { url: string; headers: Record<string, string> };
let calls: Call[] = [];

beforeEach(() => {
  ws.acting = false;
  calls = [];
  seen.assessmentsOrg = [];
  seen.vendorsOrg = [];
  packs.load.mockClear();
  audit.emit.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url: String(url), headers: (init.headers || {}) as Record<string, string> });
      if (String(url).includes('/api/ai/')) {
        return new Response(JSON.stringify({ code: 'manual_review' }), { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }),
  );
  vi.stubGlobal('open', vi.fn(() => null));
});
afterEach(() => vi.unstubAllGlobals());

async function approve() {
  render(
    <MemoryRouter>
      <Assessments />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getAllByRole('button', { name: 'Review' })[0]);
  await screen.findByRole('button', { name: 'Record decision' }, { timeout: 8000 });
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Approve & close' }, { timeout: 8000 }));
  await waitFor(() => expect(calls.some((c) => c.url === '/api/org/assessment-decision')).toBe(true));
  return calls.find((c) => c.url === '/api/org/assessment-decision')!;
}

describe('assessments page', () => {
  it('at home: no workspace header, AI review asked, own organization read', async () => {
    const decision = await approve();
    expect(decision.headers['X-Guardentra-Workspace']).toBeUndefined();
    expect(calls.some((c) => c.url.includes('/api/ai/'))).toBe(true);
    expect(seen.assessmentsOrg.every((id) => id === 'org-home')).toBe(true);
    expect(packs.load).toHaveBeenCalledWith('org-home');
  });

  it('in a client workspace: header on the decision, client read, no AI, no organization record, no browser audit note', async () => {
    ws.acting = true;
    const decision = await approve();
    expect(decision.headers['X-Guardentra-Workspace']).toBe('org-client');
    expect(calls.some((c) => c.url.includes('/api/ai/'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Review answers with AI' })).toBeNull();
    expect(seen.assessmentsOrg.every((id) => id === 'org-client')).toBe(true);
    expect(seen.vendorsOrg.every((id) => id === 'org-client')).toBe(true);
    expect(packs.load).not.toHaveBeenCalled();
    expect(audit.emit).not.toHaveBeenCalled();
  });

  it('in a client workspace: the vendor link and reminders are refused in the browser, with no request', async () => {
    ws.acting = true;
    render(
      <MemoryRouter>
        <Assessments />
      </MemoryRouter>,
    );
    const portal = screen.queryAllByRole('button', { name: /Open vendor portal for Visible Vendor/ });
    expect(portal.length).toBeGreaterThan(0);
    fireEvent.click(portal[0]);
    expect(await screen.findByText(/done by the client’s own team/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url.includes('portal-link') || c.url.includes('notification'))).toHaveLength(0);
    expect(window.open).not.toHaveBeenCalled();
  });
});
