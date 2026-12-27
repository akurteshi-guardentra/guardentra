import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Dashboard } from '../pages/Dashboard';
import { MemoryRouter } from 'react-router-dom';
import * as firestore from 'firebase/firestore';

const authState = vi.hoisted(() => ({
  user: { uid: 'u1', email: 'a@example.com', displayName: 'Ada' } as any,
  profile: {
    email: 'a@example.com',
    displayName: 'Ada Admin',
    role: 'admin',
    organizationId: 'org-dash',
    onboarded: false,
  } as any,
  loading: false,
}));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    user: authState.user,
    profile: authState.profile,
    loading: authState.loading,
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function emptySnap(size = 0) {
  return { size, empty: size === 0, docs: [] as any[] };
}

describe('Dashboard progressive setup (#67)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.loading = false;
    authState.profile = {
      email: 'a@example.com',
      displayName: 'Ada Admin',
      role: 'admin',
      organizationId: 'org-dash',
      onboarded: false,
    };
    vi.mocked(firestore.getDocs).mockResolvedValue(emptySnap() as any);
    vi.mocked(firestore.getDoc).mockResolvedValue({
      exists: () => true,
      data: () => ({ name: "Ada's Organization", autoCreated: true }),
    } as any);
  });

  it('shows progressive checklist and Add first vendor CTA without blocking wizard', async () => {
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('setup-checklist')).toBeInTheDocument();
    });
    expect(screen.getByTestId('add-first-vendor-cta')).toBeInTheDocument();
    expect(screen.getByText(/Your Guardentra workspace is ready/i)).toBeInTheDocument();
    expect(screen.queryByText(/Load sample demo data/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Operator Action Center/i)).not.toBeInTheDocument();
  });

  it('vendor count advances checklist — primary CTA gone when vendors exist', async () => {
    vi.mocked(firestore.getDocs).mockImplementation(async (q: any) => {
      const path = String(q?.path || q?.type || '');
      // vitest firebase mock may not expose path; use call order via limit rows
      return emptySnap() as any;
    });
    // Force vendorCount via sequential getDocs: vendors, assessments, audit, invites
    let call = 0;
    vi.mocked(firestore.getDocs).mockImplementation(async () => {
      call += 1;
      if (call === 1) {
        return { size: 2, empty: false, docs: [{ id: 'v1' }, { id: 'v2' }] } as any;
      }
      return emptySnap() as any;
    });
    vi.mocked(firestore.getDoc).mockResolvedValue({
      exists: () => true,
      data: () => ({
        name: 'Acme',
        industry: 'SaaS',
        frameworkPackDefaults: { iso27001: 'iso27001_v1' },
        seatCount: 2,
      }),
    } as any);

    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('2')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('add-first-vendor-cta')).not.toBeInTheDocument();
  });

  it('incomplete optional setup still renders dashboard (not redirected)', async () => {
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByText(/Welcome, Ada/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /New Assessment/i })).toBeInTheDocument();
  });

  it('shows the status ring and the progress of questionnaires that are with vendors', async () => {
    const row = (id: string, data: Record<string, unknown>) => ({ id, data: () => data });
    let call = 0;
    vi.mocked(firestore.getDocs).mockImplementation(async () => {
      call += 1;
      if (call !== 2) return emptySnap() as any;
      const docs = [
        row('a1', { status: 'In Progress', vendorId: 'v1', vendorName: 'Brightpath Payroll', progressPct: 35, dueDate: '2099-01-11' }),
        row('a2', { status: 'Completed', vendorId: 'v2', vendorName: 'Riverbend Legal', progressPct: 100 }),
      ];
      return { size: 2, empty: false, docs } as any;
    });
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    );
    const card = await screen.findByTestId('dashboard-answering');
    expect(card).toHaveTextContent('Brightpath Payroll');
    expect(card).toHaveTextContent('35% answered');
    expect(card).not.toHaveTextContent('Riverbend Legal');
    const ring = screen.getByTestId('dashboard-pipeline');
    expect([...ring.querySelectorAll('[data-donut-part]')].map((e) => e.getAttribute('data-donut-part'))).toEqual(['In Progress', 'Completed']);
    expect(ring).toHaveTextContent('2in total');
  });

  it('marks the total as incomplete when the read stopped at its row limit', async () => {
    let call = 0;
    vi.mocked(firestore.getDocs).mockImplementation(async () => {
      call += 1;
      if (call !== 2) return emptySnap() as any;
      const docs = Array.from({ length: 500 }, (_, i) => ({ id: `a${i}`, data: () => ({ status: 'Sent', vendorName: `Vendor ${i}` }) }));
      return { size: 500, empty: false, docs } as any;
    });
    render(
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('dashboard-pipeline')).toHaveTextContent('500+in total');
    expect(screen.getByTestId('dashboard-answering')).toHaveTextContent('Open Assessments to see the rest');
  });
});
