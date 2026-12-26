import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StandardCheckCard } from '../components/assessments/StandardCheckCard';

vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ ...extra, Authorization: 'Bearer t' }),
}));

type Call = { url: string; method: string; body: any };

const item = (over: Record<string, unknown> = {}) => ({
  id: 'r-mfa',
  text: 'All staff with access to our data use two-step sign-in.',
  verdict: null,
  note: '',
  decidedByName: '',
  decidedAt: '',
  answersChangedSince: false,
  rewordedSinceJudged: false,
  draft: null,
  ...over,
});
const summaryOf = (items: any[]) => ({
  total: items.length,
  met: items.filter((i) => i.verdict === 'met').length,
  notMet: items.filter((i) => i.verdict === 'not_met').length,
  notApplicable: items.filter((i) => i.verdict === 'not_applicable').length,
  open: items.filter((i) => !i.verdict).length,
});
const check = (items: any[], over: Record<string, unknown> = {}) => ({
  locked: false,
  standardVersion: 2,
  hasAnswers: true,
  aiAvailable: false,
  ai: null,
  summary: summaryOf(items),
  items,
  ...over,
});
const TWO = [item(), item({ id: 'r-breach', text: 'We are told about a security incident within 72 hours.' })];

function serve(get: unknown | 404 | null, post?: (call: Call) => { status: number; body: unknown }, afterPostGet?: unknown) {
  const calls: Call[] = [];
  let posted = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method || 'GET';
      const call = { url, method, body: init.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      if (method === 'GET') {
        if (get === 404) return { ok: false, status: 404, json: async () => ({ error: 'Not found.' }) };
        return { ok: true, status: 200, json: async () => ({ check: posted && afterPostGet ? afterPostGet : get }) };
      }
      posted = true;
      const answer = post ? post(call) : { status: 200, body: {} };
      return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
    }),
  );
  return calls;
}

describe('#436 B11: "Your vendor standard" on the review screen', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders nothing where the feature is off, where there is no standard, and for a local demo assessment', async () => {
    for (const get of [404, null, check([])] as const) {
      const calls = serve(get);
      const { container, unmount } = render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
      await waitFor(() => expect(calls).toHaveLength(1));
      await Promise.resolve();
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    const calls = serve(check(TWO));
    const { container } = render(<StandardCheckCard assessmentId="a1" isLocal hasAnswers />);
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
    expect(calls).toHaveLength(0);
  });

  it('asks the server nothing while the vendor has answered nothing', async () => {
    const calls = serve(check(TWO));
    const { container } = render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers={false} />);
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
    expect(calls).toHaveLength(0);
  });

  it('the reviewer marks a requirement; the request names the requirement and the version on screen', async () => {
    const calls = serve(check(TWO), (call) => ({
      status: 200,
      body: { check: check([item({ verdict: call.body.verdict, decidedByName: 'Mo Member', decidedAt: '2026-12-26T10:00:00.000Z' }), TWO[1]]) },
    }));
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    expect(await screen.findByTestId('standard-check-summary')).toHaveTextContent('None of the 2 requirements judged yet.');
    const first = screen.getAllByTestId('standard-check-item')[0];
    fireEvent.click(within(first).getByRole('button', { name: 'Not met' }));
    await waitFor(() => expect(screen.getByTestId('standard-check-summary')).toHaveTextContent('1 of 2 requirements judged: 0 met, 1 not met, 1 not judged yet.'));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/ai/standard-check-verdict');
    expect(post.body).toEqual({ assessmentId: 'a1', requirementId: 'r-mfa', standardVersion: 2, verdict: 'not_met', note: '' });
    expect(within(screen.getAllByTestId('standard-check-item')[0]).getByRole('button', { name: 'Not met' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Marked by Mo Member/)).toBeInTheDocument();
  });

  it('pressing the chosen verdict again withdraws it, and a reason can be added', async () => {
    const judged = [item({ verdict: 'not_met', decidedByName: 'Mo Member' }), TWO[1]];
    const calls = serve(check(judged), (call) => ({
      status: 200,
      body: { check: check(call.body.verdict === 'clear' ? TWO : [item({ verdict: 'not_met', note: call.body.note, decidedByName: 'Mo Member' }), TWO[1]]) },
    }));
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a reason' }));
    fireEvent.change(screen.getByLabelText('Reason for requirement 1'), { target: { value: '  Contractors are not covered.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save reason' }));
    await screen.findByText(/Marked by Mo Member: Contractors are not covered\./);
    expect(calls[1].body).toMatchObject({ verdict: 'not_met', note: 'Contractors are not covered.' });

    fireEvent.click(within(screen.getAllByTestId('standard-check-item')[0]).getByRole('button', { name: 'Not met' }));
    await waitFor(() => expect(screen.getByTestId('standard-check-summary')).toHaveTextContent('None of the 2'));
    expect(calls[2].body).toEqual({ assessmentId: 'a1', requirementId: 'r-mfa', standardVersion: 2, verdict: 'clear' });
  });

  it('shows an AI draft as a draft with the vendor’s words marked, and it presses no button', async () => {
    const drafted = [
      item({
        draft: {
          reading: 'conflicts',
          detail: 'The vendor says contractors do not use two-step sign-in.',
          citations: [{ questionId: 'q1', questionNumber: 1, field: 'comment', quote: 'Contractors sign in with a password only', context: 'Contractors sign in with a password only.', contextStart: 0 }],
        },
      }),
      item({ id: 'r-breach', text: 'We are told about a security incident within 72 hours.', draft: { reading: 'not_addressed', detail: 'The AI found nothing.', citations: [] } }),
    ];
    serve(check(drafted, { aiAvailable: true, ai: { createdAt: '2026-12-26T10:00:00.000Z', createdByName: 'Mo', model: 'gemini-test', stale: false, sourcesReviewed: 2, sourcesOmitted: 0 } }));
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    const drafts = await screen.findAllByTestId('standard-check-draft');
    expect(drafts[0]).toHaveTextContent('AI draft, not a verdict');
    expect(drafts[0]).toHaveTextContent('The vendor’s answers speak against this');
    expect(drafts[0].querySelector('mark')).toHaveTextContent('Contractors sign in with a password only');
    expect(drafts[1]).toHaveTextContent('Not covered by the vendor’s answers');
    expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
    // Drafts are current: no second paid run is offered.
    expect(screen.queryByRole('button', { name: /Ask the AI/ })).toBeNull();
  });

  it('offers the AI only where it is on, says what is sent, and stays usable when the AI is gone', async () => {
    const calls = serve(check(TWO, { aiAvailable: true }), () => ({ status: 503, body: { error: 'AI is not available here.', code: 'manual_review' } }));
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    const button = await screen.findByRole('button', { name: 'Ask the AI for a first reading' });
    expect(screen.getByTestId('standard-check-ai-notice')).toHaveTextContent('sends your requirements and the vendor’s written answers to our AI provider, Google');
    fireEvent.click(button);
    await screen.findByText('The AI is not available right now. You can still mark each requirement yourself.');
    expect(calls[1]).toMatchObject({ url: '/api/ai/standard-check', body: { assessmentId: 'a1' } });
    expect(screen.queryByRole('button', { name: /Ask the AI/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Met' })).toHaveLength(2);
  });

  it('after a refusal because the standard changed, shows the reason and the current requirements', async () => {
    const newer = check([item({ id: 'r-new', text: 'A newer requirement replaced the old ones.' })], { standardVersion: 3 });
    serve(check(TWO), () => ({ status: 409, body: { error: 'Your vendor standard was changed. Reload to see the current requirements.' } }), newer);
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Met' }))[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Your vendor standard was changed.');
    expect(await screen.findByText('A newer requirement replaced the old ones.')).toBeInTheDocument();
  });

  it('a decided assessment is a closed record: no buttons, the verdicts as they were', async () => {
    const closed = [item({ verdict: 'met', decidedByName: 'Mo Member' }), TWO[1]];
    serve(check(closed, { locked: true }));
    const onAdd = vi.fn();
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers onAddToNotes={onAdd} />);
    await screen.findByText(/as it stood when this vendor was last judged/);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Not judged')).toBeInTheDocument();
  });

  it('adds the reviewer’s verdicts, never AI drafts, to the decision notes', async () => {
    const judged = [
      item({ verdict: 'met' }),
      item({ id: 'r-breach', text: 'We are told about a security incident within 72 hours.', verdict: 'not_met', note: 'five business days', draft: { reading: 'supports', detail: 'AI wording that must not be copied.', citations: [] } }),
    ];
    serve(check(judged));
    const onAdd = vi.fn();
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers onAddToNotes={onAdd} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add the result to the decision notes' }));
    expect(onAdd).toHaveBeenCalledWith(
      'Our vendor standard (version 2): 2 of 2 requirements judged: 1 met, 1 not met.\n- Not met: We are told about a security incident within 72 hours. (five business days)',
      '',
    );
  });

  it('says so and offers a retry when the check cannot be loaded, instead of vanishing', async () => {
    let fail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        fail
          ? { ok: false, status: 429, json: async () => ({ error: 'Too many requests, please slow down.' }) }
          : { ok: true, status: 200, json: async () => ({ check: check(TWO) }) },
      ),
    );
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(TWO[0].text)).toBeInTheDocument();
    expect(screen.queryByTestId('standard-check-load-failed')).toBeNull();
  });

  it('a different verdict starts without the old reason, and every row waits while one is saved', async () => {
    const judged = [item({ verdict: 'not_met', note: 'contractors' }), TWO[1]];
    let release: (v: unknown) => void = () => undefined;
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method || 'GET';
        calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
        if (method === 'GET') return { ok: true, status: 200, json: async () => ({ check: check(judged) }) };
        await new Promise((resolve) => (release = resolve));
        return { ok: true, status: 200, json: async () => ({ check: check([item({ verdict: 'met' }), TWO[1]]) }) };
      }),
    );
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    const met = await screen.findAllByRole('button', { name: 'Met' });
    fireEvent.click(met[0]);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ requirementId: 'r-mfa', verdict: 'met', note: '' });
    for (const button of screen.getAllByRole('button', { name: 'Met' })) expect(button).toBeDisabled();
    release(undefined);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Met' })[1]).not.toBeDisabled());
  });

  it('lets the reviewer confirm a verdict after the vendor changed the answers', async () => {
    const changed = [item({ verdict: 'not_met', note: 'contractors', answersChangedSince: true }), TWO[1]];
    const calls = serve(check(changed), () => ({ status: 200, body: { check: check([item({ verdict: 'not_met', note: 'contractors' }), TWO[1]]) } }));
    render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'It still holds' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'It still holds' })).toBeNull());
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ requirementId: 'r-mfa', verdict: 'not_met', note: 'contractors' });
  });

  it('starts clean for another assessment: no leftover error, and buttons are not left waiting', async () => {
    let post = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if ((init.method || 'GET') === 'GET') {
          const other = String(url).includes('a2');
          return { ok: true, status: 200, json: async () => ({ check: check(other ? [item({ id: 'r-other', text: 'Another vendor, same standard.' })] : TWO) }) };
        }
        post += 1;
        // The first assessment's save never answers.
        return new Promise(() => undefined);
      }),
    );
    const { rerender } = render(<StandardCheckCard assessmentId="a1" isLocal={false} hasAnswers />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Met' }))[0]);
    await waitFor(() => expect(post).toBe(1));
    expect(screen.getAllByRole('button', { name: 'Met' })[1]).toBeDisabled();
    rerender(<StandardCheckCard assessmentId="a2" isLocal={false} hasAnswers />);
    expect(await screen.findByText('Another vendor, same standard.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Met' })).not.toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
