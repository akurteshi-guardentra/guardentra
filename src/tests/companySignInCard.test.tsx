import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const PROVIDER = 'saml.ge-00000000000000aa';
const h = vi.hoisted(() => ({
  enabled: true,
  load: vi.fn(),
  saveDomain: vi.fn(),
  checkDomain: vi.fn(),
  saveProvider: vi.fn(),
  setState: vi.fn(),
  connect: vi.fn(),
  user: { uid: 'u1', providerData: [{ providerId: 'password' }] as { providerId: string }[] },
  plan: vi.fn(),
}));

vi.mock('../lib/usePlanFeature', () => ({ usePlanFeature: h.plan }));
vi.mock('react-router-dom', () => ({ Link: ({ to, children }: { to: string; children: unknown }) => <a href={to}>{children as never}</a> }));

vi.mock('../firebase', () => ({ auth: { get currentUser() { return h.user; } }, db: {} }));
vi.mock('../lib/sso', async (original) => ({
  ...(await original<typeof import('../lib/sso')>()),
  companySignInEnabled: () => h.enabled,
  loadCompanySignIn: h.load,
  saveCompanySignInDomain: h.saveDomain,
  checkCompanySignInDomain: h.checkDomain,
  saveCompanySignInProvider: h.saveProvider,
  setCompanySignInState: h.setState,
  connectCompanySignIn: h.connect,
}));

import { CompanySignInCard } from '../components/CompanySignInCard';

const admin = (extra: Record<string, unknown> = {}) => ({
  isAdmin: true, included: true, domain: null, domainStatus: null, dnsRecord: null, providerId: null, spEntityId: null,
  acsUrl: 'https://demo.firebaseapp.com/__/auth/handler', idpEntityId: null, ssoUrl: null, certificates: [], state: null, ...extra,
});
const verified = { domain: 'acme.example', domainStatus: 'verified', spEntityId: 'https://guardentra.com/sso/ge-00000000000000aa' };
const connected = {
  ...verified, providerId: PROVIDER, idpEntityId: 'idp', ssoUrl: 'https://idp.example.test/sso',
  certificates: [{ fingerprint: 'f', expiresAt: '2036-01-01T00:00:00.000Z' }], state: 'ready',
};

beforeEach(() => {
  h.enabled = true;
  h.user = { uid: 'u1', providerData: [{ providerId: 'password' }] };
  for (const fn of [h.load, h.saveDomain, h.checkDomain, h.saveProvider, h.setState, h.connect]) fn.mockReset();
  h.connect.mockResolvedValue(undefined);
  h.plan.mockReset().mockReturnValue({ loading: false, decision: null });
});

describe('issue 532: the company sign-in card in Settings', () => {
  it('is absent, and asks the server nothing, while the feature is off', () => {
    h.enabled = false;
    const { container } = render(<CompanySignInCard />);
    expect(container.innerHTML).toBe('');
    expect(h.load).not.toHaveBeenCalled();
  });

  it('stays away when the server has it switched off', async () => {
    h.load.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
    const { container } = render(<CompanySignInCard />);
    await waitFor(() => expect(h.load).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('tells a workspace without the plan where it is included, with no setup fields', async () => {
    h.load.mockResolvedValue(admin({ included: false }));
    render(<CompanySignInCard />);
    expect(await screen.findByText(/Part of the Enterprise plan/)).toBeTruthy();
    expect(screen.queryByLabelText('Company email domain')).toBeNull();
  });

  it('words the plan notice with the shared plan switch, and reads the plan for nobody else', async () => {
    h.plan.mockReturnValue({
      loading: false,
      decision: { allowed: false, feature: 'singleSignOn', label: 'Single sign-on', tier: 'business', requiredPlanId: 'enterprise', requiredPlanName: 'Enterprise' },
    });
    h.load.mockResolvedValue(admin({ included: false }));
    const first = render(<CompanySignInCard />);
    expect(await screen.findByTestId('plan-feature-notice')).toBeTruthy();
    expect(screen.getByText(/Single sign-on is part of the Enterprise plan/)).toBeTruthy();
    expect(h.plan).toHaveBeenCalledWith('singleSignOn');
    first.unmount();
    // A workspace that has the plan, and a browser with the feature off, never ask.
    h.plan.mockClear();
    h.load.mockResolvedValue(admin());
    const second = render(<CompanySignInCard />);
    await screen.findByText(/Company sign-in \(SSO\)/);
    second.unmount();
    h.enabled = false;
    render(<CompanySignInCard />);
    expect(h.plan).not.toHaveBeenCalled();
  });

  it('a workspace that left the plan with sign-in still on can turn it off, and gets no setup fields', async () => {
    h.load.mockResolvedValue(admin({ ...connected, included: false, state: 'on' }));
    h.setState.mockResolvedValue(admin({ ...connected, included: false, state: 'off' }));
    render(<CompanySignInCard />);
    expect(await screen.findByText(/still on for acme\.example/i)).toBeTruthy();
    expect(screen.queryByLabelText(/email domain/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /switch on/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(h.setState).toHaveBeenCalledWith(false));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull());
    expect(screen.getByText(/Part of the Enterprise plan/)).toBeTruthy();
  });

  it('step 1: the typed domain gives the record to add, then the check confirms it', async () => {
    h.load.mockResolvedValue(admin());
    h.saveDomain.mockResolvedValue(admin({ domain: 'acme.example', domainStatus: 'pending', dnsRecord: { type: 'TXT', host: 'acme.example', value: 'guardentra-domain-verification=abc' } }));
    h.checkDomain.mockResolvedValue(admin(verified));
    render(<CompanySignInCard />);
    fireEvent.change(await screen.findByLabelText('Company email domain'), { target: { value: ' acme.example ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('guardentra-domain-verification=abc')).toBeTruthy();
    expect(h.saveDomain).toHaveBeenCalledWith('acme.example');
    // Step 2 is not offered before the domain is confirmed.
    expect(screen.queryByLabelText('Sign-in address (SSO URL)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check the record' }));
    expect(await screen.findByText('acme.example is confirmed.')).toBeTruthy();
    expect(screen.getByLabelText('Sign-in address (SSO URL)')).toBeTruthy();
  });

  it('shows the server\'s own words when the record is not visible yet', async () => {
    h.load.mockResolvedValue(admin({ domain: 'acme.example', domainStatus: 'pending', dnsRecord: { type: 'TXT', host: 'acme.example', value: 'v' } }));
    h.checkDomain.mockRejectedValue(new Error('The record is not visible yet.'));
    render(<CompanySignInCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check the record' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The record is not visible yet.');
  });

  it('step 2: shows our two values before the details are typed, and saves the three pasted values', async () => {
    h.load.mockResolvedValue(admin(verified));
    h.saveProvider.mockResolvedValue(admin(connected));
    render(<CompanySignInCard />);
    expect(await screen.findByText('https://guardentra.com/sso/ge-00000000000000aa')).toBeTruthy();
    expect(screen.getByText('https://demo.firebaseapp.com/__/auth/handler')).toBeTruthy();
    // Nothing to switch on before a provider is connected.
    expect(screen.queryByRole('button', { name: 'Switch on for everyone' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Provider identifier (entity ID)'), { target: { value: 'idp' } });
    fireEvent.change(screen.getByLabelText('Sign-in address (SSO URL)'), { target: { value: 'https://idp.example.test/sso' } });
    fireEvent.change(screen.getByLabelText('Signing certificate'), { target: { value: 'PEM' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.saveProvider).toHaveBeenCalledWith({ idpEntityId: 'idp', ssoUrl: 'https://idp.example.test/sso', certificate: 'PEM' }));
    expect(await screen.findByRole('button', { name: 'Switch on for everyone' })).toBeTruthy();
  });

  it('step 3: the administrator tries it on their own account, then switches on and off', async () => {
    h.load.mockResolvedValue(admin(connected));
    h.setState.mockImplementation(async (on: boolean) => admin({ ...connected, state: on ? 'on' : 'off' }));
    h.connect.mockImplementation(async () => {
      h.user = { uid: 'u1', providerData: [{ providerId: 'password' }, { providerId: PROVIDER }] };
    });
    render(<CompanySignInCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect it to my account' }));
    // Straight from the click.
    expect(h.connect).toHaveBeenCalledWith(PROVIDER);
    expect(await screen.findByText('Connected to your account.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Switch on for everyone' }));
    expect(await screen.findByText('Company sign-in is on for acme.example.')).toBeTruthy();
    expect(screen.getByText(/To keep someone out, remove\s+them in your provider/)).toBeTruthy();
    expect(h.setState).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(h.setState).toHaveBeenLastCalledWith(false));
    expect(await screen.findByRole('button', { name: 'Switch on for everyone' })).toBeTruthy();
  });

  it('a member sees only the button to connect their own account, and only while it is on', async () => {
    h.load.mockResolvedValue({ isAdmin: false, on: true, providerId: PROVIDER });
    render(<CompanySignInCard />);
    expect(await screen.findByRole('button', { name: 'Connect it to my account' })).toBeTruthy();
    expect(screen.queryByText(/Confirm your email domain/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
  });

  it('a member sees nothing while it is off', async () => {
    h.load.mockResolvedValue({ isAdmin: false, on: false, providerId: null });
    const { container } = render(<CompanySignInCard />);
    await waitFor(() => expect(h.load).toHaveBeenCalled());
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
  });

  it('explains a company account that is already connected elsewhere', async () => {
    h.load.mockResolvedValue({ isAdmin: false, on: true, providerId: PROVIDER });
    h.connect.mockRejectedValue({ code: 'auth/credential-already-in-use' });
    render(<CompanySignInCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect it to my account' }));
    expect((await screen.findByRole('alert')).textContent).toContain('already connected to another Guardentra account');
  });
});
