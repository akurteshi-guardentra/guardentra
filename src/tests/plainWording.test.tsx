import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { BackButton } from '../components/BackButton';
import { buildVendorRegisterMarkdown } from '../lib/vendor/reportExport';
import { questionnaireSizeNote } from '../lib/vendor/questionnaireSizeNote';
import { buildQuestionsForPackIds } from '../lib/vendor/frameworkPacks';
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
    'src/components/assessments/AssessmentTrackerTable.tsx',
    'server/lib/notificationIntent.ts',
  ];
  it.each(screens)('%s shows no internal wording', (path) => {
    expect(readFileSync(path, 'utf8')).not.toMatch(
      /snapshotted|authoritative (vendor )?contact|delivery proof|tenant bootstrap|into your tenant|FastTrack decision|deduplicated from|&lt;50|Empty Snapshot|stamped (from|version)|cloud sync|Firestore reconnect|durably created|'Authoritative /i,
    );
  });
});

describe('vendor register export', () => {
  it('shows the level from the review decision and does not call it criticality', () => {
    const md = buildVendorRegisterMarkdown([
      { id: 'v1', name: 'Acme', category: 'SaaS', criticality: 'Critical', residualRiskLevel: 'Low', riskScore: 0, assessmentStatus: 'Completed' } as any,
    ]);
    expect(md).toContain('| Vendor | Category | Risk level | Risk score |');
    expect(md).toContain('| Acme | SaaS | Low | — | Completed |');
    expect(md).toContain('recorded with the latest review decision');
    expect(md).not.toMatch(/criticality is/i);
  });
});

describe('questionnaire size note', () => {
  const note = (ids: string[], final?: number, tier?: string) => {
    const merged = buildQuestionsForPackIds(ids).length;
    return questionnaireSizeNote({
      packCounts: ids.map((id) => buildQuestionsForPackIds([id]).length),
      merged,
      final: final ?? merged,
      tier,
    });
  };
  it('one pack: says the size and claims nothing was removed', () => {
    expect(note(['soc2@current'])).toEqual({ title: 'Questionnaire size', text: 'The vendor gets 28 questions.' });
  });
  it('two packs that overlap: says what was removed', () => {
    expect(note(['nist_csf_2@2.0', 'soc2@current'])).toEqual({
      title: 'Duplicate questions removed',
      text: 'The vendor gets 35 questions, down from 53 across 2 packs.',
    });
  });
  it('says what the assessment tier leaves out', () => {
    expect(note(['nist_csf_2@2.0', 'soc2@current'], 20, 'Lite').text).toBe(
      'The vendor gets 20 questions. The 2 packs have 53 in total, 35 without duplicates. The Lite assessment leaves out 15.',
    );
  });
  it('no pack: asks for one', () => {
    expect(note([]).text).toBe('Pick at least one assessment pack.');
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
