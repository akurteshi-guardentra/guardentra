import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomQuestionnairesCard } from '../components/CustomQuestionnairesCard';

const authState = vi.hoisted(() => ({
  profile: { organizationId: 'org-synthetic', role: 'admin' } as { organizationId?: string; role?: string },
}));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: authState.profile, loading: false }),
}));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ ...extra, Authorization: 'Bearer t' }),
}));

type Call = { url: string; method: string; body: any };
const view = (over: Record<string, unknown> = {}) => ({
  available: true,
  plan: { allowed: true, feature: 'customQuestionnaires', label: 'Custom questionnaires', tier: 'professional', requiredPlanId: 'professional', requiredPlanName: 'Professional' },
  canEdit: true,
  version: 2,
  updatedAt: '2026-12-20T09:00:00.000Z',
  updatedByName: 'Ada Admin',
  questionnaires: [
    {
      id: 'cq_cloud',
      name: 'Cloud providers',
      questions: [
        { id: 'x1', text: 'Do you have cyber insurance?', type: 'yesno', options: [], category: 'Company Profile' },
        { id: 'x2', text: 'Where is our data stored?', type: 'single_choice', options: ['EU', 'US'], category: 'Data Protection' },
      ],
    },
  ],
  ...over,
});

function serve(get: unknown | 'fail', post?: (body: any) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (method === 'GET') {
        if (get === 'fail') return { ok: false, status: 500, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => get };
      }
      const answer = post ? post(body) : { status: 200, body: {} };
      return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
    }),
  );
  return calls;
}

describe('#528: Settings card "Your own questionnaires"', () => {
  beforeEach(() => {
    authState.profile = { organizationId: 'org-synthetic', role: 'admin' };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows nothing where the feature is off, and nothing when it cannot be loaded', async () => {
    for (const get of [view({ available: false, questionnaires: [], version: 0 }), 'fail'] as const) {
      const calls = serve(get);
      const { container, unmount } = render(<CustomQuestionnairesCard />);
      await waitFor(() => expect(calls).toHaveLength(1));
      await Promise.resolve();
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('an administrator rewords a question and adds one; the save carries stored ids and the version seen', async () => {
    const calls = serve(view(), (body) => ({
      status: 200,
      body: { changed: true, questionnaires: view({ version: 3, questionnaires: body.questionnaires.map((q: any) => ({ ...q, id: q.id || 'new' })) }) },
    }));
    render(<CustomQuestionnairesCard />);
    const save = await screen.findByRole('button', { name: 'Save questionnaires' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /^Cloud providers/ }));
    fireEvent.change(screen.getByLabelText('Question 1 of Cloud providers'), {
      target: { value: 'Do you have cyber insurance for our data?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add a question' }));
    fireEvent.change(screen.getByLabelText('Question 3 of Cloud providers'), {
      target: { value: 'Do you screen new staff?' },
    });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ url: '/api/org/questionnaires', method: 'POST' });
    expect(calls[1].body).toEqual({
      expectedVersion: 2,
      questionnaires: [
        {
          id: 'cq_cloud',
          name: 'Cloud providers',
          questions: [
            { id: 'x1', text: 'Do you have cyber insurance for our data?', type: 'yesno', options: [], category: 'Company Profile' },
            { id: 'x2', text: 'Where is our data stored?', type: 'single_choice', options: ['EU', 'US'], category: 'Data Protection' },
            { text: 'Do you screen new staff?', type: 'yesno', options: [], category: 'Company Profile' },
          ],
        },
      ],
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.');
  });

  it('shows the server’s reason when a save is refused, and the newer list when someone else saved first', async () => {
    const newer = view({ version: 5, questionnaires: [{ id: 'cq_other', name: 'Saved by a colleague', questions: [{ id: 'y', text: 'Do you test your backups?', type: 'yesno', options: [], category: 'Business Continuity' }] }] });
    let answer: { status: number; body: unknown } = { status: 400, body: { error: 'Question 1 of "Cloud providers" is too short for a vendor to answer. Write a full question.' } };
    serve(view(), () => answer);
    render(<CustomQuestionnairesCard />);
    fireEvent.click(await screen.findByRole('button', { name: /^Cloud providers/ }));
    fireEvent.change(screen.getByLabelText('Question 1 of Cloud providers'), { target: { value: 'Short?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save questionnaires' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('is too short');

    answer = { status: 409, body: { error: 'Someone else changed the questionnaires while you were editing.', code: 'conflict', questionnaires: newer } };
    fireEvent.click(screen.getByRole('button', { name: 'Save questionnaires' }));
    expect(await screen.findByText('Saved by a colleague')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Someone else changed');
  });

  it('a member reads the questions and cannot change them', async () => {
    serve(view({ canEdit: false }));
    render(<CustomQuestionnairesCard />);
    fireEvent.click(await screen.findByRole('button', { name: /^Cloud providers/ }));
    expect(screen.getByText('Where is our data stored?')).toBeInTheDocument();
    expect(screen.getByText('Data Protection · EU / US')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save questionnaires' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Only organization admins can change the questionnaires.')).toBeInTheDocument();
  });

  it('a workspace below the Professional plan sees which plan has it, and no editor', async () => {
    serve(
      view({
        plan: { allowed: false, feature: 'customQuestionnaires', label: 'Custom questionnaires', tier: 'free', requiredPlanId: 'professional', requiredPlanName: 'Professional' },
        canEdit: false,
        version: 0,
        questionnaires: [],
      }),
    );
    render(
      <MemoryRouter>
        <CustomQuestionnairesCard />
      </MemoryRouter>,
    );
    const notice = await screen.findByTestId('plan-feature-notice');
    expect(notice.textContent).toContain('Custom questionnaires is part of the Professional plan.');
    expect(screen.getByRole('link', { name: 'See plans' }).getAttribute('href')).toBe('/pricing');
    expect(screen.queryByRole('button', { name: 'Add a questionnaire' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save questionnaires' })).toBeNull();
  });
});
