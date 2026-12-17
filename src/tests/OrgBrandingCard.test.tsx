import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import * as firestore from 'firebase/firestore';
import { OrgBrandingCard } from '../components/OrgBrandingCard';

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'admin-1' },
    profile: { organizationId: 'org-1', role: 'admin', displayName: 'Org Admin' },
    loading: false,
  }),
}));

async function fillAndSave() {
  (firestore.getDoc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    exists: () => true,
    data: () => ({ name: 'Acme', industry: 'saas' }),
  });
  render(<OrgBrandingCard />);
  const button = await screen.findByRole('button', { name: /Save organization profile/i });
  const selects = screen.getAllByRole('combobox');
  fireEvent.change(selects[0], { target: { value: (selects[0] as HTMLSelectElement).options[1].value } });
  fireEvent.click(button);
}

describe('OrgBrandingCard save errors (Settings)', () => {
  it('shows a plain admin-only message on permission-denied, never the raw Firebase text', async () => {
    (firestore.updateDoc as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })
    );
    await fillAndSave();
    expect(await screen.findByText(/Only an admin of this organization/i)).toBeInTheDocument();
    expect(screen.queryByText(/Missing or insufficient permissions/i)).not.toBeInTheDocument();
  });

  it('shows a retry message on other failures', async () => {
    (firestore.updateDoc as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('unavailable'));
    await fillAndSave();
    await waitFor(() =>
      expect(screen.getByText(/Check your connection and try again/i)).toBeInTheDocument()
    );
  });
});
