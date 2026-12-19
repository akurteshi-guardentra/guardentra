import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore';
import { AlertTriangle, Building2, CheckCircle2, ChevronRight, ClipboardCheck, Loader2, Plus } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/src/components/ui/card';
import { Button } from '@/src/components/ui/button';
import { SetupChecklist } from '../components/SetupChecklist';
import { db } from '../firebase';
import { useAuth } from '../lib/AuthContext';
import {
  deriveSetupChecklist,
  isSetupChecklistComplete,
  type OrgSetupSnapshot,
} from '../lib/setupProgress';
import { parseReadinessScore, readinessMetricCaption } from '../lib/dashboardStats';
import { dashboardGreeting } from '../lib/greeting';
import { deriveAttentionItems, type AttentionItem } from '../lib/dashboardAttention';

const ATTENTION_LIMIT = 5;

type DashStats = {
  vendorCount: number;
  pendingAssessments: number;
  completedAssessments: number;
  assessmentCount: number;
  readinessScore: number | null;
  readinessSample: boolean;
  pendingTeammateInviteCount: number;
  org: OrgSetupSnapshot | null;
  attention: AttentionItem[];
};

export function Dashboard() {
  const navigate = useNavigate();
  const { user, profile, loading } = useAuth();
  const [stats, setStats] = useState<DashStats>({
    vendorCount: 0,
    pendingAssessments: 0,
    completedAssessments: 0,
    assessmentCount: 0,
    readinessScore: null,
    readinessSample: false,
    pendingTeammateInviteCount: 0,
    org: null,
    attention: [],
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
          getDocs(query(collection(db, 'vendors'), where('organizationId', '==', orgId), limit(500))),
          getDocs(query(collection(db, 'assessments'), where('organizationId', '==', orgId), limit(500))),
          getDocs(query(collection(db, 'audit_readiness'), where('organizationId', '==', orgId), limit(5))),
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
        if (!auditSnap.empty) {
          const auditRow = auditSnap.docs[0].data() as {
            readinessScore?: unknown;
            score?: unknown;
            syntheticLabel?: unknown;
          };
          readiness = parseReadinessScore(auditRow);
          readinessSample = readinessMetricCaption(auditRow.syntheticLabel).startsWith('Sample');
        }

        const orgData = orgSnap.exists() ? (orgSnap.data() as OrgSetupSnapshot) : null;

        if (!cancelled) {
          setStats({
            vendorCount: vendorsSnap.size,
            pendingAssessments: pending,
            completedAssessments: completed,
            assessmentCount: assessSnap.size,
            readinessScore: readiness,
            readinessSample,
            pendingTeammateInviteCount: invitesSnap.size,
            org: orgData,
            attention: deriveAttentionItems(
              assessSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) })),
              new Date().toISOString().slice(0, 10),
            ),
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
  const readinessDisplay =
    countUnavailable || stats.readinessScore == null ? '—' : `${stats.readinessScore}%`;

  return (
    <div className="mx-auto max-w-6xl space-y-8 animate-in fade-in duration-500">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">
            {dashboardGreeting(firstName, user?.metadata)}
          </h1>
          <p className="mt-1 text-slate-400">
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

      <SetupChecklist items={checklist} hidden={checklistComplete || countUnavailable} />

      {!countUnavailable && stats.assessmentCount > 0 && (
        <Card className="border-white/10 bg-slate-900/40" data-testid="dashboard-attention">
          <CardHeader>
            <CardTitle className="text-base text-white">Needs your attention</CardTitle>
            <CardDescription>Answers waiting for your review and questionnaires past their due date.</CardDescription>
          </CardHeader>
          <CardContent>
            {stats.attention.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-slate-300">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                Nothing is waiting on you right now.
              </p>
            ) : (
              <>
                <ul className="divide-y divide-white/5">
                  {stats.attention.slice(0, ATTENTION_LIMIT).map((item) => (
                    <li key={item.id}>
                      <Link
                        to={item.href}
                        className="group flex items-center gap-3 rounded-lg px-2 py-3 transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
                      >
                        {item.kind === 'review' ? (
                          <ClipboardCheck className="h-5 w-5 shrink-0 text-primary-text" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-medium text-white">{item.vendorName}</span>
                          <span className="block text-sm text-slate-400">{item.detail}</span>
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 group-hover:text-white" aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
                {stats.attention.length > ATTENTION_LIMIT && (
                  <Link to="/assessments" className="mt-3 inline-block text-sm text-primary-text hover:underline">
                    See all {stats.attention.length} in Assessments
                  </Link>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatTile
          to="/vendors"
          label="Vendors"
          value={vendorDisplay}
          valueTestId="dashboard-vendor-count"
          caption={countUnavailable ? 'Count unavailable' : 'Companies in your register'}
        />
        <StatTile
          to="/assessments"
          label="Open assessments"
          value={pendingDisplay}
          valueTestId="dashboard-pending-count"
          caption={completedLabel}
        />
        <StatTile
          to="/audit-readiness"
          label="Audit readiness"
          value={readinessDisplay}
          valueTestId="dashboard-readiness"
          caption={readinessMetricCaption(stats.readinessSample ? 'sample' : '')}
          captionTestId={stats.readinessSample ? 'dashboard-readiness-sample' : undefined}
        />
      </div>
    </div>
  );
}

function StatTile({
  to,
  label,
  value,
  caption,
  valueTestId,
  captionTestId,
}: {
  to: string;
  label: string;
  value: string;
  caption: string;
  valueTestId: string;
  captionTestId?: string;
}) {
  return (
    <Link
      to={to}
      className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
    >
      <Card className="h-full border-white/10 bg-slate-900/50 transition-colors group-hover:border-primary/40">
        <CardHeader className="pb-2">
          <CardDescription className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-400">
            {label}
            <ChevronRight className="h-4 w-4 text-slate-500 transition-colors group-hover:text-white" aria-hidden="true" />
          </CardDescription>
          <CardTitle as="p" className="font-mono text-3xl text-white" data-testid={valueTestId}>
            {value}
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-slate-400" data-testid={captionTestId}>
          {caption}
        </CardContent>
      </Card>
    </Link>
  );
}
