import { SelectMenu } from '../ui/SelectMenu';
import React from 'react';
import { assessmentDueDay } from '../../lib/vendor/dueDate';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Link } from 'react-router-dom';
import {
  Plus,
  Search,
  ExternalLink,
  CheckCircle2,
  Loader2,
  FileText,
  Mail,
  CalendarClock,
  AlertTriangle,
  ClipboardCheck,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
import { assessmentStatusClasses } from '../../lib/vendor/risk';
import { cn, PINNED_ACTION_CELL } from '../../lib/utils';
import {
  deriveStatusFromAssessments,
  type StoredAssessment,
} from '../../lib/vendor/localAssessmentStore';
import { isBackWithVendorForRemediation, isResubmittedAfterRemediation } from '../../lib/vendor/assessmentLifecycle';
import { FRAMEWORK_CATALOG } from '../../lib/vendor/constants';
import { canChangeDueDate } from '../../lib/vendor/changeDueDate';
import { hasEmptyQuestionSnapshot } from '../../lib/vendor/emptyAssessmentRecovery';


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
  return assessmentDueDay(a) || '—';
}

function shortDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function lifecycleDatesLabel(a: StoredAssessment): string {
  const parts: string[] = [];
  if (a.sentAt) parts.push(`Sent ${shortDate(a.sentAt)}`);
  if (a.completedAt) parts.push(`Done ${shortDate(a.completedAt)}`);
  return parts.join(' · ') || '—';
}

function rowStatus(a: StoredAssessment): string {
  return (
    deriveStatusFromAssessments([
      {
        status: a.status,
        dueAt: a.dueAt,
        dueDate: a.dueDate,
        decisionOutcome: a.decisionOutcome,
        portalOpen: a.portalOpen,
        progressPct: progressOf(a),
        progress: progressOf(a),
      },
    ]) || a.status
  );
}

/** The reminder names the first due date, so it is not for a vendor who is correcting after "remediate". */
function canSendReminder(a: StoredAssessment): boolean {
  return a.status !== 'Completed' && a.status !== 'Under Review' && !isBackWithVendorForRemediation(a);
}

const DECISION_LABELS: Record<string, { label: string; className: string }> = {
  approved: { label: 'Approved', className: 'text-emerald-400' },
  conditional: { label: 'Conditional', className: 'text-amber-400' },
  remediate: { label: 'Remediate', className: 'text-orange-400' },
  rejected: { label: 'Rejected', className: 'text-rose-400' },
};

function decisionLabel(a: StoredAssessment): { label: string; className: string } | null {
  if (isResubmittedAfterRemediation(a)) return null;
  const outcome = typeof a.decisionOutcome === 'string' ? a.decisionOutcome : '';
  return DECISION_LABELS[outcome] ?? null;
}

/** Row clicks open the review unless the click landed on a link or control inside the row. */
function isInteractiveTarget(target: EventTarget | null, row: HTMLElement): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== row) {
    if (el.matches('a, button, input, select, textarea, [role="button"]')) return true;
    el = el.parentElement;
  }
  return false;
}

function AssessmentEmptyState({
  hasAnyAssessments,
  onCreateNew,
}: {
  hasAnyAssessments: boolean;
  onCreateNew: () => void;
}) {
  return (
    <tr>
      <td colSpan={6} className="px-4 py-14 text-center text-slate-400">
        <p className="mb-4 text-sm text-slate-400">
          {hasAnyAssessments
            ? 'No assessments match this filter.'
            : 'No assessments yet. Start with risk triage to pick the scope, then send the questionnaire.'}
        </p>
        <Button className="bg-primary text-white hover:bg-primary/90" onClick={onCreateNew}>
          <Plus className="mr-2 h-4 w-4" />
          New assessment
        </Button>
      </td>
    </tr>
  );
}

export type AssessmentTrackerTableProps = {
  search: string;
  onSearchChange: (value: string) => void;
  vendorFilter: string;
  onVendorFilterChange: (vendorId: string) => void;
  vendorOptions: { id: string; name: string }[];
  onClearVendorFilter: () => void;
  loading: boolean;
  filtered: StoredAssessment[];
  assessmentsCount: number;
  reminderState: Record<string, 'sending' | 'sent' | 'error'>;
  isLocalAssessment: (a: StoredAssessment) => boolean;
  onOpenPortalLink: (a: StoredAssessment) => void;
  onSendReminder: (a: StoredAssessment) => void;
  /** Opens the change-due-date dialog; the button is hidden when not given. */
  onChangeDueDate?: (a: StoredAssessment) => void;
  onReview: (a: StoredAssessment) => void;
  onCreateNew: () => void;
  /** Review workflow marks by assessment id (#530): a waiting approval or a late review. */
  reviewMarks?: Record<string, string>;
};

export function AssessmentTrackerTable({
  search,
  onSearchChange,
  vendorFilter,
  onVendorFilterChange,
  vendorOptions,
  onClearVendorFilter,
  loading,
  filtered,
  assessmentsCount,
  reminderState,
  isLocalAssessment,
  onOpenPortalLink,
  onSendReminder,
  onChangeDueDate,
  onReview,
  onCreateNew,
  reviewMarks,
}: AssessmentTrackerTableProps) {
  // One layout at a time: a card list on phones, the table from the md breakpoint up.
  // Cards below 1280px: the table's own columns need about 780px and the app menu
  // takes 256px, so on a smaller screen either the due date slides out of view or the
  // vendor name is squeezed to a few letters.
  const isPhone = useMediaQuery('(max-width: 1279px)');
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-white/5 p-4">
        <div className="relative min-w-[200px] max-w-sm flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search assessments..."
            className="border-white/10 bg-black/20 pl-10 text-white"
          />
        </div>
        <SelectMenu
          aria-label="Filter by vendor"
          className="min-w-[12rem]"
          value={vendorFilter}
          onChange={onVendorFilterChange}
          options={[
            { value: 'all', label: 'All vendors' },
            ...vendorOptions.map((v) => ({ value: v.id, label: v.name })),
          ]}
        />
        {vendorFilter !== 'all' && (
          <Button type="button" variant="outline" className="border-white/10" onClick={onClearVendorFilter}>
            Clear vendor filter
          </Button>
        )}
        <span className="text-xs text-slate-400" aria-live="polite">
          Showing {filtered.length} of {assessmentsCount}
        </span>
      </div>

      {isPhone ? (
        <ul className="divide-y divide-white/5" aria-label="Assessments" data-testid="assessment-cards">
          {loading && (
            <li className="px-4 py-10 text-center text-slate-400">
              <Loader2 className="mx-auto mb-2 h-6 w-6 animate-spin" aria-hidden="true" />
              Loading assessments…
            </li>
          )}
          {!loading && filtered.length === 0 && (
            <li className="px-4 py-10 text-center">
              <p className="mb-4 text-sm text-slate-400">
                {assessmentsCount > 0
                  ? 'No assessments match this filter.'
                  : 'No assessments yet. Start with risk triage to pick the scope, then send the questionnaire.'}
              </p>
              <Button className="bg-primary text-white hover:bg-primary/90" onClick={onCreateNew}>
                <Plus className="mr-2 h-4 w-4" />
                New assessment
              </Button>
            </li>
          )}
          {!loading &&
            filtered.map((a) => (
              <li key={a.id} className="space-y-3 px-4 py-4">
                <div className="min-w-0">
                  <Link
                    to={`/vendors/${a.vendorId}/impact`}
                    className="block break-words text-base font-medium text-slate-100 hover:text-primary-text hover:underline"
                  >
                    {a.vendorName || 'Vendor'}
                  </Link>
                  <p className="mt-0.5 break-words text-sm text-slate-400">{frameworkLabel(a)}</p>
                  {hasEmptyQuestionSnapshot(a) && a.status !== 'Completed' && (
                    <p className="mt-1 inline-flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-amber-300">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      Empty questionnaire
                    </p>
                  )}
                  {reviewMarks?.[a.id] && (
                    <p className="mt-1 text-xs font-semibold text-amber-300" data-testid="review-workflow-mark">
                      {reviewMarks[a.id]}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-slate-400">
                  <span
                    className={cn(
                      'inline-flex whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium',
                      assessmentStatusClasses(rowStatus(a))
                    )}
                  >
                    <span className="sr-only">Assessment status: </span>
                    {rowStatus(a)}
                  </span>
                  {decisionLabel(a) && (
                    <span className={cn('font-medium', decisionLabel(a)!.className)}>
                      <span className="sr-only">Decision: </span>
                      {decisionLabel(a)!.label}
                    </span>
                  )}
                  <span className="tabular-nums">{progressOf(a)}% answered</span>
                  <span className="whitespace-nowrap">Due {dueLabel(a)}</span>
                  {(a.sentAt || a.completedAt) && <span className="whitespace-nowrap">{lifecycleDatesLabel(a)}</span>}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    size="sm"
                    className="h-11 bg-primary px-4 text-white hover:bg-primary/90"
                    onClick={() => void onReview(a)}
                  >
                    <ClipboardCheck className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Review
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-11 border-white/10 px-3"
                    disabled={isLocalAssessment(a)}
                    onClick={() => void onOpenPortalLink(a)}
                    aria-label={`Open vendor portal for ${a.vendorName || 'vendor'} in a new tab`}
                  >
                    <ExternalLink className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Portal
                  </Button>
                  {canSendReminder(a) && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-11 border-white/10 px-3"
                      disabled={reminderState[a.id] === 'sending' || isLocalAssessment(a)}
                      onClick={() => void onSendReminder(a)}
                      aria-label={
                        reminderState[a.id] === 'sent'
                          ? `Reminder sent to ${a.vendorName || 'vendor'}`
                          : reminderState[a.id] === 'error'
                            ? `Could not send reminder to ${a.vendorName || 'vendor'}. Try again`
                            : `Send reminder to ${a.vendorName || 'vendor'}`
                      }
                    >
                      {reminderState[a.id] === 'sending' ? (
                        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : reminderState[a.id] === 'sent' ? (
                        <CheckCircle2 className="mr-1.5 h-4 w-4 text-emerald-400" aria-hidden="true" />
                      ) : (
                        <Mail className="mr-1.5 h-4 w-4" aria-hidden="true" />
                      )}
                      {reminderState[a.id] === 'sent'
                        ? 'Reminder sent'
                        : reminderState[a.id] === 'error'
                          ? 'Could not send'
                          : 'Remind'}
                    </Button>
                  )}
                  {onChangeDueDate && canChangeDueDate(a) && !isLocalAssessment(a) && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-11 border-white/10 px-3"
                      onClick={() => onChangeDueDate(a)}
                      aria-label={`Change due date for ${a.vendorName || 'vendor'}`}
                    >
                      <CalendarClock className="mr-1.5 h-4 w-4" aria-hidden="true" />
                      Due date
                    </Button>
                  )}
                </div>
              </li>
            ))}
        </ul>
      ) : (
      <div className="relative max-h-[min(70vh,40rem)] overflow-auto">
        <table className="w-full text-left text-sm text-slate-200">
          <thead className="sticky top-0 z-10 border-b border-white/5 bg-background">
            <tr>
              <th scope="col" className="px-4 py-3 text-xs font-medium uppercase tracking-wide text-slate-400">
                Vendor
              </th>
              <th scope="col" className="px-4 py-3 text-xs font-medium uppercase tracking-wide text-slate-400">
                Framework
              </th>
              <th scope="col" className="px-4 py-3 text-xs font-medium uppercase tracking-wide text-slate-400">
                Status
              </th>
              <th scope="col" className="px-4 py-3 text-xs font-medium uppercase tracking-wide text-slate-400">
                Progress
              </th>
              <th scope="col" className="px-4 py-3 text-xs font-medium uppercase tracking-wide text-slate-400">
                Due / Timeline
              </th>
              <th scope="col" className="sticky right-0 border-l border-white/5 bg-background px-4 py-3 text-right text-xs font-medium uppercase tracking-wide text-slate-400">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-12 text-center text-slate-400">
                  <Loader2 className="mx-auto mb-2 h-6 w-6 animate-spin" />
                  Loading assessments…
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <AssessmentEmptyState
                hasAnyAssessments={assessmentsCount > 0}
                onCreateNew={onCreateNew}
              />
            ) : (
              filtered.map((a) => (
                <tr
                  key={a.id}
                  className="group cursor-pointer transition-colors hover:bg-white/[0.03]"
                  onClick={(e) => {
                    if (isInteractiveTarget(e.target, e.currentTarget)) return;
                    void onReview(a);
                  }}
                >
                  {/* w-full + max-w-0: this column takes what the others leave and its
                      text wraps inside it, so the table never grows wider than its box. */}
                  <td className="w-full max-w-0 px-4 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="hidden shrink-0 rounded-lg border border-white/10 bg-white/5 p-2 min-[1400px]:block">
                        <FileText className="h-4 w-4 text-slate-400" />
                      </div>
                      <div className="min-w-0">
                        <Link
                          to={`/vendors/${a.vendorId}/impact`}
                          className="line-clamp-2 break-words text-sm font-medium text-slate-100 hover:text-primary-text hover:underline"
                          title={a.vendorName || 'Vendor'}
                        >
                          {a.vendorName || 'Vendor'}
                        </Link>
                        <p className="text-xs text-slate-400">Linked vendor</p>
                        {hasEmptyQuestionSnapshot(a) && a.status !== 'Completed' && (
                          <p className="mt-1 inline-flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-amber-300">
                            <AlertTriangle className="h-3 w-3" />
                            Empty questionnaire
                          </p>
                        )}
                        {reviewMarks?.[a.id] && (
                          <p className="mt-1 text-xs font-semibold text-amber-300" data-testid="review-workflow-mark">
                            {reviewMarks[a.id]}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="min-w-[10.5rem] px-4 py-3">
                    <Badge
                      variant="outline"
                      className="max-w-[11rem] border-blue-500/25 text-xs font-medium text-blue-300"
                    >
                      {frameworkLabel(a)}
                    </Badge>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        'inline-flex whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium',
                        assessmentStatusClasses(rowStatus(a))
                      )}
                    >
                      <span className="sr-only">Assessment status: </span>
                      {rowStatus(a)}
                    </span>
                    {decisionLabel(a) && (
                      <p
                        className={cn(
                          'mt-1 text-xs font-medium',
                          decisionLabel(a)!.className
                        )}
                      >
                        <span className="sr-only">Decision: </span>
                        {decisionLabel(a)!.label}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <div className="hidden h-1.5 w-[60px] shrink-0 overflow-hidden rounded-full bg-white/5 min-[1400px]:block">
                        <div className="h-full bg-primary" style={{ width: `${progressOf(a)}%` }} />
                      </div>
                      <span className="text-xs tabular-nums text-slate-400">
                        {progressOf(a)}%
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-400">
                    <div className="whitespace-nowrap">Due {dueLabel(a)}</div>
                    <div className="mt-0.5 min-w-[7.5rem] text-xs text-slate-400">
                      {lifecycleDatesLabel(a)}
                    </div>
                  </td>
                  <td className={PINNED_ACTION_CELL}>
                    <div className="inline-flex items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        className={cn(
                          'h-8 w-8 p-0 transition-colors',
                          isLocalAssessment(a)
                            ? 'cursor-not-allowed text-slate-600'
                            : 'text-slate-400 hover:text-primary-text'
                        )}
                        disabled={isLocalAssessment(a)}
                        onClick={() => void onOpenPortalLink(a)}
                        title={
                          isLocalAssessment(a)
                            ? 'Saved in this browser only: no vendor link yet'
                            : 'Open Vendor Portal in new tab'
                        }
                        aria-label={`Open vendor portal for ${a.vendorName || 'vendor'} in a new tab`}
                      >
                        <ExternalLink className="h-4 w-4" aria-hidden="true" />
                      </Button>
                      {canSendReminder(a) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className={cn(
                            'h-8 w-8 p-0 transition-colors',
                            reminderState[a.id] === 'sent'
                              ? 'text-emerald-400'
                              : reminderState[a.id] === 'error' || isLocalAssessment(a)
                                ? 'text-rose-400/70'
                                : 'text-slate-400 hover:text-primary-text'
                          )}
                          disabled={reminderState[a.id] === 'sending' || isLocalAssessment(a)}
                          onClick={() => void onSendReminder(a)}
                          title={
                            isLocalAssessment(a)
                              ? 'Saved in this browser only: reminders are not possible yet'
                              : reminderState[a.id] === 'sent'
                                ? 'Reminder sent'
                                : reminderState[a.id] === 'error'
                                  ? 'Could not send — check vendor has a contact email'
                                  : 'Send Reminder'
                          }
                          aria-label={`Send reminder to ${a.vendorName || 'vendor'}`}
                        >
                          {reminderState[a.id] === 'sending' ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : reminderState[a.id] === 'sent' ? (
                            <CheckCircle2 className="h-4 w-4" />
                          ) : (
                            <Mail className="h-4 w-4" />
                          )}
                        </Button>
                      )}
                      {onChangeDueDate && canChangeDueDate(a) && !isLocalAssessment(a) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 p-0 text-slate-400 transition-colors hover:text-primary-text"
                          onClick={() => onChangeDueDate(a)}
                          title="Change due date"
                          aria-label={`Change due date for ${a.vendorName || 'vendor'}`}
                        >
                          <CalendarClock className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="ml-1 h-8 gap-1.5 px-2.5 text-xs text-slate-300 transition-colors hover:text-white"
                        onClick={() => void onReview(a)}
                        title="Review assessment and record a decision"
                      >
                        <ClipboardCheck className="h-4 w-4" />
                        Review
                      </Button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      )}
    </>
  );
}
