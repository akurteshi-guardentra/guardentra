import React from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import * as firestore from 'firebase/firestore';

/**
 * The two pages that work inside a client workspace must send the workspace
 * header on their writes while a client is open, and must not send it at home.
 * The server uses the home organization when the header is missing, so a
 * dropped header would save into the wrong company with the screen showing the
 * client.
 */
const ws = vi.hoisted(() => ({
  acting: false,
  value() {
    return this.acting
      ? {
          organizationId: 'org-client',
          homeOrganizationId: 'org-home',
          acting: true,
          name: 'Acme Ltd',
          headers: { 'X-Guardentra-Workspace': 'org-client' },
        }
      : { organizationId: 'org-home', homeOrganizationId: 'org-home', acting: false, name: '', headers: {} };
  },
}));
const orgSeen = vi.hoisted(() => ({ vendors: [] as Array<string | null | undefined> }));

vi.mock('../lib/partner/activeWorkspace', () => ({ useWorkspace: () => ws.value() }));
vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'u1', displayName: 'Ada' },
    profile: { organizationId: 'org-home', role: 'admin', displayName: 'Ada Admin' },
    loading: false,
  }),
}));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ Authorization: 'Bearer test', ...extra }),
}));
vi.mock('../lib/vendor/useOrgVendors', () => ({
  useOrgVendors: (orgId?: string | null) => {
    orgSeen.vendors.push(orgId);
    return {
      vendors: [{ id: 'vendor1', name: 'Test Vendor', category: 'SaaS', organizationId: orgId }],
      loading: false,
      mode: 'firestore',
      refreshLocal: () => undefined,
    };
  },
}));
vi.mock('../lib/vendor/useOrgAssessments', () => ({
  useOrgAssessments: () => ({ assessments: [], mode: 'firestore', loading: false }),
}));

import { FastTrackTriage } from '../pages/FastTrackTriage';
import { VendorsDirectory } from '../pages/VendorsDirectory';
import { TRIAGE_QUESTIONS } from '../lib/vendor/fastTrackTriage';

type Call = { url: string; headers: Record<string, string>; body: any };
let calls: Call[] = [];

function Path() {
  const l = useLocation();
  return <span data-testid="path">{l.pathname}</span>;
}

beforeEach(() => {
  ws.acting = false;
  calls = [];
  orgSeen.vendors = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        headers: (init.headers || {}) as Record<string, string>,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const body = url.includes('vendor-triage')
        ? { recommendation: { tier: 'Standard', frameworks: ['soc2'] } }
        : { vendorId: 'vendor_new' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function rateRisk() {
  render(
    <MemoryRouter initialEntries={['/assessments/triage?vendorId=vendor1']}>
      <Routes>
        <Route path="/assessments/triage" element={<FastTrackTriage />} />
        <Route path="*" element={<Path />} />
      </Routes>
    </MemoryRouter>,
  );
  for (let i = 0; i < TRIAGE_QUESTIONS.length; i += 1) {
    fireEvent.click(screen.getByRole('button', { name: TRIAGE_QUESTIONS[i].options[0].label }));
    fireEvent.click(
      screen.getByRole('button', {
        name: i === TRIAGE_QUESTIONS.length - 1 ? 'Generate recommendation' : 'Next question',
      }),
    );
  }
}

describe('risk rating page', () => {
  it('at home: no workspace header, and continues to the assessment builder', async () => {
    await rateRisk();
    expect(screen.getByRole('button', { name: 'Advanced frameworks' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use this assessment' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toBe('/api/org/vendor-triage');
    expect(calls[0].headers).toEqual({ Authorization: 'Bearer test', 'Content-Type': 'application/json' });
    expect(await screen.findByTestId('path')).toHaveTextContent('/assessments/new');
    expect(orgSeen.vendors.every((id) => id === 'org-home')).toBe(true);
  });

  it('in a client workspace: sends the header, reads the client, and returns to the vendor list', async () => {
    ws.acting = true;
    await rateRisk();
    expect(screen.queryByRole('button', { name: 'Advanced frameworks' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save this rating' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].headers['X-Guardentra-Workspace']).toBe('org-client');
    expect(calls[0].body.vendorId).toBe('vendor1');
    expect(await screen.findByTestId('path')).toHaveTextContent(/^\/vendors$/);
    expect(orgSeen.vendors.every((id) => id === 'org-client')).toBe(true);
  });
});

describe('vendor list page', () => {
  const queried: string[] = [];
  beforeEach(() => {
    queried.length = 0;
    vi.mocked(firestore.getDoc).mockClear();
    vi.mocked(firestore.where).mockImplementation(((field: string, _op: string, value: string) => {
      if (field === 'organizationId') queried.push(value);
      return {} as any;
    }) as any);
    vi.mocked(firestore.onSnapshot).mockImplementation(((_q: any, ok: any) => {
      if (typeof ok === 'function') ok({ docs: [] });
      return () => undefined;
    }) as any);
    vi.mocked(firestore.getDoc).mockResolvedValue({
      exists: () => true,
      data: () => ({ planId: 'starter', vendorCount: 1, vendorCap: 25, subscriptionStatus: 'active' }),
    } as any);
  });

  async function addVendor() {
    render(
      <MemoryRouter initialEntries={['/vendors']}>
        <VendorsDirectory />
      </MemoryRouter>,
    );
    fireEvent.click((await screen.findAllByRole('button', { name: /Add vendor/ }))[0]);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'New Vendor' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/org/vendor-create')).toBe(true));
    return calls.find((c) => c.url === '/api/org/vendor-create')!;
  }

  it('at home: no workspace header, plan usage and invite are offered', async () => {
    const call = await addVendor();
    expect(call.headers).toEqual({ Authorization: 'Bearer test', 'Content-Type': 'application/json' });
    expect(queried.every((id) => id === 'org-home')).toBe(true);
    expect(await screen.findByText(/vendors on your plan/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument();
  });

  it('in a client workspace: sends the header, reads the client, hides plan usage and invite', async () => {
    ws.acting = true;
    const call = await addVendor();
    expect(call.headers['X-Guardentra-Workspace']).toBe('org-client');
    expect(call.body.name).toBe('New Vendor');
    expect(queried.length).toBeGreaterThan(0);
    expect(queried.every((id) => id === 'org-client')).toBe(true);
    expect(screen.queryByText(/vendors on your plan/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
    // The client's organization record (plan, billing) is never read.
    expect(vi.mocked(firestore.getDoc)).not.toHaveBeenCalled();
  });
});
