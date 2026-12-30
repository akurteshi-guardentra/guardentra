import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, doc, getDocFromServer, getDocsFromServer, limit, query, where } from 'firebase/firestore';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  FileText,
  Loader2,
  Lock,
  ShieldAlert,
  Timer,
  type LucideIcon,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/src/components/ui/card';
import { Button } from '@/src/components/ui/button';
import { PAGE_INTRO_CLASS, PAGE_TITLE_CLASS } from '../components/ui/typography';
import { db } from '../firebase';
import { useAuth } from '../lib/AuthContext';
import { MATRIX_COLUMNS } from '../lib/dashboardOverview';
import { FEATURES } from '../lib/featureFlags';
import { fetchOrgLogoPng } from '../lib/orgLogoClient';
import { fetchReportBrand } from '../lib/partner/partnerClient';
import { planIncludesReports, reportsAccess } from '../lib/reports/access';
import {
  DEFAULT_REPORT_PERIOD,
  REPORT_PERIODS,
  deriveReportAnalytics,
  formatBefore,
  formatDays,
  highRiskTileCaption,
  reportHighlights,
  reportPeriod,
  type MonthPoint,
  type ReportAnalytics,
  type ReportPeriodId,
} from '../lib/reports/analytics';
import { formatDueDay } from '../lib/vendor/dueDate';
import { riskBandClasses } from '../lib/vendor/risk';
import type { RiskLevel } from '../lib/vendor/types';
import { cn } from '../lib/utils';

/** Above the largest plan (1,000 vendors) with room for several assessments each. */
export const REPORT_READ_LIMIT = 5000;
/**
 * How long the page waits for the server in each of its two steps (the workspace, then the
 * records) before it says the data could not be loaded. Accepted limit: a workspace whose
 * records take longer than this to arrive gets the error and "Try again".
 */
export const REPORT_LOAD_TIMEOUT_MS = 25_000;
/**
 * After a connection comes back the database client needs a moment before it accepts server
 * reads again, so a read refused as "not reachable" is repeated after these waits (10 s in all).
 */
export const REPORT_RETRY_WAITS_MS = [1000, 2000, 3000, 4000];

function isOfflineError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'unavailable';
}
const LIST_LIMIT = 8;

type Row = Record<string, unknown> & { id: string };
type Loaded = {
  vendors: Row[];
  assessments: Row[];
  org: Record<string, unknown> | null;
  truncated: boolean;
};

function rowsOf(docs: { id: string; data?: () => unknown }[]): Row[] {
  return docs.map((d) => ({ ...(typeof d.data === 'function' ? (d.data() as Record<string, unknown>) : {}), id: d.id }));
}

export function ExecutiveReports() {
  const { user, profile, loading } = useAuth();
  const orgId = profile?.organizationId || null;
  const [data, setData] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [periodId, setPeriodId] = useState<ReportPeriodId>(DEFAULT_REPORT_PERIOD);
  const [download, setDownload] = useState<'pdf' | 'csv' | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!orgId) {
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    setError(null);
    // A report is handed to other people, so its numbers come from the server every time.
    // The plain reads would answer from what this browser tab happens to remember when the
    // connection is gone, and a part of the records would be counted as if it were all of them.
    // A read that does not answer in time ends as the same error, never as an endless wait.
    let timedOut = false;
    let watchdog = 0;
    const retryTimers = new Set<number>();
    const clearRetryTimers = () => {
      retryTimers.forEach((timer) => window.clearTimeout(timer));
      retryTimers.clear();
    };
    const armWatchdog = () => {
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(() => {
        timedOut = true;
        clearRetryTimers();
        if (cancelled) return;
        console.warn('Reports: the server did not answer in time');
        setError('The report data could not be loaded. Check your connection and try again.');
        setBusy(false);
      }, REPORT_LOAD_TIMEOUT_MS);
    };
    const stopped = () => cancelled || timedOut;
    const fromServer = async <T,>(read: () => Promise<T>): Promise<T> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await read();
        } catch (err) {
          if (attempt >= REPORT_RETRY_WAITS_MS.length || stopped() || !isOfflineError(err)) throw err;
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(() => {
              retryTimers.delete(timer);
              resolve();
            }, REPORT_RETRY_WAITS_MS[attempt]);
            retryTimers.add(timer);
          });
          // The page was left or gave up while this waited: no further read is sent.
          if (stopped()) throw err;
        }
      }
    };
    armWatchdog();
    (async () => {
      try {
        const orgSnap = await fromServer(() => getDocFromServer(doc(db, 'organizations', orgId)));
        const org = orgSnap.exists() ? (orgSnap.data() as Record<string, unknown>) : null;
        // A plan without reports sees the notice only: its rows are not read for nothing.
        if (!planIncludesReports(org)) {
          if (!stopped()) setData({ vendors: [], assessments: [], org, truncated: false });
          return;
        }
        if (stopped()) return;
        armWatchdog();
        const [vendorsSnap, assessSnap] = await Promise.all([
          fromServer(() => getDocsFromServer(query(collection(db, 'vendors'), where('organizationId', '==', orgId), limit(REPORT_READ_LIMIT)))),
          fromServer(() => getDocsFromServer(query(collection(db, 'assessments'), where('organizationId', '==', orgId), limit(REPORT_READ_LIMIT)))),
        ]);
        if (stopped()) return;
        setData({
          vendors: rowsOf(vendorsSnap.docs),
          assessments: rowsOf(assessSnap.docs),
          org,
          truncated: vendorsSnap.size >= REPORT_READ_LIMIT || assessSnap.size >= REPORT_READ_LIMIT,
        });
      } catch (err) {
        if (stopped()) return;
        console.error('Reports: failed to load', err);
        // No numbers are shown when the read failed: zeros would read as facts.
        setError('The report data could not be loaded. Check your connection and try again.');
      } finally {
        window.clearTimeout(watchdog);
        if (!stopped()) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(watchdog);
      clearRetryTimers();
    };
  }, [loading, orgId, retry]);

  const analytics = useMemo(
    () => (data ? deriveReportAnalytics(data.assessments, data.vendors, periodId, Date.now(), !data.truncated) : null),
    [data, periodId],
  );

  const access = data ? reportsAccess(data.org) : null;
  const included = access?.analytics.allowed === true;
  const reportIncluded = access?.report.allowed === true;
  const orgName =
    (typeof data?.org?.name === 'string' && data.org.name.trim()) || profile?.organizationName || '';

  const downloadPdf = async () => {
    if (!analytics || !data || download || !reportIncluded) return;
    setDownload('pdf');
    setNotice(null);
    try {
      // The PDF code is loaded only when a report is asked for.
      // A partner's report style applies only where partner workspaces exist. If it cannot be
      // checked, no report is made (see fetchReportBrand): never Guardentra's name by accident.
      const [{ downloadExecutiveReportPdf }, logoPng, brand] = await Promise.all([
        import('../lib/reports/executiveReportPdf'),
        fetchOrgLogoPng(data.org?.logoUrl, orgId),
        FEATURES.partnerWorkspaces && orgId ? fetchReportBrand(orgId) : null,
      ]);
      await downloadExecutiveReportPdf({
        analytics,
        organizationName: orgName,
        preparedBy: profile?.displayName || user?.email || '',
        incomplete: data.truncated,
        logoPng,
        brand,
      });
      setNotice({ tone: 'ok', text: 'Report downloaded.' });
    } catch (err) {
      console.error('Reports: PDF failed', err);
      setNotice({ tone: 'err', text: 'Could not create the report. Please try again.' });
    } finally {
      setDownload(null);
    }
  };

  const downloadCsv = async () => {
    if (!data || download) return;
    setDownload('csv');
    setNotice(null);
    try {
      const { downloadAnalyticsCsv } = await import('../lib/reports/executiveReportPdf');
      downloadAnalyticsCsv(data.vendors, data.assessments);
      setNotice({ tone: 'ok', text: 'Data file downloaded.' });
    } catch (err) {
      console.error('Reports: CSV failed', err);
      setNotice({ tone: 'err', text: 'Could not create the data file. Please try again.' });
    } finally {
      setDownload(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6" data-testid="reports-page">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 space-y-1">
          <h1 className={PAGE_TITLE_CLASS}>Reports</h1>
          <p className={PAGE_INTRO_CLASS}>
            Where your vendor reviews stand, and a report you can hand to management.
          </p>
        </div>
        {analytics && included && !busy && !error && (
          <div className="flex flex-wrap gap-2">
            {reportIncluded && (
              <Button onClick={downloadPdf} disabled={download !== null} data-testid="reports-download-pdf">
                {download === 'pdf' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <FileText className="mr-2 h-4 w-4" aria-hidden="true" />
                )}
                Download executive report (PDF)
              </Button>
            )}
            <Button
              variant="outline"
              onClick={downloadCsv}
              disabled={download !== null}
              className="border-white/15 text-slate-200 hover:bg-white/5"
              data-testid="reports-download-csv"
            >
              <Download className="mr-2 h-4 w-4" aria-hidden="true" />
              Download data (CSV)
            </Button>
          </div>
        )}
      </div>

      {notice && (
        <p
          role="status"
          className={cn(
            'rounded-lg border px-4 py-3 text-sm',
            notice.tone === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200',
          )}
        >
          {notice.text}
        </p>
      )}

      {busy || loading ? (
        <p className="flex items-center gap-2 text-sm text-slate-400" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading your numbers…
        </p>
      ) : error ? (
        <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          <p>{error}</p>
          <Button variant="outline" size="sm" className="mt-3 border-white/15 text-white" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : !analytics || !data ? (
        <p className="text-sm text-slate-400">No workspace is open.</p>
      ) : !included ? (
        <PlanNotice planName={access?.analytics.requiredPlanName ?? ''} />
      ) : (
        <>
          {data.truncated && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              This workspace has more records than one report reads, so some counts are lower than the true numbers. Vendors due for a new review are not counted.
            </p>
          )}
          <PeriodPicker value={periodId} onChange={setPeriodId} />
          {analytics.vendors.active === 0 && data.assessments.length === 0 ? (
            <Card className="border-white/10 bg-slate-900/40">
              <CardContent className="space-y-3 py-8 text-center">
                <p className="text-base font-medium text-white">Nothing to report yet</p>
                <p className="text-sm text-slate-400">Add a vendor and send a questionnaire. The numbers appear here as the work happens.</p>
                <Link to="/vendors" className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary/90">
                  Go to Vendors
                </Link>
              </CardContent>
            </Card>
          ) : (
            <ReportBody a={analytics} />
          )}
        </>
      )}
    </div>
  );
}

function PlanNotice({ planName }: { planName: string }) {
  return (
    <Card className="border-white/10 bg-slate-900/40" data-testid="reports-plan-notice">
      <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full border border-primary/30 bg-primary/10">
          <Lock className="h-5 w-5 text-primary-text" aria-hidden="true" />
        </span>
        <p className="text-lg font-semibold text-white">Reports come with the {planName} plan</p>
        <p className="max-w-xl text-sm text-slate-400">
          See how many vendors are reviewed, how long reviews take, which vendors carry the most risk and how
          that changes month by month. Download it all as a PDF report for management, or as a data file.
        </p>
        <Link to="/pricing" className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary/90">
          See plans
        </Link>
      </CardContent>
    </Card>
  );
}

function PeriodPicker({ value, onChange }: { value: ReportPeriodId; onChange: (id: ReportPeriodId) => void }) {
  return (
    <div role="group" aria-label="Period" className="inline-flex flex-wrap gap-1 rounded-lg border border-white/10 bg-slate-900/40 p-1">
      {REPORT_PERIODS.map((p) => (
        <button
          key={p.id}
          type="button"
          aria-pressed={value === p.id}
          onClick={() => onChange(p.id)}
          className={cn(
            'min-h-9 rounded-md px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text',
            value === p.id ? 'bg-primary text-white' : 'text-slate-300 hover:bg-white/5',
          )}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

function ReportBody({ a }: { a: ReportAnalytics }) {
  const days = reportPeriod(a.period.id).days;
  return (
    <div className="space-y-4">
      <Card className="border-white/10 bg-slate-900/40" data-testid="reports-summary">
        <CardHeader className="pb-3">
          <CardTitle className="text-base text-white">Summary</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-1.5 text-sm text-slate-200">
            {reportHighlights(a).map((line) => (
              <li key={line} className="flex gap-2">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary-text" aria-hidden="true" />
                {line}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Tile
          label="Vendors reviewed"
          value={a.vendors.coveragePct === null ? '—' : `${a.vendors.coveragePct}%`}
          caption={`${a.vendors.reviewed} of ${a.vendors.active} active vendors`}
          icon={Building2}
          iconClassName="bg-sky-500/15 text-sky-300"
          testId="reports-coverage"
        />
        <Tile
          label="Critical or High after review"
          value={String(a.vendors.highResidual)}
          caption={highRiskTileCaption(a.vendors)}
          icon={ShieldAlert}
          iconClassName="bg-rose-500/15 text-rose-300"
          tone={a.vendors.highResidual > 0 ? 'action' : undefined}
          testId="reports-high-risk"
        />
        <Tile
          label="Typical time to answer"
          value={formatDays(a.flow.medianDaysToAnswer)}
          caption={
            a.flow.onTimePct === null
              ? 'From sending to the vendor’s answers'
              : `${a.flow.onTimePct}% answered by the due date`
          }
          icon={Timer}
          iconClassName="bg-violet-500/15 text-violet-300"
          testId="reports-time-to-answer"
        />
        <Tile
          label="Typical time to decide"
          value={formatDays(a.flow.medianDaysToDecision)}
          caption="From the vendor’s answers to your decision"
          icon={ClipboardCheck}
          iconClassName="bg-emerald-500/15 text-emerald-300"
          testId="reports-time-to-decide"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="min-w-0 border-white/10 bg-slate-900/40 lg:col-span-2" data-testid="reports-trend">
          <CardHeader className="pb-3">
            <CardTitle className="text-base text-white">Review work by month</CardTitle>
            <CardDescription>Questionnaires sent, answered by vendors and decided by your team.</CardDescription>
          </CardHeader>
          <CardContent>
            <MonthChart months={a.months} />
          </CardContent>
        </Card>

        <Card className="min-w-0 border-white/10 bg-slate-900/40" data-testid="reports-period">
          <CardHeader className="pb-3">
            <CardTitle className="text-base text-white">{a.period.label}</CardTitle>
            <CardDescription>Compared with the {days} days before.</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-white/5">
              {(
                [
                  ['Questionnaires sent', a.flow.sent],
                  ['Answered by vendors', a.flow.submitted],
                  ['Decisions recorded', a.flow.decided],
                  ['Vendors added', a.vendors.added],
                ] as const
              ).map(([label, count]) => (
                <div key={label} className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="text-sm text-slate-300">{label}</dt>
                  <dd className="text-right">
                    <span className="font-mono text-xl font-semibold tabular-nums text-white">{count.now}</span>
                    <span className="block text-xs text-slate-400">{formatBefore(count, days)}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0 border-white/10 bg-slate-900/40" data-testid="reports-outcomes">
          <CardHeader className="pb-3">
            <CardTitle className="text-base text-white">Decisions in the period</CardTitle>
            <CardDescription>
              {a.outcomeTotal === 0
                ? 'No decisions were recorded in this period.'
                : `${a.outcomeTotal} ${a.outcomeTotal === 1 ? 'decision' : 'decisions'} recorded.`}
            </CardDescription>
          </CardHeader>
          {a.outcomeTotal > 0 && (
            <CardContent>
              <ul className="space-y-3">
                {a.outcomes.map((o) => (
                  <li key={o.outcome}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="text-slate-200">{o.label}</span>
                      <span className="font-mono tabular-nums text-white">{o.count}</span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-white/5" aria-hidden="true">
                      <div
                        className="h-2 rounded-full bg-sky-500"
                        style={{ width: `${(o.count / Math.max(...a.outcomes.map((x) => x.count))) * 100}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          )}
        </Card>

        <Card className="min-w-0 border-white/10 bg-slate-900/40" data-testid="reports-open">
          <CardHeader className="pb-3">
            <CardTitle className="text-base text-white">Open now</CardTitle>
            <CardDescription>
              {a.open.withVendor} with the vendor, {a.open.waitingForReview} waiting for your decision,{' '}
              {a.open.overdue} past the due date.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {a.open.lateList.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-slate-300">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                No questionnaire is past its due date.
              </p>
            ) : (
              <>
                <ul className="divide-y divide-white/5">
                  {a.open.lateList.slice(0, LIST_LIMIT).map((l) => (
                    <li key={l.id} className="flex items-center gap-3 py-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium text-white">{l.vendorName}</span>
                        <span className="block text-xs text-slate-400">Was due {formatDueDay(l.dueDay, 'en-US')}</span>
                      </span>
                      <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-200">
                        {l.daysLate} {l.daysLate === 1 ? 'day' : 'days'} late
                      </span>
                    </li>
                  ))}
                </ul>
                {a.open.lateList.length > LIST_LIMIT && (
                  <p className="mt-3 text-sm">
                    <Link to="/assessments" className="text-primary-text hover:underline">
                      Open Assessments to see all {a.open.lateList.length}
                    </Link>
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="border-white/10 bg-slate-900/40" data-testid="reports-high-risk-list">
        <CardHeader className="pb-3">
          <CardTitle className="text-base text-white">Vendors rated Critical or High after review</CardTitle>
          <CardDescription>The risk level a reviewer recorded with the latest decision.</CardDescription>
        </CardHeader>
        <CardContent>
          {a.highRiskVendors.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-slate-300">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              No reviewed vendor is rated Critical or High.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs font-medium text-slate-400">
                    <th scope="col" className="py-2 pr-3">Vendor</th>
                    <th scope="col" className="hidden py-2 pr-3 sm:table-cell">Category</th>
                    <th scope="col" className="hidden py-2 pr-3 sm:table-cell">Importance</th>
                    <th scope="col" className="py-2 pr-3">Review result</th>
                    <th scope="col" className="py-2">Next review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {a.highRiskVendors.slice(0, 2 * LIST_LIMIT).map((v) => (
                    <tr key={v.id}>
                      <th scope="row" className="break-words py-2 pr-3 text-left font-medium text-white">{v.name}</th>
                      <td className="hidden py-2 pr-3 text-slate-300 sm:table-cell">{v.category}</td>
                      <td className="hidden py-2 pr-3 text-slate-300 sm:table-cell">{v.criticality}</td>
                      <td className="py-2 pr-3">
                        <span className={cn('rounded-full border px-2.5 py-0.5 text-xs font-medium', riskBandClasses(v.residual as RiskLevel))}>
                          {v.residual}
                        </span>
                      </td>
                      <td className="py-2 text-slate-300">{v.nextReview ? formatDueDay(v.nextReview, 'en-US') : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {a.highRiskVendors.length > 2 * LIST_LIMIT && (
                <p className="mt-3 text-sm text-slate-400">
                  {a.highRiskVendors.length - 2 * LIST_LIMIT} more are in the PDF report and the data file.
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-white/10 bg-slate-900/40" data-testid="reports-categories">
        <CardHeader className="pb-3">
          <CardTitle className="text-base text-white">Review result by vendor category</CardTitle>
          <CardDescription>How many vendors of each kind are reviewed, and what the reviews found.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-sm">
              <thead>
                <tr className="text-xs font-medium text-slate-400">
                  <th scope="col" className="py-2 pr-3 text-left">Category</th>
                  {MATRIX_COLUMNS.map((c) => (
                    <th key={c} scope="col" className="px-2 py-2 text-right">{c}</th>
                  ))}
                  <th scope="col" className="py-2 pl-2 text-right">Vendors</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {a.categories.slice(0, 12).map((c) => (
                  <tr key={c.category}>
                    <th scope="row" className="break-words py-2 pr-3 text-left font-medium text-white">{c.category}</th>
                    {c.counts.map((n, i) => (
                      <td key={MATRIX_COLUMNS[i]} className={cn('px-2 py-2 text-right font-mono tabular-nums', n ? 'text-slate-100' : 'text-slate-600')}>
                        {n}
                      </td>
                    ))}
                    <td className="py-2 pl-2 text-right font-mono tabular-nums text-white">{c.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <p className="flex items-start gap-2 text-xs text-slate-400">
        <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Every number is counted from what is recorded in Guardentra. Risk levels are the ones your reviewers chose. “Typical” is the middle value (median).
      </p>
    </div>
  );
}

function Tile({
  label,
  value,
  caption,
  icon: Icon,
  iconClassName,
  tone,
  testId,
}: {
  label: string;
  value: string;
  caption: string;
  icon: LucideIcon;
  iconClassName: string;
  tone?: 'action';
  testId: string;
}) {
  return (
    <Card className={cn('h-full bg-slate-900/50', tone === 'action' ? 'border-amber-500/40' : 'border-white/10')}>
      <CardHeader className="pb-2">
        <CardDescription className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</CardDescription>
        <div className="flex items-center justify-between gap-3">
          <CardTitle
            as="p"
            className={cn('font-mono text-2xl sm:text-3xl', tone === 'action' ? 'text-amber-300' : 'text-white')}
            data-testid={testId}
          >
            {value}
          </CardTitle>
          <span className={cn('hidden h-10 w-10 shrink-0 items-center justify-center rounded-lg sm:inline-flex', iconClassName)}>
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
        </div>
      </CardHeader>
      <CardContent className="text-xs text-slate-400">{caption}</CardContent>
    </Card>
  );
}

const SERIES = [
  { key: 'sent', label: 'Sent', bar: 'bg-sky-500', dot: 'bg-sky-500' },
  { key: 'submitted', label: 'Answered', bar: 'bg-violet-500', dot: 'bg-violet-500' },
  { key: 'decided', label: 'Decided', bar: 'bg-emerald-500', dot: 'bg-emerald-500' },
] as const;

/**
 * Three thin bars per month on one scale. The same numbers are in the table
 * below the chart, so the bars are hidden from screen readers.
 */
function MonthChart({ months }: { months: MonthPoint[] }) {
  const max = Math.max(1, ...months.flatMap((m) => [m.sent, m.submitted, m.decided]));
  const empty = months.every((m) => m.sent + m.submitted + m.decided === 0);
  // With many months a number on every bar would collide; the table has them all.
  const labelBars = months.length <= 6;
  return (
    <div>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span className={cn('h-2.5 w-2.5 rounded-sm', s.dot)} aria-hidden="true" />
            {s.label}
          </li>
        ))}
      </ul>
      {empty ? (
        <p className="py-8 text-center text-sm text-slate-400">Nothing was sent, answered or decided in these months.</p>
      ) : (
        <div className="flex h-44 items-end gap-1 border-b border-white/10 sm:gap-2" aria-hidden="true">
          {months.map((m) => (
            <div key={m.month} className="flex h-full min-w-0 flex-1 items-end justify-center gap-0.5">
              {SERIES.map((s) => {
                const value = m[s.key];
                return (
                  <div
                    key={s.key}
                    className="flex h-full w-full max-w-5 flex-col items-center justify-end"
                    title={`${m.label}: ${value} ${s.label.toLowerCase()}`}
                  >
                    {labelBars && value > 0 && (
                      <span className="mb-0.5 text-[10px] leading-none tabular-nums text-slate-300">{value}</span>
                    )}
                    <div
                      className={cn('w-full rounded-t', s.bar)}
                      style={{ height: value > 0 ? `max(3px, ${(value / max) * 82}%)` : 0 }}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {!empty && (
        <div className="mt-1 flex gap-1 sm:gap-2" aria-hidden="true">
          {months.map((m, i) => (
            <span
              key={m.month}
              className={cn(
                'min-w-0 flex-1 truncate text-center text-[10px] text-slate-400',
                // Every second month on a narrow screen when twelve are shown.
                months.length > 6 && i % 2 === 1 && 'invisible sm:visible',
              )}
            >
              {months.length > 6 ? m.label.slice(0, 3) : m.label}
            </span>
          ))}
        </div>
      )}
      <details className="mt-3">
        <summary className="cursor-pointer text-sm text-primary-text hover:underline">Show the numbers as a table</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[20rem] text-sm" data-testid="reports-trend-table">
            <thead>
              <tr className="text-xs font-medium text-slate-400">
                <th scope="col" className="py-1.5 pr-3 text-left">Month</th>
                {SERIES.map((s) => (
                  <th key={s.key} scope="col" className="px-2 py-1.5 text-right">{s.label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {months.map((m) => (
                <tr key={m.month}>
                  <th scope="row" className="py-1.5 pr-3 text-left font-normal text-slate-200">{m.label}</th>
                  {SERIES.map((s) => (
                    <td key={s.key} className="px-2 py-1.5 text-right font-mono tabular-nums text-slate-100">{m[s.key]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
