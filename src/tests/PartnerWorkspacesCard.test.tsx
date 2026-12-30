import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PartnerWorkspacesCard } from '../components/PartnerWorkspacesCard';
import {
  fetchPartnerOverview,
  normalizePartnerCode,
  parsePartnerOverview,
  staffCountLine,
} from '../lib/partner/partnerClient';

const auth = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: { organizationId: 'org-home', role: auth.role }, loading: false }),
}));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ Authorization: 'Bearer test', ...extra }),
}));
vi.mock('../lib/orgInvites', () => ({
  listenOrgMembers: (_org: string, onChange: (rows: unknown[]) => void) => {
    onChange([
      { uid: 'u-ada', email: 'ada@example.test', displayName: 'Ada', role: 'member' },
      { uid: 'u-bo', email: 'bo@example.test', displayName: 'Bo', role: 'member' },
    ]);
    return () => {};
  },
}));

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const overview = {
  homeOrganizationId: 'org-home',
  partnerCode: 'org-home',
  partners: [{ partnerOrgId: 'org-msp', partnerName: 'Northwind MSP', acceptedAt: '2026-12-20T10:00:00Z', staffCount: 2 }],
  clients: [{ clientOrgId: 'org-client', clientName: 'Acme Ltd', staff: [{ uid: 'u-ada', assignedAt: null }] }],
  requests: [],
  workspaces: [],
};

type Call = { url: string; method: string; body: unknown; headers: Record<string, string> };

function stubFetch(first: Response = json(200, overview)) {
  const calls: Call[] = [];
  let overviewAnswer: Response | null = first;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method || 'GET',
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        headers: (init.headers || {}) as Record<string, string>,
      });
      if (url === '/api/partner/overview') {
        const answer = overviewAnswer ?? json(200, overview);
        overviewAnswer = null;
        return answer;
      }
      return json(200, { ok: true });
    }),
  );
  return calls;
}

const posts = (calls: Call[]) => calls.filter((c) => c.method === 'POST');

beforeEach(() => {
  auth.role = 'admin';
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('partner client helpers', () => {
  it('accepts a pasted code with spaces around it and refuses anything else', () => {
    expect(normalizePartnerCode('  org-msp \n')).toBe('org-msp');
    expect(normalizePartnerCode('')).toBeNull();
    expect(normalizePartnerCode('org/msp')).toBeNull();
    expect(normalizePartnerCode('org msp')).toBeNull();
    expect(normalizePartnerCode('a'.repeat(129))).toBeNull();
  });

  it('reads an odd server answer without breaking', () => {
    expect(parsePartnerOverview(null)).toEqual({ partnerPlan: null, partnerCode: null, partners: [], clients: [], requests: [], workspaces: [] });
    const parsed = parsePartnerOverview({
      partnerCode: 7,
      partners: [
        { partnerOrgId: 'p1', staffCount: -3 },
        { partnerName: 'no id' },
        'x',
        // A pending partner is never named, whatever the answer carries.
        { partnerOrgId: 'p2', status: 'pending', partnerName: 'Should not show', staffCount: 4 },
        // An unknown status is shown as waiting, never as access, and is not named.
        { partnerOrgId: 'p3', status: 'something-else', partnerName: 'Known' },
        { partnerOrgId: 'p4', status: 'declined', partnerName: 'Hidden too' },
      ],
      clients: [{ clientOrgId: 'c1', staff: [{ uid: 'u1' }, {}] }],
      requests: [{ clientOrgId: 'c9', clientName: 5 }, { clientName: 'no id' }, null],
      workspaces: [{ organizationId: 'c1' }],
    });
    expect(parsed.partnerCode).toBeNull();
    expect(parsed.partners).toEqual([
      { partnerOrgId: 'p1', status: 'active', wasConnected: false, partnerName: 'Partner organization', acceptedAt: null, staffCount: 0 },
      { partnerOrgId: 'p2', status: 'pending', wasConnected: false, partnerName: '', acceptedAt: null, staffCount: 4 },
      { partnerOrgId: 'p3', status: 'pending', wasConnected: false, partnerName: '', acceptedAt: null, staffCount: 0 },
      { partnerOrgId: 'p4', status: 'declined', wasConnected: false, partnerName: '', acceptedAt: null, staffCount: 0 },
    ]);
    expect(parsed.requests).toEqual([{ clientOrgId: 'c9', clientName: 'Client organization', requestedAt: null, declinedBefore: false }]);
    expect(parsed.clients).toEqual([
      { clientOrgId: 'c1', clientName: 'Client organization', staff: [{ uid: 'u1', assignedAt: null }] },
    ]);
    expect(parsed.workspaces).toEqual([{ organizationId: 'c1', name: 'Client organization' }]);
  });

  it('reports a switched-off server as not available, and other failures as errors', async () => {
    await expect(fetchPartnerOverview(async () => json(404, {}))).resolves.toEqual({ available: false });
    await expect(fetchPartnerOverview(async () => json(403, { error: 'No access.' }))).rejects.toThrow('No access.');
    await expect(fetchPartnerOverview(async () => new Response('x', { status: 500 }))).rejects.toThrow(
      'Partner settings could not be loaded.',
    );
  });

  it('words the staff count', () => {
    expect(staffCountLine(0)).toBe('No one from this partner has access yet.');
    expect(staffCountLine(1)).toBe('1 person from this partner has access.');
    expect(staffCountLine(4)).toBe('4 people from this partner have access.');
  });
});

describe('PartnerWorkspacesCard', () => {
  it('renders nothing while the server switch is off', async () => {
    const calls = stubFetch(json(404, { error: 'Not found' }));
    const { container } = render(<PartnerWorkspacesCard />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(calls).toHaveLength(1);
  });

  it('shows partners, the own code and clients to an admin', async () => {
    stubFetch();
    render(<PartnerWorkspacesCard />);
    expect(await screen.findByText('Northwind MSP')).toBeInTheDocument();
    expect(screen.getByText('2 people from this partner have access.')).toBeInTheDocument();
    expect(screen.getByTestId('own-partner-code')).toHaveTextContent('org-home');
    expect(screen.getByText('Acme Ltd')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End access for Ada' })).toBeInTheDocument();
    // Ada is already assigned, so only Bo is offered.
    const select = screen.getByLabelText('Team member for Acme Ltd') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Choose a team member', 'Bo']);
  });

  it('refuses a bad code before any request', async () => {
    const calls = stubFetch();
    render(<PartnerWorkspacesCard />);
    await screen.findByText('Northwind MSP');
    fireEvent.change(screen.getByLabelText('Partner code'), { target: { value: 'not a code!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask this partner' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the partner code exactly');
    expect(posts(calls)).toHaveLength(0);
  });

  it('accepts a partner by code and reloads', async () => {
    const calls = stubFetch();
    render(<PartnerWorkspacesCard />);
    await screen.findByText('Northwind MSP');
    fireEvent.change(screen.getByLabelText('Partner code'), { target: { value: ' org-other ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask this partner' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toMatchObject({ url: '/api/partner/links/accept', body: { partnerOrgId: 'org-other' } });
    expect(posts(calls)[0].headers.Authorization).toBe('Bearer test');
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/partner/overview')).toHaveLength(2));
  });

  it('removes a partner only after a second, explicit press', async () => {
    const calls = stubFetch();
    render(<PartnerWorkspacesCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Northwind MSP' }));
    expect(posts(calls)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toMatchObject({ url: '/api/partner/links/remove', body: { partnerOrgId: 'org-msp' } });
  });

  it('assigns and ends access for own team members', async () => {
    const calls = stubFetch();
    render(<PartnerWorkspacesCard />);
    const select = await screen.findByLabelText('Team member for Acme Ltd');
    expect(screen.getByRole('button', { name: 'Give access' })).toBeDisabled();
    fireEvent.change(select, { target: { value: 'u-bo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Give access' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toMatchObject({
      url: '/api/partner/memberships/assign',
      body: { clientOrgId: 'org-client', uid: 'u-bo' },
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'End access for Ada' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'End access for Ada' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    expect(posts(calls)[1]).toMatchObject({
      url: '/api/partner/memberships/remove',
      body: { clientOrgId: 'org-client', uid: 'u-ada' },
    });
  });

  it('shows the server message when a change is refused', async () => {
    const calls = stubFetch();
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method || 'GET', body: undefined, headers: {} });
      return init.method === 'POST' ? json(409, { error: 'That partner already has access.' }) : json(200, overview);
    });
    render(<PartnerWorkspacesCard />);
    await screen.findByText('Northwind MSP');
    fireEvent.change(screen.getByLabelText('Partner code'), { target: { value: 'org-msp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask this partner' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That partner already has access.');
  });

  it('shows a partner that has not confirmed by its code only, with no access, and lets the request be withdrawn', async () => {
    const calls = stubFetch(json(200, {
      ...overview,
      partners: [{ partnerOrgId: 'org-new', partnerName: null, status: 'pending', acceptedAt: null, staffCount: 0 }],
    }));
    render(<PartnerWorkspacesCard />);
    expect(await screen.findByText(/Waiting for the partner to confirm/)).toBeInTheDocument();
    expect(screen.getByTestId('partner-list')).toHaveTextContent('org-new');
    expect(screen.queryByText(/from this partner ha/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw request to org-new' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toMatchObject({ url: '/api/partner/links/remove', body: { partnerOrgId: 'org-new' } });
  });

  it('tells the client that a partner declined, by code only, and lets it clear the row', async () => {
    const calls = stubFetch(json(200, {
      ...overview,
      partners: [{ partnerOrgId: 'org-no', partnerName: null, status: 'declined', acceptedAt: null, staffCount: 0 }],
    }));
    render(<PartnerWorkspacesCard />);
    expect(await screen.findByText(/This partner declined your request/)).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for the partner/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear request to org-no' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toMatchObject({ url: '/api/partner/links/remove', body: { partnerOrgId: 'org-no' } });
  });

  it('words a partner that ended an active connection differently, with the name the client already knew', async () => {
    stubFetch(json(200, {
      ...overview,
      partners: [{ partnerOrgId: 'org-msp', partnerName: 'Northwind MSP', status: 'declined', wasConnected: true, acceptedAt: null, staffCount: 0 }],
    }));
    render(<PartnerWorkspacesCard />);
    expect(await screen.findByText(/This partner ended the connection/)).toBeInTheDocument();
    expect(screen.getByTestId('partner-list')).toHaveTextContent('Northwind MSP');
    expect(screen.queryByText(/declined your request/)).toBeNull();
  });

  it('lets the partner confirm or decline a client request; a waiting client gets no staff controls', async () => {
    const withRequest = {
      ...overview,
      clients: [],
      requests: [{ clientOrgId: 'org-asks', clientName: 'Globex', requestedAt: '2026-12-26T09:00:00Z', declinedBefore: true }],
    };
    const calls = stubFetch(json(200, withRequest));
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined, headers: {} });
      return init.method === 'POST' ? json(200, { ok: true }) : json(200, withRequest);
    });
    render(<PartnerWorkspacesCard />);
    expect(await screen.findByText('Globex')).toBeInTheDocument();
    expect(screen.queryByLabelText('Team member for Globex')).toBeNull();
    expect(screen.getByText('Your company declined an earlier request from this client.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Globex' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]).toMatchObject({ url: '/api/partner/links/confirm', body: { clientOrgId: 'org-asks' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Decline Globex' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Decline Globex' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    expect(posts(calls)[1]).toMatchObject({ url: '/api/partner/links/decline', body: { clientOrgId: 'org-asks' } });
  });

  it('gives a member no controls', async () => {
    auth.role = 'member';
    const calls = stubFetch(json(200, { ...overview, partnerCode: null, partners: [], clients: [] }));
    render(<PartnerWorkspacesCard />);
    expect(await screen.findByText(/Only organization admins can manage partners/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Partner code')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(posts(calls)).toHaveLength(0);
  });
});

describe('report branding inside the partners card', () => {
  it('is offered only to a company that has clients', async () => {
    stubFetch();
    const first = render(<PartnerWorkspacesCard />);
    await screen.findByTestId('report-branding-section');
    first.unmount();
    vi.unstubAllGlobals();
    const calls = stubFetch(json(200, { ...overview, clients: [] }));
    render(<PartnerWorkspacesCard />);
    await screen.findByText('Partners with access to this workspace');
    expect(screen.queryByTestId('report-branding-section')).toBeNull();
    expect(calls.some((c) => c.url === '/api/partner/branding')).toBe(false);
  });
});
