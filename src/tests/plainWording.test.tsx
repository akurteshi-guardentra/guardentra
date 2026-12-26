import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { BackButton } from '../components/BackButton';
import { PlanGrid } from '../components/pricing/PlanGrid';

describe('customer and vendor screens use plain words', () => {
  const screens = [
    'src/pages/Assessments.tsx',
    'src/pages/AssessmentWizard.tsx',
    'src/pages/VendorsDirectory.tsx',
    'src/pages/VendorPortal.tsx',
    'src/components/BootstrapRecoveryPanel.tsx',
    'src/components/FrameworkPacksCard.tsx',
    'src/components/assessments/AssessmentReviewPanel.tsx',
    'src/lib/vendor/reportExport.ts',
  ];
  it.each(screens)('%s shows no internal wording', (path) => {
    expect(readFileSync(path, 'utf8')).not.toMatch(
      /snapshotted|authoritative (vendor )?contact|delivery proof|tenant bootstrap|into your tenant|FastTrack decision|deduplicated from|&lt;50/i,
    );
  });
});

describe('PlanGrid', () => {
  it('gives a planned item no tick', () => {
    render(<PlanGrid isAnnual={false} freeAction={null} renderAction={() => null} />);
    const planned = screen.getByText('SSO / SAML (planned)').closest('li')!;
    const included = screen.getByText('Higher vendor limits').closest('li')!;
    expect(planned.querySelector('.lucide-clock')).not.toBeNull();
    expect(included.querySelector('.lucide-clock')).toBeNull();
  });
});

describe('BackButton', () => {
  beforeEach(() => window.history.replaceState(null, ''));
  const page = () =>
    render(
      <MemoryRouter initialEntries={['/earlier', '/here']} initialIndex={1}>
        <Routes>
          <Route path="/here" element={<BackButton fallback="/vendors" />} />
          <Route path="/vendors" element={<p>vendor list</p>} />
          <Route path="/earlier" element={<p>earlier page</p>} />
        </Routes>
      </MemoryRouter>,
    );

  it('opens the fallback when the page is the first one of the visit', () => {
    page();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('vendor list')).toBeInTheDocument();
  });

  it('goes back when there is an earlier page', () => {
    window.history.replaceState({ idx: 1 }, '');
    page();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('earlier page')).toBeInTheDocument();
  });
});
