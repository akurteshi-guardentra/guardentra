import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AuditReadiness } from '../pages/AuditReadiness';
import { AuthProvider } from '../lib/AuthContext';
import { buildQuestionsForPackIds, currentPackDisplayNames } from '../lib/vendor/frameworkPacks';
import { packForDisplayName } from '../lib/auditReadiness/readinessEngine';
import * as firestore from 'firebase/firestore';

const NYDFS = 'NYDFS Part 500';

function renderAuditLab() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <AuditReadiness />
      </AuthProvider>
    </MemoryRouter>
  );
}

// These mocks are shared by every test in the file. Start each test with an empty call
// history so an assertion never counts calls made by a test that happened to run first
// (found by the flaky check: this file failed when run in shuffled order).
beforeEach(() => {
  (global.fetch as ReturnType<typeof vi.fn>).mockClear();
  (firestore.addDoc as ReturnType<typeof vi.fn>).mockClear();
  (firestore.updateDoc as ReturnType<typeof vi.fn>).mockClear();
});

describe('Audit Lab empty-compliance selection (Issue #26 / C-041)', () => {
  it('cannot select or persist NYDFS Part 500 when the tenant has no compliance rows', async () => {
    const shipped = currentPackDisplayNames();
    expect(shipped.length).toBeGreaterThan(0);
    expect(shipped).not.toContain(NYDFS);

    renderAuditLab();

    expect(await screen.findByText(/Audit Lab/i)).toBeInTheDocument();

    const selector = await screen.findByRole('combobox');
    await waitFor(() => {
      expect(currentPackDisplayNames()).toContain(selector.getAttribute('data-value'));
    });

    const selected = selector.getAttribute('data-value');
    expect(selected).not.toBe(NYDFS);
    // Open the list so the options exist, then check NYDFS is not offered.
    fireEvent.click(selector);
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
    expect(screen.queryByRole('option', { name: NYDFS })).not.toBeInTheDocument();
    expect(screen.getByText(/These are the Guardentra assessment packs/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Start Readiness Scan/i }));

    await waitFor(() => {
      expect(firestore.addDoc).toHaveBeenCalled();
    });

    // No vendors: the report is computed locally and AI notes are not requested.
    const generateCalls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([input]) => String(typeof input === 'string' ? input : input?.url || '').includes('/api/ai/generate')
    );
    expect(generateCalls.length).toBe(0);

    const addPayload = (firestore.addDoc as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1] as {
      framework?: string;
    };
    expect(shipped).toContain(addPayload.framework);
    expect(addPayload.framework).not.toBe(NYDFS);
  });
});

describe('Audit Lab scan uses vendor assessments (Dec 2026)', () => {
  it('scores from submitted answers, asks AI only for notes and saves an assessment-based report', async () => {
    const pack = packForDisplayName(currentPackDisplayNames()[0])!;
    const questions = buildQuestionsForPackIds([pack.packId]);
    const answers = Object.fromEntries(questions.map((q) => [q.id, 'Yes']));
    const snap = (rows: { id: string; data: Record<string, unknown> }[]) => ({
      docs: rows.map((r) => ({ id: r.id, data: () => r.data })),
      size: rows.length,
      empty: rows.length === 0,
    });
    (firestore.collection as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (_db: unknown, name: string) => ({ collectionName: name })
    );
    (firestore.query as unknown as ReturnType<typeof vi.fn>).mockImplementation((ref: unknown) => ref);
    const getDocs = firestore.getDocs as ReturnType<typeof vi.fn>;
    getDocs.mockImplementation((q: unknown) => {
      const text = JSON.stringify(q) || '';
      if (text.includes('vendors')) {
        return Promise.resolve(snap([{ id: 'v1', data: { name: 'Acme', status: 'Active', criticality: 'High' } }]));
      }
      if (text.includes('assessments')) {
        return Promise.resolve(
          snap([
            {
              id: 'a1',
              data: {
                vendorId: 'v1',
                frameworks: [pack.frameworkId],
                status: 'Completed',
                decisionOutcome: 'approved',
                createdAt: '2026-12-01T00:00:00Z',
                questions,
                answers,
              },
            },
          ])
        );
      }
      if (text.includes('remediations')) return Promise.reject(new Error('missing index'));
      if (text.includes('compliance')) {
        return Promise.resolve(snap([{ id: 'c1', data: { name: currentPackDisplayNames()[0] } }]));
      }
      return Promise.resolve(snap([]));
    });
    (firestore.addDoc as ReturnType<typeof vi.fn>).mockClear();
    (firestore.updateDoc as ReturnType<typeof vi.fn>).mockClear();

    renderAuditLab();
    fireEvent.click(await screen.findByRole('button', { name: /Start Readiness Scan/i }));
    await waitFor(() => expect(firestore.addDoc).toHaveBeenCalled());

    const generateCalls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([input]) => String(typeof input === 'string' ? input : input?.url || '').includes('/api/ai/generate')
    );
    expect(generateCalls.length).toBeGreaterThan(0);
    const body = JSON.parse(String(generateCalls.at(-1)![1]?.body || '{}'));
    expect(body.prompt).toMatch(/are final/);
    expect(body.prompt).not.toMatch(/NYDFS Part 500/);

    const saved = (firestore.addDoc as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1] as Record<string, any>;
    expect(saved.source).toBe('assessments');
    expect(saved.metrics.assessedVendors).toBe(1);
    expect(saved.coveragePercent).toBe(100);
    expect(saved.readinessScore).toBeGreaterThanOrEqual(85);
    expect(JSON.stringify(saved)).not.toContain('undefined');
    // A failed optional read is reported, not fatal.
    expect(await screen.findByText(/without remediation tickets/i)).toBeInTheDocument();
    // A partial report is marked as such and never moves the compliance status.
    expect(saved.partialSources).toEqual(['remediation tickets']);
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    getDocs.mockImplementation(() => Promise.resolve({ docs: [], size: 0, empty: true }));
    (firestore.collection as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
    (firestore.query as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
  });
});

describe('Audit Lab compliance sync guard (review of #315)', () => {
  it('does not offer non-pack names and does not overwrite a compliance row when nothing was measured', async () => {
    const onSnapshot = firestore.onSnapshot as unknown as ReturnType<typeof vi.fn>;
    const original = onSnapshot.getMockImplementation() as (...args: unknown[]) => unknown;
    const rows = [
      { id: 'c1', data: () => ({ name: 'SOC 2 Type II', organizationId: 'org' }) },
      { id: 'c2', data: () => ({ name: currentPackDisplayNames()[0], organizationId: 'org' }) },
    ];
    (firestore.collection as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (_db: unknown, name: string) => ({ collectionName: name })
    );
    (firestore.query as unknown as ReturnType<typeof vi.fn>).mockImplementation((ref: unknown) => ref);
    (firestore.getDocs as ReturnType<typeof vi.fn>).mockImplementation((q: { collectionName?: string }) =>
      Promise.resolve(
        q?.collectionName === 'compliance'
          ? { docs: rows, size: 2, empty: false }
          : { docs: [], size: 0, empty: true }
      )
    );
    onSnapshot.mockImplementation((ref: { collectionName?: string }, a: unknown, b: unknown) => {
      if (ref?.collectionName === 'compliance') {
        const cb = (typeof a === 'function' ? a : b) as (s: unknown) => void;
        cb({ docs: rows, size: 2, forEach: (fn: (d: unknown) => void) => rows.forEach(fn) });
        return vi.fn();
      }
      return original(ref, a, b);
    });
    (firestore.updateDoc as ReturnType<typeof vi.fn>).mockClear();
    (firestore.addDoc as ReturnType<typeof vi.fn>).mockClear();

    renderAuditLab();
    await waitFor(() =>
      expect(screen.getByTestId('audit-lab-framework-note')).not.toHaveAttribute('data-compliance-rows', '0')
    );
    expect(screen.queryByRole('option', { name: 'SOC 2 Type II' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /Start Readiness Scan/i }));
    await waitFor(() => expect(firestore.addDoc).toHaveBeenCalled());
    expect(firestore.updateDoc).not.toHaveBeenCalled(); // no vendors -> nothing measured

    onSnapshot.mockImplementation(original);
    (firestore.getDocs as ReturnType<typeof vi.fn>).mockImplementation(() =>
      Promise.resolve({ docs: [], size: 0, empty: true })
    );
    (firestore.collection as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
    (firestore.query as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => undefined);
  });
});

describe('Audit Lab compliance sync when no control was measured', () => {
  let restore: () => void = () => undefined;
  afterEach(() => restore());

  /** One active vendor with one submitted assessment that holds `pick(questions)`. */
  async function scanWith(pick: 'controls' | 'no controls') {
    const framework = currentPackDisplayNames()[0];
    const pack = packForDisplayName(framework)!;
    const all = buildQuestionsForPackIds([pack.packId]);
    const questions =
      pick === 'controls' ? all.filter((q) => q.type === 'yesno') : [{ ...all[0], id: 'profile-1', controlKey: 'profile-1', type: 'single' }];
    const answers = Object.fromEntries(questions.map((q) => [q.id, 'Yes']));
    const data: Record<string, { id: string; data: () => unknown }[]> = {
      compliance: [{ id: 'c1', data: () => ({ name: framework, organizationId: 'org' }) }],
      vendors: [{ id: 'v1', data: () => ({ name: 'Acme', status: 'Active' }) }],
      assessments: [
        {
          id: 'a1',
          data: () => ({
            vendorId: 'v1', frameworks: [pack.frameworkId], status: 'Completed', decisionOutcome: 'approved',
            createdAt: '2026-11-01T00:00:00Z', completedAt: '2026-11-10T00:00:00Z', questions, answers,
          }),
        },
      ],
    };
    const onSnapshot = firestore.onSnapshot as unknown as ReturnType<typeof vi.fn>;
    const collectionMock = firestore.collection as unknown as ReturnType<typeof vi.fn>;
    const queryMock = firestore.query as unknown as ReturnType<typeof vi.fn>;
    const getDocs = firestore.getDocs as ReturnType<typeof vi.fn>;
    const original = onSnapshot.getMockImplementation() as (...args: unknown[]) => unknown;
    const originals = [collectionMock.getMockImplementation(), queryMock.getMockImplementation(), getDocs.getMockImplementation()];
    collectionMock.mockImplementation((_db: unknown, name: string) => ({ collectionName: name }));
    queryMock.mockImplementation((ref: unknown) => ref);
    getDocs.mockImplementation((q: { collectionName?: string }) => {
      const docs = data[q?.collectionName || ''] || [];
      return Promise.resolve({ docs, size: docs.length, empty: docs.length === 0 });
    });
    onSnapshot.mockImplementation((ref: { collectionName?: string }, x: unknown, y: unknown) => {
      if (ref?.collectionName === 'compliance') {
        const cb = (typeof x === 'function' ? x : y) as (snap: unknown) => void;
        cb({ docs: data.compliance, size: 1, forEach: (fn: (d: unknown) => void) => data.compliance.forEach(fn) });
        return vi.fn();
      }
      return original(ref, x, y);
    });
    restore = () => {
      onSnapshot.mockImplementation(original);
      collectionMock.mockImplementation(originals[0] ?? (() => undefined));
      queryMock.mockImplementation(originals[1] ?? (() => undefined));
      getDocs.mockImplementation(originals[2] ?? (() => Promise.resolve({ docs: [], size: 0, empty: true })));
      restore = () => undefined;
    };
    renderAuditLab();
    await waitFor(() =>
      expect(screen.getByTestId('audit-lab-framework-note')).not.toHaveAttribute('data-compliance-rows', '0')
    );
    fireEvent.click(await screen.findByRole('button', { name: /Start Readiness Scan/i }));
    await waitFor(() => expect(firestore.addDoc).toHaveBeenCalled());
    return (firestore.addDoc as ReturnType<typeof vi.fn>).mock.calls[0][1] as {
      readinessScore: number; status: string; metrics: { notAskedControls: number; totalControls: number };
    };
  }

  it('saves a capped, not-Ready report and leaves the compliance row alone', async () => {
    const saved = await scanWith('no controls');
    expect(saved.metrics.notAskedControls).toBe(saved.metrics.totalControls);
    expect(saved.readinessScore).toBe(84);
    expect(saved.status).toBe('Near Ready');
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(await screen.findByText(/Compliance status was not updated because no submitted questionnaire/)).toBeInTheDocument();
  });

  it('still updates the compliance row when controls were measured', async () => {
    const saved = await scanWith('controls');
    expect(saved.metrics.notAskedControls).toBe(0);
    await waitFor(() => expect(firestore.updateDoc).toHaveBeenCalledTimes(1));
    expect((firestore.updateDoc as ReturnType<typeof vi.fn>).mock.calls[0][1]).toMatchObject({ progress: 100, status: 'Compliant' });
  });
});

describe('Audit Lab report with nothing measured (Dec 2026 walk)', () => {
  let restore: () => void = () => undefined;
  afterEach(() => restore());

  function showReport(
    metrics: Record<string, unknown> | undefined,
    controlCoverage: Record<string, unknown>[],
    source: string | undefined = 'assessments',
    bare = false
  ) {
    const onSnapshot = firestore.onSnapshot as unknown as ReturnType<typeof vi.fn>;
    const original = onSnapshot.getMockImplementation() as (...args: unknown[]) => unknown;
    const collectionMock = firestore.collection as unknown as ReturnType<typeof vi.fn>;
    const queryMock = firestore.query as unknown as ReturnType<typeof vi.fn>;
    const originalCollection = collectionMock.getMockImplementation();
    const originalQuery = queryMock.getMockImplementation();
    const docs = [
      {
        id: 'r1',
        data: () => (bare ? { source, readinessScore: 40 } : {
          framework: 'SOC 2',
          source,
          readinessScore: 28,
          coveragePercent: 0,
          status: 'Not Ready',
          createdAt: '2026-12-20T10:00:00Z',
          redFlags: [],
          recommendations: [],
          auditorOpinion: 'summary',
          metrics,
          controlCoverage,
        }),
      },
    ];
    (firestore.collection as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (_db: unknown, name: string) => ({ collectionName: name })
    );
    (firestore.query as unknown as ReturnType<typeof vi.fn>).mockImplementation((ref: unknown) => ref);
    onSnapshot.mockImplementation((ref: { collectionName?: string }, a: unknown, b: unknown) => {
      if (ref?.collectionName === 'audit_readiness') {
        const cb = (typeof a === 'function' ? a : b) as (s: unknown) => void;
        cb({ docs, size: 1, forEach: (fn: (d: unknown) => void) => docs.forEach(fn) });
        return vi.fn();
      }
      return original(ref, a, b);
    });
    restore = () => {
      onSnapshot.mockImplementation(original);
      collectionMock.mockImplementation(originalCollection ?? (() => undefined));
      queryMock.mockImplementation(originalQuery ?? (() => undefined));
      restore = () => undefined;
    };
    renderAuditLab();
  }
  const base = {
    activeVendors: 2, assessedVendors: 1, criticalUnassessed: 0, pendingDecisions: 0, overdueAssessments: 0,
    overdueReviews: 0, openRemediations: 0, overdueRemediations: 0, vendorCoveragePercent: 50, hygienePercent: 100,
    partialControls: 0, gapControls: 0,
  };
  const notAsked = (id: string) => ({ id, name: `Control ${id}`, status: 'Not asked', evidenceHint: 'x', category: 'Access Control' });

  it('explains that control coverage is left out of the score when the report was scored that way', async () => {
    showReport(
      { ...base, totalControls: 2, notAskedControls: 2, metControls: 0, scoreWeights: { controls: 0, vendors: 0.6, hygiene: 0.4 } },
      [notAsked('a'), notAsked('b')]
    );
    const strip = await screen.findByTestId('readiness-metrics');
    expect(strip.textContent).toMatch(/control coverage is not measured yet and is left out, so it is 60% vendors assessed \(50%, Critical\/High\s+count double\) \+ 40% follow-up hygiene/);
    expect(strip.textContent).not.toMatch(/50% control coverage/);
    expect(screen.getByTestId('score-controls-not-measured')).toHaveTextContent('Controls not measured yet');
    // The number stays written out; the ring around it is left empty.
    const score = screen.getByTestId('audit-readiness-score');
    expect(score.textContent).toMatch(/^\d+%$/);
    expect(score.closest('[data-ring-percent]')).toHaveAttribute('data-ring-percent', '');
  });

  it('keeps the old 50/30/20 wording for a report saved before the score change', async () => {
    showReport(
      { ...base, totalControls: 2, notAskedControls: 2, metControls: 0 },
      [notAsked('a'), notAsked('b')]
    );
    const strip = await screen.findByTestId('readiness-metrics');
    expect(strip.textContent).toMatch(/50% control coverage \+\s+30% vendors assessed/);
  });

  it('offers a labelled scan button and explains an older report that has no details', async () => {
    showReport({ ...base, totalControls: 2, notAskedControls: 2, metControls: 0 }, []);
    // The scan button says what it does (it used to be an icon with no text).
    expect(await screen.findByRole('button', { name: 'Run a new readiness scan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reports' })).toBeInTheDocument();
    // This report is assessment-based, so no "older estimate" notice.
    expect(screen.queryByTestId('older-report-notice')).not.toBeInTheDocument();
    expect(screen.getByText('No red flags in this report.')).toBeInTheDocument();
    expect(screen.getByText('No recommended actions in this report.')).toBeInTheDocument();
  });

  it('shows a bare older report without empty pills, dates or notes', async () => {
    showReport(undefined, [], 'ai', true);
    expect(await screen.findByTestId('older-report-notice')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Readiness Report' })).toBeInTheDocument();
    expect(screen.getByText('Undated report')).toBeInTheDocument();
    expect(screen.getAllByText('Older estimate').length).toBe(2); // framework label + status
    expect(screen.queryByText('Readiness notes')).not.toBeInTheDocument();
    expect(screen.queryByText('Not Ready')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Run a new .+ scan now$/ })).toBeInTheDocument();
  });

  it('tells the user an older AI estimate has no details and offers a new scan', async () => {
    showReport(undefined, [], 'ai');
    const notice = await screen.findByTestId('older-report-notice');
    expect(notice).toHaveTextContent(/older estimate that was not calculated from your vendor assessments/);
    expect(screen.getByRole('button', { name: /^Run a new .+ scan now$/ })).toBeInTheDocument();
    expect(screen.queryByTestId('readiness-metrics')).not.toBeInTheDocument();
  });

  it('says "Not measured yet" instead of 0% and folds never-asked controls into one list', async () => {
    showReport(
      { ...base, totalControls: 2, notAskedControls: 2, metControls: 0 },
      [notAsked('a'), notAsked('b')]
    );
    expect(await screen.findByText('Not measured yet')).toBeInTheDocument();
    expect(screen.getByText(/coverage cannot be measured/i)).toBeInTheDocument();
    expect(screen.getByText(/2 controls were not in any submitted questionnaire/i)).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
    // Nothing measured is not "good": the tile is a dash and not green.
    const tile = screen.getByText('—', { selector: 'p' });
    expect(tile.className).not.toMatch(/emerald/);
  });

  it('keeps the percentage and counts met controls out of the measured ones', async () => {
    showReport(
      { ...base, totalControls: 3, notAskedControls: 1, metControls: 2 },
      [
        { id: 'm1', name: 'Control m1', status: 'Met', evidenceHint: 'Met by 1 vendor.', category: 'Access Control' },
        { id: 'm2', name: 'Control m2', status: 'Met', evidenceHint: 'Met by 1 vendor.', category: 'Access Control' },
        notAsked('c'),
      ]
    );
    expect(await screen.findByText('2/2')).toBeInTheDocument();
    expect(screen.queryByText('Not measured yet')).not.toBeInTheDocument();
    expect(screen.getByText(/1 control was not in any submitted questionnaire/i)).toBeInTheDocument();
  });

  it('renders an older assessment-based report without notAskedControls as before', async () => {
    showReport(
      { ...base, assessedVendors: 2, totalControls: 2, metControls: 1, gapControls: 1 },
      [
        { id: 'm1', name: 'Control m1', status: 'Met', evidenceHint: 'ok', category: 'Access Control' },
        { id: 'g1', name: 'Control g1', status: 'Gap', evidenceHint: 'no', category: 'Access Control' },
      ]
    );
    expect(await screen.findByText('1/2')).toBeInTheDocument();
    expect(screen.queryByText('Not measured yet')).not.toBeInTheDocument();
    expect(screen.queryByText(/not in any submitted questionnaire/i)).not.toBeInTheDocument();
  });
});
