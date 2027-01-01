import { SelectMenu } from '../ui/SelectMenu';
import React from 'react';
import { ANSWERS_ONLY_LABEL } from '../../lib/uploadsSwitch';
import {
  CheckCircle2,
  Loader2,
  Sparkles,
  X,
  ExternalLink,
  AlertTriangle,
  Archive,
  RefreshCw,
} from 'lucide-react';
import { motion } from 'framer-motion';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
import { cn } from '../../lib/utils';
import { FRAMEWORK_CATALOG } from '../../lib/vendor/constants';
import { SAFE_EMPTY_RECOVERY_UI } from '../../lib/vendor/safePackWording';
import {
  exceptionReasonsLabel,
  groupExceptionsByQuestion,
  type AssessmentException,
  type DecisionOutcome,
} from '../../lib/vendor/assessmentExceptions';
import {
  canRecoverEmptyAssessment,
  hasEmptyQuestionSnapshot,
} from '../../lib/vendor/emptyAssessmentRecovery';
import type { FrameworkPackDefaults } from '../../lib/vendor/orgFrameworkPacks';
import type { StoredAssessment } from '../../lib/vendor/localAssessmentStore';
import { hasTerminalOrgDecision, recordedDecisionOutcome } from '../../lib/vendor/assessmentLifecycle';
import type { RiskLevel } from '../../lib/vendor/types';
import { ReviewEvidenceList } from './ReviewEvidenceList';
import { AiEvidenceReviewCard } from './AiEvidenceReviewCard';
import { StandardCheckCard } from './StandardCheckCard';
import { ReviewWorkflowNotice } from './ReviewWorkflowNotice';
import { buildReviewSources } from '../../lib/aiReview/evidenceReview';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { useWorkspace } from '../../lib/partner/activeWorkspace';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { decisionReadiness } from '../../lib/vendor/decisionReadiness';
import {
  inQuestionnaireOrder,
  questionNumbers,
  questionnaireOrder,
  summariseAnswersByCategory,
} from '../../lib/vendor/reviewAnswerSummary';

function frameworkLabel(a: StoredAssessment): string {
  if (a.frameworkName) {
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

function dueLabel(a: StoredAssessment): string {
  return a.dueDate || (a.dueAt ? a.dueAt.slice(0, 10) : '—');
}

function shortDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatAssessmentAnswer(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'No Answer';
  return value || 'No Answer';
}

/**
 * The vendor's own comment on an answer. With uploads off this is where vendors
 * describe their evidence, and it is what AI findings quote, so the reviewer
 * must be able to read it next to the answer.
 */
function VendorComment({ text }: { text?: string }) {
  const comment = typeof text === 'string' ? text.trim() : '';
  if (!comment) return null;
  return (
    <div className="mt-2 rounded-lg border border-white/5 bg-white/[0.02] p-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Vendor comment</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-300">{comment}</p>
    </div>
  );
}

export type AssessmentReviewPanelProps = {
  assessment: StoredAssessment;
  reviewAnalysis: { summary: string; rating: string; recommendation: string } | null;
  reviewAiError: string;
  reviewManual?: boolean;
  reviewAiLoading: boolean;
  reviewFilter: 'exceptions' | 'all';
  onReviewFilterChange: (filter: 'exceptions' | 'all') => void;
  reviewExceptions: AssessmentException[];
  /** Says how many no-file rows were left out while uploads are off. Empty when none. */
  exceptionsNote?: string;
  decisionNotes: string;
  onDecisionNotesChange: (notes: string) => void;
  decisionOutcome: DecisionOutcome | null;
  onDecisionOutcomeChange: (outcome: DecisionOutcome) => void;
  remediationOwner: string;
  onRemediationOwnerChange: (owner: string) => void;
  remediationDueDate: string;
  onRemediationDueDateChange: (date: string) => void;
  residualRiskLevel: RiskLevel;
  onResidualRiskLevelChange: (level: RiskLevel) => void;
  archiveReason: string;
  onArchiveReasonChange: (reason: string) => void;
  approving: boolean;
  recoveringEmpty: boolean;
  archivingEmpty: boolean;
  orgPackDefaults: FrameworkPackDefaults;
  isLocal: boolean;
  onClose: () => void;
  onOpenPortalLink: () => void;
  onRecoverEmpty: () => void;
  onArchiveEmpty: () => void;
  onDecide: (outcome: DecisionOutcome) => void;
  onDownloadDecisionPacket?: () => void;
  /** Saves the full assessment report (answers, exceptions, decision) as a PDF file. */
  onDownloadVendorReport?: () => void;
  /** True while the PDF is being built; the button is disabled meanwhile. */
  vendorReportBusy?: boolean;
  /** Display name for who recorded the decision; falls back to the stored value. */
  decidedByLabel?: string;
  /** Private reviewer fields are incomplete until the overlay listen is ready. */
  reviewerFields?: 'loading' | 'ready' | 'error';
  /** No-upload launch: shown under the decision buttons when Approve is selected. */
  approvalNotice?: string;
};

type ReviewTab = 'findings' | 'answers' | 'decision';

export function AssessmentReviewPanel({
  assessment: reviewAssessment,
  approvalNotice,
  reviewAnalysis,
  reviewAiError,
  reviewManual = false,
  reviewAiLoading,
  reviewFilter,
  onReviewFilterChange,
  reviewExceptions,
  exceptionsNote = '',
  decisionNotes,
  onDecisionNotesChange,
  decisionOutcome,
  onDecisionOutcomeChange,
  remediationOwner,
  onRemediationOwnerChange,
  remediationDueDate,
  onRemediationDueDateChange,
  residualRiskLevel,
  onResidualRiskLevelChange,
  archiveReason,
  onArchiveReasonChange,
  approving,
  recoveringEmpty,
  archivingEmpty,
  orgPackDefaults,
  isLocal,
  onClose,
  onOpenPortalLink,
  onRecoverEmpty,
  onArchiveEmpty,
  onDecide,
  onDownloadDecisionPacket,
  onDownloadVendorReport,
  vendorReportBusy = false,
  decidedByLabel,
  reviewerFields = 'ready',
}: AssessmentReviewPanelProps) {
  const reviewQuestions = (reviewAssessment.questions || []) as { id?: string; question?: string; category?: string }[];
  // Shown in the order and with the numbers the vendor saw, not by category name.
  const { groupedExceptions, orderedQuestions, numberOf, answerSummary } = React.useMemo(
    () => ({
      groupedExceptions: inQuestionnaireOrder(groupExceptionsByQuestion(reviewExceptions), reviewQuestions),
      orderedQuestions: questionnaireOrder(reviewQuestions),
      numberOf: questionNumbers(reviewQuestions),
      answerSummary: summariseAnswersByCategory(reviewQuestions, reviewAssessment.answers),
    }),
    // reviewQuestions is derived from reviewAssessment.questions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reviewExceptions, reviewAssessment.questions, reviewAssessment.answers],
  );
  // Same test as the answer list below: the "not started" message and the table never show together.
  const hasAnswersToShow =
    progressOf(reviewAssessment) > 0 || Object.keys(reviewAssessment.answers || {}).length > 0;
  const vendorHasAnswered =
    reviewAssessment.status === 'Under Review' ||
    reviewAssessment.status === 'Completed' ||
    progressOf(reviewAssessment) > 0;
  // Tabs: "Findings" and "All answers" switch the answer list. On screens narrower
  // than the two-column layout a third tab, "Decision", takes the place of the
  // long scroll down to the decision form.
  const narrow = useMediaQuery('(max-width: 1023px)');
  // AI review runs on the caller's own organization's allowance, so it is not offered to partner staff.
  const { acting: inClientWorkspace } = useWorkspace();
  const [pane, setPane] = React.useState<'answers' | 'decision'>('answers');
  const tabsOn = !hasEmptyQuestionSnapshot(reviewAssessment);
  const showAnswersPane = !tabsOn || !narrow || pane === 'answers';
  const showDecisionPane = !tabsOn || !narrow || pane === 'decision';
  const activeTab: ReviewTab =
    narrow && pane === 'decision' ? 'decision' : reviewFilter === 'exceptions' ? 'findings' : 'answers';
  const reviewTabs: { id: ReviewTab; label: string; count?: number }[] = [
    { id: 'findings', label: 'Findings', count: vendorHasAnswered ? groupedExceptions.length : undefined },
    { id: 'answers', label: 'All answers', count: orderedQuestions.length },
    ...(narrow ? [{ id: 'decision' as const, label: 'Decision' }] : []),
  ];
  const selectTab = (id: ReviewTab) => {
    // On a very small phone the bar scrolls sideways: keep the chosen tab in view.
    document.getElementById(`review-tab-${id}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (id === 'decision') {
      setPane('decision');
      return;
    }
    setPane('answers');
    onReviewFilterChange(id === 'findings' ? 'exceptions' : 'all');
  };
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const i = reviewTabs.findIndex((t) => t.id === activeTab);
    const next =
      e.key === 'ArrowRight' ? reviewTabs[(i + 1) % reviewTabs.length]
      : e.key === 'ArrowLeft' ? reviewTabs[(i - 1 + reviewTabs.length) % reviewTabs.length]
      : e.key === 'Home' ? reviewTabs[0]
      : e.key === 'End' ? reviewTabs[reviewTabs.length - 1]
      : null;
    if (!next) return;
    e.preventDefault();
    selectTab(next.id);
    window.requestAnimationFrame(() => document.getElementById(`review-tab-${next.id}`)?.focus());
  };
  const dialogRef = React.useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, onClose);
  const titleId = `review-title-${reviewAssessment.id}`;
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-2 backdrop-blur-sm sm:p-4">
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        initial={{ scale: 0.97, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        className="glass-panel flex h-[92vh] w-full max-w-5xl flex-col rounded-2xl border border-white/10 outline-none sm:h-[85vh]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/5 p-4 sm:p-6">
          <div className="min-w-0">
            <h2 id={titleId} className="mb-1 truncate text-xl font-bold leading-tight text-white">
              {reviewAssessment.vendorName}
            </h2>
            <p className="text-xs font-medium text-slate-400">
              {frameworkLabel(reviewAssessment)} · Answers that need a closer look come first
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Due {dueLabel(reviewAssessment)}
              {reviewAssessment.sentAt ? ` · Sent ${shortDate(reviewAssessment.sentAt)}` : ''}
              {reviewAssessment.completedAt
                ? ` · Completed ${shortDate(reviewAssessment.completedAt)}`
                : ''}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="Close review"
            className="shrink-0 text-slate-400 hover:text-white"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </Button>
        </div>

        <div className="custom-scrollbar flex-1 overflow-y-auto p-4 sm:p-8">
          {tabsOn && (
            <div
              role="tablist"
              aria-label="Review sections"
              onKeyDown={onTabKeyDown}
              className="sticky -top-4 z-10 -mx-4 -mt-4 mb-6 flex gap-0 overflow-x-auto overflow-y-hidden sm:gap-1 border-b border-white/10 bg-card px-4 sm:-top-8 sm:-mx-8 sm:-mt-8 sm:px-8"
            >
              {reviewTabs.map((tab) => {
                const selected = tab.id === activeTab;
                return (
                  <button
                    key={tab.id}
                    id={`review-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={tab.id === 'decision' ? 'review-pane-decision' : 'review-pane-answers'}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => selectTab(tab.id)}
                    className={cn(
                      'flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-2 py-3 text-sm font-semibold focus-visible:outline-offset-[-2px] sm:px-3',
                      selected
                        ? 'border-primary text-white'
                        : 'border-transparent text-slate-400 hover:text-slate-200',
                    )}
                  >
                    {tab.label}
                    {tab.count !== undefined && (
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums',
                          tab.id === 'findings' && tab.count > 0
                            ? 'border border-amber-500/30 bg-amber-500/10 text-amber-200'
                            : 'bg-white/10 text-slate-300',
                        )}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
            <div
              id="review-pane-answers"
              role={tabsOn ? 'tabpanel' : undefined}
              aria-labelledby={tabsOn && activeTab !== 'decision' ? `review-tab-${activeTab}` : undefined}
              hidden={!showAnswersPane}
              className="space-y-8 lg:col-span-2"
            >
              {!inClientWorkspace && !hasEmptyQuestionSnapshot(reviewAssessment) && (
                <AiEvidenceReviewCard
                  assessment={reviewAssessment}
                  isLocal={isLocal}
                  onAddToNotes={(text) => {
                    const fresh = text
                      .split('\n')
                      .filter((line) => line && !decisionNotes.includes(line))
                      .join('\n');
                    if (!fresh) return;
                    onDecisionNotesChange(
                      decisionNotes.trim() ? `${decisionNotes.trimEnd()}\n${fresh}` : fresh,
                    );
                  }}
                />
              )}
              {!inClientWorkspace && !hasEmptyQuestionSnapshot(reviewAssessment) && (
                <StandardCheckCard
                  assessmentId={reviewAssessment.id}
                  isLocal={isLocal}
                  hasAnswers={buildReviewSources(reviewAssessment).sources.length > 0}
                  onAddToNotes={(text, replaces) => {
                    if (!text || decisionNotes.includes(text)) return;
                    // Only the block this card added itself is replaced; lines the reviewer typed stay.
                    if (replaces && decisionNotes.includes(replaces)) {
                      // A function, so that a "$" in a reviewer's reason is kept as typed.
                      onDecisionNotesChange(decisionNotes.replace(replaces, () => text));
                      return;
                    }
                    onDecisionNotesChange(decisionNotes.trim() ? `${decisionNotes.trimEnd()}\n${text}` : text);
                  }}
                />
              )}
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-xs font-bold uppercase tracking-[0.15em] text-slate-400">
                  {hasEmptyQuestionSnapshot(reviewAssessment)
                    ? 'No questions'
                    : 'Vendor answers'}
                </h3>
              </div>
              {!hasEmptyQuestionSnapshot(reviewAssessment) && hasAnswersToShow && answerSummary.length > 0 && (
                <div
                  className="mb-5 overflow-x-auto rounded-xl border border-white/5"
                  data-testid="answer-summary"
                  role="region"
                  aria-label="Answers per category"
                  tabIndex={0}
                >
                  <table className="w-full min-w-[30rem] text-left text-xs">
                    <caption className="sr-only">Answers per category</caption>
                    <thead className="text-slate-400">
                      <tr className="border-b border-white/5">
                        <th scope="col" className="px-3 py-2 font-medium">Category</th>
                        <th scope="col" className="px-2 py-2 text-right font-medium">Yes</th>
                        <th scope="col" className="px-2 py-2 text-right font-medium">Partially</th>
                        <th scope="col" className="px-2 py-2 text-right font-medium">No</th>
                        <th scope="col" className="px-2 py-2 text-right font-medium">N/A</th>
                        <th scope="col" className="px-2 py-2 text-right font-medium">Other</th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">No answer</th>
                      </tr>
                    </thead>
                    <tbody className="tabular-nums text-slate-200">
                      {answerSummary.map((row) => (
                        <tr key={row.category} className="border-b border-white/5 last:border-0">
                          <th scope="row" className="px-3 py-2 font-medium text-slate-200">
                            {row.category}
                            <span className="ml-1.5 font-normal text-slate-400">({row.total})</span>
                          </th>
                          <td className={cn('px-2 py-2 text-right', row.yes ? 'text-emerald-300' : 'text-slate-400')}>{row.yes}</td>
                          <td className={cn('px-2 py-2 text-right', row.partially ? 'font-semibold text-amber-300' : 'text-slate-400')}>{row.partially}</td>
                          <td className={cn('px-2 py-2 text-right', row.no ? 'font-semibold text-rose-300' : 'text-slate-400')}>{row.no}</td>
                          <td className={cn('px-2 py-2 text-right', row.notApplicable ? 'text-slate-200' : 'text-slate-400')}>{row.notApplicable}</td>
                          <td className={cn('px-2 py-2 text-right', row.other ? 'text-slate-200' : 'text-slate-400')}>{row.other}</td>
                          <td className={cn('px-3 py-2 text-right', row.unanswered ? 'font-semibold text-amber-300' : 'text-slate-400')}>{row.unanswered}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {hasEmptyQuestionSnapshot(reviewAssessment) ? (
                <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-6 space-y-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
                    <div>
                      <p className="text-sm font-medium text-amber-100">
                        This assessment has no questions
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        The vendor cannot answer it. Rebuild the questions from its assessment packs,
                        or archive it with a reason and create a new assessment.
                      </p>
                    </div>
                  </div>
                  {canRecoverEmptyAssessment(reviewAssessment, orgPackDefaults) ? (
                    <Button
                      size="sm"
                      className="bg-primary text-white hover:bg-primary/90"
                      disabled={recoveringEmpty || archivingEmpty}
                      onClick={onRecoverEmpty}
                    >
                      {recoveringEmpty ? (
                        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="mr-2 h-3.5 w-3.5" />
                      )}
                      Rebuild from assessment packs
                    </Button>
                  ) : (
                    <p className="text-xs text-amber-200/80">
                      {SAFE_EMPTY_RECOVERY_UI}
                    </p>
                  )}
                  <div className="space-y-2 border-t border-white/5 pt-4">
                    <label
                      htmlFor={`archive-reason-${reviewAssessment.id}`}
                      className="block text-xs font-semibold text-slate-300"
                    >
                      Archive reason
                    </label>
                    <Input
                      id={`archive-reason-${reviewAssessment.id}`}
                      value={archiveReason}
                      onChange={(e) => onArchiveReasonChange(e.target.value)}
                      placeholder="e.g. Created without questions, never sent"
                      className="border-white/10 bg-slate-950 text-sm text-white"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-rose-500/40 text-rose-200 hover:bg-rose-500/10"
                      disabled={archivingEmpty || recoveringEmpty || !archiveReason.trim()}
                      onClick={onArchiveEmpty}
                    >
                      {archivingEmpty ? (
                        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Archive className="mr-2 h-3.5 w-3.5" />
                      )}
                      Archive empty assessment
                    </Button>
                  </div>
                </div>
              ) : progressOf(reviewAssessment) === 0 &&
                !Object.keys(reviewAssessment.answers || {}).length ? (
                <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-6 space-y-3">
                  <p className="text-sm font-medium text-amber-100">
                    Vendor has not started this assessment yet.
                  </p>
                  <p className="text-xs text-slate-400">
                    Share the portal link so they can answer. Review will show responses here once
                    progress moves above 0%.
                  </p>
                  {!isLocal && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-amber-500/40 text-amber-100"
                      onClick={onOpenPortalLink}
                    >
                      <ExternalLink className="mr-2 h-3.5 w-3.5" />
                      Open portal in new tab
                    </Button>
                  )}
                </div>
              ) : reviewFilter === 'exceptions' ? (
                <>
                  {exceptionsNote && (
                    <p
                      className="mb-3 rounded-xl border border-white/10 bg-white/5 p-3 text-xs text-slate-300"
                      data-testid="no-file-evidence-note"
                    >
                      {exceptionsNote}
                    </p>
                  )}
                  {groupedExceptions.length === 0 ? (
                    <p className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4 text-sm text-emerald-200">
                      {exceptionsNote
                        ? 'No answers flagged. Switch to All answers for a full walkthrough.'
                        : 'No exceptions flagged — answers look complete. Switch to All answers for a full walkthrough.'}
                    </p>
                  ) : (
                    groupedExceptions.map((ex) => (
                      <div key={ex.id} className="space-y-3">
                        <div className="flex gap-4">
                          <span className="mt-1 min-w-[1.25rem] font-mono text-xs text-slate-400" title="Question number in the questionnaire">
                            {numberOf.has(ex.id) && (
                              <>
                                <span className="sr-only">Question </span>
                                {String(numberOf.get(ex.id)).padStart(2, '0')}
                              </>
                            )}
                          </span>
                          <div className="flex-1">
                            <p className="mb-2 text-sm font-medium text-slate-200">{ex.question}</p>
                            <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4">
                              <p className="text-sm font-medium text-amber-100">
                                {ex.reasons.includes('unanswered')
                                  ? 'No response provided.'
                                  : formatAssessmentAnswer(ex.answer)}
                              </p>
                              <p className="mt-1 text-xs text-amber-300">
                                {exceptionReasonsLabel(ex.reasons, ex.evidenceStatus)}
                              </p>
                            </div>
                            <VendorComment text={reviewAssessment.comments?.[ex.id]} />
                            <ReviewEvidenceList
                              assessmentId={reviewAssessment.id}
                              items={reviewAssessment.evidenceByQuestion?.[ex.id]}
                              trustMap={reviewAssessment.evidenceTrustByStoragePath}
                              allowDownload={!isLocal}
                            />
                            <div className="mt-2 flex items-center gap-2">
                              <Badge
                                variant="outline"
                                className="border-white/10 px-1.5 py-0 text-xs text-slate-400"
                              >
                                {ex.category}
                              </Badge>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </>
              ) : (
                <>
                  {orderedQuestions.map((q, idx) => (
                    <div key={q.id || idx} className="space-y-3">
                      <div className="flex gap-4">
                        <span className="mt-1 font-mono text-xs text-slate-400" title="Question number in the questionnaire">
                          <span className="sr-only">Question </span>
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <div className="flex-1">
                          <p className="mb-2 text-sm font-medium text-slate-200">{q.question}</p>
                          <div className="rounded-xl border border-white/5 bg-white/[0.03] p-4">
                            <p className="text-sm font-medium text-primary-text">
                              {q.id && reviewAssessment.answers?.[q.id]
                                ? formatAssessmentAnswer(reviewAssessment.answers[q.id])
                                : 'No response provided.'}
                            </p>
                          </div>
                          {q.id && <VendorComment text={reviewAssessment.comments?.[q.id]} />}
                          {q.id && (
                            <ReviewEvidenceList
                              assessmentId={reviewAssessment.id}
                              items={reviewAssessment.evidenceByQuestion?.[q.id]}
                              trustMap={reviewAssessment.evidenceTrustByStoragePath}
                              allowDownload={!isLocal}
                            />
                          )}
                          {q.category && (
                            <div className="mt-2 flex items-center gap-2">
                              <Badge
                                variant="outline"
                                className="border-white/10 px-1.5 py-0 text-xs text-slate-400"
                              >
                                {q.category}
                              </Badge>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                  {!(reviewAssessment.questions || []).length && (
                    <p className="text-sm text-slate-400">No question responses yet.</p>
                  )}
                </>
              )}
            </div>

            <div
              id="review-pane-decision"
              role={tabsOn && narrow ? 'tabpanel' : undefined}
              aria-labelledby={tabsOn && narrow ? 'review-tab-decision' : undefined}
              hidden={!showDecisionPane}
              className="space-y-6"
            >
              <h3 className="text-xs font-bold uppercase tracking-[0.15em] text-slate-400">AI suggestion</h3>
              <Card className="overflow-hidden border-blue-500/20 bg-blue-500/5">
                <CardHeader className="pb-2">
                  <CardTitle as="h4" className="flex items-center gap-2 text-sm font-bold text-blue-300">
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    Automated scoring
                  </CardTitle>
                  <p className="text-xs text-slate-400">
                    A starting point for your review, not a decision. You record the decision below.
                  </p>
                </CardHeader>
                <CardContent>
                  {!reviewAnalysis ? (
                    <div className="flex items-center gap-3 py-4 text-xs text-slate-400" aria-live="polite">
                      {reviewAiLoading ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          Running AI analysis…
                        </>
                      ) : reviewManual ? (
                        <p data-testid="review-manual-mode">
                          Manual review. Automated analysis is not available for this session. Answers and the decision below still work.
                        </p>
                      ) : (
                        <span className="text-slate-400">
                          {reviewAiError || 'Analysis available after vendor responds.'}
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-4 pt-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-400">Suggested rating</span>
                        <span
                          className={cn(
                            'font-mono text-3xl font-black',
                            ['A', 'B'].includes(reviewAnalysis.rating)
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          )}
                        >
                          {reviewAnalysis.rating}
                        </span>
                      </div>
                      <p className="border-l-2 border-primary py-1 pl-3 text-xs leading-relaxed text-slate-300">
                        &quot;{reviewAnalysis.summary}&quot;
                      </p>
                      <div className="rounded-lg border border-blue-500/20 bg-blue-500/10 p-3">
                        <p className="mb-1 text-xs font-semibold text-blue-200">
                          Suggested next step
                        </p>
                        <p className="text-xs text-slate-300">{reviewAnalysis.recommendation}</p>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {!hasEmptyQuestionSnapshot(reviewAssessment) && (
                <ReviewWorkflowNotice
                  assessment={reviewAssessment}
                  isLocal={isLocal}
                  onUseApproval={(approval) => {
                    if (approval.outcome === 'approved' || approval.outcome === 'conditional') {
                      onDecisionOutcomeChange(approval.outcome);
                    }
                    if ((['Critical', 'High', 'Medium', 'Low'] as string[]).includes(approval.residualRiskLevel)) {
                      onResidualRiskLevelChange(approval.residualRiskLevel as RiskLevel);
                    }
                    onDecisionNotesChange(approval.decisionNotes);
                    onRemediationOwnerChange(approval.remediationOwner);
                    onRemediationDueDateChange(approval.remediationDueAt.slice(0, 10));
                  }}
                />
              )}
              {!hasEmptyQuestionSnapshot(reviewAssessment) && (
                <AssessmentDecisionBar
                  decisionOutcome={decisionOutcome}
                  onDecisionOutcomeChange={onDecisionOutcomeChange}
                  decisionNotes={decisionNotes}
                  onDecisionNotesChange={onDecisionNotesChange}
                  remediationOwner={remediationOwner}
                  onRemediationOwnerChange={onRemediationOwnerChange}
                  remediationDueDate={remediationDueDate}
                  onRemediationDueDateChange={onRemediationDueDateChange}
                  residualRiskLevel={residualRiskLevel}
                  onResidualRiskLevelChange={onResidualRiskLevelChange}
                  approving={approving}
                  assessment={reviewAssessment}
                  onDecide={onDecide}
                  onDownloadDecisionPacket={onDownloadDecisionPacket}
                  onDownloadVendorReport={onDownloadVendorReport}
                  vendorReportBusy={vendorReportBusy}
                  decidedByLabel={decidedByLabel}
                  reviewerFields={reviewerFields}
                  approvalNotice={approvalNotice}
                />
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

const OUTCOME_LABELS: Record<string, { label: string; className: string }> = {
  approved: { label: 'Approved', className: 'text-emerald-400' },
  conditional: { label: 'Conditionally approved', className: 'text-amber-400' },
  rejected: { label: 'Rejected', className: 'text-rose-400' },
};

function formatDecisionDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/** Read-only view once a terminal decision exists; the server refuses a second decision (409). */
function RecordedDecision({
  assessment,
  onDownloadDecisionPacket,
  onDownloadVendorReport,
  vendorReportBusy,
  decidedByLabel,
  reviewerFields = 'ready',
}: {
  assessment: StoredAssessment;
  onDownloadDecisionPacket?: () => void;
  onDownloadVendorReport?: () => void;
  vendorReportBusy?: boolean;
  decidedByLabel?: string;
  reviewerFields?: 'loading' | 'ready' | 'error';
}) {
  const outcome = OUTCOME_LABELS[String(assessment.decisionOutcome)] ?? {
    label: String(assessment.decisionOutcome),
    className: 'text-slate-200',
  };
  const privateReady = reviewerFields === 'ready';
  const rows: [string, string][] = [
    ['Decided at', formatDecisionDate(assessment.decidedAt)],
  ];
  if (privateReady) {
    rows.unshift(['Decided by', decidedByLabel || assessment.decidedByName || assessment.decidedBy || '—']);
    rows.push(['Residual risk', assessment.residualRiskLevel || '—']);
    if (assessment.remediationOwner) rows.push(['Remediation owner', assessment.remediationOwner]);
  } else {
    rows.push([
      'Reviewer record',
      reviewerFields === 'error' ? 'Unavailable — not a complete decision record' : 'Loading — not a complete decision record',
    ]);
  }
  if (assessment.remediationDueAt) rows.push(['Remediation due', assessment.remediationDueAt.slice(0, 10)]);
  if (assessment.approvalBasis === 'answers_only') rows.push(['Approval basis', ANSWERS_ONLY_LABEL]);

  return (
    <div className="rounded-2xl border border-white/5 bg-white/[0.02] p-6">
      <h4 className="mb-4 text-xs font-bold uppercase tracking-widest text-white">Decision recorded</h4>
      <p className={cn('mb-3 text-sm font-bold', outcome.className)}>{outcome.label}</p>
      <dl className="mb-3 space-y-1 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-slate-400">{label}</dt>
            <dd className="text-right text-slate-200">{value}</dd>
          </div>
        ))}
      </dl>
      {privateReady && assessment.decisionNotes && (
        <p className="mb-3 whitespace-pre-wrap rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-slate-300">
          {assessment.decisionNotes}
        </p>
      )}
      <p className="mb-3 text-xs text-slate-400">
        This decision is final. Send a new assessment to re-review this vendor.
      </p>
      {onDownloadVendorReport && (
        <Button
          type="button"
          className="mb-2 w-full bg-primary text-white hover:bg-primary/90"
          onClick={onDownloadVendorReport}
          disabled={vendorReportBusy}
          aria-busy={vendorReportBusy || undefined}
          data-testid="download-vendor-report"
        >
          {vendorReportBusy ? 'Preparing PDF…' : 'Download PDF report'}
        </Button>
      )}
      {onDownloadDecisionPacket && (
        <Button
          type="button"
          variant="outline"
          className="w-full border-white/10 text-slate-200"
          onClick={onDownloadDecisionPacket}
        >
          Download decision PDF
        </Button>
      )}
    </div>
  );
}

function AssessmentDecisionBar({
  decisionOutcome,
  onDecisionOutcomeChange,
  decisionNotes,
  onDecisionNotesChange,
  remediationOwner,
  onRemediationOwnerChange,
  remediationDueDate,
  onRemediationDueDateChange,
  residualRiskLevel,
  onResidualRiskLevelChange,
  approving,
  assessment,
  onDecide,
  onDownloadDecisionPacket,
  onDownloadVendorReport,
  vendorReportBusy,
  decidedByLabel,
  reviewerFields,
  approvalNotice,
}: {
  decisionOutcome: DecisionOutcome | null;
  onDecisionOutcomeChange: (outcome: DecisionOutcome) => void;
  decisionNotes: string;
  onDecisionNotesChange: (notes: string) => void;
  remediationOwner: string;
  onRemediationOwnerChange: (owner: string) => void;
  remediationDueDate: string;
  onRemediationDueDateChange: (date: string) => void;
  residualRiskLevel: RiskLevel;
  onResidualRiskLevelChange: (level: RiskLevel) => void;
  approving: boolean;
  assessment: StoredAssessment;
  onDecide: (outcome: DecisionOutcome) => void;
  onDownloadDecisionPacket?: () => void;
  onDownloadVendorReport?: () => void;
  vendorReportBusy?: boolean;
  decidedByLabel?: string;
  reviewerFields?: 'loading' | 'ready' | 'error';
  approvalNotice?: string;
}) {
  if (hasTerminalOrgDecision(assessment)) {
    return (
      <RecordedDecision
        assessment={assessment}
        onDownloadDecisionPacket={onDownloadDecisionPacket}
        onDownloadVendorReport={onDownloadVendorReport}
        vendorReportBusy={vendorReportBusy}
        decidedByLabel={decidedByLabel}
        reviewerFields={reviewerFields}
      />
    );
  }
  if (reviewerFields === 'loading' || reviewerFields === 'error') {
    return (
      <div className="rounded-2xl border border-white/5 bg-white/[0.02] p-6">
        <h4 className="mb-4 text-xs font-bold uppercase tracking-widest text-white">
          Your decision
        </h4>
        <p className="text-xs text-slate-300">
          {reviewerFields === 'error'
            ? 'Unavailable — not a complete decision record'
            : 'Loading — not a complete decision record'}
        </p>
      </div>
    );
  }
  const readiness = decisionReadiness({
    vendorHasAnswered:
      assessment.status === 'Under Review' ||
      assessment.status === 'Completed' ||
      progressOf(assessment) > 0,
    outcome: decisionOutcome,
    notes: decisionNotes,
    remediationOwner,
    remediationDueDate,
  });
  return (
    <div className="rounded-2xl border border-white/5 bg-white/[0.02] p-6">
      <h4 className="mb-4 text-xs font-bold uppercase tracking-widest text-white">
        Your decision
      </h4>
      <fieldset className="mb-3">
      <legend className="mb-2 text-xs font-semibold text-slate-300">Outcome</legend>
      <div className="grid grid-cols-2 gap-2">
        {(
          [
            ['approved', 'Approve'],
            ['conditional', 'Conditional'],
            ['remediate', 'Remediate'],
            ['rejected', 'Reject'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => onDecisionOutcomeChange(id)}
            aria-pressed={decisionOutcome === id}
            className={cn(
              'min-h-[40px] rounded-lg border px-2 py-2 text-xs font-semibold',
              decisionOutcome === id
                ? 'border-primary bg-primary/20 text-primary-text'
                : 'border-white/10 text-slate-300 hover:bg-white/5'
            )}
          >
            {label}
          </button>
        ))}
      </div>
      </fieldset>
      <label htmlFor={`decision-notes-${assessment.id}`} className="mb-1 block text-xs font-semibold text-slate-300">
        {decisionOutcome === 'conditional' || decisionOutcome === 'remediate'
          ? 'Conditions / remediation notes (required)'
          : 'Notes (optional)'}
      </label>
      <textarea
        id={`decision-notes-${assessment.id}`}
        value={decisionNotes}
        onChange={(e) => onDecisionNotesChange(e.target.value)}
        placeholder={
          decisionOutcome === 'conditional' || decisionOutcome === 'remediate'
            ? 'Required: conditions / remediation notes…'
            : 'Optional notes for the audit trail…'
        }
        className="mb-3 min-h-[88px] w-full rounded-xl border border-input bg-black/30 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-400"
      />
      <div className="mb-3">
        <span id={`residual-risk-label-${assessment.id}`} className="block text-xs font-semibold text-slate-300">
          Residual risk
        </span>
        <SelectMenu
          aria-labelledby={`residual-risk-label-${assessment.id}`}
          className="mt-1 block w-full"
          value={residualRiskLevel}
          onChange={(level) => onResidualRiskLevelChange(level as RiskLevel)}
          options={(['Critical', 'High', 'Medium', 'Low'] as RiskLevel[]).map((level) => ({
            value: level,
            label: level,
          }))}
        />
      </div>
      {(decisionOutcome === 'conditional' || decisionOutcome === 'remediate') && (
        <div className="mb-3 grid grid-cols-1 gap-3">
          <label className="text-xs font-semibold text-slate-300">
            Remediation owner
            <input
              type="text"
              value={remediationOwner}
              onChange={(e) => onRemediationOwnerChange(e.target.value)}
              placeholder="Accountable owner"
              className="mt-1 h-10 w-full rounded-lg border border-input bg-black/30 px-3 text-sm text-white placeholder:text-slate-400"
            />
          </label>
          <label className="text-xs font-semibold text-slate-300">
            Due date
            <input
              type="date"
              value={remediationDueDate}
              onChange={(e) => onRemediationDueDateChange(e.target.value)}
              className="mt-1 h-10 w-full rounded-lg border border-input bg-black/30 px-3 text-sm text-white [color-scheme:dark] placeholder:text-slate-400"
            />
          </label>
        </div>
      )}
      <div className="space-y-3">
        {readiness.some((item) => !item.done) && (
          <div data-testid="decision-readiness" id={`decision-readiness-${assessment.id}`}>
            <p className="mb-1 text-xs font-semibold text-slate-300">Before you can record this</p>
            <ul className="space-y-1">
              {readiness.map((item) => (
                <li key={item.id} className="flex items-center gap-2 text-xs text-slate-300">
                  {item.done ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-slate-400" aria-hidden="true" />
                  )}
                  <span>
                    {item.label}
                    <span className="sr-only">{item.done ? ' (done)' : ' (still needed)'}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Button
          className={cn(
            'w-full font-bold text-white disabled:opacity-40',
            decisionOutcome === null
              ? 'bg-slate-600'
              : decisionOutcome === 'rejected'
                ? 'bg-rose-600 hover:bg-rose-500'
                : decisionOutcome === 'remediate'
                  ? 'bg-amber-600 hover:bg-amber-500'
                  : 'bg-emerald-600 hover:bg-emerald-500'
          )}
          disabled={approving || decisionOutcome === null || !readiness.every((item) => item.done)}
          aria-describedby={
            readiness.some((item) => !item.done) ? `decision-readiness-${assessment.id}` : undefined
          }
          onClick={() => {
            if (decisionOutcome) onDecide(decisionOutcome);
          }}
        >
          {approving ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <CheckCircle2 className="mr-2 h-4 w-4" />
          )}
          {decisionOutcome === null && 'Record decision'}
          {decisionOutcome === 'approved' && 'Approve & close'}
          {decisionOutcome === 'conditional' && 'Conditional approve'}
          {decisionOutcome === 'remediate' && 'Record remediation'}
          {decisionOutcome === 'rejected' && 'Reject & close'}
        </Button>
        {decisionOutcome === 'approved' && approvalNotice && (
          <p className="text-xs text-amber-300" data-testid="answers-only-approval-notice">
            {approvalNotice}
          </p>
        )}
        {onDownloadDecisionPacket && (
          <Button
            type="button"
            variant="outline"
            className="w-full border-white/10 text-slate-200"
            onClick={onDownloadDecisionPacket}
          >
            {recordedDecisionOutcome(assessment)
              ? 'Download decision PDF'
              : 'Download draft summary'}
          </Button>
        )}
        {onDownloadVendorReport && (
          <Button
            type="button"
            variant="outline"
            className="w-full border-white/10 text-slate-200"
            onClick={onDownloadVendorReport}
            disabled={vendorReportBusy}
            aria-busy={vendorReportBusy || undefined}
            data-testid="download-vendor-report"
          >
            {vendorReportBusy
              ? 'Preparing PDF…'
              : recordedDecisionOutcome(assessment)
                ? 'Download PDF report'
                : 'Download draft PDF report'}
          </Button>
        )}
        {!recordedDecisionOutcome(assessment) && (onDownloadDecisionPacket || onDownloadVendorReport) && (
          <p className="text-xs text-slate-400" data-testid="draft-downloads-note">
            Downloads are drafts until a decision is recorded.
          </p>
        )}
      </div>
    </div>
  );
}
