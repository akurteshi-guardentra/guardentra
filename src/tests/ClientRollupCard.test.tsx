import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ partnerWorkspaces: true }));
vi.mock('../lib/featureFlags', () => ({ FEATURES: flags }));
vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: { uid: 'u-1' }, profile: { organizationId: 'org-home', role: 'member' } }),
}));
const token = vi.hoisted(() => ({ present: true }));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async () => (token.present ? { Authorization: 'Bearer test' } : {}),
}));

import { ClientRollupCard, sortClientRollup } from '../components/ClientRollupCard';
import { activeWorkspaceFor, enterWorkspace, resetActiveWorkspaceForTests } from '../lib/partner/activeWorkspace';
import { fetchClientRollup, parseClientRollup } from '../lib/partner/partnerClient';
import { clearStoredWorkspace } from '../lib/partner/workspaceStorage';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
const row = (over: Record<string, unknown> = {}) => ({
  organizationId: 'org-client', name: 'Acme Ltd', vendors: 12, toReview: 2, overdue: 1, withVendor: 4, partial: false, ...over,
});

function Where() {
  return <span data-testid="path">{useLocation().pathname}</span>;
}
const mount = () =>
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <ClientRollupCard />
      <Where />
    </MemoryRouter>,
  );

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  flags.partnerWorkspaces = true;
  token.present = true;
  clearStoredWorkspace();
  resetActiveWorkspaceForTests();
  fetchMock = vi.fn(async () => json(200, { clients: [row()], moreClients: 0 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearStoredWorkspace();
  resetActiveWorkspaceForTests();
});

describe('parseClientRollup', () => {
  it('keeps counts as whole numbers of zero or more and drops rows without an id', () => {
    expect(parseClientRollup({
      clients: [row({ vendors: 3.9, toReview: -2, overdue: 'x', withVendor: null, partial: 'yes', name: '' }), { name: 'No id' }, null],
      moreClients: 2,
    })).toEqual({
      clients: [{ organizationId: 'org-client', name: 'Client organization', vendors: 3, toReview: 0, overdue: 0, withVendor: 0, partial: false }],
      moreClients: 2,
    });
    expect(parseClientRollup(null)).toEqual({ clients: [], moreClients: 0 });
  });
});

describe('fetchClientRollup', () => {
  it('treats switched off, not signed in and not allowed as nothing to show', async () => {
    for (const status of [404, 401, 403]) {
      expect(await fetchClientRollup((async () => json(status, {})) as never)).toEqual({ clients: [], moreClients: 0 });
    }
  });
  it('throws on a server failure and asks nothing without a sign-in token', async () => {
    await expect(fetchClientRollup((async () => json(503, { error: 'Down' })) as never)).rejects.toThrow('Down');
    token.present = false;
    const fetcher = vi.fn();
    await expect(fetchClientRollup(fetcher as never)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('sortClientRollup', () => {
  it('puts clients with reviews first, then late ones, then by name', () => {
    const rows = [
      row({ organizationId: 'c', name: 'Cedar', toReview: 0, overdue: 0 }),
      row({ organizationId: 'b', name: 'Birch', toReview: 0, overdue: 3 }),
      row({ organizationId: 'a', name: 'Alder', toReview: 0, overdue: 0 }),
      row({ organizationId: 'd', name: 'Dogwood', toReview: 5, overdue: 0 }),
    ] as never;
    expect(sortClientRollup(rows).map((r) => r.name)).toEqual(['Dogwood', 'Birch', 'Alder', 'Cedar']);
  });
});

describe('ClientRollupCard', () => {
  it('shows one row per client with the counts, asked from the roll-up route only', async () => {
    mount();
    expect(await screen.findByText('Acme Ltd')).toBeTruthy();
    const line = screen.getByTestId('client-rollup-row').textContent || '';
    expect(line).toContain('2 to review');
    expect(line).toContain('1 late');
    expect(line).toContain('4 with the vendor');
    expect(line).toContain('12 vendors');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/partner/rollup');
    // No client workspace header: the roll-up is asked as the person, not inside a client.
    expect(JSON.stringify(fetchMock.mock.calls[0][1])).not.toContain('X-Guardentra-Workspace');
  });

  it('Open enters that client and goes to its assessments when work is waiting', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Open Acme Ltd' }));
    expect(activeWorkspaceFor('u-1')).toMatchObject({ organizationId: 'org-client', name: 'Acme Ltd' });
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/assessments'));
  });

  it('Open goes to the vendor list when nothing is waiting', async () => {
    fetchMock.mockImplementation(async () => json(200, { clients: [row({ toReview: 0, overdue: 0 })] }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Open Acme Ltd' }));
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/vendors'));
  });

  it('marks numbers that were cut off and says how many clients are not shown', async () => {
    fetchMock.mockImplementation(async () => json(200, { clients: [row({ vendors: 500, partial: true })], moreClients: 3 }));
    mount();
    expect((await screen.findByTestId('client-rollup-row')).textContent).toContain('500+ vendors');
    expect(screen.getByText(/more records than the summary reads/)).toBeTruthy();
    expect(screen.getByText(/3 more clients are not shown/)).toBeTruthy();
  });

  it('renders nothing and asks nothing while the feature is off', async () => {
    flags.partnerWorkspaces = false;
    mount();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('client-rollup')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders nothing and asks nothing while the person works inside a client', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    mount();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('client-rollup')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders nothing for a person with no client, when switched off on the server, and on a failed load', async () => {
    for (const answer of [json(200, { clients: [] }), json(404, {}), json(503, {})]) {
      fetchMock.mockImplementationOnce(async () => answer);
      const view = mount();
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      expect(screen.queryByTestId('client-rollup')).toBeNull();
      view.unmount();
      fetchMock.mockClear();
    }
  });
});
