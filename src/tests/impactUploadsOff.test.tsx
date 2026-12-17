import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import { ImpactAssessment } from '../pages/ImpactAssessment';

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
});

async function openPage() {
  render(<MemoryRouter initialEntries={['/vendors/v1/impact']}><Routes>
    <Route path="/vendors/:vendorId/impact" element={<ImpactAssessment />} />
    <Route path="/vendors" element={<div>Vendor list</div>} />
  </Routes></MemoryRouter>);
  await screen.findByText('a.pdf');
}
const payload = () => vi.mocked(updateDoc).mock.calls[0]?.[1] as unknown as Record<string, unknown>;

describe('impact page with stored attachments while uploads are off (#304)', () => {
  it('saves notes without sending the attachment list', async () => {
    await openPage();
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'Core workflow' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(payload()).toBeTruthy());
    expect(payload()).not.toHaveProperty('attachments');
    expect(payload().impactNotes).toBe('Core workflow');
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

  it('uploads on: saving still sends the attachment list', async () => {
    state.uploadsOn = true;
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(payload()).toBeTruthy());
    expect((payload().attachments as unknown[]).length).toBe(2);
  });
});
