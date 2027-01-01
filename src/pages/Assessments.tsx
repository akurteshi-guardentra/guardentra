import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { doc, updateDoc } from 'firebase/firestore';
import { Loader2 } from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../lib/AuthContext';
import { useWorkspace } from '../lib/partner/activeWorkspace';
import { PageBand } from '../components/spine/PageShell';
import { AssessmentsPageHeader, AssessmentsStatsGrid } from '../components/assessments/AssessmentsTop';
import { AssessmentTrackerTable } from '../components/assessments/AssessmentTrackerTable';
import { ChangeDueDateDialog } from '../components/assessments/ChangeDueDateDialog';
import {
  canEmailNewDueDate,
  changeAssessmentDueDate,
  pendingConfirmedDueDates,
  withConfirmedDueDates,
  type ConfirmedDueDate,
} from '../lib/vendor/changeDueDate';
import { assessmentDueDay, formatDueDay } from '../lib/vendor/dueDate';
import { createdAssessmentNotice } from '../lib/vendor/createdAssessmentNotice';

const AssessmentReviewPanel = lazy(() =>
  import('../components/assessments/AssessmentReviewPanel').then((m) => ({
    default: m.AssessmentReviewPanel,
  }))
);
import { authHeaders } from '../lib/authHeaders';
import { loadReviewWorkflow, type ReviewWorkflowView } from '../lib/reviewWorkflowClient';
import { reviewDeadline } from '../lib/reviewWorkflow/workflow';
import { cn } from '../lib/utils';
import { useOrgAssessments } from '../lib/vendor/useOrgAssessments';
import { useOrgVendors } from '../lib/vendor/useOrgVendors';
import {
  confirmVendorLinkRecipient,
  NotificationRequestError,
  assessmentMailIntent,
  sendNotificationIntent,
} from '../lib/notifications';
import {
  deriveStatusFromAssessments,
  upsertLocalAssessment,
  type StoredAssessment,
} from '../lib/vendor/localAssessmentStore';
import {
  recoveryWrite,
  useUploadsSwitchState,
  ANSWERS_ONLY_APPROVAL_NOTICE,
  UNTRUSTED_FILE_APPROVAL_BLOCKED,
} from '../lib/uploadsSwitch';
import { FRAMEWORK_CATALOG } from '../lib/vendor/constants';
import { effectiveRiskLevel } from '../lib/vendor/risk';
import type { RiskLevel } from '../lib/vendor/types';
import { getPack, packsNeedingUpgradeNotice } from '../lib/vendor/frameworkPacks';
import {
  loadOrgFrameworkPackDefaults,
  type FrameworkPackDefaults,
} from '../lib/vendor/orgFrameworkPacks';
import { syncVendorAfterLocalDecision } from '../lib/vendor/syncVendorAssessment';
import {
  APPROVAL_NEEDS_ANSWERS,
  APPROVAL_NEEDS_QUESTIONS,
  APPROVAL_UNLINKED_EVIDENCE,
  APPROVAL_UNVERIFIED_EVIDENCE,
  checkApproval,
  exceptionReasonsLabel,
  exceptionsForReviewDisplay,
  noFileEvidenceNote,
  groupExceptionsByQuestion,
  listAssessmentExceptions,
  type DecisionOutcome,
} from '../lib/vendor/assessmentExceptions';
import {
  buildOrgDecisionPatch,
  buildVendorDecisionProjection,
  canSignOffAssessment,
  decidedByDisplay,
  decisionRequiresNotes,
  decisionRequiresRemediationPlan,
  hasTerminalOrgDecision,
  isResubmittedAfterRemediation,
  normalizeRemediationDueAt,
  recordedDecisionOutcome,
  decisionNextReviewAt,
} from '../lib/vendor/assessmentLifecycle';
import {
  buildArchiveEmptyAssessmentPatch,
  buildRecoverEmptyAssessmentPatch,
  hasEmptyQuestionSnapshot,
} from '../lib/vendor/emptyAssessmentRecovery';
import { emitAuditBestEffort } from '../lib/auditClient';
import { openDecisionPacketForPrint, type DecisionPacketInput } from '../lib/vendor/reportExport';
import { downloadVendorReportPdf, type ReportBrand } from '../lib/vendor/vendorReportPdf';
import { fetchReportBrand } from '../lib/partner/partnerClient';
import { FEATURES } from '../lib/featureFlags';
import { fetchOrgLogoPng } from '../lib/orgLogoClient';
import { safeOrgLogoPath } from '../lib/orgLogo';

function frameworkLabel(a: StoredAssessment): string {
  if (a.frameworkName) {
    // Historical creates may include "Custom Questionnaire" in the joined name — hide the stub.
    const cleaned = a.frameworkName
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && !/^custom questionnaire$/i.test(s))
      .join(', ');
    if (cleaned) return cleaned;
  }
  if (a.frameworks?.length) {
    const names = a.frameworks
      .filter((id) => id !== 'custom')
      .map((id) => FRAMEWORK_CATALOG.find((f) => f.id === id)?.name || id);
    if (names.length) return names.join(', ');
  }
  return 'Assessment';
}

function progressOf(a: StoredAssessment): number {
  return a.progressPct ?? a.progress ?? 0;
}

/** answers are string for yesno/single_choice, string[] for multiple_choice. */
function formatAssessmentAnswer(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'No Answer';
  return value || 'No Answer';
}

export function sameOrgReviewRecord(
  assessments: StoredAssessment[],
  reviewId: string | null,
  orgId: string | null | undefined,
): StoredAssessment | null {
  if (!reviewId || !orgId) return null;
  return assessments.find((row) => row.id === reviewId && row.organizationId === orgId) ?? null;
}

/**
 * Same reading as the decision API: an absent evidence map means "no files"
 * (#304 third finding). Browser-only records never had a map, and a record
 * decided before this rule keeps showing what its reviewer saw.
 */
function reviewEvidence(a: StoredAssessment, local: boolean): Record<string, unknown[]> | undefined {
  const decidedEarlier = hasTerminalOrgDecision(a) && a.approvalBasis !== 'answers_only';
  return a.evidenceByQuestion ?? (local || decidedEarlier ? undefined : {});
}

function exceptionsOf(a: StoredAssessment, localMode: boolean) {
  const questions = ((a.questions || []) as {
    id?: string;
    question?: string;
    category?: string;
    required?: boolean;
  }[]).map((q) => ({
    id: q.id || '',
    question: q.question,
    category: q.category,
    required: q.required,
  }));
  return listAssessmentExceptions({
    questions,
    answers: a.answers,
    evidenceByQuestion: reviewEvidence(a, localMode || a.id.startsWith('local_')),
    evidenceTrustByStoragePath: a.evidenceTrustByStoragePath,
  });
}

/**
 * The record with the answers as submitted. An export carries the submission
 * date, so it must not print edits the vendor is still making after a
 * "remediate" decision (#481). Older records without a stored copy keep theirs.
 */
function asSubmitted(a: StoredAssessment): StoredAssessment {
  const submitted = a.submittedSnapshot;
  if (!submitted) return a;
  return {
    ...a,
    answers: submitted.answers || a.answers,
    comments: submitted.comments || a.comments,
    evidenceByQuestion: a.evidenceByQuestion && (submitted.evidenceByQuestion || a.evidenceByQuestion),
  };
}

function withRecoveredQuestions(
  listed: StoredAssessment,
  recovered: StoredAssessment | null,
): StoredAssessment {
  if (!recovered || recovered.id !== listed.id) return listed;
  return {
    ...listed,
    questions: recovered.questions ?? listed.questions,
    questionCount: recovered.questionCount ?? listed.questionCount,
    sourceQuestionCount: recovered.sourceQuestionCount ?? listed.sourceQuestionCount,
  };
}

export function Assessments() {
  const { user, profile, loading: authLoading } = useAuth();
  // The Approve rule does not depend on this switch (22 Dec 2026, #73). It decides which
  // no-file rows the exception list shows and how an empty questionnaire is rebuilt.
  const uploadsState = useUploadsSwitchState(profile?.organizationId ? db : null);
  // Partner staff may be working in a client workspace (switched off by default). There they review
  // answers, open files and record the decision; mail, the vendor's private link, AI review and
  // rebuilding or archiving an empty assessment stay with the client's own team.
  const workspace = useWorkspace();
  const partner = workspace.acting;
  const orgId = workspace.organizationId;
  const notForPartner = () => {
    setToast({
      tone: 'warn',
      text: 'This step is done by the client’s own team. As partner staff you can review the answers, open files and record the decision.',
    });
  };
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const presetVendorId = params.get('vendorId') || '';
  const createdId = params.get('created') || '';
  const monitorFocus = params.get('focus') === 'monitor';

  const { assessments: liveAssessments, mode, loading, reviewOverlay, refreshLocal } = useOrgAssessments(orgId);
  // A due date the server confirmed shows at once; the live list replaces it when it arrives.
  const [confirmedDueDates, setConfirmedDueDates] = useState<Record<string, ConfirmedDueDate>>({});
  const assessments = useMemo(
    () => withConfirmedDueDates(liveAssessments, confirmedDueDates),
    [liveAssessments, confirmedDueDates],
  );
  // Runs after a save as well: the live list may already show the saved day by the
  // time the server's answer is processed, and that entry must not linger and come
  // back later. The same object comes back when nothing is dropped, so this settles.
  useEffect(() => {
    setConfirmedDueDates((current) => pendingConfirmedDueDates(liveAssessments, current));
  }, [liveAssessments, confirmedDueDates]);
  const { vendors } = useOrgVendors(orgId);

  const [search, setSearch] = useState('');
  const [vendorFilter, setVendorFilter] = useState(presetVendorId || 'all');
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [recoveredAssessment, setRecoveredAssessment] = useState<StoredAssessment | null>(null);
  const [isReviewing, setIsReviewing] = useState(false);
  const [reminderState, setReminderState] = useState<Record<string, 'sending' | 'sent' | 'error'>>({});
  const [dueDateFor, setDueDateFor] = useState<StoredAssessment | null>(null);
  const [dueDateSaving, setDueDateSaving] = useState(false);
  const [dueDateError, setDueDateError] = useState('');
  const [packNotices, setPackNotices] = useState<
    ReturnType<typeof packsNeedingUpgradeNotice>
  >([]);
  const [orgPackDefaults, setOrgPackDefaults] = useState<FrameworkPackDefaults>({});
  const [toast, setToast] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  // An administrator is asked before the vendor's private link goes to a
  // contact address that changed after the assessment was created.
  const [recipientConfirm, setRecipientConfirm] = useState<{
    assessment: StoredAssessment;
    from: string | null;
    to: string;
    busy: boolean;
  } | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const reportBusyRef = useRef(false);
  const [reviewAnalysis, setReviewAnalysis] = useState<{
    summary: string;
    rating: string;
    recommendation: string;
  } | null>(null);
  const [reviewAiError, setReviewAiError] = useState('');
  const [reviewManual, setReviewManual] = useState(false);
  const [reviewAiLoading, setReviewAiLoading] = useState(false);
  const [approving, setApproving] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<'exceptions' | 'all'>('exceptions');
  const [openConditionsOnly, setOpenConditionsOnly] = useState(monitorFocus);
  const [decisionNotes, setDecisionNotes] = useState('');
  const [decisionOutcome, setDecisionOutcome] = useState<DecisionOutcome | null>(null);
  const [remediationOwner, setRemediationOwner] = useState('');
  const [remediationDueDate, setRemediationDueDate] = useState('');
  const [residualRiskLevel, setResidualRiskLevel] = useState<RiskLevel>('Medium');
  const [archiveReason, setArchiveReason] = useState('');
  const [recoveringEmpty, setRecoveringEmpty] = useState(false);
  const [archivingEmpty, setArchivingEmpty] = useState(false);
  const reviewFieldsDirty = useRef(false);
  const seededReviewFields = useRef('');

  useEffect(() => {
    // Errors stay until dismissed so they can be read (WCAG 2.2.1); others clear after 4s.
    // While the review dialog is open its focus trap keeps the dismiss button out of
    // reach, so errors there clear after 10s instead of covering the decision buttons.
    if (!toast) return;
    if (toast.tone === 'err' && !isReviewing) return;
    // A warning carries what to do next, so it stays long enough to read.
    const t = window.setTimeout(() => setToast(null), toast.tone === 'ok' ? 4000 : 10000);
    return () => window.clearTimeout(t);
  }, [toast, isReviewing]);

  useEffect(() => {
    // The client's organization record is not open to partner staff.
    if (!orgId || partner) {
      setOrgPackDefaults({});
      setPackNotices([]);
      return;
    }
    void loadOrgFrameworkPackDefaults(orgId).then((defaults) => {
      setOrgPackDefaults(defaults);
      setPackNotices(packsNeedingUpgradeNotice(defaults));
    });
  }, [orgId, partner]);

  const listedReview = sameOrgReviewRecord(assessments, reviewId, orgId);
  const reviewAssessment = listedReview
    ? withRecoveredQuestions(listedReview, recoveredAssessment)
    : null;
  const reviewFieldsAuthoritative = mode === 'local' || reviewOverlay === 'ready';

  useEffect(() => {
    if (!isReviewing || !reviewAssessment || !reviewFieldsAuthoritative) return;
    if (reviewFieldsDirty.current) return;
    const signature = [
      reviewAssessment.id,
      reviewAssessment.remediationOwner || '',
      reviewAssessment.remediationDueAt || '',
      reviewAssessment.residualRiskLevel || '',
    ].join('\n');
    if (seededReviewFields.current === signature) return;
    const vendor = vendors.find((v) => v.id === reviewAssessment.vendorId);
    setRemediationOwner(reviewAssessment.remediationOwner || vendor?.ownerName || '');
    setRemediationDueDate(reviewAssessment.remediationDueAt?.slice(0, 10) || '');
    setResidualRiskLevel(
      reviewAssessment.residualRiskLevel || (vendor ? effectiveRiskLevel(vendor) : 'Medium'),
    );
    seededReviewFields.current = signature;
  }, [isReviewing, reviewAssessment, reviewFieldsAuthoritative, vendors]);

  const isLocalAssessment = (a: StoredAssessment) =>
    a.id.startsWith('local_asm_') || mode === 'local';

  const openPortalLink = (a: StoredAssessment) => {
    if (partner) {
      notForPartner();
      return;
    }
    if (isLocalAssessment(a)) {
      setToast({
        tone: 'warn',
        text: 'This assessment is saved in this browser only, so there is no vendor link yet. Check your connection, then try again.',
      });
      return;
    }
    // The vendor's link is private: whoever holds it can answer as the vendor.
    // The server hands it to an administrator only and records each time.
    // The tab opens now, inside the click, so the browser does not block it.
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    void (async () => {
      try {
        const res = await fetch('/api/org/portal-link', {
          method: 'POST',
          headers: await authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ assessmentId: a.id }),
        });
        const body = (await res.json().catch(() => ({}))) as { url?: string };
        if (res.ok && typeof body.url === 'string' && body.url) {
          if (tab) tab.location.replace(body.url);
          else setToast({ tone: 'warn', text: 'Allow pop-ups for this site, then open the vendor link again.' });
          return;
        }
        tab?.close();
        setToast({
          tone: res.status === 403 ? 'warn' : 'err',
          text:
            res.status === 403
              ? 'Only an administrator can open the vendor’s private link. Send a reminder to email it to the vendor again.'
              : 'The vendor link could not be opened. Try again.',
        });
      } catch (e) {
        console.warn('Vendor link request failed', e);
        tab?.close();
        setToast({ tone: 'err', text: 'The vendor link could not be opened. Try again.' });
      }
    })();
  };

  const openChangeDueDate = (assessment: StoredAssessment) => {
    if (partner) {
      notForPartner();
      return;
    }
    setDueDateError('');
    setDueDateFor(assessment);
  };

  const saveDueDate = async (input: { dueDate: string; notifyVendor: boolean }) => {
    const target = dueDateFor;
    if (!target || dueDateSaving) return;
    setDueDateSaving(true);
    setDueDateError('');
    try {
      const result = await changeAssessmentDueDate({ assessmentId: target.id, ...input });
      const liveNow = liveAssessments.find((a) => a.id === target.id) || target;
      const seenDay = assessmentDueDay(liveNow);
      setConfirmedDueDates((current) => {
        if (seenDay !== result.dueDate) return { ...current, [target.id]: { dueDate: result.dueDate, seenDay } };
        // The list already shows the confirmed day: nothing to lay over, and an
        // earlier entry for this row is out of date.
        if (!(target.id in current)) return current;
        const { [target.id]: _dropped, ...rest } = current;
        return rest;
      });
      setDueDateFor(null);
      const name = target.vendorName || 'the vendor';
      const dayText = formatDueDay(result.dueDate);
      if (result.mail === 'failed') {
        setToast({
          tone: 'warn',
          text: `Due date for ${name} is now ${dayText}, but the email was not sent (${result.mailError}). Use Remind to send it.`,
        });
      } else if (result.mail === 'sent') {
        setToast({ tone: 'ok', text: `Due date for ${name} is now ${dayText}. The vendor is being emailed the new date.` });
      } else {
        setToast({ tone: 'ok', text: `Due date for ${name} is now ${dayText}. No email was sent to the vendor.` });
      }
    } catch (e) {
      setDueDateError(e instanceof Error ? e.message : 'The due date could not be changed.');
    } finally {
      setDueDateSaving(false);
    }
  };

  const handleSendReminder = async (assessment: StoredAssessment) => {
    if (partner) {
      notForPartner();
      return;
    }
    if (isLocalAssessment(assessment)) {
      setToast({
        tone: 'warn',
        text: 'Reminders need a cloud assessment id. Wait for sync, then send again.',
      });
      setReminderState((prev) => ({ ...prev, [assessment.id]: 'error' }));
      return;
    }
    const vendor = vendors.find((v) => v.id === assessment.vendorId);
    if (!vendor?.primaryContactEmail) {
      setReminderState((prev) => ({ ...prev, [assessment.id]: 'error' }));
      setToast({ tone: 'err', text: 'Add a primary contact email on the vendor before sending a reminder.' });
      return;
    }
    setReminderState((prev) => ({ ...prev, [assessment.id]: 'sending' }));
    try {
      const intentType = assessmentMailIntent(assessment.status);
      await sendNotificationIntent({
        intentType,
        objectId: assessment.id,
      });
      setReminderState((prev) => ({ ...prev, [assessment.id]: 'sent' }));
      setToast({
        tone: 'ok',
        text: `${intentType === 'assessment_invite' ? 'Invitation' : 'Reminder'} to ${vendor.primaryContactEmail} is queued. Guardentra cannot see whether an email arrives.`,
      });
    } catch (e) {
      if (e instanceof NotificationRequestError && e.code === 'recipient_confirmation_required' && e.recipientChange) {
        setReminderState((prev) => {
          const { [assessment.id]: _cleared, ...rest } = prev;
          return rest;
        });
        setRecipientConfirm({ assessment, from: e.recipientChange.from, to: e.recipientChange.to, busy: false });
        return;
      }
      if (e instanceof NotificationRequestError && e.code === 'recipient_changed') {
        setReminderState((prev) => ({ ...prev, [assessment.id]: 'error' }));
        setToast({ tone: 'warn', text: e.message });
        return;
      }
      console.warn('Send reminder failed', e);
      setReminderState((prev) => ({ ...prev, [assessment.id]: 'error' }));
      setToast({
        tone: 'err',
        text: 'The email could not be sent. Check that you are still signed in, then try again.',
      });
    }
  };

  const confirmRecipientAndSend = async () => {
    if (!recipientConfirm || recipientConfirm.busy || partner) return;
    const { assessment, to } = recipientConfirm;
    setRecipientConfirm({ ...recipientConfirm, busy: true });
    try {
      await confirmVendorLinkRecipient(assessment.id, to);
      await sendNotificationIntent({ intentType: assessmentMailIntent(assessment.status), objectId: assessment.id });
      setReminderState((prev) => ({ ...prev, [assessment.id]: 'sent' }));
      setToast({
        tone: 'ok',
        text: `The email with the new link to ${to} is queued. The earlier link no longer works. Guardentra cannot see whether an email arrives.`,
      });
    } catch (e) {
      console.warn('Vendor link re-address failed', e);
      setReminderState((prev) => ({ ...prev, [assessment.id]: 'error' }));
      setToast({
        tone: 'err',
        text: e instanceof Error && e.message ? e.message : 'The vendor link could not be changed. Try again.',
      });
    } finally {
      setRecipientConfirm(null);
    }
  };

  useEffect(() => {
    if (presetVendorId) setVendorFilter(presetVendorId);
  }, [presetVendorId]);

  useEffect(() => {
    if (!createdId || createdId.startsWith('local_')) return;
    setToast(createdAssessmentNotice(params.get('invite')));
    // Drop ?created= so refresh doesn't re-toast
    const next = new URLSearchParams(params);
    next.delete('created');
    next.delete('invite');
    setParams(next, { replace: true });
  }, [createdId]);

  // The workspace's review workflow (#530): waiting approvals and late reviews are marked in
  // the list. Nothing is shown where the feature is off or the read failed.
  const [workflowView, setWorkflowView] = useState<ReviewWorkflowView | null>(null);
  const [workflowRefresh, setWorkflowRefresh] = useState(0);
  useEffect(() => {
    setWorkflowView(null);
    if (mode === 'local' || !orgId) return;
    let cancelled = false;
    loadReviewWorkflow(workspace.headers)
      .then((next) => {
        if (!cancelled && next.available) setWorkflowView(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // workspace.headers follows orgId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, mode, workflowRefresh]);
  const reviewMarks = useMemo(() => {
    const marks: Record<string, string> = {};
    if (!workflowView) return marks;
    const nowMs = Date.now();
    for (const a of liveAssessments) {
      const deadline = reviewDeadline({ workflow: workflowView.workflow, assessment: a, nowMs });
      if (deadline?.overdue) {
        marks[a.id] = deadline.days === 0 ? 'Review late' : `Review ${deadline.days} ${deadline.days === 1 ? 'day' : 'days'} late`;
      }
    }
    for (const approval of workflowView.pendingApprovals) {
      marks[approval.assessmentId] = approval.mine || approval.canConfirm === false ? 'Waiting for a second approval' : 'Needs your approval';
    }
    return marks;
  }, [workflowView, liveAssessments]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assessments.filter((a) => {
      if (vendorFilter !== 'all' && a.vendorId !== vendorFilter) return false;
      if (openConditionsOnly) {
        const outcome = a.decisionOutcome;
        if (outcome !== 'conditional' && outcome !== 'remediate') return false;
        if (isResubmittedAfterRemediation(a)) return false;
      }
      if (!q) return true;
      const hay = `${a.vendorName || ''} ${frameworkLabel(a)} ${a.status || ''} ${a.decisionOutcome || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [assessments, search, vendorFilter, openConditionsOnly]);

  const vendorOptions = useMemo(() => {
    const fromAsm = assessments.map((a) => ({ id: a.vendorId, name: a.vendorName || a.vendorId }));
    const map = new Map<string, string>();
    vendors.forEach((v) => map.set(v.id, v.name));
    fromAsm.forEach((v) => {
      if (v.id && !map.has(v.id)) map.set(v.id, v.name);
    });
    return [...map.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [assessments, vendors]);

  const clearVendorFilter = () => {
    setVendorFilter('all');
    if (params.has('vendorId')) {
      params.delete('vendorId');
      setParams(params, { replace: true });
    }
  };

  const handleVendorFilterChange = (v: string) => {
    setVendorFilter(v);
    if (v === 'all') {
      clearVendorFilter();
    } else {
      setParams({ vendorId: v }, { replace: true });
    }
  };

  const handleReviewAssessment = async (assessment: StoredAssessment) => {
    reviewFieldsDirty.current = false;
    seededReviewFields.current = '';
    setReviewId(assessment.id);
    setRecoveredAssessment(null);
    setReviewAnalysis(null);
    setReviewAiError('');
    setReviewManual(false);
    setReviewFilter('exceptions');
    setDecisionNotes('');
    // No outcome is selected in advance: the reviewer picks one each time.
    setDecisionOutcome(null);
    setRemediationOwner('');
    setRemediationDueDate('');
    setResidualRiskLevel('Medium');
    setArchiveReason('');
    setIsReviewing(true);

    if (hasEmptyQuestionSnapshot(assessment)) {
      setReviewAiError(
        'This assessment has no questions. Rebuild it from its assessment packs, or archive it with a reason.'
      );
      return;
    }

    const answerEntries = Object.entries(assessment.answers || {}).filter(([, v]) =>
      Array.isArray(v) ? v.length > 0 : Boolean(v)
    );
    const hasAnswers = answerEntries.length > 0 || progressOf(assessment) > 0;
    if (!hasAnswers) {
      setReviewAiError('Waiting for vendor responses before AI analysis is available.');
      return;
    }

    // AI review is counted against the caller's own organization, so it is not run for a client.
    if (partner) {
      setReviewManual(true);
      return;
    }

    setReviewAiLoading(true);
    try {
      const questions = (assessment.questions || []) as { id: string; question?: string }[];
      const answers = questions
        .map((q) => `${q.question}: ${formatAssessmentAnswer(assessment.answers?.[q.id])}`)
        .join('\n');
      const prompt = `Review vendor questionnaire answers for "${assessment.vendorName}" using the selected Guardentra assessment pack label "${frameworkLabel(assessment)}". This is not an audit of record or a compliance determination.
        Answers:
        ${answers}

        Provide a risk summary, an overall security rating (A-F), and one primary recommendation.
        Return JSON: { "summary": "...", "rating": "...", "recommendation": "..." }`;

      const response = await fetch('/api/ai/generate', {
        method: 'POST',
        headers: await authHeaders(
          { 'Content-Type': 'application/json' },
          { organizationId: orgId }
        ),
        body: JSON.stringify({ prompt, responseMimeType: 'application/json' }),
      });
      if (response.status === 503) {
        const unavailable = (await response.json().catch(() => ({}))) as { code?: string };
        if (unavailable.code === 'manual_review') {
          setReviewManual(true);
          return;
        }
      }
      if (!response.ok) throw new Error('AI generation failed');
      const { text } = await response.json();
      setReviewAnalysis(JSON.parse(text || '{}'));
    } catch (e) {
      console.error('AI Review failed:', e);
      setReviewAiError('AI analysis failed — you can still review answers and sign off manually.');
    } finally {
      setReviewAiLoading(false);
    }
  };

  const reviewExceptions = useMemo(
    () => (reviewAssessment ? exceptionsOf(reviewAssessment, mode === 'local') : []),
    [reviewAssessment, mode],
  );

  /**
   * Exports the reviewed assessment: the print packet, or the PDF vendor report.
   * Both use the same record and the same guards, so neither can show a decision
   * that is not recorded.
   */
  const exportReviewRecord = (kind: 'packet' | 'report') => {
    if (!reviewAssessment) return;
    // One PDF at a time: a second click must not start a second file or audit event.
    if (kind === 'report' && reportBusyRef.current) return;
    const exportName = kind === 'report' ? 'PDF report' : 'decision record';
    const current = sameOrgReviewRecord(assessments, reviewId, orgId);
    if (!current) {
      setToast({
        tone: 'err',
        text: 'This assessment is no longer in the current organization. The prior record was not exported.',
      });
      return;
    }
    try {
      // Only a recorded decision may appear as an outcome. Before one exists the
      // export is a DRAFT summary; the unsaved form selection is never printed.
      const recorded = recordedDecisionOutcome(current);
      if (recorded && mode === 'firestore' && reviewOverlay !== 'ready') {
        setToast({
          tone: 'err',
          text:
            reviewOverlay === 'error'
              ? `Reviewer record unavailable. The ${exportName} was not exported.`
              : `Reviewer record is still loading. The ${exportName} was not exported.`,
        });
        return;
      }
      const statement = asSubmitted(withRecoveredQuestions(current, recoveredAssessment));
      const allExceptions = exceptionsOf(statement, mode === 'local');
      const listedExceptions = exceptionsForReviewDisplay(allExceptions, displayUploads);
      const packet: DecisionPacketInput = {
        vendorName: current.vendorName || 'Vendor',
        assessmentId: current.id,
        frameworksLabel: frameworkLabel(current),
        ...(recorded
          ? {
              outcome: recorded,
              decisionNotes: current.decisionNotes || undefined,
              decidedBy: decidedByDisplay(current, {
                uid: user?.uid,
                label: profile?.displayName || profile?.email,
              }),
              decidedAt: current.decidedAt || undefined,
              remediationOwner: current.remediationOwner || undefined,
              remediationDueAt: current.remediationDueAt || undefined,
              residualRiskLevel: current.residualRiskLevel || undefined,
              approvalBasis: current.approvalBasis,
              nextReviewAt: decisionNextReviewAt({
                outcome: recorded,
                decidedAt: current.decidedAt,
                remediationDueAt: current.remediationDueAt,
              }),
            }
          : { outcome: null }),
        exceptionsNote: noFileEvidenceNote(allExceptions.length - listedExceptions.length) || undefined,
        exceptions: groupExceptionsByQuestion(listedExceptions).map((e) => ({
          question: e.question,
          reason: exceptionReasonsLabel(e.reasons, e.evidenceStatus),
          answer: Array.isArray(e.answer) ? e.answer.join(', ') : e.answer,
        })),
        triageTier: (current as { triageTier?: string }).triageTier,
        reviewCadence: (current as { reviewCadence?: string }).reviewCadence,
      };
      const recordExport = (exportKind: string) => {
        // The browser's audit note is for the person's own organization only.
        if (!orgId || partner) return;
        void emitAuditBestEffort({
          tenantId: orgId,
          eventType: 'report.exported',
          actorId: user?.uid || null,
          objectType: 'assessment',
          objectId: current.id,
          payload: { kind: exportKind },
        });
      };
      if (kind === 'report') {
        const vendor = vendors.find((v) => v.id === current.vendorId);
        const answers = statement.answers || {};
        const comments = statement.comments || {};
        const evidence = statement.evidenceByQuestion || {};
        const questions = (current.questions || []) as {
          id?: string;
          question?: string;
          category?: string;
        }[];
        reportBusyRef.current = true;
        setReportBusy(true);
        const done = () => {
          reportBusyRef.current = false;
          setReportBusy(false);
        };
        const buildReport = (requesterLogoPng?: Uint8Array, brand?: ReportBrand | null) => downloadVendorReportPdf({
          ...packet,
          requesterLogoPng,
          brand,
          requesterOrgName: current.requesterOrgName || undefined,
          vendorCategory: vendor?.category || undefined,
          vendorCriticality: vendor?.criticality || undefined,
          assessmentStatus: current.status,
          sentAt: current.sentAt,
          dueAt: current.dueAt || current.dueDate,
          submittedAt: current.submittedSnapshot?.submittedAt || current.completedAt,
          answers: questions.map((q) => {
            const files = evidence[q.id || ''];
            return {
              category: q.category || 'Other',
              question: q.question || '',
              answer: answers[q.id || ''],
              comment: comments[q.id || ''],
              evidenceCount: Array.isArray(files) ? files.length : 0,
            };
          }),
        });
        // The logo is the one this assessment was created with. With none, the
        // report starts at once; a failed read just leaves the logo off.
        const logoPath = safeOrgLogoPath(current.requesterLogoUrl, current.organizationId);
        // A partner's report style applies only where partner workspaces exist. If it
        // cannot be checked, no report is made (see fetchReportBrand).
        const brandFor =
          FEATURES.partnerWorkspaces && current.organizationId ? fetchReportBrand(current.organizationId) : null;
        (logoPath || brandFor
          ? Promise.all([logoPath ? fetchOrgLogoPng(logoPath) : undefined, brandFor]).then(
              ([requesterLogoPng, brand]) => buildReport(requesterLogoPng, brand),
            )
          : buildReport()
        ).then(
          () => {
            done();
            // Recorded only once the file exists: a failed export is not an export.
            recordExport(recorded ? 'vendor_report_pdf' : 'vendor_report_pdf_draft');
            setToast({ tone: 'ok', text: 'PDF report downloaded.' });
          },
          (err: unknown) => {
            done();
            setToast({
              tone: 'err',
              text:
                err instanceof Error && err.message
                  ? `Could not create the PDF report. ${err.message}`
                  : 'Could not create the PDF report.',
            });
          },
        );
        return;
      }
      openDecisionPacketForPrint(packet);
      recordExport(recorded ? 'decision_packet' : 'pre_decision_summary');
    } catch (err: any) {
      reportBusyRef.current = false;
      setReportBusy(false);
      setToast({
        tone: 'err',
        text:
          err?.message ||
          (kind === 'report' ? 'Could not create the PDF report.' : 'Could not open the decision record.'),
      });
    }
  };

  // What the reviewer sees and exports. The approval guard below and the audit
  // record keep the full list.
  // Once a decision is recorded the list follows what the decision rested on,
  // not today's switch: only an answers-only approval leaves no-file rows out.
  const recordedForDisplay = reviewAssessment ? recordedDecisionOutcome(reviewAssessment) : null;
  const displayUploads = recordedForDisplay
    ? reviewAssessment?.approvalBasis === 'answers_only'
      ? 'off'
      : 'on'
    : uploadsState;
  const shownExceptions = useMemo(
    () => exceptionsForReviewDisplay(reviewExceptions, displayUploads),
    [reviewExceptions, displayUploads],
  );

  const approval = checkApproval({
    exceptions: reviewExceptions,
    questions: (reviewAssessment?.questions || []) as { id?: string }[],
    evidenceByQuestion: reviewAssessment?.evidenceByQuestion,
    evidenceTrustByStoragePath: reviewAssessment?.evidenceTrustByStoragePath,
  });

  const handleDecideAssessment = async (outcome: DecisionOutcome) => {
    if (!reviewAssessment || !orgId) return;
    if (mode !== 'local' && reviewOverlay !== 'ready') {
      setToast({
        tone: 'err',
        text:
          reviewOverlay === 'error'
            ? 'Reviewer record unavailable. The decision was not recorded.'
            : 'Reviewer record is still loading. The decision was not recorded.',
      });
      return;
    }
    if (!canSignOffAssessment(reviewAssessment)) {
      setToast({
        tone: 'warn',
        text: 'Wait for the vendor to submit (or start answering) before signing off.',
      });
      return;
    }
    if (outcome === 'approved' && approval.block) {
      setToast({
        tone: 'warn',
        text:
          approval.block === 'no_questions'
            ? APPROVAL_NEEDS_QUESTIONS
            : approval.block === 'unanswered'
              ? APPROVAL_NEEDS_ANSWERS
              : approval.block === 'unverified_evidence'
                ? APPROVAL_UNVERIFIED_EVIDENCE
                : approval.block === 'unlinked_evidence'
                  ? APPROVAL_UNLINKED_EVIDENCE
                  : UNTRUSTED_FILE_APPROVAL_BLOCKED,
      });
      return;
    }
    if (decisionRequiresNotes(outcome) && !decisionNotes.trim()) {
      setToast({
        tone: 'warn',
        text: 'Add decision notes / conditions before continuing.',
      });
      return;
    }
    const requiresPlan = decisionRequiresRemediationPlan(outcome);
    const normalizedRemediationDueAt = requiresPlan
      ? normalizeRemediationDueAt(remediationDueDate)
      : null;
    if (requiresPlan && !remediationOwner.trim()) {
      setToast({ tone: 'warn', text: 'Assign a remediation owner before continuing.' });
      return;
    }
    if (requiresPlan && !normalizedRemediationDueAt) {
      setToast({ tone: 'warn', text: 'Set a valid remediation due date before continuing.' });
      return;
    }

    setApproving(true);
    const decidedBy = profile?.email || profile?.displayName || 'org-admin';
    const preferLocal = mode === 'local' || reviewAssessment.id.startsWith('local_');
    const patch = buildOrgDecisionPatch({
      outcome,
      decidedBy,
      decisionNotes: decisionNotes.trim() || undefined,
      remediationOwner: requiresPlan ? remediationOwner.trim() : undefined,
      remediationDueAt: normalizedRemediationDueAt || undefined,
      residualRiskLevel,
    });

    try {
      if (preferLocal) {
        upsertLocalAssessment(orgId, { ...reviewAssessment, ...patch });
        refreshLocal();
      } else {
        const res = await fetch('/api/org/assessment-decision', {
          method: 'POST',
          headers: await authHeaders({ 'Content-Type': 'application/json', ...workspace.headers }),
          body: JSON.stringify({
            assessmentId: reviewAssessment.id,
            outcome,
            decisionNotes: decisionNotes.trim() || undefined,
            remediationOwner: requiresPlan ? remediationOwner.trim() : undefined,
            remediationDueAt: normalizedRemediationDueAt || undefined,
            residualRiskLevel,
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || 'Could not record decision.');
        }
        // The workspace's review workflow (#530) asks for a second person: nothing is
        // recorded yet, so none of the "decision recorded" steps below apply.
        const answer = (await res.json().catch(() => ({}))) as { pending?: boolean };
        if (answer.pending === true) {
          setToast({
            tone: 'ok',
            text: 'Your approval is saved. The decision is recorded once a second person confirms it.',
          });
          setIsReviewing(false);
          setReviewId(null);
          setRecoveredAssessment(null);
          setWorkflowRefresh((n) => n + 1);
          return;
        }
      }

      if (preferLocal || reviewAssessment.vendorId.startsWith('local_')) {
        syncVendorAfterLocalDecision(
          orgId,
          reviewAssessment.vendorId,
          buildVendorDecisionProjection({
            outcome,
            residualRiskLevel,
            decidedAt: patch.decidedAt,
            remediationDueAt: normalizedRemediationDueAt,
          })
        );
      }

      // A local (demo) decision has no server record, so the browser still
      // notes the flagged answers. A hosted decision records them on the
      // server, inside the decision's own audit entry.
      const exceptions = reviewExceptions;
      if (preferLocal && exceptions.length && !partner) {
        void emitAuditBestEffort({
          tenantId: orgId,
          eventType: 'exception.reviewed',
          actorId: user?.uid || null,
          objectType: 'assessment',
          objectId: reviewAssessment.id,
          payload: {
            outcome,
            exceptionIds: exceptions.slice(0, 40).map((e) => e.id),
            reasons: exceptions.slice(0, 40).map((e) => e.reason),
          },
        });
      }

      const messages: Record<DecisionOutcome, string> = {
        approved: 'Approved. Next review scheduled in 12 months.',
        conditional: 'Conditionally approved. Next review in 6 months.',
        remediate: 'Remediation recorded. Assessment stays open for follow-up.',
        rejected: 'Rejected. Portal closed and vendor assessment marked complete.',
      };
      setToast({ tone: 'ok', text: messages[outcome] });
      setWorkflowRefresh((n) => n + 1);
      setIsReviewing(false);
      setReviewId(null);
      setRecoveredAssessment(null);
    } catch (e) {
      console.error('Decision failed:', e);
      const reason = e instanceof Error && e.message ? e.message : '';
      setToast({
        tone: 'err',
        text: reason ? `Decision not recorded: ${reason}` : 'Decision failed — try again.',
      });
    } finally {
      setApproving(false);
    }
  };

  const persistAssessmentPatch = async (
    assessment: StoredAssessment,
    patch: Record<string, unknown>
  ) => {
    const preferLocal = mode === 'local' || assessment.id.startsWith('local_');
    if (preferLocal) {
      upsertLocalAssessment(orgId!, { ...assessment, ...patch } as StoredAssessment);
      refreshLocal();
    } else {
      await updateDoc(doc(db, 'assessments', assessment.id), patch);
    }
    return preferLocal;
  };

  const handleRecoverEmptyAssessment = async () => {
    if (!reviewAssessment || !orgId) return;
    if (partner) {
      notForPartner();
      return;
    }
    setRecoveringEmpty(true);
    try {
      const patch = buildRecoverEmptyAssessmentPatch(reviewAssessment, orgPackDefaults);
      const write = recoveryWrite(
        patch,
        reviewAssessment.evidenceByQuestion,
        mode === 'local' || reviewAssessment.id.startsWith('local_') || uploadsState === 'on',
      );
      await persistAssessmentPatch(reviewAssessment, write);
      const next = { ...reviewAssessment, ...write } as StoredAssessment;
      setRecoveredAssessment(next);
      setArchiveReason('');
      setToast({
        tone: 'ok',
        text: `Questionnaire rebuilt with ${patch.questionCount} questions. The vendor’s link is ready.`,
      });
      setReviewAiError('Waiting for vendor responses before AI analysis is available.');
    } catch (e) {
      console.error('Empty assessment recovery failed:', e);
      setToast({
        tone: 'err',
        text: e instanceof Error ? e.message : 'Could not rebuild questionnaire.',
      });
    } finally {
      setRecoveringEmpty(false);
    }
  };

  const handleArchiveEmptyAssessment = async () => {
    if (!reviewAssessment || !orgId) return;
    if (partner) {
      notForPartner();
      return;
    }
    setArchivingEmpty(true);
    try {
      const preferLocal = mode === 'local' || reviewAssessment.id.startsWith('local_');
      if (preferLocal) {
        const archivedBy = profile?.email || profile?.displayName || 'org-admin';
        const patch = buildArchiveEmptyAssessmentPatch({
          reason: archiveReason,
          archivedBy,
        });
        await persistAssessmentPatch(reviewAssessment, patch);
      } else {
        const res = await fetch('/api/org/archive-empty-assessment', {
          method: 'POST',
          headers: await authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            assessmentId: reviewAssessment.id,
            reason: archiveReason,
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || 'Could not archive assessment.');
        }
      }
      setToast({
        tone: 'ok',
        text: 'Empty assessment archived. Create a new assessment when you are ready to send a questionnaire.',
      });
      setIsReviewing(false);
      setReviewId(null);
      setRecoveredAssessment(null);
      setArchiveReason('');
    } catch (e) {
      console.error('Empty assessment archive failed:', e);
      setToast({
        tone: 'err',
        text: e instanceof Error ? e.message : 'Could not archive assessment.',
      });
    } finally {
      setArchivingEmpty(false);
    }
  };

  const activeCount = assessments.filter((a) => a.status !== 'Completed').length;
  const avgCompletion =
    assessments.length > 0
      ? Math.round(assessments.reduce((acc, curr) => acc + progressOf(curr), 0) / assessments.length)
      : 0;
  const overdueCount = assessments.filter((a) => {
    const status = deriveStatusFromAssessments([a]);
    return status === 'Overdue';
  }).length;

  if (authLoading) {
    return (
      <div className="flex items-center justify-center py-24 text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading…
      </div>
    );
  }

  const statCards = [
    { label: 'Active Assessments', value: activeCount, tone: 'mb-2 border-blue-500/20 bg-blue-500/10 text-blue-400' },
    { label: 'Avg Completion', value: `${avgCompletion}%`, tone: 'mb-2 border-emerald-500/20 bg-emerald-500/10 text-emerald-400' },
    { label: 'Overdue', value: overdueCount, tone: 'mb-2 border-amber-500/20 bg-amber-500/10 text-amber-400' },
    { label: 'Linked Vendors', value: vendorOptions.length, tone: 'mb-2 border-emerald-500/20 bg-emerald-500/10 text-emerald-400' },
  ];

  return (
    <AssessmentsPageHeader
      mode={mode}
      fastTrackStage={monitorFocus || openConditionsOnly ? 'monitor' : 'review'}
      onCreate={() =>
        navigate(
          vendorFilter !== 'all'
            ? `/assessments/triage?vendorId=${encodeURIComponent(vendorFilter)}`
            : '/assessments/triage'
        )
      }
    >
      {packNotices.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100/90">
          <p className="font-medium text-amber-200">
            {packNotices.length > 1 ? 'Newer assessment packs are available' : 'A newer assessment pack is available'}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {packNotices
              .map((n) => `${n.current.displayName} replaces ${getPack(n.pinnedPackId)?.displayName ?? 'an older version'}`)
              .join(', ')}
            . Assessments you already created keep their questions. Choose the version for new ones in{' '}
            <Link to="/settings" className="text-primary-text underline-offset-2 hover:underline">
              Settings
            </Link>
            .
          </p>
        </div>
      )}

      <div className="space-y-4">
        <AssessmentsStatsGrid stats={statCards} />

        <PageBand>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4">
            <label className="inline-flex items-center gap-2 text-sm text-slate-300">
              <input
                className="h-4 w-4 shrink-0 rounded border-white/20 accent-blue-500"
                type="checkbox"
                checked={openConditionsOnly}
                onChange={(e) => {
                  setOpenConditionsOnly(e.target.checked);
                  const next = new URLSearchParams(params);
                  if (e.target.checked) next.set('focus', 'monitor');
                  else next.delete('focus');
                  setParams(next, { replace: true });
                }}
              />
              Show only assessments with open conditions
            </label>
            <Link to="/settings" className="text-xs text-primary-text hover:underline">
              Check the audit trail in Settings
            </Link>
          </div>
          <AssessmentTrackerTable
            search={search}
            onSearchChange={setSearch}
            vendorFilter={vendorFilter}
            onVendorFilterChange={handleVendorFilterChange}
            vendorOptions={vendorOptions}
            onClearVendorFilter={clearVendorFilter}
            loading={loading}
            filtered={filtered}
            assessmentsCount={assessments.length}
            reminderState={reminderState}
            isLocalAssessment={isLocalAssessment}
            onOpenPortalLink={openPortalLink}
            onSendReminder={handleSendReminder}
            onChangeDueDate={mode === 'local' ? undefined : openChangeDueDate}
            onReview={handleReviewAssessment}
            onCreateNew={() => navigate('/assessments/triage')}
            reviewMarks={reviewMarks}
          />
        </PageBand>
      </div>

      {dueDateFor && (
        <ChangeDueDateDialog
          vendorName={dueDateFor.vendorName || 'Vendor'}
          currentDay={assessmentDueDay(dueDateFor)}
          contactEmail={vendors.find((v) => v.id === dueDateFor.vendorId)?.primaryContactEmail || ''}
          invitationSent={canEmailNewDueDate(dueDateFor)}
          saving={dueDateSaving}
          error={dueDateError}
          onClose={() => setDueDateFor(null)}
          onSave={(input) => void saveDueDate(input)}
        />
      )}

      {toast && (
        <div
          role={toast.tone === 'err' ? 'alert' : 'status'}
          className={cn(
            'fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] left-4 right-4 z-[200] flex items-start gap-3 rounded-xl border bg-card px-4 py-3 text-sm shadow-xl sm:left-auto sm:right-6 sm:max-w-md lg:bottom-6',
            toast.tone === 'ok' && 'border-emerald-500/40 text-emerald-100',
            toast.tone === 'warn' && 'border-amber-500/40 text-amber-100',
            toast.tone === 'err' && 'border-rose-500/50 text-rose-100'
          )}
        >
          <span className="min-w-0 flex-1 break-words">{toast.text}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss message"
            className="-mr-1 shrink-0 rounded px-1 text-slate-300 hover:text-white"
          >
            ×
          </button>
        </div>
      )}

      {recipientConfirm && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="recipient-confirm-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-6 text-sm text-slate-200">
            <h2 id="recipient-confirm-title" className="text-base font-semibold text-white">
              Send the vendor link to a new address?
            </h2>
            <p className="mt-3">
              The contact email for {recipientConfirm.assessment.vendorName || 'this vendor'} changed after this
              assessment was created.
            </p>
            <dl className="mt-3 space-y-1">
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-slate-400">Before</dt>
                <dd className="min-w-0 break-all">{recipientConfirm.from || 'No address recorded'}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-slate-400">Now</dt>
                <dd className="min-w-0 break-all font-medium text-white">{recipientConfirm.to}</dd>
              </div>
            </dl>
            <p className="mt-3 text-slate-300">
              Whoever receives this link can answer and sign as the vendor. If you continue, the vendor gets a new
              link at the new address, the earlier link stops working, and the change is recorded with your name.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-lg border border-white/15 px-3 py-2 text-slate-200 hover:bg-white/5"
                onClick={() => setRecipientConfirm(null)}
                disabled={recipientConfirm.busy}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rounded-lg bg-primary px-3 py-2 font-medium text-white hover:opacity-90 disabled:opacity-60"
                onClick={() => void confirmRecipientAndSend()}
                disabled={recipientConfirm.busy}
              >
                {recipientConfirm.busy ? 'Sending…' : 'Use new address and send'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isReviewing && reviewAssessment && (
        <Suspense
          fallback={
            <div
              className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4"
              role="dialog"
              aria-label="Loading assessment review"
              onClick={() => setIsReviewing(false)}
            >
              <div
                className="flex flex-col items-center gap-3 rounded-2xl border border-white/10 bg-slate-900 px-6 py-5"
                onClick={(e) => e.stopPropagation()}
              >
                <Loader2 className="h-8 w-8 animate-spin text-primary-text" />
                <p className="text-sm text-slate-300">Opening review…</p>
                <button
                  type="button"
                  className="text-xs text-slate-400 underline-offset-2 hover:text-white hover:underline"
                  onClick={() => setIsReviewing(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          }
        >
          <AssessmentReviewPanel
            assessment={reviewAssessment}
            decidedByLabel={decidedByDisplay(reviewAssessment, {
              uid: user?.uid,
              label: profile?.displayName || profile?.email,
            })}
            reviewAnalysis={reviewAnalysis}
            reviewAiError={reviewAiError}
            reviewManual={reviewManual}
            reviewAiLoading={reviewAiLoading}
            reviewFilter={reviewFilter}
            onReviewFilterChange={setReviewFilter}
            reviewExceptions={shownExceptions}
            exceptionsNote={noFileEvidenceNote(reviewExceptions.length - shownExceptions.length)}
            approvalNotice={
              !approval.block && approval.basis ? ANSWERS_ONLY_APPROVAL_NOTICE : undefined
            }
            decisionNotes={decisionNotes}
            onDecisionNotesChange={setDecisionNotes}
            decisionOutcome={decisionOutcome}
            onDecisionOutcomeChange={setDecisionOutcome}
            remediationOwner={remediationOwner}
            onRemediationOwnerChange={(owner) => {
              reviewFieldsDirty.current = true;
              setRemediationOwner(owner);
            }}
            remediationDueDate={remediationDueDate}
            onRemediationDueDateChange={(date) => {
              reviewFieldsDirty.current = true;
              setRemediationDueDate(date);
            }}
            residualRiskLevel={residualRiskLevel}
            onResidualRiskLevelChange={(level) => {
              reviewFieldsDirty.current = true;
              setResidualRiskLevel(level);
            }}
            archiveReason={archiveReason}
            onArchiveReasonChange={setArchiveReason}
            approving={approving}
            recoveringEmpty={recoveringEmpty}
            archivingEmpty={archivingEmpty}
            orgPackDefaults={orgPackDefaults}
            isLocal={isLocalAssessment(reviewAssessment)}
            onClose={() => setIsReviewing(false)}
            onOpenPortalLink={() => void openPortalLink(reviewAssessment)}
            onRecoverEmpty={() => void handleRecoverEmptyAssessment()}
            onArchiveEmpty={() => void handleArchiveEmptyAssessment()}
            onDecide={(outcome) => void handleDecideAssessment(outcome)}
            reviewerFields={mode === 'local' ? 'ready' : reviewOverlay}
            onDownloadDecisionPacket={() => exportReviewRecord('packet')}
            onDownloadVendorReport={() => exportReviewRecord('report')}
            vendorReportBusy={reportBusy}
          />
        </Suspense>
      )}
    </AssessmentsPageHeader>
  );
}
