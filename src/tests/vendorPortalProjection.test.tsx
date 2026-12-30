import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDoc, onSnapshot, updateDoc } from 'firebase/firestore';

const boundary = vi.hoisted(() => ({
  assessment: {} as Record<string, unknown>,
  mode: 'projected',
  refresh: vi.fn(),
  submit: vi.fn(),
  fetch: vi.fn(),
  session: true,
  uploadsEnabled: false,
}));
vi.mock('../firebase', () => ({ db: {}, storage: {}, auth: { currentUser: null } }));
vi.mock('firebase/auth', () => ({
  getAuth: () => ({ currentUser: null }),
  signInWithCustomToken: vi.fn(async () => ({})),
}));
vi.mock('../lib/vendor/portalAuth', () => ({
  getPortalAuth: () => ({}), getPortalDb: () => ({}),
  getPortalAuthHeaders: vi.fn(async () => ({ Authorization: 'Bearer synthetic-portal', 'Content-Type': 'application/json' })),
}));
vi.mock('../lib/auditClient', () => ({
  createAuditBatcher: () => ({ enqueue: vi.fn(), flush: vi.fn(async () => {}) }),
}));
import { VendorPortal } from '../pages/VendorPortal';

const editable = () => ({ vendorName: 'Synthetic Vendor', organizationId: 'org-1', vendorId: 'v1',
  status: 'In Progress', portalOpen: true, progressPct: 50,
  questions: [{ id: 'q1', category: 'Company Profile', question: 'MFA enabled?', type: 'yesno', options: ['Yes', 'No'], required: true }],
  answers: { q1: 'Yes' }, comments: { q1: 'Saved vendor context' },
});
beforeEach(() => {
  vi.clearAllMocks();
  boundary.assessment = { vendorName: 'Synthetic Vendor', status: 'Completed', portalOpen: false,
    completedAt: '2026-11-01T00:00:00Z', decisionOutcome: 'approved' };
  boundary.mode = 'projected';
  boundary.session = true;
  boundary.uploadsEnabled = false;
  boundary.refresh.mockResolvedValue({ ok: true, json: async () => ({ assessment: { evidenceTrustByStoragePath: {} } }) });
  boundary.submit.mockResolvedValue({ ok: true, json: async () => ({ ok: true,
    patch: { completedAt: '2026-11-26T12:00:00Z', status: 'Under Review', portalOpen: false } }) });
  boundary.fetch.mockImplementation(async (url: string, init: unknown) => {
    if (url === '/api/portal/assessment-view') return boundary.refresh(url, init);
    if (url === '/api/portal/submit') return boundary.submit(url, init);
    return { ok: true, status: 200, json: async () => ({ token: 'synthetic',
      ...(boundary.session ? { assessment: boundary.assessment, assessmentReadMode: boundary.mode } : {}),
      uploadsEnabled: boundary.uploadsEnabled,
      branding: { requesterOrgName: 'Synthetic Org' },
    }) };
  });
  vi.stubGlobal('fetch', boundary.fetch);
  vi.mocked(onSnapshot).mockImplementation((() => vi.fn()) as any);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
/** updateDoc(ref, field, value, field, value, ...) as { 'map/key': value }. */
function savedFields(call: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 1; i + 1 < call.length; i += 2) {
    const field = call[i] as string | { segments: string[] };
    out[typeof field === 'string' ? field : field.segments.join('/')] = call[i + 1];
  }
  return out;
}
function page() {
  return render(<MemoryRouter initialEntries={['/portal/a']}><Routes>
    <Route path="/portal/:assessmentId" element={<VendorPortal />} />
  </Routes></MemoryRouter>);
}
function pending() {
  boundary.assessment = { ...editable(), evidenceByQuestion: { q1: [{
    fileName: 'policy.pdf', storagePath: 'portal/a/policy.pdf', sizeBytes: 100, contentType: 'application/pdf',
  }] }, evidenceTrustByStoragePath: {} };
}
describe('no-upload launch: portal draft save keeps stored evidence (Dot, Dec 13)', () => {
  // The session returns the projected view, which keeps six fields per evidence
  // row; the stored row may carry more. The save must not echo evidence back.
  const withRow = () => ({ ...editable(), evidenceByQuestion: { q1: [{
    fileName: 'legacy.pdf', storagePath: 'portal/a/legacy.pdf', sizeBytes: 100, contentType: 'application/pdf',
  }] }, evidenceTrustByStoragePath: {} });

  async function editCommentAndWaitForSave() {
    // Every required question is answered, so the vendor lands on the review step.
    fireEvent.click(await screen.findByRole('button', { name: 'Back to questions' }));
    const box = await screen.findByPlaceholderText('Anything the reviewer should know about this answer…');
    fireEvent.change(box, { target: { value: 'Updated vendor context' } });
    // A draft save is a list of field, value pairs: one field per changed question.
    const draftSave = () =>
      vi.mocked(updateDoc).mock.calls
        .map((call) => savedFields(call as unknown as unknown[]))
        .find((fields) => 'comments/q1' in fields);
    await waitFor(() => expect(draftSave()).toBeTruthy(), { timeout: 4000 });
    return draftSave()!;
  }

  it('uploads off: the save carries the changed comment and no evidenceByQuestion', async () => {
    boundary.assessment = withRow();
    page();
    const payload = await editCommentAndWaitForSave();
    expect(Object.keys(payload).some((field) => field.startsWith('evidenceByQuestion'))).toBe(false);
    expect(payload['comments/q1']).toBe('Updated vendor context');
    // The answer this browser did not change is not written again.
    expect(payload).not.toHaveProperty('answers/q1');
    expect(screen.getByTestId('portal-uploads-off')).toBeInTheDocument();
  });

  it('uploads on: a file list this save did not change is not written again either', async () => {
    boundary.assessment = withRow();
    boundary.uploadsEnabled = true;
    page();
    const payload = await editCommentAndWaitForSave();
    // Uploads on: a changed file list would be written. This save changed none,
    // so the stored row is left alone here too.
    expect(payload['comments/q1']).toBe('Updated vendor context');
    expect(Object.keys(payload).some((field) => field.startsWith('evidenceByQuestion'))).toBe(false);
  });
});

describe('#124 portal consumes safe projected data', () => {
  it('opens a historical receipt without a raw Firestore read or scan listener', async () => {
    page();
    expect(await screen.findByRole('button', { name: 'Download receipt' })).toBeInTheDocument();
    expect(getDoc).not.toHaveBeenCalled();
    expect(screen.queryByText('Return to Guardentra')).toBeNull();
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(boundary.refresh).not.toHaveBeenCalled();
  });
  it('restores an editable historical questionnaire and saved vendor context', async () => {
    boundary.assessment = editable();
    page();
    // Every required question is answered, so the vendor lands on the review step.
    fireEvent.click(await screen.findByRole('button', { name: 'Back to questions' }));
    expect(await screen.findByText('MFA enabled?')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Anything the reviewer should know about this answer…')).toHaveValue('Saved vendor context');
    expect(getDoc).not.toHaveBeenCalled();
  });
  it('labels an unconfirmed answer as an AI suggestion', async () => {
    boundary.assessment = {
      ...editable(),
      answerProposals: {
        q1: {
          questionId: 'q1',
          proposedAnswer: 'Yes',
          citation: 'policy.pdf supports MFA',
          status: 'proposed',
          proposedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    };
    page();
    expect(await screen.findByText('AI suggestion (not counted until confirmed)')).toBeInTheDocument();
    // Uploads are off and q1 has no evidence, so the suggest button is hidden (#324).
    expect(screen.queryByRole('button', { name: 'AI suggestion from uploaded evidence' })).toBeNull();
    expect(screen.getByText('Progress saves automatically · Unconfirmed AI suggestions do not count as complete')).toBeInTheDocument();
    expect(screen.queryByText(/AI proposal/)).toBeNull();
  });
  it('a returning vendor with every required answer lands on "Review and submit"', async () => {
    boundary.assessment = editable();
    page();
    const step = await screen.findByTestId('portal-review-step');
    expect(step).toHaveTextContent('Every required question has an answer.');
    expect(step).toHaveTextContent('1 of 1 answered');
    expect(screen.queryByText('Progress saves automatically · Unconfirmed AI suggestions do not count as complete')).toBeNull();
    // Submit waits for both attestations and the name.
    const submit = screen.getByRole('button', { name: 'Submit' });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /accurate to the best of my knowledge/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /authorized to respond/ }));
    fireEvent.change(screen.getByPlaceholderText('Your name'), { target: { value: 'Vendor Person' } });
    expect(submit).toBeEnabled();
  });
  it('a returning vendor with open questions lands on the first one, and the review step lists it', async () => {
    boundary.assessment = {
      ...editable(),
      questions: [
        { id: 'q1', category: 'Company Profile', question: 'MFA enabled?', type: 'yesno', options: ['Yes', 'No'], required: true },
        { id: 'q2', category: 'Access Control', question: 'Access reviewed quarterly?', type: 'yesno', options: ['Yes', 'No'], required: true },
        { id: 'q3', category: 'Access Control', question: 'Privileged access logged?', type: 'yesno', options: ['Yes', 'No'], required: true },
      ],
      answers: { q1: 'Yes', q2: 'Yes' },
      attestations: { accuracy: true, authority: true, attestedByName: 'Vendor' },
    };
    page();
    // Lands on q3, the first required question without an answer, not on q1.
    expect(await screen.findByText('Privileged access logged?')).toBeInTheDocument();
    expect(screen.getByText('Question 3 of 3')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Your name')).toBeNull();

    // The step is reachable from any question and names what is open.
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    const step = await screen.findByTestId('portal-review-step');
    expect(screen.getByTestId('portal-review-status')).toHaveTextContent('1 required question still needs an answer');
    expect(step).toHaveTextContent('1 of 2 answered');
    expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
    expect(boundary.submit).not.toHaveBeenCalled();

    // The open question is a link back to it.
    fireEvent.click(screen.getByRole('button', { name: /Privileged access logged\?/ }));
    expect(await screen.findByText('Question 3 of 3')).toBeInTheDocument();
    expect(screen.queryByTestId('portal-review-step')).toBeNull();
  });
  it('a questionnaire sent back after a submit must be attested again and opens on the questions', async () => {
    for (const reopenedBy of [
      { correctionReopenedAt: '2026-12-01T00:00:00Z' },
      { decisionOutcome: 'remediate' },
      { correctionReopenedAt: '2026-12-01T00:00:00Z', completedAt: '2026-11-30T00:00:00Z' },
    ]) {
      boundary.assessment = {
        ...editable(), progressPct: 100, ...reopenedBy,
        attestations: { accuracy: true, authority: true, attestedByName: 'Vendor' },
      };
      const view = page();
      // Not the review step with Submit ready: the first question.
      expect(await screen.findByText('MFA enabled?')).toBeInTheDocument();
      expect(screen.queryByTestId('portal-review-step')).toBeNull();
      fireEvent.click(screen.getByTestId('portal-review-step-link'));
      expect(screen.getByRole('checkbox', { name: /accurate to the best of my knowledge/ })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: /authorized to respond/ })).not.toBeChecked();
      expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
      view.unmount();
    }
    expect(boundary.submit).not.toHaveBeenCalled();
  });
  it('opening the review step writes nothing by itself and moves focus to its heading', async () => {
    boundary.assessment = { ...editable(), answers: {}, progressPct: 0 };
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Start Questionnaire' }));
    await screen.findByText('MFA enabled?');
    vi.mocked(updateDoc).mockClear();
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Review and submit' })).toHaveFocus());
    expect(updateDoc).not.toHaveBeenCalled();
  });
  it('a questionnaire with no questions offers no review step', async () => {
    boundary.assessment = { ...editable(), questions: [], answers: {}, progressPct: 0 };
    page();
    await waitFor(() => expect(screen.queryByText('Loading secure questionnaire…')).toBeNull());
    const start = screen.queryByRole('button', { name: 'Start Questionnaire' });
    if (start) fireEvent.click(start);
    expect(screen.queryByTestId('portal-review-step-link')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
  });
  it('the last question leads to the review step, not straight to Submit', async () => {
    boundary.assessment = { ...editable(), answers: {}, progressPct: 0 };
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Start Questionnaire' }));
    expect(await screen.findByText('MFA enabled?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next Question' })).toBeNull();
    // One in the side list, one in place of "Next Question".
    const links = screen.getAllByRole('button', { name: 'Review and submit' });
    expect(links).toHaveLength(2);
    fireEvent.click(links[1]);
    expect(await screen.findByTestId('portal-review-status')).toHaveTextContent(
      '1 required question still needs an answer',
    );
  });
  it('downloads a receipt without inventing a missing historical submission time', async () => {
    delete boundary.assessment.completedAt;
    let receipt = '';
    vi.stubGlobal('Blob', class { constructor(parts: unknown[]) { receipt = parts.join(''); } });
    const OriginalURL = URL;
    vi.stubGlobal('URL', class extends OriginalURL {
      static createObjectURL() { return 'blob:synthetic-receipt'; }
      static revokeObjectURL() {}
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Download receipt' }));
    expect(receipt).toContain('Submitted at (UTC): Unknown');
    expect(receipt).toContain('Assessment reference: a');
  });
  it('the receipt says who, when and how much; a closed questionnaire claims no time', async () => {
    boundary.assessment = { ...editable(), status: 'Under Review', portalOpen: false, completedAt: '2026-11-26T12:00:00Z' };
    const view = page();
    const sent = (await screen.findByText('Sent')).parentElement!;
    expect(sent).toHaveTextContent('Nov 26, 2026');
    expect(screen.getByText('Answered').parentElement).toHaveTextContent(/\d+ of \d+ questions/);
    expect(screen.getByText('Vendor').parentElement).toHaveTextContent(String(boundary.assessment.vendorName));
    // A vendor has no account: the link under the receipt goes to the public homepage.
    const homeLink = screen.getByRole('link', { name: 'Check your own vendors with Guardentra' });
    expect(homeLink).toHaveAttribute('href', '/');
    // The address of this private page is not passed on to the homepage visit.
    expect(homeLink.getAttribute('rel')).toContain('noreferrer');
    view.unmount();
    boundary.assessment = { ...editable(), status: 'Completed', portalOpen: false };
    delete boundary.assessment.completedAt;
    page();
    expect(await screen.findByText('This questionnaire is closed')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Check your own vendors/ })).toBeNull();
    expect(screen.queryByText('Sent')).toBeNull();
  });
  it('fails closed if the server does not provide the safe projection', async () => {
    boundary.session = false;
    page();
    expect(await screen.findByTestId('portal-service-unreachable')).toBeInTheDocument();
    expect(getDoc).not.toHaveBeenCalled();
  });
  it('preserves a fresh submit and uses its server acknowledgement timestamp in the receipt', async () => {
    boundary.assessment = { ...editable(), attestations: { accuracy: true, authority: true, attestedByName: 'Vendor' } };
    let receipt = '';
    vi.stubGlobal('Blob', class { constructor(parts: unknown[]) { receipt = parts.join(''); } });
    const OriginalURL = URL;
    vi.stubGlobal('URL', class extends OriginalURL {
      static createObjectURL() { return 'blob:synthetic-receipt'; }
      static revokeObjectURL() {}
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Submit' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download receipt' }));
    expect(receipt).toContain('Submitted at (UTC): 2026-11-26T12:00:00Z');
    expect(boundary.submit).toHaveBeenCalledOnce();
  });
  it('does not claim a receipt for a malformed successful HTTP response', async () => {
    boundary.assessment = { ...editable(), attestations: { accuracy: true, authority: true, attestedByName: 'Vendor' } };
    boundary.submit.mockResolvedValue({ ok: true, json: async () => ({}) });
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Submission failed. The portal link may not have write access yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download receipt' })).toBeNull();
  });
  it('refreshes legacy scan state with the scoped token and discards a response after unmount', async () => {
    pending();
    let resolve!: (value: unknown) => void;
    boundary.refresh.mockImplementation(() => new Promise(r => { resolve = r; }));
    const view = page();
    await waitFor(() => expect(boundary.refresh).toHaveBeenCalledOnce());
    expect(boundary.refresh).toHaveBeenCalledWith('/api/portal/assessment-view', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer synthetic-portal' }),
      body: JSON.stringify({ assessmentId: 'a' }),
    }));
    expect(onSnapshot).not.toHaveBeenCalled();
    view.unmount();
    await act(async () => resolve({ ok: true, json: async () => ({ assessment: { evidenceTrustByStoragePath: {} } }) }));
    expect(boundary.refresh).toHaveBeenCalledOnce();
  });
  it('preserves the scanner listener for a safe modern document', async () => {
    pending();
    boundary.mode = 'direct';
    page();
    await waitFor(() => expect(onSnapshot).toHaveBeenCalledOnce());
    expect(boundary.refresh).not.toHaveBeenCalled();
  });
  it('shows refresh failure rather than claiming clean evidence', async () => {
    pending();
    boundary.refresh.mockResolvedValue({ ok: false, status: 503 });
    page();
    expect(await screen.findByText('Scan status unavailable. Refresh this page to try again.')).toBeInTheDocument();
    expect(boundary.refresh).toHaveBeenCalledOnce();
    expect(onSnapshot).not.toHaveBeenCalled();
  });
});

describe('questionnaire: section overview, "why we ask" and explanations for No or Partially', () => {
  const MFA_KEY = 'does_your_organization_enforce_multi_factor_authentication_f';
  const draft = (over: Record<string, unknown> = {}) => ({ ...editable(),
    questions: [
      { id: 'q1', controlKey: MFA_KEY, category: 'Access Control', question: 'MFA enforced?', type: 'yesno', options: ['Yes', 'No', 'Partially', 'Not Applicable'], required: true },
      { id: 'q2', controlKey: 'no_line_for_this_one', category: 'Data Protection', question: 'Data encrypted?', type: 'yesno', options: ['Yes', 'No', 'Partially', 'Not Applicable'], required: true },
    ],
    answers: {}, comments: {}, ...over });
  const attest = () => {
    fireEvent.click(screen.getByRole('checkbox', { name: /accurate to the best of my knowledge/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /authorized to respond/ }));
    fireEvent.change(screen.getByPlaceholderText('Your name'), { target: { value: 'Vendor Person' } });
  };
  beforeEach(() => { window.localStorage.clear(); });

  it('the start screen lists the sections with their question counts', async () => {
    boundary.assessment = draft({ progressPct: 0 });
    page();
    const overview = await screen.findByTestId('portal-sections-overview');
    expect(overview).toHaveTextContent('Access Control');
    expect(overview).toHaveTextContent('1 question');
    expect(overview).toHaveTextContent('Data Protection');
    expect(overview).not.toHaveTextContent('Incident Response');
  });

  it('says that corrections were asked for, and by when, only on a returned questionnaire', async () => {
    boundary.assessment = draft({ decisionOutcome: 'remediate', portalOpen: true, remediationDueAt: '2027-01-20' });
    const view = page();
    expect(await screen.findByTestId('portal-corrections-asked')).toHaveTextContent('submit again by Jan 20, 2027.');
    view.unmount();
    boundary.assessment = draft({ decisionOutcome: 'remediate', portalOpen: true, remediationDueAt: 'soon' });
    const undated = page();
    expect(await screen.findByTestId('portal-corrections-asked')).toHaveTextContent('then submit again.');
    undated.unmount();
    boundary.assessment = draft();
    page();
    await screen.findByTestId('portal-questions-left');
    expect(screen.queryByTestId('portal-corrections-asked')).toBeNull();
  });

  it('shows how many questions are left and a "Why we ask" line only where one exists', async () => {
    boundary.assessment = draft();
    page();
    expect(await screen.findByTestId('portal-questions-left')).toHaveTextContent('2 left');
    expect(screen.getByTestId('portal-why-we-ask')).toHaveTextContent('a stolen password alone is not enough');
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    expect(screen.getByTestId('portal-questions-left')).toHaveTextContent('1 left');
    fireEvent.click(screen.getByRole('button', { name: 'Next Question' }));
    expect(await screen.findByRole('heading', { name: 'Data encrypted?' })).toBeInTheDocument();
    expect(screen.queryByTestId('portal-why-we-ask')).toBeNull();
  });

  it('a new "No" must be explained before Submit, and the review step leads back to it', async () => {
    boundary.assessment = draft({ answers: { q2: 'Yes' } });
    page();
    expect(await screen.findByRole('heading', { name: 'MFA enforced?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Add context for your response (optional)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    const box = screen.getByLabelText('Explain this answer (required)');
    expect(box).toHaveAttribute('aria-required', 'true');
    expect(screen.getByTestId('portal-comment-hint')).toHaveTextContent('what is planned and by when');

    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    expect(await screen.findByTestId('portal-review-status')).toHaveTextContent(
      '1 "No" or "Partially" answer still needs a short explanation before you can submit.',
    );
    attest();
    const submit = screen.getByRole('button', { name: 'Submit' });
    expect(submit).toBeDisabled();
    expect(boundary.submit).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByTestId('portal-review-unexplained')).getByRole('button', { name: /MFA enforced\?/ }));
    fireEvent.change(await screen.findByLabelText('Explain this answer (required)'), {
      target: { value: 'Rolling out to administrators by the end of March.' },
    });
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    expect(await screen.findByTestId('portal-review-status')).toHaveTextContent('Confirm the two statements below and submit.');
    expect(screen.queryByTestId('portal-review-unexplained')).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
  });

  it('"Partially" needs one too, but "Not Applicable" does not', async () => {
    boundary.assessment = draft({ answers: { q2: 'Yes' } });
    page();
    expect(await screen.findByRole('heading', { name: 'MFA enforced?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Partially' }));
    expect(screen.getByLabelText('Explain this answer (required)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Not Applicable' }));
    expect(screen.getByLabelText('Add context for your response (optional)')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    attest();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeEnabled();
  });

  it('a questionnaire already in progress stays submittable with its saved "No"', async () => {
    boundary.assessment = draft({ answers: { q1: 'No', q2: 'Yes' } });
    page();
    expect(await screen.findByTestId('portal-review-status')).toHaveTextContent('Confirm the two statements below and submit.');
    expect(screen.queryByTestId('portal-review-unexplained')).toBeNull();
    attest();
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(boundary.submit).toHaveBeenCalledOnce());
    // The explanation stays optional on that question.
    expect(JSON.parse(window.localStorage.getItem('guardentra_portal_gap_exempt_a') || 'null')).toEqual(['q1']);
  });

  it('a saved "No" whose AI suggestion is still waiting is remembered as an earlier answer too', async () => {
    boundary.assessment = draft({ answers: { q1: 'No', q2: 'Yes' },
      answerProposals: { q1: { status: 'proposed', answer: 'No' } } });
    page();
    await screen.findByRole('heading', { name: 'MFA enforced?' });
    expect(JSON.parse(window.localStorage.getItem('guardentra_portal_gap_exempt_a') || 'null')).toEqual(['q1']);
  });

  it('on a later visit the saved list still applies: a "No" given after the first visit is asked for', async () => {
    window.localStorage.setItem('guardentra_portal_gap_exempt_a', '[]');
    boundary.assessment = draft({ answers: { q1: 'No', q2: 'Yes' } });
    page();
    expect(await screen.findByTestId('portal-review-status')).toHaveTextContent('still needs a short explanation');
    attest();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
  });
});

