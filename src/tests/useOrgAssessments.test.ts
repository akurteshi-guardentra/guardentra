/**
 * The assessments half of Sprint 3a's fallback (docs/KNOWN_ISSUES.md #5).
 *
 * useOrgAssessments shares the state machine with useOrgVendors — covered in
 * useOrgVendors.test.ts — but differs in one way that carries its own risk: instead of
 * replacing state with the cloud snapshot, it *merges* any still-local rows into it:
 *
 *   const merged = [...rows, ...local.filter((l) => !cloudIds.has(l.id))];
 *
 * That merge is what keeps a create visible when promotion partially fails, and it is
 * also exactly where a duplicate would appear if promotion succeeded but the local copy
 * were not cleared. Both directions are pinned down below.
 */
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

let onNext: ((snap: unknown) => void) | null = null;
let onError: ((err: unknown) => void) | null = null;
let reviewNext: ((snap: unknown) => void) | null = null;
let reviewError: ((err: unknown) => void) | null = null;
let listenCount = 0;
let addDocShouldFail = false;
const addedDocs: Record<string, unknown>[] = [];

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
  collection: vi.fn((_db: unknown, name: string) => ({ name })),
  query: vi.fn((c: unknown) => c),
  where: vi.fn(),
  addDoc: vi.fn(async (_col: unknown, data: Record<string, unknown>) => {
    if (addDocShouldFail) throw new Error('permission-denied');
    addedDocs.push(data);
    return { id: `cloud_${addedDocs.length}` };
  }),
  onSnapshot: vi.fn((q: { name?: string }, next: (s: unknown) => void, err?: (e: unknown) => void) => {
    if (q?.name === 'assessment_reviews') {
      reviewNext = next;
      reviewError = err ?? null;
      return () => {};
    }
    listenCount += 1;
    onNext = next;
    onError = err ?? null;
    return () => {};
  }),
}));

vi.mock('../lib/authHeaders', () => ({
  authHeaders: vi.fn(async (headers: Record<string, string>) => headers),
}));

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {} }));

import { useOrgAssessments } from '../lib/vendor/useOrgAssessments';
import { createLocalAssessment, listLocalAssessments } from '../lib/vendor/localAssessmentStore';

const ORG = 'org-1';

const snapshot = (docs: { id: string; data: Record<string, unknown> }[]) => ({
  docs: docs.map((d) => ({ id: d.id, data: () => d.data })),
});

const makeLocal = (vendorName: string) =>
  createLocalAssessment(ORG, { vendorId: 'v1', vendorName, frameworks: ['soc2'] } as never);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'guardentra-7f582');
  localStorage.clear();
  onNext = null;
  onError = null;
  reviewNext = null;
  reviewError = null;
  listenCount = 0;
  addDocShouldFail = false;
  addedDocs.length = 0;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({
    ok: true,
    json: vi.fn(async () => ({ assessmentId: 'cloud_1' })),
  } as unknown as Response);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.stubEnv('VITE_FIREBASE_API_KEY', 'AIzaSyDummyVitestFirebaseKey000');
  vi.clearAllMocks();
});

describe('useOrgAssessments — promotion and merge', () => {
  it('promotes a local-only assessment and leaves exactly one row', async () => {
    makeLocal('Offline Vendor');

    const { result } = renderHook(() => useOrgAssessments(ORG));
    await act(async () => {
      vi.advanceTimersByTime(3600);
    });
    expect(result.current.mode).toBe('local');

    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await act(async () => {
      onNext?.(
        snapshot([
          { id: 'cloud_1', data: { vendorName: 'Offline Vendor', organizationId: ORG, portalOpen: true } },
        ]),
      );
      await flush();
    });

    expect(result.current.mode).toBe('firestore');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/org/assessment-create');
    expect(addedDocs).toHaveLength(0);
    expect(listLocalAssessments(ORG)).toHaveLength(0);
    // The merge must not leave the local copy alongside the cloud one.
    expect(result.current.assessments).toHaveLength(1);
    expect(result.current.assessments[0].id).toBe('cloud_1');
  });

  it('hands on the submitted answers beside the live ones (#481)', async () => {
    const submittedSnapshot = { answers: { q1: 'Yes' }, submittedAt: '2026-11-20T10:00:00.000Z' };
    const { result } = renderHook(() => useOrgAssessments(ORG));
    await act(async () => {
      onNext?.(snapshot([
        { id: 'cloud_1', data: { organizationId: ORG, portalOpen: true, answers: { q1: 'No' }, submittedSnapshot } },
      ]));
      await flush();
    });
    expect(result.current.assessments[0]).toMatchObject({ answers: { q1: 'No' }, submittedSnapshot });
  });

  it('keeps an unpromotable row visible instead of silently dropping it', async () => {
    // This is the merge earning its keep: if the write fails, the user must still see
    // what they created rather than have it vanish behind an authoritative-looking
    // cloud snapshot.
    makeLocal('Stuck Vendor');
    addDocShouldFail = true;
    fetchMock.mockRejectedValueOnce(new Error('permission-denied'));

    const { result } = renderHook(() => useOrgAssessments(ORG));
    await act(async () => {
      vi.advanceTimersByTime(3600);
    });
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await act(async () => {
      onNext?.(snapshot([]));
      await flush();
    });

    expect(addedDocs).toHaveLength(0);
    // Still in the local store, so a later reconnect can retry the promotion.
    expect(listLocalAssessments(ORG)).toHaveLength(1);
    // And still on screen despite the cloud snapshot being empty.
    expect(result.current.assessments.map((a) => a.vendorName)).toContain('Stuck Vendor');
  });

  it('normalizes vendor answers off the cloud document (KNOWN_ISSUES #3 regression)', async () => {
    const { result } = renderHook(() => useOrgAssessments(ORG));
    await act(async () => {
      onNext?.(
        snapshot([
          {
            id: 'a1',
            data: {
              vendorName: 'Acme',
              organizationId: ORG,
              answers: { q_1: 'Yes', q_2: ['ISO 27001'] },
              comments: { q_1: 'via SSO' },
            },
          },
        ]),
      );
      await flush();
    });

    // These were dropped in normalizeCloudDoc before #3 was fixed, which is why the
    // reviewer always saw "No response provided."
    expect(result.current.assessments[0].answers).toEqual({ q_1: 'Yes', q_2: ['ISO 27001'] });
    expect(result.current.assessments[0].comments).toEqual({ q_1: 'via SSO' });
  });

  it('keeps recorded decision fields off the cloud document', async () => {
    const { result } = renderHook(() => useOrgAssessments(ORG));
    await act(async () => {
      onNext?.(
        snapshot([
          {
            id: 'a1',
            data: {
              vendorName: 'Acme',
              organizationId: ORG,
              decisionOutcome: 'conditional',
              decidedBy: 'owner@example.com',
              decidedByName: 'Owner Name',
              decidedAt: '2026-10-26T20:00:00.000Z',
              residualRiskLevel: 'High',
              remediationOwner: 'Vendor CISO',
              remediationDueAt: '2026-11-30T23:59:59.999Z',
            },
          },
        ]),
      );
      await flush();
    });

    const row = result.current.assessments[0];
    expect(row.decidedByName).toBe('Owner Name');
    expect(row.residualRiskLevel).toBe('High');
    expect(row.remediationOwner).toBe('Vendor CISO');
    expect(row.remediationDueAt).toBe('2026-11-30T23:59:59.999Z');
  });
});

describe('useOrgAssessments — hosted fail-closed', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'guardentra-staging');
  });

  it('does not claim local success after a Firestore timeout', async () => {
    makeLocal('Leftover Local Assessment');
    const { result } = renderHook(() => useOrgAssessments(ORG));

    await act(async () => {
      vi.advanceTimersByTime(3600);
    });

    expect(result.current.mode).toBe('unavailable');
    expect(result.current.assessments).toEqual([]);
    expect(result.current.error).toMatch(/not used as a substitute/i);
  });

  it('does not present leftover local rows after a Firestore rejection', async () => {
    makeLocal('Rejected Local Assessment');
    const { result } = renderHook(() => useOrgAssessments(ORG));

    await act(async () => {
      onError?.({ code: 'unavailable', message: 'backend unavailable' });
    });

    expect(result.current.mode).toBe('unavailable');
    expect(result.current.assessments.map((a) => a.vendorName)).not.toContain('Rejected Local Assessment');
    expect(listLocalAssessments(ORG).some((a) => a.vendorName === 'Rejected Local Assessment')).toBe(true);
  });

  it('successful cloud snapshot stays cloud-only and does not merge local rows', async () => {
    makeLocal('Must Not Appear As Authoritative');
    const { result } = renderHook(() => useOrgAssessments(ORG));

    await act(async () => {
      onNext?.(
        snapshot([
          { id: 'cloud_ok', data: { vendorName: 'Cloud Assessment', organizationId: ORG, portalOpen: true } },
        ]),
      );
      await flush();
    });

    expect(result.current.mode).toBe('firestore');
    expect(result.current.assessments).toHaveLength(1);
    expect(result.current.assessments[0].id).toBe('cloud_ok');
    expect(result.current.assessments.map((a) => a.vendorName)).not.toContain('Must Not Appear As Authoritative');
    expect(addedDocs).toHaveLength(0);
    expect(listLocalAssessments(ORG).some((a) => a.vendorName === 'Must Not Appear As Authoritative')).toBe(true);
  });

  it('refresh after a failed save cannot present the unsaved local record as authoritative', async () => {
    makeLocal('Unsaved After Timeout');
    const { result } = renderHook(() => useOrgAssessments(ORG));

    await act(async () => {
      vi.advanceTimersByTime(3600);
    });
    expect(result.current.mode).toBe('unavailable');

    await act(async () => {
      result.current.refreshLocal();
    });
    expect(result.current.mode).toBe('unavailable');
    expect(result.current.assessments).toEqual([]);

    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await act(async () => {
      onNext?.(snapshot([]));
      await flush();
    });

    expect(result.current.mode).toBe('firestore');
    expect(result.current.assessments).toEqual([]);
    expect(addedDocs).toHaveLength(0);
    expect(listLocalAssessments(ORG).some((a) => a.vendorName === 'Unsaved After Timeout')).toBe(true);
  });
});

describe('useOrgAssessments reviewer overlay', () => {
  const cloud = {
    id: 'asm-1',
    data: {
      vendorName: 'Visible Vendor',
      organizationId: ORG,
      status: 'Completed',
      decisionOutcome: 'approved',
      portalOpen: false,
      createdAt: '2026-11-01T00:00:00.000Z',
    },
  };

  async function showPublic() {
    const view = renderHook(() => useOrgAssessments(ORG));
    await act(async () => {
      onNext?.(snapshot([cloud]));
      await flush();
    });
    return view.result;
  }

  it('keeps public rows visible while the reviewer listen is deferred', async () => {
    const result = await showPublic();
    expect(result.current.mode).toBe('firestore');
    expect(result.current.reviewOverlay).toBe('loading');
    expect(result.current.assessments[0].vendorName).toBe('Visible Vendor');
    expect(result.current.assessments[0].decisionOutcome).toBe('approved');
    expect(result.current.assessments[0].decisionNotes).toBeUndefined();
  });

  it('overlays reviewer fields when the private listen succeeds', async () => {
    const result = await showPublic();
    await act(async () => {
      reviewNext?.(
        snapshot([
          {
            id: 'asm-1',
            data: { organizationId: ORG, decisionNotes: 'internal', residualRiskLevel: 'High' },
          },
        ]),
      );
      await flush();
    });
    expect(result.current.reviewOverlay).toBe('ready');
    expect(result.current.assessments[0].decisionNotes).toBe('internal');
    expect(result.current.assessments[0].vendorName).toBe('Visible Vendor');
  });

  it('keeps public rows when the reviewer listen fails', async () => {
    const result = await showPublic();
    await act(async () => {
      reviewError?.(new Error('permission-denied'));
      await flush();
    });
    expect(result.current.reviewOverlay).toBe('error');
    expect(result.current.mode).toBe('firestore');
    expect(result.current.assessments[0].decisionOutcome).toBe('approved');
    expect(result.current.assessments[0].decisionNotes).toBeUndefined();
  });

  it('recovers reviewer fields after a failed listen is retried', async () => {
    const result = await showPublic();
    await act(async () => {
      reviewError?.(new Error('unavailable'));
      await flush();
    });
    expect(result.current.reviewOverlay).toBe('error');
    await act(async () => {
      result.current.retryFirestore();
      await flush();
    });
    await act(async () => {
      onNext?.(snapshot([cloud]));
      await flush();
    });
    expect(result.current.reviewOverlay).toBe('loading');
    await act(async () => {
      reviewNext?.(snapshot([{ id: 'asm-1', data: { decisionNotes: 'recovered' } }]));
      await flush();
    });
    expect(result.current.reviewOverlay).toBe('ready');
    expect(result.current.assessments[0].decisionNotes).toBe('recovered');
    expect(result.current.assessments[0].decisionOutcome).toBe('approved');
  });

  it('keeps local-only rows when the reviewer listen arrives', async () => {
    const local = makeLocal('Local Only');
    const result = await showPublic();
    expect(result.current.assessments.some((row) => row.id === local.id)).toBe(true);
    await act(async () => {
      reviewNext?.(snapshot([{ id: 'asm-1', data: { decisionNotes: 'internal' } }]));
      await flush();
    });
    expect(result.current.assessments.some((row) => row.id === local.id)).toBe(true);
    expect(result.current.assessments.find((row) => row.id === 'asm-1')?.decisionNotes).toBe('internal');
  });
});
