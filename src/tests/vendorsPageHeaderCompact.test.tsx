import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VendorsPageHeader } from '../components/vendor/VendorsPageHeader';

const INTRO = /Add the companies you work with/;

function renderHeader(props: Partial<React.ComponentProps<typeof VendorsPageHeader>> = {}) {
  return render(
    <MemoryRouter initialEntries={['/vendors']}>
      <VendorsPageHeader dataMode="firestore" onOpenBulk={() => undefined} onOpenAdd={() => undefined} {...props}>
        <div>list</div>
      </VendorsPageHeader>
    </MemoryRouter>,
  );
}

describe('Vendors page header: compact once the workspace has vendors', () => {
  it('keeps the introduction while the list is empty', () => {
    renderHeader();
    expect(screen.getByText(INTRO)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Vendors' })).toBeInTheDocument();
  });

  it('shows the plan line in place of the introduction when compact', () => {
    renderHeader({ compact: true, planLine: <span>Free · 2 / 5 vendors on your plan</span> });
    expect(screen.queryByText(INTRO)).not.toBeInTheDocument();
    expect(screen.getByText('Free · 2 / 5 vendors on your plan')).toBeInTheDocument();
    // The step marker and the actions stay: the deploy check and the journey read them.
    expect(screen.getByText(/Step 1 of 6/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add vendor/i })).toBeInTheDocument();
  });

  it('drops the description when compact with no plan line (limit reached or plan unknown)', () => {
    renderHeader({ compact: true });
    expect(screen.queryByText(INTRO)).not.toBeInTheDocument();
    expect(screen.queryByText(/vendors on your plan/i)).not.toBeInTheDocument();
  });

  it('keeps the local store badge when compact', () => {
    renderHeader({ compact: true, dataMode: 'local' });
    expect(screen.getByText('Local store')).toBeInTheDocument();
  });
});
