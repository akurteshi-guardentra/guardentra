import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { onSnapshot, updateDoc } from 'firebase/firestore';

/**
 * #436 B8 in the vendor portal page: a copy of the answers, the link for a
 * colleague, and two browsers on one link that no longer overwrite each other.
 */
const boundary = vi.hoisted(() => ({
  assessment: {} as Record<string, unknown>,
  view: vi.fn(),
  submit: vi.fn(),
  fetch: vi.fn(),
  copy: vi.fn(),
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
vi.mock('../lib/vendor/portalAnswersCopy', async (original) => ({
  ...(await original<typeof import('../lib/vendor/portalAnswersCopy')>()),
  downloadAnswersCopyPdf: boundary.copy,
}));
import { VendorPortal } from '../pages/VendorPortal';

const QUESTIONS = [
  { id: 'q1', category: 'Company Profile', question: 'MFA enabled?', type: 'yesno', options: ['Yes', 'No'], required: true },
  { id: 'q2', category: 'Access Control', question: 'Access reviewed quarterly?', type: 'yesno', options: ['Yes', 'No'], required: true },
  { id: 'q3', category: 'Access Control', question: 'Privileged access logged?', type: 'yesno', options: ['Yes', 'No'], required: true },
];
const draft = (over: Record<string, unknown> = {}) => ({
  vendorName: 'Synthetic Vendor', organizationId: 'org-1', vendorId: 'v1',
  status: 'In Progress', portalOpen: true, progressPct: 33,
  questions: QUESTIONS, answers: { q1: 'Yes' }, comments: {}, ...over,
});
const viewAnswer = (assessment: Record<string, unknown>) => ({ ok: true, status: 200, json: async () => ({ assessment }) });

/** updateDoc(ref, field, value, ...) as { 'map/key': value }. */
function savedFields(call: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 1; i + 1 < call.length; i += 2) {
    const field = call[i] as string | { segments: string[] };
    out[typeof field === 'string' ? field : field.segments.join('/')] = call[i + 1];
  }
  return out;
}
const allSaves = () => vi.mocked(updateDoc).mock.calls.map((call) => savedFields(call as unknown as unknown[]));

beforeEach(() => {
  vi.clearAllMocks();
  window.location.hash = '#k=SYNTHETIC-KEY';
  boundary.assessment = draft();
  boundary.copy.mockResolvedValue('my-answers.pdf');
  boundary.view.mockImplementation(async () => viewAnswer(boundary.assessment));
  boundary.submit.mockResolvedValue({ ok: true, json: async () => ({ ok: true,
    patch: { completedAt: '2026-12-26T12:00:00Z', status: 'Under Review', portalOpen: false } }) });
  boundary.fetch.mockImplementation(async (url: string, init: unknown) => {
    if (url === '/api/portal/assessment-view') return boundary.view(url, init);
    if (url === '/api/portal/submit') return boundary.submit(url, init);
    return { ok: true, status: 200, json: async () => ({ token: 'synthetic', assessment: boundary.assessment,
      assessmentReadMode: 'projected', uploadsEnabled: false, branding: { requesterOrgName: 'Synthetic Org' } }) };
  });
  vi.stubGlobal('fetch', boundary.fetch);
  vi.mocked(onSnapshot).mockImplementation((() => vi.fn()) as any);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.location.hash = ''; });

function page() {
  return render(<MemoryRouter initialEntries={['/portal/a']}><Routes>
    <Route path="/portal/:assessmentId" element={<VendorPortal />} />
  </Routes></MemoryRouter>);
}
// The page starts listening for the tab's focus in an effect, a moment after the
// question is drawn: an event sent before that would reach nobody.
const pageIsListening = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const comeBackToTab = async () => {
  await pageIsListening();
  await act(async () => { window.dispatchEvent(new Event('focus')); });
};
const attest = () => {
  fireEvent.click(screen.getByRole('checkbox', { name: /accurate to the best of my knowledge/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /authorized to respond/ }));
  fireEvent.change(screen.getByPlaceholderText('Your name'), { target: { value: 'Vendor Person' } });
};

describe('ask a colleague (#436 B8)', () => {
  it('shows the warning before the link, and the link is the own link at the current question', async () => {
    page();
    expect(await screen.findByText('Access reviewed quarterly?')).toBeInTheDocument();
    expect(screen.queryByTestId('portal-colleague-warning')).toBeNull();
    fireEvent.click(screen.getByTestId('portal-ask-colleague'));
    expect(screen.getByTestId('portal-colleague-warning')).toHaveTextContent('read and change every answer');
    const link = (screen.getByLabelText('Your private link') as HTMLInputElement).value;
    expect(link).toBe(`${window.location.origin}${window.location.pathname}#k=SYNTHETIC-KEY&q=q2`);
    const mail = screen.getByTestId('portal-colleague-email').getAttribute('href') || '';
    expect(mail.startsWith('mailto:?subject=')).toBe(true);
    expect(decodeURIComponent(mail)).toContain('Access reviewed quarterly?');
    expect(decodeURIComponent(mail)).toContain(link);
    // The portal itself sends nothing: no request beyond opening the session.
    expect(boundary.fetch.mock.calls.map((c) => c[0])).toEqual(['/api/portal/session']);
  });

  it('copies the link, or selects it when the browser refuses', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    page();
    await screen.findByText('Access reviewed quarterly?');
    fireEvent.click(screen.getByTestId('portal-ask-colleague'));
    fireEvent.click(screen.getByTestId('portal-colleague-copy'));
    expect(await screen.findByText('Link copied.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('#k=SYNTHETIC-KEY&q=q2'));
    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(screen.getByTestId('portal-colleague-copy'));
    expect(await screen.findByText('Copy the selected link by hand.')).toBeInTheDocument();
  });

  it('a link that names a question opens there, past the start page', async () => {
    boundary.assessment = draft({ answers: {}, progressPct: 0 });
    window.location.hash = '#k=SYNTHETIC-KEY&q=q3';
    page();
    expect(await screen.findByText('Privileged access logged?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start Questionnaire' })).toBeNull();
  });

  it('a link that names an unknown question opens as usual', async () => {
    boundary.assessment = draft({ answers: {}, progressPct: 0 });
    window.location.hash = '#k=SYNTHETIC-KEY&q=nope';
    page();
    expect(await screen.findByRole('button', { name: 'Start Questionnaire' })).toBeInTheDocument();
  });

  it('a submitted questionnaire stays a receipt whatever the link names', async () => {
    boundary.assessment = draft({ status: 'Under Review', portalOpen: false, completedAt: '2026-12-25T00:00:00Z' });
    window.location.hash = '#k=SYNTHETIC-KEY&q=q3';
    page();
    expect(await screen.findByRole('button', { name: 'Download receipt' })).toBeInTheDocument();
    expect(screen.queryByText('Privileged access logged?')).toBeNull();
  });
});

describe('the questionnaire on a phone', () => {
  const question = () => screen.findByText('Access reviewed quarterly?');
  const before = (a: Element, b: Element) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const phone = () => vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 1023px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));

  it('puts the question before the colleague and copy tools; a wide screen keeps them above', async () => {
    const wide = page();
    expect(before(screen.queryByTestId('portal-ask-colleague') ?? (await screen.findByTestId('portal-ask-colleague')), await question())).toBe(true);
    wide.unmount();
    phone();
    page();
    expect(before(await question(), screen.getByTestId('portal-ask-colleague'))).toBe(true);
    expect(screen.getAllByTestId('portal-ask-colleague')).toHaveLength(1);
  });

  it('offers Save Draft on a phone only after a save failed', async () => {
    page();
    await question();
    const button = () => screen.getByRole('button', { name: 'Save Draft' });
    expect(button().className).toContain('max-sm:hidden');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(updateDoc).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(button());
    await waitFor(() => expect(button().className).not.toContain('max-sm:hidden'));
    // It stays while the retry is on its way and goes once that is saved.
    let finish = () => {};
    vi.mocked(updateDoc).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    fireEvent.click(button());
    await waitFor(() => expect(updateDoc).toHaveBeenCalledTimes(2));
    expect(button().className).not.toContain('max-sm:hidden');
    await act(async () => { finish(); });
    await waitFor(() => expect(button().className).toContain('max-sm:hidden'));
  });

  it('saves a fresh answer at once when the vendor switches away, and only then', async () => {
    page();
    await question();
    await pageIsListening();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(updateDoc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(updateDoc).not.toHaveBeenCalled();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    // The other write is the vendor's progress, as after every save.
    expect(allSaves().filter((save) => 'answers/q2' in save).map((save) => save['answers/q2'])).toEqual(['No']);
    // The save that was waiting is not sent a second time.
    const sent = vi.mocked(updateDoc).mock.calls.length;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1400)); });
    expect(updateDoc).toHaveBeenCalledTimes(sent);
    visibility.mockRestore();
  });

  it('leaves the app manifest out while the questionnaire is open', async () => {
    const link = document.createElement('link');
    link.rel = 'manifest';
    document.head.appendChild(link);
    const view = page();
    await question();
    expect(document.querySelector('link[rel="manifest"]')).toBeNull();
    view.unmount();
    expect(document.querySelector('link[rel="manifest"]')).toBe(link);
    link.remove();
  });
});

describe('two browsers on one link (#436 B8)', () => {
  it("takes in a colleague's answers on return to the tab and does not write them back", async () => {
    page();
    await screen.findByText('Access reviewed quarterly?');
    // Meanwhile the colleague answered q3 in another browser.
    boundary.assessment = draft({ answers: { q1: 'Yes', q3: 'No' }, comments: { q3: 'Planned for Q1' } });
    await comeBackToTab();
    expect(await screen.findByTestId('portal-answers-from-elsewhere')).toHaveTextContent('1 question was updated');
    // This browser now answers q2: the save holds q2 only.
    vi.mocked(updateDoc).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(allSaves().some((s) => 'answers/q2' in s)).toBe(true), { timeout: 4000 });
    const save = allSaves().find((s) => 'answers/q2' in s)!;
    expect(save['answers/q2']).toBe('Yes');
    expect(save).not.toHaveProperty('answers/q1');
    expect(save).not.toHaveProperty('answers/q3');
    expect(save).not.toHaveProperty('comments/q3');
    // Progress counts the colleague's answer too: three of three.
    expect(save.progressPct).toBe(100);
    // The server now holds all three answers.
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'No' }, comments: { q3: 'Planned for Q1' } });
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    const step = await screen.findByTestId('portal-review-step');
    expect(step).toHaveTextContent('Access Control2 of 2 answered');
    expect(screen.getByTestId('portal-review-status')).toHaveTextContent('Every required question has an answer.');
  });

  it('an answer changed back while its save was on the way is saved again (one browser)', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'No' }, comments: { q2: 'why' }, progressPct: 66 });
    page();
    // q3 is the open question. Go back to q2, stored as "No".
    await screen.findByText('Privileged access logged?');
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText('Access reviewed quarterly?');
    let confirmFirst: () => void = () => {};
    vi.mocked(updateDoc).mockImplementationOnce(() => new Promise<void>((resolve) => { confirmFirst = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(allSaves().some((s) => s['answers/q2'] === 'Yes')).toBe(true), { timeout: 4000 });
    // Still unconfirmed: the vendor chooses "No" again. That save sees no difference yet.
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(allSaves().some((s) => s['answers/q2'] === 'No')).toBe(false);
    // The slow save is confirmed: the server would now hold "Yes" under a screen showing "No".
    await act(async () => { confirmFirst(); });
    await waitFor(() => expect(allSaves().some((s) => s['answers/q2'] === 'No')).toBe(true), { timeout: 4000 });
  }, 15_000);

  it('a save never carries the whole answer list', async () => {
    page();
    await screen.findByText('Access reviewed quarterly?');
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    await waitFor(() => expect(allSaves().length).toBeGreaterThan(0), { timeout: 4000 });
    for (const save of allSaves()) {
      for (const whole of ['answers', 'comments', 'evidenceByQuestion', 'answerProposals']) {
        expect(save).not.toHaveProperty(whole);
      }
    }
  });

  it('does not ask again within a few seconds of the last check', async () => {
    page();
    await screen.findByText('Access reviewed quarterly?');
    await comeBackToTab();
    await comeBackToTab();
    await comeBackToTab();
    expect(boundary.view).toHaveBeenCalledTimes(1);
  });

  it("answers added while the review is open are shown first: submit waits for a second press", async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    // A colleague changes q3 to "No" (with the explanation the portal asks for).
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'No' }, comments: { q3: 'Not yet' }, progressPct: 100 });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Answers were added from another browser');
    expect(boundary.submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(boundary.submit).toHaveBeenCalledTimes(1));
    const sent = JSON.parse((boundary.submit.mock.calls[0][1] as { body: string }).body);
    expect(sent.answers).toEqual({ q1: 'Yes', q2: 'Yes', q3: 'No' });
    expect(sent.comments).toEqual({ q3: 'Not yet' });
  });

  it('the other person already submitted: this browser shows the receipt and sends nothing', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, status: 'Under Review',
      portalOpen: false, completedAt: '2026-12-26T11:00:00Z' });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Submission received')).toBeInTheDocument();
    expect(boundary.submit).not.toHaveBeenCalled();
  });

  const submittedByColleague = () => draft({
    answers: { q1: 'Yes', q2: 'Yes', q3: 'No' }, comments: { q3: 'Not yet' }, status: 'Under Review',
    portalOpen: false, completedAt: '2026-12-26T11:00:00Z',
    attestations: { accuracy: true, authority: true, attestedByName: 'Colleague Person' },
  });
  const expectCopyOfColleaguesSubmission = async () => {
    fireEvent.click(await screen.findByTestId('portal-receipt-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    const input = boundary.copy.mock.calls[0][0];
    expect(input.answers).toEqual({ q1: 'Yes', q2: 'Yes', q3: 'No' });
    expect(input.comments).toEqual({ q3: 'Not yet' });
    expect(input.attestedByName).toBe('Colleague Person');
    expect(input.submittedAt).toBe('2026-12-26T11:00:00Z');
  };

  it("after the other person's submit, the copy holds what they submitted, not this browser's draft", async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    boundary.assessment = submittedByColleague();
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await expectCopyOfColleaguesSubmission();
  });

  it("a submit that came second reads the first one, so the copy holds the real record", async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    boundary.submit.mockImplementationOnce(async () => {
      boundary.assessment = submittedByColleague();
      return { ok: true, json: async () => ({ ok: true, patch: {} }) };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await expectCopyOfColleaguesSubmission();
  });

  it.each([
    ['sent back for remediation', { status: 'Under Review', decisionOutcome: 'remediate' }],
    ['reopened for a correction', { status: 'In Progress', correctionReopenedAt: '2026-12-10T09:00:00Z' }],
  ])('%s and not recorded by the server: no receipt and no "submitted" copy', async (_name, over) => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100,
      completedAt: '2026-12-01T09:00:00Z', ...over });
    page();
    await screen.findByText('Synthetic Org');
    fireEvent.click(await screen.findByTestId('portal-review-step-link'));
    await screen.findByTestId('portal-review-step');
    attest();
    boundary.submit.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, patch: {} }) });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be confirmed');
    expect(screen.queryByText('Submission received')).toBeNull();
    fireEvent.click(screen.getByTestId('portal-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    expect(boundary.copy.mock.calls[0][0].submittedAt).toBeUndefined();
  });

  it('an answer changed while the submission is on its way is not in the submitted copy', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    let answer: (value: unknown) => void = () => {};
    boundary.submit.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(boundary.submit).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Back to questions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    await act(async () => {
      answer({ ok: true, json: async () => ({ ok: true, patch: { completedAt: '2026-12-26T12:00:00Z' } }) });
    });
    fireEvent.click(await screen.findByTestId('portal-receipt-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    expect(boundary.copy.mock.calls[0][0].answers).toEqual({ q1: 'Yes', q2: 'Yes', q3: 'Yes' });
    expect(boundary.copy.mock.calls[0][0].submittedAt).toBe('2026-12-26T12:00:00Z');
  });

  it('after a decision the copy still carries the time of the submission', async () => {
    boundary.assessment = { ...submittedByColleague(), status: 'Completed', completedAt: '2026-12-30T08:00:00Z',
      attestations: { accuracy: true, authority: true, attestedByName: 'Colleague Person', attestedAt: '2026-12-26T11:00:00Z' } };
    page();
    fireEvent.click(await screen.findByTestId('portal-receipt-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    expect(boundary.copy.mock.calls[0][0].submittedAt).toBe('2026-12-26T11:00:00Z');
  });

  it('closed by the customer before it was submitted: neither the page nor the copy says submitted', async () => {
    page();
    await screen.findByText('Access reviewed quarterly?');
    boundary.assessment = draft({ status: 'Completed', portalOpen: false, decisionOutcome: 'rejected',
      completedAt: '2026-12-26T10:00:00Z' });
    await comeBackToTab();
    expect(await screen.findByText('This questionnaire is closed')).toBeInTheDocument();
    let receipt = '';
    vi.stubGlobal('Blob', class { constructor(parts: unknown[]) { receipt = parts.join(''); } });
    const OriginalURL = URL;
    vi.stubGlobal('URL', class extends OriginalURL {
      static createObjectURL() { return 'blob:synthetic'; }
      static revokeObjectURL() {}
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: 'Download receipt' }));
    expect(receipt).toContain('has closed this questionnaire');
    expect(receipt).toContain('Submitted at (UTC): Unknown');
    expect(receipt).not.toContain('Your responses were received');
    expect(screen.queryByText('Submission received')).toBeNull();
    fireEvent.click(screen.getByTestId('portal-receipt-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    expect(boundary.copy.mock.calls[0][0].submittedAt).toBeUndefined();
    expect(boundary.copy.mock.calls[0][0].closed).toBe(true);
  });

  it('a check that read the server before the submit does not change the submitted answers', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'No' }, comments: { q3: 'Not yet' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    let answer: (value: unknown) => void = () => {};
    boundary.submit.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(boundary.submit).toHaveBeenCalledTimes(1));
    // A check begins while the submit is under way and reads an older draft.
    let late: (value: unknown) => void = () => {};
    boundary.view.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    await act(async () => {
      answer({ ok: true, json: async () => ({ ok: true, patch: { completedAt: '2026-12-26T12:00:00Z' } }) });
    });
    await screen.findByText('Submission received');
    await act(async () => { late(viewAnswer(draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 }))); });
    fireEvent.click(screen.getByTestId('portal-receipt-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    const input = boundary.copy.mock.calls[0][0];
    expect(input.answers).toEqual({ q1: 'Yes', q2: 'Yes', q3: 'No' });
    expect(input.comments).toEqual({ q3: 'Not yet' });
    expect(input.submittedAt).toBe('2026-12-26T12:00:00Z');
  });

  it('the copy after a submit holds what the server says it stored', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    const kept = { q1: [{ fileName: 'kept-by-server.pdf', storagePath: 'synthetic/kept-by-server.pdf' }] };
    boundary.submit.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, patch: {
      completedAt: '2026-12-26T12:00:00Z', answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, comments: {}, evidenceByQuestion: kept } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    fireEvent.click(await screen.findByTestId('portal-receipt-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    expect(boundary.copy.mock.calls[0][0].evidenceByQuestion).toEqual(kept);
  });

  it('names the questions a colleague changed, and each one opens', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'No' }, comments: { q3: 'Not yet' }, progressPct: 100 });
    await comeBackToTab();
    const notice = await screen.findByTestId('portal-answers-from-elsewhere');
    expect(notice).toHaveTextContent('Privileged access logged?');
    expect(notice).not.toHaveTextContent('Access reviewed quarterly?');
    fireEvent.click(screen.getByText('Privileged access logged?'));
    await waitFor(() => expect(screen.queryByTestId('portal-review-step')).toBeNull());
    expect(screen.getByDisplayValue('Not yet')).toBeInTheDocument();
  });

  it('a note saved after a colleague started keeps the record in progress', async () => {
    boundary.assessment = draft({ status: 'Sent', answers: {}, progressPct: 0 });
    window.location.hash = '#k=SYNTHETIC-KEY&q=q2';
    page();
    await screen.findByText('Access reviewed quarterly?');
    boundary.assessment = draft({ status: 'In Progress', answers: {}, comments: { q3: 'Colleague note' }, progressPct: 0 });
    await comeBackToTab();
    await screen.findByTestId('portal-answers-from-elsewhere');
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'My note' } });
    await waitFor(() => expect(allSaves().some((s) => s['comments/q2'] === 'My note')).toBe(true), { timeout: 4000 });
    expect(allSaves().find((s) => 'comments/q2' in s)!.status).toBe('In Progress');
  });

  const file = (name: string) => ({ fileName: name, storagePath: `synthetic/${name}`, contentType: 'application/pdf', size: 10 });
  const withFiles = (...names: string[]) =>
    draft({ answers: { q1: 'Yes' }, evidenceByQuestion: { q2: names.map(file) } });
  const uploadsOn = () => {
    const plain = boundary.fetch.getMockImplementation()!;
    boundary.fetch.mockImplementation(async (url: string, init: unknown) => {
      const res = await plain(url, init);
      if (url === '/api/portal/assessment-view' || url === '/api/portal/submit') return res;
      return { ...res, json: async () => ({ ...(await res.json()), uploadsEnabled: true }) };
    });
  };
  const savedLists = () => allSaves().filter((s) => 'evidenceByQuestion/q2' in s)
    .map((s) => (s['evidenceByQuestion/q2'] as Array<{ fileName: string }>).map((row) => row.fileName));

  // With uploads on the page also reads the file states from the same address once
  // the files are shown. A reply held or refused for the next check has to wait for
  // that read, or it goes to the wrong one.
  const fileStatesRead = () => waitFor(() => expect(boundary.view).toHaveBeenCalledTimes(1));

  it('uploads on: one file removed here and one added by a colleague are both kept in the saved list', async () => {
    uploadsOn();
    boundary.assessment = withFiles('a.pdf');
    page();
    await screen.findByText('a.pdf');
    boundary.assessment = withFiles('a.pdf', 'b.pdf');
    fireEvent.click(screen.getByRole('button', { name: /remove.*a\.pdf/i }));
    await waitFor(() => expect(savedLists().at(-1)).toEqual(['b.pdf']), { timeout: 4000 });
    expect(savedLists().every((list) => list.includes('b.pdf'))).toBe(true);
  });

  it("uploads on: a check that began before the colleague's file arrived is not trusted for a file list", async () => {
    uploadsOn();
    boundary.assessment = withFiles('a.pdf');
    page();
    await screen.findByText('a.pdf');
    await fileStatesRead();
    let early: (value: unknown) => void = () => {};
    boundary.view.mockImplementationOnce(() => new Promise((resolve) => { early = resolve; }));
    await comeBackToTab();
    fireEvent.click(screen.getByRole('button', { name: /remove.*a\.pdf/i }));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(savedLists()).toEqual([]);
    boundary.assessment = withFiles('a.pdf', 'b.pdf');
    await act(async () => { early(viewAnswer(withFiles('a.pdf'))); });
    await waitFor(() => expect(savedLists().length).toBeGreaterThan(0), { timeout: 4000 });
    expect(savedLists().every((list) => list.includes('b.pdf'))).toBe(true);
  });

  it('uploads on: when the check fails, answers are saved and the file list waits for the next try', async () => {
    uploadsOn();
    boundary.assessment = withFiles('a.pdf');
    page();
    await screen.findByText('a.pdf');
    await fileStatesRead();
    boundary.view.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: /remove.*a\.pdf/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    boundary.assessment = withFiles('a.pdf', 'b.pdf');
    await waitFor(() => expect(allSaves().some((s) => s['answers/q2'] === 'Yes')).toBe(true), { timeout: 4000 });
    expect(savedLists()).toEqual([]);
    // It is tried again without the vendor doing anything.
    boundary.assessment = { ...withFiles('a.pdf', 'b.pdf'), answers: { q1: 'Yes', q2: 'Yes' } };
    await waitFor(() => expect(savedLists().at(-1)).toEqual(['b.pdf']), { timeout: 14_000 });
    expect(savedLists().every((list) => list.includes('b.pdf'))).toBe(true);
  }, 20_000);

  it('a reply that crossed a save of this browser is not compared: the check is repeated', async () => {
    page();
    await screen.findByText('Access reviewed quarterly?');
    // The first reply left the server before the save of q2 arrived there.
    let finishSave: () => void = () => {};
    vi.mocked(updateDoc).mockImplementationOnce(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    boundary.view.mockImplementationOnce(async () => {
      const stale = viewAnswer(draft({ answers: { q1: 'Yes' } }));
      fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
      await waitFor(() => expect(updateDoc).toHaveBeenCalled(), { timeout: 4000 });
      boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes' } });
      // The save is confirmed while the stale reply is still on its way.
      finishSave();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return stale;
    });
    await pageIsListening();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await waitFor(() => expect(boundary.view).toHaveBeenCalledTimes(2), { timeout: 6000 });
    });
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    expect(await screen.findByTestId('portal-review-step')).toHaveTextContent('Access Control1 of 2 answered');
    expect(screen.queryByTestId('portal-answers-from-elsewhere')).toBeNull();
  });

  it('a check that fails sends nothing: the vendor is asked to press Submit again', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    boundary.view.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check for answers saved from another browser');
    expect(boundary.submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(boundary.submit).toHaveBeenCalledTimes(1));
    const sent = JSON.parse((boundary.submit.mock.calls[0][1] as { body: string }).body);
    expect(sent.answers).toEqual({ q1: 'Yes', q2: 'Yes', q3: 'Yes' });
  });

  it("a save that was already waiting does not undo a colleague's answer taken in meanwhile", async () => {
    page();
    await screen.findByText('Access reviewed quarterly?');
    // This browser answers q2; its save waits 1.2 s. Within that time the review
    // step is opened, which takes in the colleague's q3 and their changed q1.
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    boundary.assessment = draft({ answers: { q1: 'No', q3: 'No' }, comments: { q1: 'Changed by a colleague' } });
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    await screen.findByTestId('portal-answers-from-elsewhere');
    await waitFor(() => expect(allSaves().some((s) => 'answers/q2' in s)).toBe(true), { timeout: 4000 });
    for (const save of allSaves()) {
      expect(save).not.toHaveProperty('answers/q1');
      expect(save).not.toHaveProperty('answers/q3');
      expect(save).not.toHaveProperty('comments/q1');
    }
    expect(allSaves().find((s) => 'answers/q2' in s)!['answers/q2']).toBe('Yes');
  });

  it('returning to the tab by pressing Submit: the two checks are one, and nothing unseen is sent', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'No' }, comments: { q3: 'Not yet' }, progressPct: 100 });
    // The click that brings the tab back fires focus first, then the button.
    await pageIsListening();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Answers were added from another browser');
    // The check from returning to the tab, then a fresh one for Submit: never two at once.
    expect(boundary.view).toHaveBeenCalledTimes(2);
    expect(boundary.submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(boundary.submit).toHaveBeenCalledTimes(1));
    const sent = JSON.parse((boundary.submit.mock.calls[0][1] as { body: string }).body);
    expect(sent.answers).toEqual({ q1: 'Yes', q2: 'Yes', q3: 'No' });
    expect(sent.comments).toEqual({ q3: 'Not yet' });
  });

  it('answers taken in a moment before Submit is pressed are still shown first', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'No' }, comments: { q3: 'Not yet' }, progressPct: 100 });
    await comeBackToTab();
    await screen.findByTestId('portal-answers-from-elsewhere');
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Answers were added from another browser');
    expect(boundary.submit).not.toHaveBeenCalled();
  });

  it('Submit does not rely on a check that began before a colleague saved', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    // A check from returning to the tab reads the server, and only then the colleague saves.
    let release: (value: unknown) => void = () => {};
    boundary.view.mockImplementationOnce(async () => {
      const early = viewAnswer(boundary.assessment);
      await new Promise((resolve) => { release = resolve; });
      return early;
    });
    await pageIsListening();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'No' }, comments: { q3: 'Not yet' }, progressPct: 100 });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await act(async () => { release(null); });
    expect(await screen.findByRole('alert')).toHaveTextContent('Answers were added from another browser');
    expect(boundary.submit).not.toHaveBeenCalled();
  });

  it('a double press on Submit sends once', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'Yes', q3: 'Yes' }, progressPct: 100 });
    page();
    await screen.findByTestId('portal-review-step');
    attest();
    const submit = screen.getByRole('button', { name: 'Submit' });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await screen.findByText('Submission received');
    expect(boundary.submit).toHaveBeenCalledTimes(1);
  });

  it('an answer without its answer lists (older server reply) empties nothing', async () => {
    page();
    await screen.findByText('Access reviewed quarterly?');
    boundary.view.mockResolvedValue(viewAnswer({ evidenceTrustByStoragePath: {} }));
    await comeBackToTab();
    fireEvent.click(screen.getByTestId('portal-review-step-link'));
    const step = await screen.findByTestId('portal-review-step');
    // q1, answered before, is still answered.
    expect(step).toHaveTextContent('Company Profile1 of 1 answered');
    expect(screen.getByTestId('portal-review-status')).toHaveTextContent('2 required questions still need an answer');
    expect(screen.queryByTestId('portal-answers-from-elsewhere')).toBeNull();
  });
});

describe('a copy of the answers (#436 B8)', () => {
  it('downloads what the vendor entered; an unconfirmed AI suggestion is not an answer', async () => {
    boundary.assessment = draft({
      answers: { q1: 'Yes' },
      comments: { q1: 'All staff' },
      answerProposals: { q2: { questionId: 'q2', proposedAnswer: 'Yes', status: 'proposed' } },
    });
    page();
    await screen.findByText('Access reviewed quarterly?');
    fireEvent.click(screen.getByTestId('portal-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    const input = boundary.copy.mock.calls[0][0];
    expect(input.requesterOrgName).toBe('Synthetic Org');
    expect(input.vendorName).toBe('Synthetic Vendor');
    expect(input.submittedAt).toBeUndefined();
    expect(input.questions.map((q: { id: string }) => q.id).sort()).toEqual(['q1', 'q2', 'q3']);
    expect(input.answers.q1).toBe('Yes');
    expect(input.answers.q2).toBeFalsy();
    expect(input.comments).toEqual({ q1: 'All staff' });
  });

  it('says so when the copy cannot be created', async () => {
    boundary.copy.mockRejectedValueOnce(new Error('no pdf'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    page();
    await screen.findByText('Access reviewed quarterly?');
    fireEvent.click(screen.getByTestId('portal-download-copy'));
    expect(await screen.findByText('The copy could not be created. Please try again.')).toBeInTheDocument();
  });

  it('is also offered on the receipt after submitting, marked as submitted', async () => {
    boundary.assessment = draft({ answers: { q1: 'Yes', q2: 'No', q3: 'Yes' }, status: 'Under Review',
      portalOpen: false, completedAt: '2026-12-25T09:00:00Z' });
    page();
    fireEvent.click(await screen.findByTestId('portal-receipt-download-copy'));
    await waitFor(() => expect(boundary.copy).toHaveBeenCalledTimes(1));
    const input = boundary.copy.mock.calls[0][0];
    expect(input.submittedAt).toBe('2026-12-25T09:00:00Z');
    expect(input.answers).toEqual({ q1: 'Yes', q2: 'No', q3: 'Yes' });
  });

  it('a link that is not available offers no copy', async () => {
    boundary.fetch.mockImplementation(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    page();
    expect(await screen.findByTestId('portal-link-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('portal-receipt-download-copy')).toBeNull();
    expect(screen.queryByTestId('portal-keep-and-share')).toBeNull();
  });
});
