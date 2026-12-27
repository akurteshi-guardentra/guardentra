import { PAGE_INTRO_CLASS, PAGE_TITLE_CLASS } from '../components/ui/typography';
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Loader2,
  Plus,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/src/components/ui/card';
import { Button } from '@/src/components/ui/button';
import { ScoreRing } from '@/src/components/ui/ScoreRing';
import { StatusDonut } from '@/src/components/ui/StatusDonut';
import { SetupChecklist } from '../components/SetupChecklist';
import { ClientRollupCard } from '../components/ClientRollupCard';
import { db } from '../firebase';
import { useAuth } from '../lib/AuthContext';
import {
  deriveSetupChecklist,
  isSetupChecklistComplete,
  type OrgSetupSnapshot,
} from '../lib/setupProgress';
import { latestReadinessRow, parseReadinessScore, readinessMetricCaption } from '../lib/dashboardStats';
import { dashboardGreeting } from '../lib/greeting';
import {
  MATRIX_COLUMNS,
  deriveDashboardOverview,
  deriveSinceLastVisit,
  overviewHeadline,
  type AnsweringItem,
  type DashboardOverview,
  type RiskMatrix,
  type SinceLastVisit,
} from '../lib/dashboardOverview';
import { formatWaiting } from '../lib/dashboardAttention';
import { REVIEW_DUE_LIST_PATH } from '../lib/vendor/reviewDue';
import { readAndMarkOverviewVisit } from '../lib/overviewVisit';
import { formatDueDay } from '../lib/vendor/dueDate';
import { assessmentStatusChartClass, riskBandClasses, riskBarClass } from '../lib/vendor/risk';
import { cn } from '../lib/utils';

const ATTENTION_LIMIT = 5;
const ANSWERING_LIMIT = 5;
const READ_LIMIT = 500;

type DashStats = {
  vendorCount: number;
  pendingAssessments: number;
  completedAssessments: number;
  assessmentCount: number;
  /** True when a read hit its row limit, so counts may be incomplete. */
  truncated: boolean;
  readinessScore: number | null;
  readinessSample: boolean;
  pendingTeammateInviteCount: number;
  org: OrgSetupSnapshot | null;
  overview: DashboardOverview;
  sinceVisit: SinceLastVisit;
};

const EMPTY_OVERVIEW: DashboardOverview = {
  attention: [],
  reviewCount: 0,
  overdueCount: 0,
  reassessCount: 0,
  pipeline: [],
  pipelineTotal: 0,
  answering: [],
  risk: [],
  activeVendorCount: 0,
  matrix: { rows: [], importantNotReviewed: 0 },
};

function rowsOf(docs: { id: string; data?: () => unknown }[]) {
  return docs.map((d) => ({ ...(typeof d.data === 'function' ? (d.data() as Record<string, unknown>) : {}), id: d.id }));
}

export function Dashboard() {
  const navigate = useNavigate();
  const { user, profile, loading } = useAuth();
  const [stats, setStats] = useState<DashStats>({
    vendorCount: 0,
    pendingAssessments: 0,
    completedAssessments: 0,
    assessmentCount: 0,
    truncated: false,
    readinessScore: null,
    readinessSample: false,
    pendingTeammateInviteCount: 0,
    org: null,
    overview: EMPTY_OVERVIEW,
    sinceVisit: { submitted: 0, decided: 0 },
  });
  const [loadingStats, setLoadingStats] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (loading) return;
    if (!profile?.organizationId) {
      setLoadingStats(false);
      setStatsError(null);
      return;
    }

    const orgId = profile.organizationId;
    let cancelled = false;
    setLoadingStats(true);
    setStatsError(null);

    (async () => {
      try {
        const [vendorsSnap, assessSnap, auditSnap, invitesSnap, orgSnap] = await Promise.all([
          getDocs(query(collection(db, 'vendors'), where('organizationId', '==', orgId), limit(READ_LIMIT))),
          getDocs(query(collection(db, 'assessments'), where('organizationId', '==', orgId), limit(READ_LIMIT))),
          // Read enough reports to find the newest one: there is no index to order them on the server.
          // Past READ_LIMIT reports the newest could be missed; an (organizationId, createdAt) index is the follow-up.
          getDocs(query(collection(db, 'audit_readiness'), where('organizationId', '==', orgId), limit(READ_LIMIT))),
          getDocs(
            query(
              collection(db, 'org_invites'),
              where('organizationId', '==', orgId),
              where('status', '==', 'pending'),
              limit(50),
            ),
          ),
          getDoc(doc(db, 'organizations', orgId)),
        ]);

        const pending = assessSnap.docs.filter((d) => d.data().status !== 'Completed').length;
        const completed = assessSnap.docs.filter((d) => d.data().status === 'Completed').length;
        let readiness: number | null = null;
        let readinessSample = false;
        const auditRow = latestReadinessRow(
          auditSnap.docs.map(
            (d) =>
              d.data() as {
                readinessScore?: unknown;
                score?: unknown;
                syntheticLabel?: unknown;
                isSample?: unknown;
                createdAt?: unknown;
              },
          ),
        );
        if (auditRow) {
          readiness = parseReadinessScore(auditRow);
          // Sample rows from the starter data carry isSample instead of a label.
          readinessSample =
            auditRow.isSample === true || readinessMetricCaption(auditRow.syntheticLabel).startsWith('Sample');
        }

        const orgData = orgSnap.exists() ? (orgSnap.data() as OrgSetupSnapshot) : null;

        const overviewNow = deriveDashboardOverview(
          rowsOf(assessSnap.docs),
          rowsOf(vendorsSnap.docs),
          new Date().toISOString().slice(0, 10),
          Date.now(),
          assessSnap.size < READ_LIMIT && vendorsSnap.size < READ_LIMIT,
        );

        if (!cancelled) {
          setStats({
            vendorCount: overviewNow.activeVendorCount,
            pendingAssessments: pending,
            completedAssessments: completed,
            assessmentCount: assessSnap.size,
            truncated: assessSnap.size >= READ_LIMIT || vendorsSnap.size >= READ_LIMIT,
            readinessScore: readiness,
            readinessSample,
            pendingTeammateInviteCount: invitesSnap.size,
            org: orgData,
            overview: overviewNow,
            sinceVisit: deriveSinceLastVisit(rowsOf(assessSnap.docs), user ? readAndMarkOverviewVisit(user.uid) : null),
          });
          setStatsError(null);
        }
      } catch (err) {
        console.error('Dashboard: failed to load stats', err);
        if (!cancelled) {
          // Do not present initial zeros as authoritative when the read failed.
          setStatsError(
            'Dashboard data could not be loaded. Counts below may be unavailable — retry or check your connection.',
          );
        }
      } finally {
        if (!cancelled) setLoadingStats(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loading, profile?.organizationId, retryToken]);

  const checklist = useMemo(
    () =>
      deriveSetupChecklist({
        org: stats.org,
        vendorCount: stats.vendorCount,
        assessmentCount: stats.assessmentCount,
        pendingTeammateInviteCount: stats.pendingTeammateInviteCount,
        role: profile?.role,
      }),
    [stats, profile?.role],
  );

  const checklistComplete = isSetupChecklistComplete(checklist);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-slate-400">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading…
      </div>
    );
  }

  const firstName = profile?.displayName?.split(' ')[0] || 'there';
  const countUnavailable = Boolean(statsError) || loadingStats;
  const vendorDisplay = countUnavailable ? '—' : String(stats.vendorCount);
  const pendingDisplay = countUnavailable ? '—' : String(stats.pendingAssessments);
  const completedLabel = countUnavailable
    ? 'Completed count unavailable'
    : `${stats.completedAssessments} completed`;
  const overview = stats.overview;
  // A review that has come due is work too, even before the workspace has sent an assessment.
  const hasWork = !countUnavailable && (stats.assessmentCount > 0 || overview.reassessCount > 0);
  // The assessments read stopped at its limit, so the total is a minimum.
  const assessmentsCutOff = stats.assessmentCount >= READ_LIMIT;
  const baseHeadline = overviewHeadline(overview);
  // Never say "all clear" over a read that may have been cut off at the row limit.
  const headline =
    baseHeadline.tone === 'clear' && stats.truncated
      ? { tone: 'action' as const, text: 'This workspace has more records than the overview reads. Open Assessments for the full list.' }
      : baseHeadline;
  // A new workspace sees setup first; once assessments exist the overview leads.
  const showChecklistFirst = stats.assessmentCount === 0;
  const readinessDisplay =
    countUnavailable || stats.readinessScore == null ? '—' : `${stats.readinessScore}%`;

  return (
    <div className="mx-auto max-w-6xl space-y-8 animate-in fade-in duration-500">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className={PAGE_TITLE_CLASS}>
            {dashboardGreeting(firstName, user?.metadata)}
          </h1>
          <p className={`${PAGE_INTRO_CLASS} mt-1`}>
            Your vendors, their security assessments, and your audit readiness in one place.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => navigate('/vendors')}
            variant="outline"
            className="border-white/10 bg-white/5 text-white hover:bg-white/10"
          >
            <Building2 className="mr-2 h-4 w-4" />
            Vendors
          </Button>
          <Button
            onClick={() => navigate('/assessments/new')}
            className="bg-primary text-white hover:bg-primary/90"
          >
            <Plus className="mr-2 h-4 w-4" />
            New assessment
          </Button>
        </div>
      </div>

      {statsError && (
        <div
          data-testid="dashboard-stats-error"
          className="flex flex-col gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-100 md:flex-row md:items-center md:justify-between"
          role="alert"
        >
          <p>{statsError}</p>
          <Button
            type="button"
            variant="outline"
            className="border-rose-400/40 bg-transparent text-rose-50 hover:bg-rose-500/20"
            onClick={() => setRetryToken((n) => n + 1)}
          >
            Retry
          </Button>
        </div>
      )}

      <ClientRollupCard />

      {showChecklistFirst && <SetupChecklist items={checklist} hidden={checklistComplete || countUnavailable} />}

      {hasWork && (
        <p
          data-testid="dashboard-status"
          role="status"
          className={cn(
            'flex items-start gap-2 rounded-lg border px-4 py-3 text-sm',
            headline.tone === 'clear'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-100',
          )}
        >
          {headline.tone === 'clear' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          )}
          <span className="first-letter:uppercase">{headline.text}</span>
        </p>
      )}

      {hasWork && (stats.sinceVisit.submitted > 0 || stats.sinceVisit.decided > 0) && (
        <p data-testid="dashboard-since-visit" className="text-sm text-slate-300">
          <span className="font-medium text-white">Since your last visit:</span>{' '}
          {[
            stats.sinceVisit.submitted > 0 &&
              `${stats.sinceVisit.submitted} ${stats.sinceVisit.submitted === 1 ? 'questionnaire was' : 'questionnaires were'} submitted`,
            stats.sinceVisit.decided > 0 &&
              `${stats.sinceVisit.decided} ${stats.sinceVisit.decided === 1 ? 'decision was' : 'decisions were'} recorded`,
          ]
            .filter(Boolean)
            .join(' and ')}
          .
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        <StatTile
          to="/vendors"
          label="Vendors"
          icon={Building2}
          iconClassName="bg-sky-500/15 text-sky-300"
          value={vendorDisplay}
          valueTestId="dashboard-vendor-count"
          caption={countUnavailable ? 'Count unavailable' : 'Companies in your register'}
        />
        <StatTile
          to="/assessments"
          label="Open assessments"
          icon={ClipboardList}
          iconClassName="bg-violet-500/15 text-violet-300"
          value={pendingDisplay}
          valueTestId="dashboard-pending-count"
          caption={completedLabel}
        />
        <StatTile
          to="/assessments"
          label="Ready for review"
          icon={ClipboardCheck}
          iconClassName="bg-emerald-500/15 text-emerald-300"
          value={countUnavailable ? '—' : String(overview.reviewCount)}
          valueTestId="dashboard-review-count"
          caption="Answers are in"
          tone={!countUnavailable && overview.reviewCount > 0 ? 'action' : undefined}
        />
        <StatTile
          to="/assessments"
          label="Overdue"
          icon={Clock}
          iconClassName="bg-amber-500/15 text-amber-300"
          value={countUnavailable ? '—' : String(overview.overdueCount)}
          valueTestId="dashboard-overdue-count"
          caption="Past the due date"
          tone={!countUnavailable && overview.overdueCount > 0 ? 'action' : undefined}
        />
        <div className="col-span-2 lg:col-span-1">
          <StatTile
            to="/audit-readiness"
            label="Audit readiness"
            value={readinessDisplay}
            ring={countUnavailable ? null : stats.readinessScore}
            valueTestId="dashboard-readiness"
            caption={readinessMetricCaption(stats.readinessSample ? 'sample' : '')}
            captionTestId={stats.readinessSample ? 'dashboard-readiness-sample' : undefined}
          />
        </div>
      </div>

      {hasWork && (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="min-w-0 space-y-4 lg:col-span-2 lg:self-start">
          <Card className="border-white/10 bg-slate-900/40" data-testid="dashboard-attention">
            <CardHeader>
              <CardTitle className="text-base text-white">Needs your attention</CardTitle>
              <CardDescription>Answers waiting for your review, questionnaires past their due date, and vendors due for a new review.</CardDescription>
            </CardHeader>
            <CardContent>
              {overview.attention.length === 0 ? (
                <p className="flex items-center gap-2 text-sm text-slate-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                  Nothing is waiting on you right now.
                </p>
              ) : (
                <>
                  <ul className="divide-y divide-white/5">
                    {overview.attention.slice(0, ATTENTION_LIMIT).map((item) => (
                      <li key={item.id}>
                        <Link
                          to={item.href}
                          className="group flex min-h-14 items-center gap-3 rounded-md px-2 py-3 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
                        >
                          {item.kind === 'review' ? (
                            <ClipboardCheck className="h-5 w-5 shrink-0 text-primary-text" aria-hidden="true" />
                          ) : item.kind === 'reassess' ? (
                            <RefreshCw className="h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
                          ) : (
                            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block break-words text-sm font-medium text-white">{item.vendorName}</span>
                            <span className="block text-sm text-slate-400">{item.detail}</span>
                          </span>
                          {formatWaiting(item) && (
                            <span
                              className={cn(
                                'hidden shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium sm:inline-flex',
                                item.kind === 'overdue' || item.kind === 'reassess'
                                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                                  : 'border-white/10 bg-white/5 text-slate-200',
                              )}
                            >
                              {formatWaiting(item)}
                            </span>
                          )}
                          <span className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-primary-text group-hover:text-white">
                            <span className="hidden md:inline">{item.action}</span>
                            <ChevronRight className="h-4 w-4" aria-hidden="true" />
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  {overview.attention.length > ATTENTION_LIMIT && (
                    <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      <Link to="/assessments" className="text-primary-text hover:underline">
                        Open Assessments to see the rest
                      </Link>
                      {overview.attention.some((item) => item.kind === 'reassess') && (
                        <Link to={REVIEW_DUE_LIST_PATH} className="text-primary-text hover:underline">
                          Vendors with a review due
                        </Link>
                      )}
                    </p>
                  )}
                </>
              )}
            </CardContent>
          </Card>
          {overview.answering.length > 0 && <AnsweringCard items={overview.answering} truncated={assessmentsCutOff} />}
          {overview.matrix.rows.length > 0 && <RiskMatrixCard matrix={overview.matrix} />}
          </div>

          <div className="min-w-0 space-y-4">
            <Card className="border-white/10 bg-slate-900/40" data-testid="dashboard-pipeline">
              <CardHeader className="pb-3">
                <CardTitle className="text-base text-white">Assessment progress</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <StatusDonut
                  parts={overview.pipeline.map((p) => ({ ...p, className: assessmentStatusChartClass(p.label) }))}
                  total={assessmentsCutOff ? `${overview.pipelineTotal}+` : overview.pipelineTotal}
                  totalLabel="in total"
                />
                <Link to="/assessments" className="inline-block text-sm text-primary-text hover:underline">
                  Open Assessments
                </Link>
              </CardContent>
            </Card>
            {overview.risk.length > 0 && (
              <BreakdownCard
                title="Vendors by risk level"
                testId="dashboard-risk"
                to="/vendors"
                linkLabel="Open Vendors"
                total={overview.risk.reduce((n, r) => n + r.count, 0)}
                rows={overview.risk.map((r) => ({ ...r, className: riskBandClasses(r.label), barClassName: riskBarClass(r.label) }))}
              />
            )}
          </div>
        </div>
      )}

      {!showChecklistFirst && <SetupChecklist items={checklist} hidden={checklistComplete || countUnavailable} />}
    </div>
  );
}

function RiskMatrixCard({ matrix }: { matrix: RiskMatrix }) {
  return (
    <Card
      className="border-white/10 bg-slate-900/40"
      data-testid="dashboard-matrix"
    >
      <CardHeader className="pb-3">
        <CardTitle className="text-base text-white">
          Importance and latest review result
        </CardTitle>
        <CardDescription>
          {matrix.importantNotReviewed > 0
            ? `${matrix.importantNotReviewed} critical or high importance ${matrix.importantNotReviewed === 1 ? "vendor has" : "vendors have"} no recorded review result yet.`
            : "Every critical and high importance vendor has a recorded review result."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[26rem] border-separate border-spacing-1 text-sm">
            <caption className="sr-only">
              Number of vendors by importance (rows) and by the risk recorded in
              their latest review (columns)
            </caption>
            <thead>
              <tr>
                <th
                  scope="col"
                  className="px-2 py-1 text-left text-xs font-medium text-slate-400"
                >
                  Importance
                </th>
                {MATRIX_COLUMNS.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className="px-2 py-1 text-center text-xs font-medium text-slate-400"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => (
                <tr key={row.criticality}>
                  <th scope="row" className="px-2 py-1 text-left">
                    <span
                      className={cn(
                        "inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium",
                        riskBandClasses(row.criticality),
                      )}
                    >
                      {row.criticality}
                    </span>
                  </th>
                  {row.counts.map((count, i) => (
                    <td
                      key={MATRIX_COLUMNS[i]}
                      className={cn(
                        "rounded-md px-2 py-2 text-center font-mono tabular-nums",
                        count === 0
                          ? "bg-white/[0.02] text-slate-400"
                          : "bg-white/[0.07] text-white",
                        count > 0 &&
                          MATRIX_COLUMNS[i] === "Not reviewed" &&
                          (row.criticality === "Critical" ||
                            row.criticality === "High") &&
                          "bg-amber-500/15 text-amber-100",
                      )}
                    >
                      {count}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Link
          to="/vendors"
          className="mt-3 inline-block text-sm text-primary-text hover:underline"
        >
          Open Vendors
        </Link>
      </CardContent>
    </Card>
  );
}

function AnsweringCard({ items, truncated }: { items: AnsweringItem[]; truncated: boolean }) {
  return (
    <Card className="border-white/10 bg-slate-900/40" data-testid="dashboard-answering">
      <CardHeader className="pb-3">
        <CardTitle className="text-base text-white">Questionnaires with vendors</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="-mx-2">
          {items.slice(0, ANSWERING_LIMIT).map((item) => (
            <li key={item.id}>
              <Link
                to={item.href}
                className="block rounded-md px-2 py-2.5 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
              >
                <span className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 break-words font-medium text-white">{item.vendorName}</span>
                  <span className="flex shrink-0 items-baseline gap-3">
                    {item.dueDay && (
                      <span className="text-xs text-slate-400">Due {formatDueDay(item.dueDay, 'en-US')}</span>
                    )}
                    <span className="min-w-10 text-right font-mono tabular-nums text-white">
                      {item.percent}%<span className="sr-only"> answered</span>
                    </span>
                  </span>
                </span>
                <span className="mt-2 block h-2 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
                  <span className="block h-full rounded-full bg-sky-500" style={{ width: `${item.percent}%` }} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {items.length > ANSWERING_LIMIT && (
          <Link to="/assessments" className="inline-block text-sm text-primary-text hover:underline">
            {truncated ? 'Open Assessments for the full list' : `See all ${items.length}`}
          </Link>
        )}
      </CardContent>
    </Card>
  );
}

function BreakdownCard({
  title,
  testId,
  to,
  linkLabel,
  total,
  rows,
}: {
  title: string;
  testId: string;
  to: string;
  linkLabel: string;
  total: number;
  rows: { label: string; count: number; className: string; barClassName: string }[];
}) {
  return (
    <Card className="border-white/10 bg-slate-900/40" data-testid={testId}>
      <CardHeader className="pb-3">
        <CardTitle className="text-base text-white">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="space-y-2.5">
          {rows.map((row) => (
            <li key={row.label}>
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className={cn('inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium', row.className)}>
                  {row.label}
                </span>
                <span className="font-mono tabular-nums text-slate-200">{row.count}</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/5" aria-hidden="true">
                <div
                  className={cn('h-full rounded-full', row.barClassName)}
                  style={{ width: `${total > 0 ? Math.max(4, Math.round((row.count / total) * 100)) : 0}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
        <Link to={to} className="inline-block text-sm text-primary-text hover:underline">
          {linkLabel}
        </Link>
      </CardContent>
    </Card>
  );
}

function StatTile({
  to,
  label,
  value,
  caption,
  valueTestId,
  captionTestId,
  tone,
  ring,
  icon: Icon,
  iconClassName,
}: {
  to: string;
  label: string;
  value: string;
  caption: string;
  valueTestId: string;
  captionTestId?: string;
  /** "action" marks a number the team should act on. */
  tone?: 'action';
  /** A percentage to draw as a ring next to the number; null draws an empty ring. */
  ring?: number | null;
  icon?: LucideIcon;
  iconClassName?: string;
}) {
  return (
    <Link
      to={to}
      className="group block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
    >
      <Card
        className={cn(
          'h-full bg-slate-900/50 transition-colors group-hover:border-primary/40',
          tone === 'action' ? 'border-amber-500/40' : 'border-white/10',
        )}
      >
        <CardHeader className="pb-2">
          <CardDescription className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-400">
            {label}
            <ChevronRight className="h-4 w-4 text-slate-400 transition-colors group-hover:text-white" aria-hidden="true" />
          </CardDescription>
          <div className="flex items-center justify-between gap-3">
            <CardTitle
              as="p"
              className={cn('font-mono text-3xl', tone === 'action' ? 'text-amber-300' : 'text-white')}
              data-testid={valueTestId}
            >
              {value}
            </CardTitle>
            {/* The icon and the ring are hidden from lg to xl, where five tiles share the row and they would not fit. */}
            {Icon && (
              <span
                className={cn('inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg lg:hidden xl:inline-flex', iconClassName)}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
            )}
            {ring !== undefined && (
              <ScoreRing value={ring} size={40} className="text-primary-text lg:hidden xl:inline-flex" />
            )}
          </div>
        </CardHeader>
        <CardContent className="text-xs text-slate-400" data-testid={captionTestId}>
          {caption}
        </CardContent>
      </Card>
    </Link>
  );
}
