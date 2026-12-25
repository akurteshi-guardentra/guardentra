import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AiEvidenceReviewCard,
  acceptedFindingsAsNotes,
  fileCoverageText,
  fileMapRows,
  type AiReviewViewModel,
} from '../components/assessments/AiEvidenceReviewCard';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';

const assessment = {
  id: 'a1',
  vendorId: 'v1',
  vendorName: 'Acme',
  status: 'Under Review',
  questions: [{ id: 'q1', question: 'Describe privileged access.', required: true }],
  answers: { q1: 'Partially' },
  comments: { q1: 'Contractors sign in with passwords.' },
} as unknown as StoredAssessment;

function review(overrides: Partial<AiReviewViewModel> = {}): AiReviewViewModel {
  return {
    reviewId: 'rev-1',
    createdAt: '2026-12-20T10:00:00.000Z',
    createdByName: 'Ada Admin',
    model: 'gemini-test',
    promptVersion: 'evidence-review-v2',
    stale: false,
    locked: false,
    coverage: { sourcesReviewed: 1, sourcesOmitted: 0, truncatedFields: 0 },
    discarded: 1,
    findings: [
      {
        id: 'f1',
        type: 'risk',
        severity: 'high',
        title: 'Contractors are outside MFA',
        detail: 'The vendor says contractors use passwords.',
        citations: [
          { sourceId: 'S1', questionId: 'q1', questionNumber: 1, field: 'comment', quote: 'Contractors sign in with passwords.' },
        ],
        decision: null,
      },
    ],
    ...overrides,
  };
}

type Call = { url: string; method: string; body: any };
let calls: Call[];

function mockFetch(routes: {
  get?: () => { status?: number; body: unknown };
  run?: () => { status?: number; body: unknown };
  decide?: (body: any) => { status?: number; body: unknown };
}) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method || 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      const pick =
        method === 'GET'
          ? routes.get?.() || { body: { review: null } }
          : url.endsWith('/assessment-review-decision')
            ? routes.decide?.(body) || { status: 500, body: {} }
            : routes.run?.() || { status: 500, body: {} };
      const status = pick.status ?? 200;
      return { ok: status >= 200 && status < 300, status, json: async () => pick.body } as Response;
    }),
  );
}

beforeEach(() => {
  calls = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AiEvidenceReviewCard', () => {
  it('offers a run, sends only the assessment id and shows findings with the vendor quote', async () => {
    mockFetch({ run: () => ({ body: { review: review() } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    const run = await screen.findByRole('button', { name: /review answers with ai/i });
    expect(screen.getByText(/nothing counts until you accept it/i)).toBeTruthy();
    fireEvent.click(run);

    expect(await screen.findByText('Contractors are outside MFA')).toBeTruthy();
    expect(screen.getByText('Contractors sign in with passwords.')).toBeTruthy();
    expect(screen.getByText(/Question 1, vendor comment/)).toBeTruthy();
    expect(screen.getByText('AI draft, not reviewed')).toBeTruthy();
    expect(screen.getByText(/1 to review · 0 accepted · 0 rejected/)).toBeTruthy();
    expect(screen.getByText(/1 AI suggestion was discarded by the checks/)).toBeTruthy();

    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/ai/assessment-review');
    expect(post.body).toEqual({ assessmentId: 'a1' });
    // Up to date and unchanged answers: no second run is offered.
    expect(screen.queryByRole('button', { name: /run again|review answers with ai/i })).toBeNull();
  });

  it('#437: says before a run that uploaded files go to the AI provider, only when the server says files will be read', async () => {
    mockFetch({ get: () => ({ body: { review: null, filesOn: true } }) });
    const first = render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    expect(await screen.findByTestId('ai-evidence-review-files-notice')).toHaveTextContent(
      'This sends the vendor’s answers and the text of any clean uploaded PDF files to our AI provider, Google.',
    );
    first.unmount();

    // The server said no files will be read: nothing to announce.
    mockFetch({ get: () => ({ body: { review: null, filesOn: false } }) });
    const off = render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    await screen.findByRole('button', { name: 'Review answers with AI' });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByTestId('ai-evidence-review-files-notice')).toBeNull();
    off.unmount();

    // No clear answer from the server: the run still works, so the line says files may be sent.
    for (const body of [{ review: null }, { review: null, filesOn: 'true' }]) {
      mockFetch({ get: () => ({ body }) });
      const view = render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
      await screen.findByRole('button', { name: 'Review answers with AI' });
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(screen.getByTestId('ai-evidence-review-files-notice')).toHaveTextContent(
        'If your workspace has turned on AI review of uploaded files, the text of any clean uploaded PDF files is sent too.',
      );
      view.unmount();
    }

    // A current review offers no run, so there is nothing to announce.
    mockFetch({ get: () => ({ body: { review: review(), filesOn: true } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    await screen.findByText('Contractors are outside MFA');
    expect(screen.queryByTestId('ai-evidence-review-files-notice')).toBeNull();
  });

  it('#437: what one assessment said about files is not carried over to the next', async () => {
    mockFetch({ get: () => ({ body: { review: null, filesOn: false } }) });
    const view = render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    await screen.findByRole('button', { name: 'Review answers with AI' });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByTestId('ai-evidence-review-files-notice')).toBeNull();

    mockFetch({ get: () => ({ status: 500, body: {} }) });
    view.rerender(<AiEvidenceReviewCard assessment={{ ...assessment, id: 'a2' }} isLocal={false} />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(await screen.findByTestId('ai-evidence-review-files-notice')).toHaveTextContent('is sent too.');
  });

  it('loads a stored review and records accept and reject through the server', async () => {
    const accepted = review();
    accepted.findings[0].decision = {
      decision: 'accepted',
      decidedByName: 'Ada Admin',
      decidedAt: '2026-12-20T10:05:00.000Z',
      note: '',
    };
    const onAddToNotes = vi.fn();
    mockFetch({
      get: () => ({ body: { review: review() } }),
      decide: () => ({ body: { review: accepted } }),
    });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} onAddToNotes={onAddToNotes} />);
    const accept = await screen.findByRole('button', { name: /^Accept finding: Contractors are outside MFA$/ });
    expect(accept.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('button', { name: /add accepted findings/i })).toBeNull();
    fireEvent.click(accept);

    expect(await screen.findByText('Accepted by Ada Admin')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Accept finding: Contractors are outside MFA$/ }).getAttribute('aria-pressed')).toBe('true');
    expect(calls.at(-1)).toMatchObject({
      url: '/api/ai/assessment-review-decision',
      body: { assessmentId: 'a1', reviewId: 'rev-1', findingId: 'f1', decision: 'accepted' },
    });

    fireEvent.click(screen.getByRole('button', { name: /add accepted findings to decision notes/i }));
    expect(onAddToNotes).toHaveBeenCalledWith(
      '- [Risk, high] Contractors are outside MFA. The vendor says contractors use passwords. (Q1 comment: "Contractors sign in with passwords.")',
    );
    expect(screen.getByText('Added to the decision notes.')).toBeTruthy();
  });

  it('reloads the review after a conflict so stale findings stop offering Accept and Reject', async () => {
    let reads = 0;
    mockFetch({
      get: () => ({ body: { review: review({ stale: (reads += 1) > 1 }) } }),
      decide: () => ({ status: 409, body: { error: "The vendor's answers changed after this AI review ran." } }),
    });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Accept finding: / }));
    expect((await screen.findByRole('alert')).textContent).toContain('answers changed');
    expect(await screen.findByRole('button', { name: 'Run again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /finding:/i })).toBeNull();
  });

  it('#437: the reload after a conflict also refreshes whether files will be read', async () => {
    let reads = 0;
    mockFetch({
      get: () => {
        reads += 1;
        return { body: { review: review({ stale: reads > 1 }), filesOn: reads > 1 } };
      },
      decide: () => ({ status: 409, body: { error: "The vendor's answers changed after this AI review ran." } }),
    });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Accept finding: / }));
    expect(await screen.findByRole('button', { name: 'Run again' })).toBeTruthy();
    expect(screen.getByTestId('ai-evidence-review-files-notice')).toHaveTextContent(
      'This sends the vendor’s answers and the text of any clean uploaded PDF files to our AI provider, Google.',
    );
  });

  it('keeps the finding unreviewed and says so when saving the choice fails', async () => {
    mockFetch({
      get: () => ({ body: { review: review() } }),
      decide: () => ({ status: 409, body: { error: 'This AI review was replaced by a newer one. Reload and try again.' } }),
    });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Reject finding: / }));
    expect((await screen.findByRole('alert')).textContent).toContain('replaced by a newer one');
    expect(screen.getByText('AI draft, not reviewed')).toBeTruthy();
  });

  it('says when AI is unavailable or the run fails, without inventing a result', async () => {
    mockFetch({ run: () => ({ status: 503, body: { code: 'manual_review' } }) });
    const first = render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /review answers with ai/i }));
    expect(await screen.findByTestId('ai-evidence-review-unavailable')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /review answers with ai/i })).toBeNull();
    first.unmount();

    mockFetch({ run: () => ({ status: 502, body: { error: 'AI generation failed' } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /review answers with ai/i }));
    expect((await screen.findByRole('alert')).textContent).toContain('AI generation failed');
    expect(screen.queryByTestId('ai-finding-f1')).toBeNull();
  });

  it('says the review method was updated when that is why a review is out of date', async () => {
    mockFetch({ get: () => ({ body: { review: review({ stale: true, staleReason: 'method' }) } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    expect(await screen.findByText(/review method was updated after this review ran/i)).toBeTruthy();
    expect(screen.queryByText(/answers changed/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Run again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /finding:/i })).toBeNull();
    expect(screen.getByText('AI draft, not reviewed (review method updated since)')).toBeTruthy();
  });

  it('still lets findings accepted before a method update go into the decision notes', async () => {
    const old = review({ stale: true, staleReason: 'method' });
    old.findings[0] = { ...old.findings[0], decision: { decision: 'accepted', decidedByName: 'Ada Admin', decidedAt: '', note: '' } };
    mockFetch({ get: () => ({ body: { review: old } }) });
    const onAddToNotes = vi.fn();
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} onAddToNotes={onAddToNotes} />);
    fireEvent.click(await screen.findByRole('button', { name: /add accepted findings to decision notes/i }));
    expect(onAddToNotes).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /finding:/i })).toBeNull();
  });

  it('flags a stale review, offers a new run and no longer lets findings be decided', async () => {
    const stale = review({ stale: true });
    stale.findings.push({
      ...stale.findings[0],
      id: 'f2',
      decision: { decision: 'accepted', decidedByName: 'Ada Admin', decidedAt: '', note: '' },
    });
    mockFetch({ get: () => ({ body: { review: stale } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} onAddToNotes={() => {}} />);
    expect(await screen.findByText(/answers changed after this review ran/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Run again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /finding:/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /add accepted findings/i })).toBeNull();
    expect(screen.getByText('AI draft, not reviewed (answers changed since)')).toBeTruthy();
  });

  it('shows the quote inside the vendor sentence it came from', async () => {
    const r = review();
    r.findings[0].citations[0] = {
      ...r.findings[0].citations[0],
      quote: 'have unencrypted backups anywhere',
      context: 'We do not have unencrypted backups anywhere.',
      contextStart: 10,
    };
    r.findings[0].decision = { decision: 'accepted', decidedByName: 'A', decidedAt: '', note: '' };
    mockFetch({ get: () => ({ body: { review: r } }) });
    const onAddToNotes = vi.fn();
    const view = render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} onAddToNotes={onAddToNotes} />);
    await screen.findByText('Contractors are outside MFA');
    const quote = view.container.querySelector('q')!;
    expect(quote.textContent).toBe('We do not have unencrypted backups anywhere.');
    expect(quote.querySelector('mark')!.textContent).toBe('have unencrypted backups anywhere');
    fireEvent.click(screen.getByRole('button', { name: /add accepted findings/i }));
    expect(onAddToNotes.mock.calls[0][0]).toContain('"We do not have unencrypted backups anywhere."');
  });

  it('is read-only once the assessment is decided', async () => {
    mockFetch({ get: () => ({ body: { review: review({ locked: true }) } }) });
    render(
      <AiEvidenceReviewCard
        assessment={{ ...assessment, decisionOutcome: 'approved' } as StoredAssessment}
        isLocal={false}
        onAddToNotes={() => {}}
      />,
    );
    expect(await screen.findByText('Contractors are outside MFA')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Accept finding: Contractors are outside MFA$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /run again|review answers/i })).toBeNull();
    expect(screen.getByText('Not reviewed before the decision was recorded')).toBeTruthy();
  });

  it('renders nothing for local demos, unanswered assessments and decided ones with no review', async () => {
    mockFetch({});
    const local = render(<AiEvidenceReviewCard assessment={assessment} isLocal />);
    expect(local.container.innerHTML).toBe('');
    expect(calls).toEqual([]);

    const unanswered = render(
      <AiEvidenceReviewCard
        assessment={{ ...assessment, id: 'a2', answers: {}, comments: {} } as StoredAssessment}
        isLocal={false}
      />,
    );
    expect(unanswered.container.innerHTML).toBe('');
    expect(calls).toEqual([]);

    const decided = render(
      <AiEvidenceReviewCard
        assessment={{ ...assessment, id: 'a3', decisionOutcome: 'rejected' } as StoredAssessment}
        isLocal={false}
      />,
    );
    await waitFor(() => expect(calls.length).toBe(1));
    await waitFor(() => expect(decided.container.innerHTML).toBe(''));
  });

  it('still offers a run when the stored review cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    expect(await screen.findByRole('button', { name: /review answers with ai/i })).toBeTruthy();
  });
});

describe('acceptedFindingsAsNotes', () => {
  it('includes accepted findings only and shortens long quotes', () => {
    const r = review();
    const long = 'x'.repeat(400);
    r.findings = [
      { ...r.findings[0], decision: { decision: 'rejected', decidedByName: 'A', decidedAt: '', note: '' } },
      { ...r.findings[0], id: 'f2', decision: null },
      {
        ...r.findings[0],
        id: 'f3',
        type: 'strength',
        severity: 'none',
        title: 'Dated report',
        detail: 'Named auditor.',
        citations: [{ sourceId: 'S1', questionId: 'q1', questionNumber: 1, field: 'answer', quote: long }],
        decision: { decision: 'accepted', decidedByName: 'A', decidedAt: '', note: '' },
      },
    ];
    const text = acceptedFindingsAsNotes(r.findings);
    expect(text.split('\n')).toHaveLength(1);
    expect(text.startsWith('- [Strength] Dated report. Named auditor. (Q1 answer: "')).toBe(true);
    expect(text.length).toBeLessThan(340);
    expect(text).toContain('xxx…"');
    expect(acceptedFindingsAsNotes([])).toBe('');
  });
});

describe('reviews that read uploaded files (#437)', () => {
  const fileFinding = {
    id: 'f2',
    type: 'contradiction' as const,
    severity: 'high' as const,
    title: 'Auditor found late removal of leaver access',
    detail: 'The answer and the report disagree.',
    citations: [
      { sourceId: 'S1', questionId: 'q1', questionNumber: 1, field: 'comment' as const, quote: 'Contractors sign in with passwords.' },
      {
        sourceId: 'F1P3',
        questionId: 'q1',
        questionNumber: 1,
        field: 'file' as const,
        fileName: 'soc2.pdf',
        page: 3,
        quote: 'access was removed after 9 days',
        context: 'For 3 of 25 sampled users, access was removed after 9 days.',
        contextStart: 28,
      },
    ],
    decision: null,
  };
  const withFiles = (overrides: Partial<AiReviewViewModel> = {}) =>
    review({
      promptVersion: 'evidence-review-files-v1',
      coverage: { sourcesReviewed: 1, sourcesOmitted: 0, truncatedFields: 0, filePagesRead: 40, filePagesOmitted: 12 },
      files: [
        { fileId: 'F1', fileName: 'soc2.pdf', questionNumber: 1, status: 'read', pagesRead: 40, pagesTotal: 52 },
        { fileId: 'F2', fileName: 'scan.pdf', questionNumber: 1, status: 'no_text', pagesRead: 0, pagesTotal: 9 },
        { fileId: 'F3', fileName: 'cert.png', questionNumber: 1, status: 'unsupported_type', pagesRead: 0, pagesTotal: 0 },
      ],
      findings: [fileFinding],
      ...overrides,
    });

  it('shows the file and page of a citation, which files were read, and the map to the questions', async () => {
    mockFetch({ get: () => ({ body: { review: withFiles() } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    expect((await screen.findAllByText(/soc2\.pdf, page 3/)).length).toBeGreaterThan(0);
    expect(screen.getByText('access was removed after 9 days')).toBeTruthy();
    const files = screen.getByTestId('ai-review-files').textContent || '';
    expect(files).toContain('first 40 of 52 pages read');
    expect(files).toContain('no text the AI can read');
    expect(files).toContain('only PDF files are read');
    const map = screen.getByTestId('ai-review-file-map').textContent || '';
    expect(map).toContain('Question 1: Conflicts with soc2.pdf, page 3');
    expect(screen.getByText(/uploaded files that passed the malware scan/)).toBeTruthy();
  });

  it('builds map rows only from findings that cite a file and a question, and drops rejected ones', () => {
    const rejected = { ...fileFinding, id: 'f3', decision: { decision: 'rejected' as const, decidedByName: 'A', decidedAt: 'x', note: '' } };
    const fileOnly = { ...fileFinding, id: 'f4', citations: [fileFinding.citations[1]] };
    expect(fileMapRows([fileFinding, rejected, fileOnly, review().findings[0]])).toEqual([
      { questionNumber: 1, label: 'Conflicts with', where: 'soc2.pdf, page 3', findingId: 'f2' },
    ]);
    expect(fileCoverageText({ fileId: 'F1', fileName: 'a', questionNumber: 1, status: 'read', pagesRead: 1, pagesTotal: 1 })).toBe('1 page read');
  });

  it('offers to read the files again only when a file could not be fetched', async () => {
    mockFetch({
      get: () => ({
        body: {
          review: withFiles({
            canRetryFiles: true,
            files: [{ fileId: 'F1', fileName: 'soc2.pdf', questionNumber: 1, status: 'try_again', pagesRead: 0, pagesTotal: 0 }],
          }),
        },
      }),
      run: () => ({ body: { review: withFiles() } }),
    });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Read the files again' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Read the files again' })).toBeNull());
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/ai/assessment-review')).toBe(true);
  });

  it('says files are the reason when a written-only review went out of date because of them', async () => {
    mockFetch({ get: () => ({ body: { review: review({ stale: true, staleReason: 'files' }) } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    expect(await screen.findByText(/uploaded files that can now be read/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Run again' })).toBeTruthy();
  });

  it('writes the file name and page into the decision notes', () => {
    const accepted = { ...fileFinding, decision: { decision: 'accepted' as const, decidedByName: 'A', decidedAt: 'x', note: '' } };
    expect(acceptedFindingsAsNotes([accepted])).toContain(
      'soc2.pdf p. 3: "For 3 of 25 sampled users, access was removed after 9 days."',
    );
  });
});

describe('a review that could not start for a passing reason', () => {
  it('shows the message and keeps the button for a 503 that is not "no AI here"', async () => {
    mockFetch({ run: () => ({ status: 503, body: { error: 'The review could not start just now. Try again in a moment.' } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /review answers with ai/i }));
    expect(await screen.findByText(/could not start just now/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /review answers with ai/i })).toBeTruthy();
    expect(screen.queryByTestId('ai-evidence-review-unavailable')).toBeNull();
  });

  it('still switches to manual review when the server says there is no AI', async () => {
    mockFetch({ run: () => ({ status: 503, body: { error: 'AI review is not available here.', code: 'manual_review' } }) });
    render(<AiEvidenceReviewCard assessment={assessment} isLocal={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /review answers with ai/i }));
    expect(await screen.findByTestId('ai-evidence-review-unavailable')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /review answers with ai/i })).toBeNull();
  });
});
