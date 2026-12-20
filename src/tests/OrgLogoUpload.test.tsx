import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as firestore from 'firebase/firestore';
import { OrgBrandingCard } from '../components/OrgBrandingCard';

const authState = vi.hoisted(() => ({
  profile: { organizationId: 'org-synthetic', role: 'admin' } as {
    organizationId?: string;
    role?: string;
  },
}));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: authState.profile, loading: false }),
}));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({
    ...extra,
    Authorization: 'Bearer synthetic',
  }),
}));

const OWN_LOGO = '/api/branding/logo/org-synthetic/0123456789abcdef.png';

function orgSnap(data: Record<string, unknown>) {
  return { exists: () => true, data: () => data };
}

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe('#359 company logo in Settings', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    authState.profile = { organizationId: 'org-synthetic', role: 'admin' };
    vi.mocked(firestore.getDoc).mockResolvedValue(
      orgSnap({ name: 'Synthetic Co', industry: 'SaaS', logoUrl: '' }) as never,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('has no logo link field any more', async () => {
    render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    expect(screen.queryByPlaceholderText(/https:\/\//i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Logo URL/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload logo' })).toBeEnabled();
  });

  it('never shows a pasted outside link saved earlier', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(
      orgSnap({
        name: 'Synthetic Co',
        industry: 'SaaS',
        logoUrl: 'https://outside.example/pixel.png',
      }) as never,
    );
    const view = render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    expect(view.container.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Upload logo' })).toBeInTheDocument();
  });

  it('uploads the chosen image and shows the logo from this site', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, logoUrl: OWN_LOGO }));
    const view = render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');

    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', {
      type: 'image/png',
    });
    fireEvent.change(screen.getByTestId('org-logo-file'), { target: { files: [file] } });

    expect(await screen.findByText('Logo saved.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/org/logo');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'Content-Type': 'image/png',
      Authorization: 'Bearer synthetic',
    });
    expect(init.body).toBe(file);
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(OWN_LOGO);
    expect(screen.getByRole('button', { name: 'Replace logo' })).toBeInTheDocument();
    // The logo is saved by the server, never by a browser write to the company record.
    expect(firestore.updateDoc).not.toHaveBeenCalled();
  });

  it.each([
    ['an SVG', new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }), /Choose a PNG or JPG/],
    [
      'a file over 1 MB',
      new File([new Uint8Array(1024 * 1024 + 1)], 'big.png', { type: 'image/png' }),
      /1 MB or smaller/,
    ],
  ])('refuses %s before sending anything', async (_label, file, message) => {
    render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    fireEvent.change(screen.getByTestId('org-logo-file'), { target: { files: [file] } });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the server's reason when it refuses the image", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(415, { error: 'The file is not a readable image.', code: 'invalid_image' }),
    );
    const view = render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    const file = new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('org-logo-file'), { target: { files: [file] } });
    expect(await screen.findByText('The file is not a readable image.')).toBeInTheDocument();
    expect(view.container.querySelector('img')).toBeNull();
  });

  it('ignores a server answer that is not an address on this site', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { ok: true, logoUrl: 'https://outside.example/pixel.png' }),
    );
    const view = render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    const file = new File([new Uint8Array([1])], 'logo.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('org-logo-file'), { target: { files: [file] } });
    expect(await screen.findByText(/Could not save the logo/)).toBeInTheDocument();
    expect(view.container.querySelector('img')).toBeNull();
  });

  it('removes the logo', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(
      orgSnap({ name: 'Synthetic Co', industry: 'SaaS', logoUrl: OWN_LOGO }) as never,
    );
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, logoUrl: null }));
    const view = render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(OWN_LOGO);

    fireEvent.click(screen.getByRole('button', { name: 'Remove logo' }));

    expect(await screen.findByText(/Logo removed/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/org/logo');
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
    expect(view.container.querySelector('img')).toBeNull();
  });

  it('saving the profile does not write the logo field', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(
      orgSnap({ name: 'Synthetic Co', industry: 'SaaS', logoUrl: OWN_LOGO }) as never,
    );
    vi.mocked(firestore.updateDoc).mockResolvedValue(undefined as never);
    render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    fireEvent.click(screen.getByRole('button', { name: /Save organization profile/i }));
    await waitFor(() => expect(firestore.updateDoc).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(firestore.updateDoc).mock.calls[0][1] as unknown;
    expect(payload).toEqual({ name: 'Synthetic Co', industry: 'SaaS', autoCreated: false });
  });

  it('a member sees the logo but has no upload or remove control', async () => {
    authState.profile = { organizationId: 'org-synthetic', role: 'member' };
    vi.mocked(firestore.getDoc).mockResolvedValue(
      orgSnap({ name: 'Synthetic Co', industry: 'SaaS', logoUrl: OWN_LOGO }) as never,
    );
    const view = render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(OWN_LOGO);
    expect(screen.queryByTestId('org-logo-file')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /logo/i })).not.toBeInTheDocument();
  });
});
