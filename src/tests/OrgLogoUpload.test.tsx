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
  // jsdom has no image decoding or canvas drawing: stand in for the browser's own.
  const drawn: Array<{ width: number; height: number }> = [];
  const bitmap = { width: 2000, height: 1000, close: vi.fn() };
  const createBitmap = vi.fn(async (_file: Blob) => bitmap);
  const renderedPng = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    drawn.length = 0;
    createBitmap.mockClear();
    createBitmap.mockImplementation(async () => bitmap);
    vi.stubGlobal('createImageBitmap', createBitmap);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({ drawImage: vi.fn() }) as never,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      this: HTMLCanvasElement,
      done: BlobCallback,
    ) {
      drawn.push({ width: this.width, height: this.height });
      done(renderedPng);
    });
    authState.profile = { organizationId: 'org-synthetic', role: 'admin' };
    vi.mocked(firestore.getDoc).mockResolvedValue(
      orgSnap({ name: 'Synthetic Co', industry: 'SaaS', logoUrl: '' }) as never,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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

  it('uploads a copy redrawn in the browser, never the chosen file, and shows the logo from this site', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true, logoUrl: OWN_LOGO }));
    const view = render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');

    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'logo.jpg', {
      type: 'image/jpeg',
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
    // The body is the canvas PNG, shrunk to fit 512 pixels, whatever the file was.
    expect(createBitmap).toHaveBeenCalledWith(file);
    expect(init.body).toBe(renderedPng);
    expect(init.body).not.toBe(file);
    expect(drawn).toEqual([{ width: 512, height: 256 }]);
    expect(bitmap.close).toHaveBeenCalled();
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(OWN_LOGO);
    expect(screen.getByRole('button', { name: 'Replace logo' })).toBeInTheDocument();
    // The logo is saved by the server, never by a browser write to the company record.
    expect(firestore.updateDoc).not.toHaveBeenCalled();
  });

  it.each([
    ['an SVG', new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }), /Choose a PNG or JPG/],
    [
      'a file over 5 MB',
      new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' }),
      /5 MB or smaller/,
    ],
  ])('refuses %s before sending anything', async (_label, file, message) => {
    render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    fireEvent.change(screen.getByTestId('org-logo-file'), { target: { files: [file] } });
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says so when the browser cannot read the file as an image, and sends nothing', async () => {
    createBitmap.mockImplementation(async () => {
      throw new Error('synthetic decode failure');
    });
    render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    const file = new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('org-logo-file'), { target: { files: [file] } });
    expect(await screen.findByText('That file could not be read as an image.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries once at a smaller size when the server says the picture is too big to store', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(413, { error: 'The image is too detailed.', code: 'image_too_detailed' }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { ok: true, logoUrl: OWN_LOGO }));
    render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    const file = new File([new Uint8Array([1])], 'logo.png', { type: 'image/png' });
    fireEvent.change(screen.getByTestId('org-logo-file'), { target: { files: [file] } });
    expect(await screen.findByText('Logo saved.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(drawn).toEqual([
      { width: 512, height: 256 },
      { width: 256, height: 128 },
    ]);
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
    fetchMock.mockResolvedValue(jsonResponse(200, { changed: false }));
    render(<OrgBrandingCard />);
    await screen.findByDisplayValue('Synthetic Co');
    fireEvent.click(screen.getByRole('button', { name: /Save organization profile/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/org/settings');
    // Name and industry only: the logo has its own upload and removal.
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ profile: { name: 'Synthetic Co', industry: 'SaaS' } });
    expect(firestore.updateDoc).not.toHaveBeenCalled();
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
