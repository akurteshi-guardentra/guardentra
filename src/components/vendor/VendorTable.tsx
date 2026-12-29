import React from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  MoreVertical,
  CheckCircle2,
  Clock,
  Circle,
  Loader2,
  RefreshCw,
  Radar,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
} from 'lucide-react';
import type { SortDir, VendorSortKey } from '../../lib/vendor/vendorListView';
import { pageSelectionState } from '../../lib/vendor/vendorSelection';
import { Button } from '../ui/button';
import { cn, PINNED_ACTION_CELL } from '../../lib/utils';
import type { AssessmentStatus, Vendor } from '../../lib/vendor/types';
import {
  assessmentStatusClasses,
  displayRiskScore,
  effectiveRiskLevel,
  hasRealRiskScore,
  riskBandClasses,
} from '../../lib/vendor/risk';
import { deriveAssessmentStatus } from './vendorsHelpers';
import { reviewDueState, startReviewHref, type ReviewDueState } from '../../lib/vendor/reviewDue';
import { outsideSummaryLabel, type OutsideSummary } from '../../lib/vendor/outsideChecks';

/**
 * "Review due" once a vendor's next review date has arrived and no assessment
 * is under way (#431). It sits beside the assessment stage, which stays on
 * screen at every width; the Next Review column can be scrolled out of view.
 */
function ReviewDueChip({ state }: { state: ReviewDueState }) {
  if (state !== 'due') return null;
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-200"
      title="The next review date has arrived. Start review sends a new questionnaire."
    >
      <RefreshCw className="h-3 w-3" aria-hidden="true" />
      Review due
    </span>
  );
}

/**
 * Outside checks (#472): a small button, kept away from the rating column on
 * purpose. It opens the dialog; it never changes what the rating shows.
 */
function OutsideChecksChip({
  summary,
  vendorName,
  onOpen,
}: {
  summary: OutsideSummary | undefined;
  vendorName: string;
  onOpen: () => void;
}) {
  if (!summary) return null;
  const tone =
    summary.state !== 'checked'
      ? 'border-white/15 text-slate-400'
      : summary.worst === 'alert'
        ? 'border-rose-400/40 bg-rose-400/10 text-rose-200'
        : summary.attention > 0
          ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          : 'border-white/15 text-slate-300';
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'mt-1 inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[11px] font-medium hover:bg-white/5',
        tone,
      )}
      aria-label={`${outsideSummaryLabel(summary)} for ${vendorName}. Open the outside checks.`}
      title="Seen from outside, between reviews. Not part of the rating."
    >
      <Radar className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="truncate">{outsideSummaryLabel(summary)}</span>
    </button>
  );
}

function assessmentStatusIcon(status: AssessmentStatus) {
  if (status === 'Completed') return <CheckCircle2 className="h-3.5 w-3.5" />;
  if (status === 'Under Review') return <Clock className="h-3.5 w-3.5 text-blue-400" />;
  if (status === 'In Progress') return <Loader2 className="h-3.5 w-3.5" />;
  if (status === 'Sent') return <Loader2 className="h-3.5 w-3.5" />;
  if (status === 'Overdue') return <Clock className="h-3.5 w-3.5 text-rose-400" />;
  if (status === 'Due Soon') return <Clock className="h-3.5 w-3.5" />;
  return <Circle className="h-3.5 w-3.5" />;
}

function riskTitle(v: Vendor) {
  if (v.residualRiskLevel) return 'Residual risk recorded at the latest assessment decision';
  if (hasRealRiskScore(v)) return 'Security residual score';
  if (v.finalRating) return 'Final rating (impact + security)';
  if (v.impactLevel) return 'From impact assessment';
  return 'From vendor criticality (no security score yet)';
}

function RiskBadge({ v }: { v: Vendor }) {
  const level = effectiveRiskLevel(v);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium',
        riskBandClasses(level)
      )}
      title={riskTitle(v)}
    >
      <span className="sr-only">Risk: </span>
      {hasRealRiskScore(v) && (
        <>
          <span className="tabular-nums">{displayRiskScore(v)}</span>
          <span className="opacity-80" aria-hidden="true">·</span>
        </>
      )}
      {level}
    </span>
  );
}

function AssessmentStatusLink({ vendorId, status, count }: { vendorId: string; status: AssessmentStatus; count: number }) {
  return (
    <Link
      to={`/assessments?vendorId=${encodeURIComponent(vendorId)}`}
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium hover:underline',
        assessmentStatusClasses(status)
      )}
      title={count ? `${count} assessment(s) — view tracker` : 'No assessments yet — open tracker'}
    >
      <span className="sr-only">Assessment status: </span>
      {assessmentStatusIcon(status)}
      {status}
      {count > 0 ? ` · ${count}` : ''}
    </Link>
  );
}

function formatDate(iso?: string) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Where the row menu goes: under its button, or above it when there is no room below. */
export function rowMenuPlacement(
  rect: { top: number; bottom: number; right: number },
  viewportWidth: number,
  viewportHeight: number,
  menuHeight = 200,
): React.CSSProperties {
  const below = viewportHeight - rect.bottom - 8;
  const openUp = below < menuHeight && rect.top - 8 > below;
  return {
    position: 'fixed',
    right: Math.max(8, viewportWidth - rect.right),
    ...(openUp ? { bottom: viewportHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
  };
}

/** A column heading that sorts the list when pressed; plain text when no handler is given. */
function SortableHeader({
  label,
  sortKey,
  sort,
  dir,
  onSort,
  className,
}: {
  /** Extra classes for the header cell, for a column that only shows on wide screens. */
  className?: string;
  label: string;
  sortKey: VendorSortKey;
  sort: VendorSortKey | null;
  dir: SortDir;
  onSort?: (key: VendorSortKey) => void;
}) {
  const active = sort === sortKey;
  const Icon = !active ? ArrowUpDown : dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      className={cn('px-4 py-3 font-medium', className)}
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      {onSort ? (
        <button
          type="button"
          onClick={() => onSort(sortKey)}
          className={cn(
            '-mx-2 inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 uppercase tracking-wide hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text',
            active && 'text-white',
          )}
        >
          {label}
          <Icon className={cn('h-3.5 w-3.5', !active && 'opacity-50')} aria-hidden="true" />
        </button>
      ) : (
        label
      )}
    </th>
  );
}

type AssessmentLike = {
  status?: string;
  dueAt?: string;
  dueDate?: string;
  progressPct?: number;
  progress?: number;
};

type VendorTableProps = {
  loading: boolean;
  pageRows: Vendor[];
  vendorsTotal: number;
  filteredCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  setPage: (value: number | ((prev: number) => number)) => void;
  menuVendorId: string | null;
  setMenuVendorId: (value: string | null | ((prev: string | null) => string | null)) => void;
  assessmentsByVendor: Map<string, AssessmentLike[]>;
  /** False while assessments are loading or could not be read: no vendor is marked "Review due" then. */
  assessmentsKnown?: boolean;
  onNavigate: (path: string) => void;
  onArchiveVendor?: (vendor: Vendor) => void;
  /** Administrators only: opens the recorded "change contact" dialog. */
  onEditContact?: (vendor: Vendor) => void;
  /** Outside checks (#472). Leave both out where the feature is off: nothing is drawn then. */
  outsideByVendor?: ReadonlyMap<string, OutsideSummary>;
  onOpenOutsideChecks?: (vendor: Vendor) => void;
  canArchiveVendor?: boolean;
  archivingVendorId?: string | null;
  sort?: VendorSortKey | null;
  sortDir?: SortDir;
  onSort?: (key: VendorSortKey) => void;
  /** Row selection (desktop table). Leave out to hide the checkboxes. */
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (vendorId: string) => void;
  onTogglePage?: (vendorIds: string[], checked: boolean) => void;
};

export function VendorTable({
  loading,
  pageRows,
  vendorsTotal,
  filteredCount,
  page,
  pageSize,
  totalPages,
  setPage,
  menuVendorId,
  setMenuVendorId,
  assessmentsByVendor,
  assessmentsKnown = true,
  onNavigate,
  onArchiveVendor,
  onEditContact,
  outsideByVendor,
  onOpenOutsideChecks,
  canArchiveVendor = false,
  archivingVendorId = null,
  sort = null,
  sortDir = 'asc',
  onSort,
  selectedIds,
  onToggleSelect,
  onTogglePage,
}: VendorTableProps) {
  const selectable = Boolean(selectedIds && onToggleSelect && onTogglePage);
  const pageIds = pageRows.map((v) => v.id);
  const pageState = selectedIds ? pageSelectionState(selectedIds, pageIds) : 'none';
  const columnCount = selectable ? 8 : 7;
  // Escape closes an open row menu (keyboard users must be able to dismiss it).
  React.useEffect(() => {
    if (!menuVendorId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMenuVendorId(null);
      menuButtonRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuVendorId, setMenuVendorId]);
  // The row menu is drawn on top of the page, not inside the scrolling table,
  // so a short list (one or two vendors) cannot cut it off.
  const [menuBox, setMenuBox] = React.useState<React.CSSProperties | null>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const menuButtonRef = React.useRef<HTMLElement | null>(null);
  const placeRowMenu = React.useCallback(() => {
    const button = menuButtonRef.current;
    const rect = button?.isConnected ? button.getBoundingClientRect() : null;
    // The row left the page (filter, paging, archive) or the table is hidden: close.
    if (!rect || rect.width === 0) {
      setMenuVendorId(null);
      return;
    }
    const next = rowMenuPlacement(rect, window.innerWidth, window.innerHeight);
    setMenuBox((prev) =>
      prev && prev.right === next.right && prev.top === next.top && prev.bottom === next.bottom ? prev : next,
    );
  }, [setMenuVendorId]);
  const openRowMenu = (vendorId: string, button: HTMLElement) => {
    if (menuVendorId === vendorId) {
      setMenuVendorId(null);
      return;
    }
    menuButtonRef.current = button;
    setMenuBox(rowMenuPlacement(button.getBoundingClientRect(), window.innerWidth, window.innerHeight));
    setMenuVendorId(vendorId);
  };
  const closeRowMenu = (returnFocus: boolean) => {
    setMenuVendorId(null);
    if (returnFocus) menuButtonRef.current?.focus();
  };
  // The menu sits at the end of the page, so focus moves into it when it opens
  // and the rows re-rendering (sort, live update) re-check where its button is.
  React.useEffect(() => {
    if (menuVendorId) menuRef.current?.querySelector('button')?.focus();
  }, [menuVendorId]);
  React.useEffect(() => {
    if (menuVendorId) placeRowMenu();
  }, [menuVendorId, pageRows, placeRowMenu]);
  React.useEffect(() => {
    if (!menuVendorId) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target && (menuRef.current?.contains(target) || target.closest('[data-row-menu-button]'))) return;
      setMenuVendorId(null);
    };
    // The menu follows its button while the page or the table scrolls.
    window.addEventListener('scroll', placeRowMenu, true);
    window.addEventListener('resize', placeRowMenu);
    document.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('scroll', placeRowMenu, true);
      window.removeEventListener('resize', placeRowMenu);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [menuVendorId, setMenuVendorId, placeRowMenu]);

  return (
    <>
      {/* Phones: one card per vendor so risk, assessment state and actions stay
          visible without sideways scrolling. Same data and links as the table. */}
      {/* Tablets and small laptops had the table before, with "select all" and sorting
          in its header. The cards have no header, so both live in this bar. */}
      {(selectable || onSort) && (
        <div
          className="hidden flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/5 px-4 py-3 text-xs text-slate-300 md:flex min-[1180px]:hidden"
          data-testid="vendor-cards-bar"
        >
          {selectable && (
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                className="h-4 w-4 cursor-pointer rounded border-white/30 bg-transparent accent-blue-500"
                aria-label="Select all vendor cards on this page"
                checked={pageState === 'all'}
                ref={(el) => {
                  if (el) el.indeterminate = pageState === 'some';
                }}
                disabled={pageIds.length === 0}
                onChange={(e) => onTogglePage?.(pageIds, e.target.checked)}
              />
              Select all on this page
            </label>
          )}
          {onSort && (
            <label className="flex items-center gap-2">
              Sort by
              <select
                className="h-8 rounded-md border border-white/15 bg-slate-900 px-2 text-xs text-slate-100"
                aria-label="Sort vendor cards by"
                value={sort ?? ''}
                onChange={(e) => {
                  if (e.target.value) onSort(e.target.value as VendorSortKey);
                }}
              >
                {!sort && <option value="">Default order</option>}
                <option value="name">Vendor</option>
                <option value="risk">Risk</option>
                <option value="assessment">Assessment</option>
                <option value="owner">Owner</option>
                <option value="nextReview">Next review</option>
              </select>
              {sort && (
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-white/15 px-2 text-xs text-slate-200 hover:bg-white/5"
                  onClick={() => onSort(sort)}
                  aria-label={`Order: ${sortDir === 'asc' ? 'ascending' : 'descending'}. Change the order`}
                >
                  {sortDir === 'asc' ? <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />}
                  {sortDir === 'asc' ? 'Ascending' : 'Descending'}
                </button>
              )}
            </label>
          )}
        </div>
      )}
      <ul className="divide-y divide-white/5 min-[1180px]:hidden" aria-label="Vendors" data-testid="vendor-cards">
        {loading && <li className="px-4 py-10 text-center text-slate-400">Loading vendors…</li>}
        {!loading && pageRows.length === 0 && (
          <li className="px-4 py-10 text-center text-slate-400">
            {vendorsTotal === 0
              ? 'No vendors yet. Add one or bulk-upload a CSV to start your register.'
              : 'No vendors match the current filters.'}
          </li>
        )}
        {!loading &&
          pageRows.map((v) => {
            const linked = assessmentsByVendor.get(v.id) || [];
            const aStatus = deriveAssessmentStatus(v, linked);
            const review = assessmentsKnown ? reviewDueState(v, linked, Date.now()) : null;
            return (
              <li
                key={v.id}
                className={cn('space-y-3 px-4 py-4', selectable && selectedIds?.has(v.id) && 'bg-primary/10')}
                data-review-state={review ?? 'none'}
              >
                <div className="min-w-0">
                  {/* Tablets and small laptops use these cards too, and had the tick
                      boxes of the table before, so bulk send must stay possible here. */}
                  {selectable && (
                    <label className="mb-2 hidden cursor-pointer items-center gap-2 text-xs text-slate-400 md:flex">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer rounded border-white/30 bg-transparent accent-blue-500"
                        aria-label={`Select ${v.name} for bulk actions`}
                        checked={selectedIds?.has(v.id) ?? false}
                        onChange={() => onToggleSelect?.(v.id)}
                      />
                      Select
                    </label>
                  )}
                  <Link
                    to={`/vendors/${v.id}/impact`}
                    className="block break-words font-medium text-slate-100 hover:text-primary-text"
                  >
                    {v.name}
                  </Link>
                  <p className="mt-0.5 truncate text-xs text-slate-400">
                    {[v.category, v.ownerName ? `Owner: ${v.ownerName}` : null].filter(Boolean).join(' · ') || '—'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <RiskBadge v={v} />
                  <AssessmentStatusLink vendorId={v.id} status={aStatus} count={linked.length} />
                  <ReviewDueChip state={review} />
                  <span className="text-xs text-slate-400">Next review: {formatDate(v.nextReviewAt)}</span>
                </div>
                {onOpenOutsideChecks && (
                  <div>
                    <OutsideChecksChip
                      summary={outsideByVendor?.get(v.id)}
                      vendorName={v.name}
                      onOpen={() => onOpenOutsideChecks(v)}
                    />
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <Link
                    to={review === 'due' ? startReviewHref(v.id) : `/assessments/triage?vendorId=${v.id}`}
                    className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                    aria-label={review === 'due' ? `Start the review of ${v.name}` : `Assess ${v.name}`}
                  >
                    {review === 'due' ? 'Start review' : 'Assess'}
                  </Link>
                  <Link
                    to={`/vendors/${v.id}/impact`}
                    className="inline-flex h-9 items-center rounded-md border border-white/15 px-3 text-xs font-medium text-slate-200 hover:bg-white/5"
                    aria-label={`Impact assessment for ${v.name}`}
                  >
                    Impact
                  </Link>
                  {onEditContact && (
                    <button
                      type="button"
                      className="inline-flex h-9 items-center rounded-md border border-white/15 px-3 text-xs font-medium text-slate-200 hover:bg-white/5"
                      onClick={() => onEditContact(v)}
                      aria-label={`Change contact for ${v.name}`}
                    >
                      Contact
                    </button>
                  )}
                  {canArchiveVendor && onArchiveVendor && (
                    <button
                      type="button"
                      className="inline-flex h-9 items-center rounded-md border border-white/15 px-3 text-xs font-medium text-rose-300 hover:bg-white/5 disabled:opacity-50"
                      disabled={archivingVendorId === v.id}
                      onClick={() => onArchiveVendor(v)}
                      aria-label={`Archive ${v.name}`}
                    >
                      {archivingVendorId === v.id ? 'Archiving…' : 'Archive'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
      </ul>

      {/* The table is for 1180px and wider. Below that the app menu leaves too little
          room and "Next review" would slide under the actions, so the cards are used.
          Owner joins from 1400px and the contact from 1700px, so it always fits. */}
      <div className="relative hidden max-h-[min(70vh,40rem)] overflow-auto min-[1180px]:block">
        <table className="w-full text-left text-sm text-slate-200">
          <caption className="sr-only">Vendor register</caption>
          <thead className="sticky top-0 z-10 border-b border-white/5 whitespace-nowrap bg-background text-xs uppercase tracking-wide text-slate-400">
            <tr>
              {selectable && (
                <th scope="col" className="w-10 py-3 pl-4 pr-0">
                  <input
                    type="checkbox"
                    className="h-4 w-4 cursor-pointer rounded border-white/30 bg-transparent accent-blue-500"
                    aria-label="Select all vendors on this page"
                    checked={pageState === 'all'}
                    ref={(el) => {
                      if (el) el.indeterminate = pageState === 'some';
                    }}
                    disabled={pageIds.length === 0}
                    onChange={(e) => onTogglePage?.(pageIds, e.target.checked)}
                  />
                </th>
              )}
              <SortableHeader label="Vendor" sortKey="name" sort={sort} dir={sortDir} onSort={onSort} />
              <th scope="col" className="hidden px-4 py-3 font-medium min-[1700px]:table-cell">Primary Contact</th>
              <SortableHeader label="Risk" sortKey="risk" sort={sort} dir={sortDir} onSort={onSort} />
              <SortableHeader label="Assessment" sortKey="assessment" sort={sort} dir={sortDir} onSort={onSort} />
              <SortableHeader label="Owner" sortKey="owner" sort={sort} dir={sortDir} onSort={onSort} className="hidden min-[1400px]:table-cell" />
              <SortableHeader label="Next Review" sortKey="nextReview" sort={sort} dir={sortDir} onSort={onSort} />
              <th scope="col" className="sticky right-0 border-l border-white/5 bg-background px-4 py-3 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={columnCount} className="px-4 py-10 text-center text-slate-400">
                  Loading vendors…
                </td>
              </tr>
            )}
            {!loading && pageRows.length === 0 && (
              <tr>
                <td colSpan={columnCount} className="px-4 py-10 text-center text-slate-400">
                  {vendorsTotal === 0
                    ? 'No vendors yet. Add one or bulk-upload a CSV to start your register.'
                    : 'No vendors match the current filters.'}
                </td>
              </tr>
            )}
            {pageRows.map((v) => {
              const linked = assessmentsByVendor.get(v.id) || [];
              const aStatus = deriveAssessmentStatus(v, linked);
              const review = assessmentsKnown ? reviewDueState(v, linked, Date.now()) : null;
              return (
                <tr
                  key={v.id}
                  data-review-state={review ?? 'none'}
                  className={cn(
                    'group border-t border-white/5 hover:bg-white/[0.03]',
                    selectable && selectedIds?.has(v.id) && 'bg-primary/10',
                  )}
                >
                  {selectable && (
                    <td className="w-10 py-3 pl-4 pr-0">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer rounded border-white/30 bg-transparent accent-blue-500"
                        aria-label={`Select ${v.name}`}
                        checked={selectedIds?.has(v.id) ?? false}
                        onChange={() => onToggleSelect?.(v.id)}
                      />
                    </td>
                  )}
                  <td className="w-full max-w-0 px-4 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10 text-xs font-semibold text-slate-300"
                        aria-hidden="true"
                      >
                        {v.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <button
                          type="button"
                          className="line-clamp-2 max-w-full break-words text-left font-medium text-slate-100 hover:text-primary-text"
                          title={v.name}
                          onClick={() => onNavigate(`/vendors/${v.id}/impact`)}
                        >
                          {v.name}
                        </button>
                        <p
                          className="truncate text-xs text-slate-400"
                          title={[v.category, v.ownerName ? `Owner: ${v.ownerName}` : null].filter(Boolean).join(' · ') || undefined}
                        >
                          {v.category || 'No category'}
                          {v.ownerName && <span className="min-[1400px]:hidden"> · Owner: {v.ownerName}</span>}
                        </p>
                        {onOpenOutsideChecks && (
                          <OutsideChecksChip
                            summary={outsideByVendor?.get(v.id)}
                            vendorName={v.name}
                            onOpen={() => onOpenOutsideChecks(v)}
                          />
                        )}
                      </div>
                    </div>
                  </td>
                  <td
                    className="hidden max-w-[12rem] truncate px-4 py-3 text-slate-400 min-[1700px]:table-cell"
                    title={v.primaryContactName || v.primaryContactEmail || undefined}
                  >
                    {v.primaryContactName || v.primaryContactEmail || '—'}
                  </td>
                  <td className="px-4 py-3">
                    <RiskBadge v={v} />
                  </td>
                  <td className="px-4 py-3">
                    <span className="flex flex-col items-start gap-1">
                      <AssessmentStatusLink vendorId={v.id} status={aStatus} count={linked.length} />
                      <ReviewDueChip state={review} />
                    </span>
                  </td>
                  <td className="hidden max-w-[9rem] truncate px-4 py-3 text-slate-400 min-[1400px]:table-cell" title={v.ownerName || undefined}>
                    {v.ownerName || '—'}
                  </td>
                  <td
                    className={cn(
                      'whitespace-nowrap px-4 py-3 tabular-nums',
                      review === 'due' ? 'font-medium text-amber-200' : 'text-slate-400',
                    )}
                  >
                    {formatDate(v.nextReviewAt)}
                  </td>
                  <td
                    className={cn(
                      PINNED_ACTION_CELL,
                      'whitespace-nowrap',
                      selectable && selectedIds?.has(v.id) && 'after:bg-primary/10',
                    )}
                  >
                    <Link
                      to={`/vendors/${v.id}/impact`}
                      className="mr-2 text-xs font-medium text-slate-300 hover:text-white hover:underline"
                    >
                      Impact
                    </Link>
                    <Link
                      to={review === 'due' ? startReviewHref(v.id) : `/assessments/triage?vendorId=${v.id}`}
                      className="mr-2 text-xs font-medium text-primary-text hover:underline"
                      aria-label={review === 'due' ? `Start the review of ${v.name}` : `Assess ${v.name}`}
                    >
                      {review === 'due' ? 'Start review' : 'Assess'}
                    </Link>
                    <div className="relative inline-block">
                      <button
                        type="button"
                        className="rounded p-1 text-slate-400 hover:text-white"
                        aria-label={`More actions for ${v.name}`}
                        aria-expanded={menuVendorId === v.id}
                        aria-haspopup="true"
                        data-row-menu-button
                        onClick={(e) => openRowMenu(v.id, e.currentTarget)}
                      >
                        <MoreVertical className="h-4 w-4" />
                      </button>
                      {menuVendorId === v.id && menuBox && createPortal(
                        <div
                          ref={menuRef}
                          style={menuBox}
                          onKeyDown={(e) => {
                            // Tab leaves the menu and lands on its button, not at the end of the page.
                            if (e.key !== 'Tab') return;
                            e.preventDefault();
                            closeRowMenu(true);
                          }}
                          className="z-50 w-48 rounded-lg border border-white/10 bg-slate-950 py-1 shadow-xl"
                        >
                          <button
                            type="button"
                            className="block w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-white/5"
                            onClick={() => {
                              setMenuVendorId(null);
                              onNavigate(`/vendors/${v.id}/impact`);
                            }}
                          >
                            Impact assessment
                          </button>
                          <button
                            type="button"
                            className="block w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-white/5"
                            onClick={() => {
                              setMenuVendorId(null);
                              onNavigate(`/assessments/triage?vendorId=${v.id}`);
                            }}
                          >
                            Start triage
                          </button>
                          <button
                            type="button"
                            className="block w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-white/5"
                            onClick={() => {
                              setMenuVendorId(null);
                              onNavigate(`/assessments?vendorId=${encodeURIComponent(v.id)}`);
                            }}
                          >
                            View assessments ({linked.length})
                          </button>
                          {onOpenOutsideChecks && (
                            <button
                              type="button"
                              className="block w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-white/5"
                              onClick={() => {
                                setMenuVendorId(null);
                                onOpenOutsideChecks(v);
                              }}
                            >
                              Outside checks
                            </button>
                          )}
                          {onEditContact && (
                            <button
                              type="button"
                              className="block w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-white/5"
                              onClick={() => {
                                setMenuVendorId(null);
                                onEditContact(v);
                              }}
                            >
                              Change contact
                            </button>
                          )}
                          {canArchiveVendor && onArchiveVendor && (
                            <button
                              type="button"
                              className="block w-full px-3 py-2 text-left text-xs text-rose-300 hover:bg-white/5 disabled:opacity-50"
                              disabled={archivingVendorId === v.id}
                              onClick={() => {
                                setMenuVendorId(null);
                                onArchiveVendor(v);
                              }}
                            >
                              {archivingVendorId === v.id ? 'Archiving…' : 'Archive vendor'}
                            </button>
                          )}
                        </div>,
                        document.body,
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between border-t border-white/5 px-4 py-3 text-sm text-slate-400">
        <span>
          {filteredCount === 0
            ? '0 vendors'
            : `${(page - 1) * pageSize + 1} to ${Math.min(page * pageSize, filteredCount)} of ${filteredCount} vendors`}
        </span>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            className="border-white/10"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="border-white/10"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </>
  );
}
