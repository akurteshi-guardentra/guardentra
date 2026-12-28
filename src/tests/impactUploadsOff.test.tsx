import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDoc, updateDoc } from 'firebase/firestore';

const state = vi.hoisted(() => ({ uploadsOn: false, vendor: {} as Record<string, unknown> }));
vi.mock('../firebase', () => ({ db: {}, storage: {}, auth: { currentUser: null } }));
vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    profile: { organizationId: 'org-1', displayName: 'Current Editor' },
    user: { uid: 'u1' },
  }),
}));
vi.mock('../lib/uploadsSwitch', async (original) => ({
  ...(await original<typeof import('../lib/uploadsSwitch')>()),
  useUploadsEnabled: () => state.uploadsOn,
}));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ ...extra, Authorization: 'Bearer t' }),
}));
import { ImpactAssessment } from '../pages/ImpactAssessment';

const impactFetch = vi.fn();
/** What the Save button sent to POST /api/org/vendor-impact. */
const sentImpact = () => {
  const call = impactFetch.mock.calls.find((c) => c[0] === '/api/org/vendor-impact');
  return call ? { init: call[1] as RequestInit, body: JSON.parse(String((call[1] as RequestInit).body)) } : null;
};

const row = (name: string) => ({
  fileName: name,
  contentType: 'application/pdf',
  sizeBytes: 8,
  storagePath: `orgs/org-1/vendors/v1/attachments/${name}`,
  uploadedAt: '2026-08-02T00:00:00.000Z',
  uploadedBy: 'Original Uploader',
});

beforeEach(() => {
  vi.clearAllMocks();
  state.uploadsOn = false;
  state.vendor = {
    name: 'Impact Co', organizationId: 'org-1', criticality: 'Medium', riskScore: 0,
    attachments: [row('a.pdf'), row('b.pdf')],
  };
  vi.mocked(getDoc).mockImplementation((async () => ({
    exists: () => true, id: 'v1', data: () => state.vendor,
  })) as any);
  vi.mocked(updateDoc).mockResolvedValue(undefined as any);
  impactFetch.mockResolvedValue(new Response(JSON.stringify({ ok: true, changed: true }), { status: 200 }));
  vi.stubGlobal('fetch', impactFetch);
});

async function openPage() {
  render(<MemoryRouter initialEntries={['/vendors/v1/impact']}><Routes>
    <Route path="/vendors/:vendorId/impact" element={<ImpactAssessment />} />
    <Route path="/vendors" element={<div>Vendor list</div>} />
  </Routes></MemoryRouter>);
  await screen.findByText('a.pdf');
}
const payload = () => vi.mocked(updateDoc).mock.calls[0]?.[1] as unknown as Record<string, unknown>;

describe('impact page opened by its address (#409 point 7)', () => {
  it('treats a readable vendor of another organization as not found: no name, no files, no save', async () => {
    // What assigned partner staff would get once the partner rules are published: the read succeeds.
    state.vendor = { ...state.vendor, organizationId: 'org-client' };
    render(<MemoryRouter initialEntries={['/vendors/v1/impact']}><Routes>
      <Route path="/vendors/:vendorId/impact" element={<ImpactAssessment />} />
    </Routes></MemoryRouter>);
    expect(await screen.findByText('Vendor not found.')).toBeInTheDocument();
    expect(screen.queryByText('Impact Co')).toBeNull();
    expect(screen.queryByText('a.pdf')).toBeNull();
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
    expect(impactFetch).not.toHaveBeenCalled();
  });

  it('treats a vendor record without an organization the same way', async () => {
    state.vendor = { ...state.vendor, organizationId: undefined };
    render(<MemoryRouter initialEntries={['/vendors/v1/impact']}><Routes>
      <Route path="/vendors/:vendorId/impact" element={<ImpactAssessment />} />
    </Routes></MemoryRouter>);
    expect(await screen.findByText('Vendor not found.')).toBeInTheDocument();
    expect(screen.queryByText('Impact Co')).toBeNull();
  });
});

describe('impact page with stored attachments while uploads are off (#304)', () => {
  it('saves level and notes through the server, without writing the vendor from the browser', async () => {
    await openPage();
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'Core workflow' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await screen.findByText('Vendor list');
    expect(sentImpact()?.init.method).toBe('POST');
    expect((sentImpact()?.init.headers as Record<string, string>).Authorization).toBe('Bearer t');
    // Only the three inputs: the server works out the rating and the organization.
    expect(sentImpact()?.body).toEqual({ vendorId: 'v1', impactLevel: 'Medium', impactNotes: 'Core workflow' });
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it('shows the rating from the reviewer\'s recorded residual risk, never from a stored score', async () => {
    state.vendor = { ...state.vendor, riskScore: 95 };
    await openPage();
    expect(screen.getByText('Security assessment required for a final rating.')).toBeInTheDocument();
    cleanup();
    state.vendor = { ...state.vendor, riskScore: 1, residualRiskLevel: 'High' };
    await openPage();
    expect(screen.getByText('Final rating: High')).toBeInTheDocument();
  });

  it('stays on the page and shows the reason when the server refuses the save', async () => {
    impactFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'This vendor is archived. Restore it before changing its impact.' }), { status: 409 }),
    );
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await screen.findByText('This vendor is archived. Restore it before changing its impact.');
    expect(screen.queryByText('Vendor list')).toBeNull();
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it('removes one attachment and sends the other stored row unchanged', async () => {
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.pdf' }));
    await waitFor(() => expect(payload()).toBeTruthy());
    expect(payload()).toEqual({ attachments: [row('b.pdf')] });
    await waitFor(() => expect(screen.queryByText('a.pdf')).toBeNull());
  });

  it('keeps the file listed and shows the error when the removal is refused', async () => {
    vi.mocked(updateDoc).mockRejectedValueOnce(new Error('Missing or insufficient permissions.'));
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.pdf' }));
    await screen.findByText('Missing or insufficient permissions.');
    expect(screen.getByText('a.pdf')).toBeTruthy();
  });

  it('uploads on: saving still sends the attachment list, after the server save', async () => {
    state.uploadsOn = true;
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(payload()).toBeTruthy());
    expect(sentImpact()?.body.impactLevel).toBe('Medium');
    expect(Object.keys(payload())).toEqual(['attachments']);
    expect((payload().attachments as unknown[]).length).toBe(2);
  });

  it('uploads on: the attachment list is not written when the server refuses the save', async () => {
    state.uploadsOn = true;
    impactFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Vendor not found.' }), { status: 404 }));
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await screen.findByText('Vendor not found.');
    expect(updateDoc).not.toHaveBeenCalled();
  });
});
