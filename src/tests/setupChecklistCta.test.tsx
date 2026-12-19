import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { SetupChecklist } from '../components/SetupChecklist';
import { deriveSetupChecklist } from '../lib/setupProgress';

const navigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigate };
});

function items(vendorCount: number, assessmentCount: number) {
  return deriveSetupChecklist({
    org: { name: 'Acme', industry: 'SaaS' },
    vendorCount,
    assessmentCount,
    pendingTeammateInviteCount: 0,
    role: 'admin',
  });
}

function renderChecklist(vendorCount: number, assessmentCount: number) {
  return render(
    <MemoryRouter>
      <SetupChecklist items={items(vendorCount, assessmentCount)} />
    </MemoryRouter>,
  );
}

describe('SetupChecklist call to action', () => {
  it('asks for the first vendor in an empty workspace', () => {
    renderChecklist(0, 0);
    expect(screen.getByTestId('add-first-vendor-cta')).toBeInTheDocument();
    expect(screen.queryByTestId('send-first-assessment-cta')).toBeNull();
  });

  it('offers to send the first assessment once a vendor exists', () => {
    navigate.mockClear();
    renderChecklist(1, 0);
    expect(screen.queryByTestId('add-first-vendor-cta')).toBeNull();
    fireEvent.click(screen.getByTestId('send-first-assessment-cta'));
    expect(navigate).toHaveBeenCalledWith('/assessments/new');
  });

  it('shows neither button after the first assessment', () => {
    renderChecklist(1, 1);
    expect(screen.queryByTestId('add-first-vendor-cta')).toBeNull();
    expect(screen.queryByTestId('send-first-assessment-cta')).toBeNull();
  });
});
