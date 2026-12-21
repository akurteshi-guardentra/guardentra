import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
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

import { WorkspaceBar, WorkspaceGate, pageWorksInClientWorkspace } from '../components/WorkspaceBar';
import {
  activeWorkspaceFor,
  enterWorkspace,
  resetActiveWorkspaceForTests,
} from '../lib/partner/activeWorkspace';
import { forgetWorkspaceList, loadWorkspaceList } from '../lib/partner/partnerClient';
import { WORKSPACE_STORAGE_KEY, clearStoredWorkspace } from '../lib/partner/workspaceStorage';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
const overview = (workspaces: unknown[]) => ({ partnerCode: null, partners: [], clients: [], workspaces });
const acme = { organizationId: 'org-client', name: 'Acme Ltd', role: 'member' };

const mountedAt: string[] = [];
/** Records every path at which the gated page really mounted. */
function Probe() {
  const { pathname } = useLocation();
  React.useEffect(() => {
    mountedAt.push(pathname);
  }, [pathname]);
  return null;
}
function WhereAmIOutside() {
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="path">{useLocation().pathname}</span>
      <button type="button" onClick={() => navigate(-1)}>
        browser back
      </button>
    </>
  );
}

function screenAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <WorkspaceBar />
      <WorkspaceGate>
        <p>page content</p>
        <Probe />
      </WorkspaceGate>
      <WhereAmIOutside />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  flags.partnerWorkspaces = true;
  token.present = true;
  window.sessionStorage.clear();
  resetActiveWorkspaceForTests();
  forgetWorkspaceList();
  mountedAt.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe('WorkspaceBar', () => {
  it('asks nothing and shows nothing while the flag is off', () => {
    flags.partnerWorkspaces = false;
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    screenAt('/dashboard');
    expect(screen.queryByTestId('workspace-bar')).toBeNull();
    expect(screen.getByText('page content')).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('shows nothing to a person with no client workspace, or while the server switch is off', async () => {
    const fetcher = vi.fn(async () => json(200, overview([])));
    vi.stubGlobal('fetch', fetcher);
    const first = screenAt('/vendors');
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('workspace-bar')).toBeNull();
    first.unmount();
    forgetWorkspaceList();
    vi.stubGlobal('fetch', vi.fn(async () => json(404, {})));
    screenAt('/vendors');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('workspace-bar')).toBeNull();
  });

  it('offers only the workspaces the server listed, and switches there and back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, overview([acme]))));
    screenAt('/vendors');
    const select = (await screen.findByLabelText('Work in')) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['My organization', 'Acme Ltd']);
    fireEvent.change(select, { target: { value: 'org-client' } });
    // Choosing alone changes nothing; the button switches.
    expect(activeWorkspaceFor('u-1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
    expect(await screen.findByRole('status')).toHaveTextContent('You are working in Acme Ltd as partner staff.');
    expect(activeWorkspaceFor('u-1')?.organizationId).toBe('org-client');
    fireEvent.click(screen.getByRole('button', { name: 'Back to my organization' }));
    await screen.findByLabelText('Work in');
    expect(activeWorkspaceFor('u-1')).toBeNull();
  });

  it('drops a stored choice the server no longer lists', async () => {
    enterWorkspace('u-1', 'org-gone', 'Old client');
    vi.stubGlobal('fetch', vi.fn(async () => json(200, overview([acme]))));
    screenAt('/vendors');
    await waitFor(() => expect(activeWorkspaceFor('u-1')).toBeNull());
    expect(await screen.findByLabelText('Work in')).toBeInTheDocument();
  });

  it('keeps the choice when a request fails, and drops it when the server is switched off', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    const failing = vi.fn(async () => json(500, {}));
    vi.stubGlobal('fetch', failing);
    const first = screenAt('/vendors');
    await waitFor(() => expect(failing).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(activeWorkspaceFor('u-1')?.organizationId).toBe('org-client');
    first.unmount();
    forgetWorkspaceList();
    vi.stubGlobal('fetch', vi.fn(async () => json(404, {})));
    screenAt('/vendors');
    await waitFor(() => expect(activeWorkspaceFor('u-1')).toBeNull());
  });

  it('drops the choice on "not signed in", but not when no sign-in token could be fetched', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    token.present = false;
    const unreached = vi.fn(async () => json(401, {}));
    vi.stubGlobal('fetch', unreached);
    const first = screenAt('/vendors');
    await waitFor(() => expect(screen.getByRole('status')).toBeInTheDocument());
    await Promise.resolve();
    expect(unreached).not.toHaveBeenCalled();
    expect(activeWorkspaceFor('u-1')?.organizationId).toBe('org-client');
    first.unmount();
    forgetWorkspaceList();
    token.present = true;
    screenAt('/vendors');
    await waitFor(() => expect(activeWorkspaceFor('u-1')).toBeNull());
  });

  it('drops the choice when the server says the person is not allowed', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    vi.stubGlobal('fetch', vi.fn(async () => json(403, { error: 'no' })));
    screenAt('/vendors');
    await waitFor(() => expect(activeWorkspaceFor('u-1')).toBeNull());
  });
});

describe('sign-out', () => {
  it('clears the stored choice', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    expect(window.sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).not.toBeNull();
    clearStoredWorkspace();
    expect(window.sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../lib/firebase-utils.ts'), 'utf8');
    expect(source).toMatch(/export const logOut = async[^]*?clearStoredWorkspace\(\);[^]*?signOut\(auth\)/);
  });
});

describe('workspace list', () => {
  it('asks the server once a minute per person, and again after a failure', async () => {
    const fetcher = vi.fn(async () => json(200, overview([acme])));
    vi.stubGlobal('fetch', fetcher);
    await loadWorkspaceList('u-1', 1_000);
    await loadWorkspaceList('u-1', 30_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await loadWorkspaceList('u-2', 30_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await loadWorkspaceList('u-2', 100_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    forgetWorkspaceList();
    vi.stubGlobal('fetch', vi.fn(async () => json(500, {})));
    await expect(loadWorkspaceList('u-1', 1_000)).rejects.toThrow();
    await expect(loadWorkspaceList('u-1', 2_000)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('WorkspaceGate', () => {
  it('knows which pages work in a client workspace', () => {
    expect(pageWorksInClientWorkspace('/vendors')).toBe(true);
    expect(pageWorksInClientWorkspace('/vendors/')).toBe(true);
    expect(pageWorksInClientWorkspace('/assessments/triage')).toBe(true);
    expect(pageWorksInClientWorkspace('/assessments')).toBe(true);
    for (const path of ['/', '/dashboard', '/assessments/new', '/settings', '/pricing', '/vendorsx']) {
      expect(pageWorksInClientWorkspace(path)).toBe(false);
    }
  });

  it('replaces home-only pages with a notice while a client workspace is open', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    vi.stubGlobal('fetch', vi.fn(async () => json(200, overview([acme]))));
    screenAt('/settings');
    expect(screen.getByTestId('workspace-gate')).toHaveTextContent('Not available in a client workspace yet');
    expect(screen.queryByText('page content')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Back to my organization' })[0]);
    expect(await screen.findByText('page content')).toBeInTheDocument();
    // Leaving from a page outside the client workspace goes to the own vendor list.
    expect(screen.getByTestId('path')).toHaveTextContent('/vendors');
  });

  it('never leaves a page opened by id on screen after leaving the workspace', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    vi.stubGlobal('fetch', vi.fn(async () => json(200, overview([acme]))));
    screenAt('/vendors/vendor_1/impact');
    expect(screen.getByTestId('workspace-gate')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Back to my organization' })[1]);
    expect(mountedAt).not.toContain('/vendors/vendor_1/impact');
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(/^\/vendors$/));
    expect(activeWorkspaceFor('u-1')).toBeNull();
  });

  it('goes to the own vendor list when the server drops the workspace on such a page', async () => {
    enterWorkspace('u-1', 'org-gone', 'Old client');
    vi.stubGlobal('fetch', vi.fn(async () => json(200, overview([acme]))));
    screenAt('/vendors/vendor_1/impact');
    await waitFor(() => expect(activeWorkspaceFor('u-1')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(/^\/vendors$/));
    expect(mountedAt).not.toContain('/vendors/vendor_1/impact');
  });

  it('shows the own page again when the person comes back to a visit the gate once hid', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    vi.stubGlobal('fetch', vi.fn(async () => json(200, overview([acme]))));
    screenAt('/settings');
    expect(screen.getByTestId('workspace-gate')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Vendor list of Acme Ltd' }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(/^\/vendors$/));
    fireEvent.click(screen.getByRole('button', { name: 'Back to my organization' }));
    await screen.findByLabelText('Work in');
    fireEvent.click(screen.getByRole('button', { name: 'browser back' }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/settings'));
    expect(screen.queryByTestId('workspace-leaving')).toBeNull();
    expect(screen.getByText('page content')).toBeInTheDocument();
  });

  it('keeps one constant key while the flag is off, so pages are never remounted', () => {
    flags.partnerWorkspaces = false;
    vi.stubGlobal('fetch', vi.fn());
    screenAt('/settings');
    expect(mountedAt).toEqual(['/settings']);
  });

  it('stays on the risk rating page when leaving from it', async () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    vi.stubGlobal('fetch', vi.fn(async () => json(200, overview([acme]))));
    screenAt('/assessments/triage');
    fireEvent.click(await screen.findByRole('button', { name: 'Back to my organization' }));
    await screen.findByLabelText('Work in');
    expect(screen.getByTestId('path')).toHaveTextContent('/assessments/triage');
  });

  it('shows the vendor pages while a client workspace is open', () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    vi.stubGlobal('fetch', vi.fn(async () => json(200, overview([acme]))));
    screenAt('/vendors');
    expect(screen.getByText('page content')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-gate')).toBeNull();
  });
});
