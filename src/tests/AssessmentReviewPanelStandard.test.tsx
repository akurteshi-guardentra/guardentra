import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ws = vi.hoisted(() => ({ acting: false }));
vi.mock('../lib/partner/activeWorkspace', () => ({
  useWorkspace: () => ({
    organizationId: ws.acting ? 'org-client' : 'org-home',
    homeOrganizationId: 'org-home',
    acting: ws.acting,
    name: ws.acting ? 'Acme Ltd' : '',
    headers: ws.acting ? { 'X-Guardentra-Workspace': 'org-client' } : {},
  }),
}));

import { AssessmentReviewPanel } from '../components/assessments/AssessmentReviewPanel';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';

/** The check against the vendor standard (#436 B11) as the review panel mounts it. */
const checkWith = (note: string) => ({
  locked: false,
  standardVersion: 2,
  hasAnswers: true,
  aiAvailable: false,
  ai: null,
  summary: { total: 1, met: 0, notMet: 1, notApplicable: 0, open: 0 },
  items: [
    {
      id: 'r1',
      text: 'We are told about an incident within 72 hours.',
      verdict: 'not_met',
      note,
      decidedByName: 'Mo',
      decidedAt: '',
      answersChangedSince: false,
      rewordedSinceJudged: false,
      draft: null,
    },
  ],
});

/** Serves `get` for the check, `saved` after a verdict or reason is posted. */
function stubServer(get: unknown, saved: unknown = get) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      urls.push(String(url));
      if (!String(url).includes('standard-check')) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ check: init.method === 'POST' ? saved : get }) };
    }),
  );
  return urls;
}

function Panel({ initialNotes = '' }: { initialNotes?: string }) {
  const [notes, setNotes] = useState(initialNotes);
  return (
    <>
      <pre data-testid="notes">{notes}</pre>
    <AssessmentReviewPanel
      assessment={{
        id: 'a1',
        vendorId: 'v1',
        vendorName: 'Acme',
        frameworkName: 'SOC 2',
        status: 'Under Review',
        progressPct: 100,
        questions: [{ id: 'q1', category: 'Access', question: 'MFA enforced?', required: true }],
        answers: { q1: 'Yes' },
      } as unknown as StoredAssessment}
      decisionNotes={notes}
      onDecisionNotesChange={setNotes}
      isLocal={false}
      reviewAnalysis={null}
      reviewAiError=""
      reviewAiLoading={false}
      reviewFilter="exceptions"
      onReviewFilterChange={() => {}}
      reviewExceptions={[]}
      decisionOutcome="conditional"
      onDecisionOutcomeChange={() => {}}
      remediationOwner=""
      onRemediationOwnerChange={() => {}}
      remediationDueDate=""
      onRemediationDueDateChange={() => {}}
      residualRiskLevel="Medium"
      onResidualRiskLevelChange={() => {}}
      archiveReason=""
      onArchiveReasonChange={() => {}}
      approving={false}
      recoveringEmpty={false}
      archivingEmpty={false}
      orgPackDefaults={{} as any}
      onClose={() => {}}
      onOpenPortalLink={() => {}}
      onRecoverEmpty={() => {}}
      onArchiveEmpty={() => {}}
      onDecide={() => {}}
    />
    </>
  );
}

afterEach(() => {
  ws.acting = false;
  vi.unstubAllGlobals();
});

describe('the vendor standard inside the assessment review panel (#436 B11)', () => {
  it('is asked for at home and never while partner staff work for a client', async () => {
    let urls = stubServer(checkWith(''));
    const { unmount } = render(<Panel />);
    await waitFor(() => expect(urls.some((u) => u.startsWith('/api/standard-check?'))).toBe(true));
    unmount();

    ws.acting = true;
    urls = stubServer(checkWith(''));
    render(<Panel />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(urls.filter((u) => u.includes('standard-check'))).toEqual([]);
    expect(screen.queryByText('We are told about an incident within 72 hours.')).toBeNull();
  });

  it('a second press replaces only the card’s own lines and keeps a "$" as typed', async () => {
    stubServer(checkWith('costs $$ extra'), checkWith('costs $& more'));
    render(<Panel initialNotes={'- Not met: typed by the reviewer'} />);
    const add = () => fireEvent.click(screen.getByRole('button', { name: /add the result to the decision notes/i }));
    await screen.findByRole('button', { name: /add the result to the decision notes/i });
    add();
    expect(screen.getByTestId('notes').textContent).toContain('(costs $$ extra)');

    // Any saved change brings the second version of the reason from the server.
    fireEvent.click(screen.getByRole('button', { name: 'Met' }));
    await screen.findByText(/costs \$& more/);
    add();
    const notes = screen.getByTestId('notes').textContent || '';
    expect(notes).toContain('- Not met: typed by the reviewer');
    expect(notes).toContain('(costs $& more)');
    expect(notes).not.toContain('costs $$ extra');
    expect(notes.match(/Our vendor standard/g)).toHaveLength(1);
  });
});
