import { useCallback, useEffect, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { authHeaders } from '../authHeaders';
import {
  HOSTED_ASSESSMENT_LOAD_FAILED,
  isFirestoreUnavailableError,
  shouldUseLocalPersistenceFallback,
} from './localVendorStore';
import {
  listLocalAssessments,
  removeLocalAssessment,
  type StoredAssessment,
} from './localAssessmentStore';
import { VENDOR_PRIVATE_ASSESSMENT_FIELDS } from './vendorAssessmentPrivacy';
import { promoteLocalVendors } from './useOrgVendors';
import type { FrameworkId } from './types';

export type AssessmentDataMode = 'firestore' | 'local' | 'unavailable';

/** Private reviewer fields are a second listen. Public rows stay visible in every state. */
export type ReviewOverlayState = 'loading' | 'ready' | 'error';

export const ASSESSMENT_RETRY_INTERVAL_MS = 30000;

/** Write any local-only assessments (created while Firestore was unreachable) for real,
 * then drop them from the local store — otherwise they'd stay invisible to teammates
 * forever even after Firestore reconnects.
 * Remaps vendorId from local_* → cloud id when vendors were promoted in the same pass.
 * Hosted environments never promote leftover localStorage into Firestore. */
export async function promoteLocalAssessments(
  orgId: string,
  vendorIdMap?: Map<string, string>
): Promise<void> {
  if (!shouldUseLocalPersistenceFallback()) return;
  // Ensure local vendors exist in cloud first so assessment.vendorId can be remapped.
  const resolvedMap = vendorIdMap ?? (await promoteLocalVendors(orgId));
  const localOnly = listLocalAssessments(orgId).filter((a) => a.id.startsWith('local_asm_'));
  for (const assessment of localOnly) {
    try {
      const { id } = assessment;
      const vendorId =
        assessment.vendorId && resolvedMap.has(assessment.vendorId)
          ? resolvedMap.get(assessment.vendorId)!
          : assessment.vendorId;
      const progress = Number(assessment.progressPct ?? assessment.progress ?? 0);
      const hasAnswers = Object.keys(assessment.answers || {}).length > 0;
      if (
        assessment.status !== 'Not Started' ||
        progress > 0 ||
        hasAnswers ||
        !vendorId ||
        !assessment.dueAt ||
        !assessment.frameworks?.length
      ) {
        console.warn(
          'useOrgAssessments: local assessment has material state; leaving it local rather than bypassing server authority',
          id,
        );
        continue;
      }

      const response = await fetch('/api/org/assessment-create', {
        method: 'POST',
        headers: await authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          requestId: `local-promote-${id}`,
          vendorId,
          frameworks: assessment.frameworks,
          dueAt: assessment.dueAt,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        assessmentId?: string;
        error?: string;
      };
      if (!response.ok || !body.assessmentId) {
        throw new Error(body.error || 'server-authoritative assessment promotion failed');
      }
      removeLocalAssessment(orgId, id);
    } catch (err) {
      console.warn('useOrgAssessments: could not promote local-only assessment, will retry next reconnect', err);
    }
  }
}

function normalizeCloudDoc(id: string, data: Record<string, unknown>): StoredAssessment {
  const frameworks = (data.frameworks as FrameworkId[] | undefined) || [];
  const frameworkName =
    (data.frameworkName as string | undefined) ||
    (frameworks.length ? frameworks.join(', ') : 'Assessment');
  const progressPct = Number(data.progressPct ?? data.progress ?? 0);
  const dueAt = (data.dueAt as string | undefined) || undefined;
  const dueDate =
    (data.dueDate as string | undefined) || (dueAt ? dueAt.slice(0, 10) : undefined);

  return {
    id,
    vendorId: String(data.vendorId || ''),
    vendorName: String(data.vendorName || 'Vendor'),
    organizationId: String(data.organizationId || ''),
    frameworks,
    frameworkName,
    status: (data.status as StoredAssessment['status']) || 'Sent',
    dueAt,
    dueDate,
    progressPct,
    progress: progressPct,
    questionCount: data.questionCount as number | undefined,
    sourceQuestionCount: data.sourceQuestionCount as number | undefined,
    questions: data.questions as unknown[] | undefined,
    portalOpen: Boolean(data.portalOpen),
    createdAt: String(data.createdAt || ''),
    sentAt: data.sentAt as string | undefined,
    completedAt: data.completedAt as string | undefined,
    // The requesting company's name and logo as stamped at create. Dropped here
    // before #359, so the PDF report never printed "Prepared for" or a logo.
    requesterOrgName: typeof data.requesterOrgName === 'string' ? data.requesterOrgName : undefined,
    requesterLogoUrl: typeof data.requesterLogoUrl === 'string' ? data.requesterLogoUrl : undefined,
    // VendorPortal.tsx writes these onto the assessment doc separately from `questions`
    // (which never carries the answer itself) — previously dropped here entirely, which
    // is why the org-side review screen always showed "No response provided."
    answers: data.answers as Record<string, string | string[]> | undefined,
    comments: data.comments as Record<string, string> | undefined,
    evidenceByQuestion: data.evidenceByQuestion as Record<string, unknown[]> | undefined,
    evidenceTrustByStoragePath: data.evidenceTrustByStoragePath as StoredAssessment['evidenceTrustByStoragePath'],
    // The answers as last submitted; the maps above can hold later, unsent edits.
    submittedSnapshot: data.submittedSnapshot as StoredAssessment['submittedSnapshot'],
    decisionOutcome: data.decisionOutcome as StoredAssessment['decisionOutcome'] | undefined,
    approvalBasis: data.approvalBasis === 'answers_only' ? 'answers_only' : undefined,
    decisionNotes: data.decisionNotes as string | undefined,
    decidedAt: data.decidedAt as string | undefined,
    decidedBy: data.decidedBy as string | undefined,
    decidedByName: data.decidedByName as string | undefined,
    residualRiskLevel: data.residualRiskLevel as StoredAssessment['residualRiskLevel'],
    remediationOwner: data.remediationOwner as string | null | undefined,
    remediationDueAt: data.remediationDueAt as string | null | undefined,
  };
}

/**
 * Org assessments. Demo/dev may fall back to localStorage; hosted fail-closes.
 */
export function useOrgAssessments(orgId?: string | null) {
  const [assessments, setAssessments] = useState<StoredAssessment[]>([]);
  const [mode, setMode] = useState<AssessmentDataMode>('firestore');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryTick, setRetryTick] = useState(0);
  const [reviewOverlay, setReviewOverlay] = useState<ReviewOverlayState>('loading');
  const modeRef = useRef<AssessmentDataMode>('firestore');

  const refreshLocal = useCallback(() => {
    if (!orgId) return;
    if (!shouldUseLocalPersistenceFallback()) {
      setAssessments([]);
      modeRef.current = 'unavailable';
      setMode('unavailable');
      setError(HOSTED_ASSESSMENT_LOAD_FAILED);
      setLoading(false);
      return;
    }
    setAssessments(listLocalAssessments(orgId));
    modeRef.current = 'local';
    setMode('local');
    setReviewOverlay('ready');
    setError('');
    setLoading(false);
  }, [orgId]);

  const retryFirestore = useCallback(() => {
    setRetryTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!orgId) {
      setAssessments([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setReviewOverlay('loading');
    setError('');
    let settled = false;
    let unsub: (() => void) | null = null;
    let unsubReviews: (() => void) | null = null;
    const allowLocal = shouldUseLocalPersistenceFallback();

    const failClosed = () => {
      if (settled && modeRef.current === 'unavailable') return;
      settled = true;
      if (unsub) {
        unsub();
        unsub = null;
      }
      if (unsubReviews) {
        unsubReviews();
        unsubReviews = null;
      }
      setAssessments([]);
      modeRef.current = 'unavailable';
      setMode('unavailable');
      setError(HOSTED_ASSESSMENT_LOAD_FAILED);
      setLoading(false);
    };

    const fallBackLocal = () => {
      if (!allowLocal) {
        failClosed();
        return;
      }
      if (settled && modeRef.current === 'local') return;
      settled = true;
      if (unsub) {
        unsub();
        unsub = null;
      }
      if (unsubReviews) {
        unsubReviews();
        unsubReviews = null;
      }
      refreshLocal();
    };

    const failSafe = window.setTimeout(allowLocal ? fallBackLocal : failClosed, 3500);

    const rowsRef: { current: StoredAssessment[] | null } = { current: null };
    const reviewsRef: { current: Map<string, Record<string, unknown>> } = {
      current: new Map(),
    };
    const publish = (rows: StoredAssessment[]) => {
      const merged = rows.map((row) => {
        const review = reviewsRef.current.get(row.id);
        if (!review) return row;
        const overlay: Partial<StoredAssessment> = {};
        for (const key of VENDOR_PRIVATE_ASSESSMENT_FIELDS) {
          if (review[key] !== undefined && review[key] !== null) {
            (overlay as Record<string, unknown>)[key] = review[key];
          }
        }
        return { ...row, ...overlay };
      });
      merged.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      if (!allowLocal) return merged;
      const local = listLocalAssessments(orgId);
      const cloudIds = new Set(merged.map((row) => row.id));
      return [...merged, ...local.filter((row) => !cloudIds.has(row.id))];
    };

    try {
      const q = query(collection(db, 'assessments'), where('organizationId', '==', orgId));
      unsub = onSnapshot(
        q,
        async (snap) => {
          if (settled && modeRef.current === 'local') return;
          settled = true;
          window.clearTimeout(failSafe);
          const wasLocal = modeRef.current === 'local';
          if (wasLocal && allowLocal) {
            await promoteLocalAssessments(orgId);
          }
          const rows = snap.docs.map((d) => normalizeCloudDoc(d.id, d.data() as Record<string, unknown>));
          rowsRef.current = rows;
          // Public rows are visible immediately. reviewOverlay stays loading until
          // the private listen settles, so a report cannot treat missing notes as none.
          setAssessments(publish(rows));
          modeRef.current = 'firestore';
          setMode('firestore');
          setError('');
          setLoading(false);
        },
        (err) => {
          console.error('useOrgAssessments listen failed', err);
          window.clearTimeout(failSafe);
          if (allowLocal && (isFirestoreUnavailableError(err) || true)) {
            fallBackLocal();
          } else {
            failClosed();
          }
        }
      );
      const reviewsQuery = query(
        collection(db, 'assessment_reviews'),
        where('organizationId', '==', orgId),
      );
      unsubReviews = onSnapshot(
        reviewsQuery,
        (snap) => {
          const next = new Map<string, Record<string, unknown>>();
          snap.docs.forEach((d) => next.set(d.id, d.data() as Record<string, unknown>));
          reviewsRef.current = next;
          setReviewOverlay('ready');
          if (rowsRef.current) setAssessments(publish(rowsRef.current));
        },
        (err) => {
          console.error('useOrgAssessments reviewer listen failed', err);
          setReviewOverlay('error');
        },
      );
    } catch (err) {
      console.error('useOrgAssessments setup failed', err);
      window.clearTimeout(failSafe);
      if (allowLocal) fallBackLocal();
      else failClosed();
    }

    return () => {
      window.clearTimeout(failSafe);
      if (unsub) unsub();
      if (unsubReviews) unsubReviews();
    };
  }, [orgId, refreshLocal, retryTick]);

  useEffect(() => {
    if (mode !== 'local' && mode !== 'unavailable') return;
    const interval = window.setInterval(retryFirestore, ASSESSMENT_RETRY_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [mode, retryFirestore]);

  return { assessments, mode, loading, error, reviewOverlay, refreshLocal, retryFirestore, modeRef };
}
