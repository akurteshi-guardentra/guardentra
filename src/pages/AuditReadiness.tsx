import { PAGE_TITLE_CLASS } from '../components/ui/typography';
import { SelectMenu } from '../components/ui/SelectMenu';
import { ScoreRing } from '../components/ui/ScoreRing';
import React, { Suspense, useState, useEffect, useMemo } from 'react';
import {
  collection,
  query,
  where,
  onSnapshot,
  addDoc,
  getDocs,
  updateDoc,
  doc,
} from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../lib/AuthContext';
import {
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Zap,
  Loader2,
  Flame,
  RefreshCw,
  Scale,
  ListChecks,
  FileQuestion,
  Sparkles,
} from 'lucide-react';
import { Button } from '../components/ui/button';
import { authHeaders } from '../lib/authHeaders';
import { currentPackDisplayNames } from '../lib/vendor/frameworkPacks';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '@/src/lib/utils';
import ReactMarkdown from 'react-markdown';
import { RemediationService } from '../services/RemediationService';
import {
  computeReadiness,
  readinessFactsForAi,
  stripUndefined,
  READINESS_WEIGHTS,
  type ReadinessAssessmentInput,
  type ReadinessRemediationInput,
  type ReadinessVendorInput,
  packForDisplayName,
  type ReadinessMetrics,
  type VendorCoverageResult,
} from '../lib/auditReadiness/readinessEngine';

const RemediationBoard = React.lazy(() =>
  import('../components/RemediationBoard').then((m) => ({ default: m.RemediationBoard }))
);

interface ControlCoverageItem {
  id: string;
  name: string;
  status: 'Met' | 'Partial' | 'Gap' | 'Not asked';
  evidenceHint: string;
  category?: string;
}

interface EvidenceGapItem {
  evidenceName: string;
  reason: string;
  priority: 'High' | 'Medium' | 'Low';
  source?: string;
}

interface AuditAssessment {
  id: string;
  framework: string;
  readinessScore: number;
  status: 'Ready' | 'Near Ready' | 'Not Ready';
  redFlags: string[];
  recommendations: string[];
  auditorOpinion: string;
  createdAt: string;
  controlCoverage?: ControlCoverageItem[];
  coveragePercent?: number;
  evidenceGaps?: EvidenceGapItem[];
  /** Set by assessment-based scans (Dec 2026). Older AI-only reports have none of these. */
  source?: 'assessments';
  aiNotes?: boolean;
  metrics?: ReadinessMetrics;
  vendorCoverage?: VendorCoverageResult[];
}

interface ComplianceFramework {
  id: string;
  name: string;
  progress?: number;
  status?: string;
  gapAnalysis?: {
    evidence_gaps?: string[] | { name?: string; reason?: string; priority?: string }[];
    keyControls?: { id?: string; name?: string }[];
  };
  aiMetadata?: {
    keyControls?: { id?: string; name?: string }[];
  };
}

const FALLBACK_FRAMEWORKS = currentPackDisplayNames();

function reportTime(value: string | undefined): number {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
}

function formatReportDate(value: string | undefined, withTime: boolean): string {
  const t = reportTime(value);
  if (!t) return withTime ? 'on an unknown date' : 'Undated';
  const d = new Date(t);
  return withTime ? `on ${d.toLocaleString()}` : d.toLocaleDateString();
}

function resolveFrameworkSelection(current: string, options: string[]): string {
  if (options.includes(current)) return current;
  return options[0] || FALLBACK_FRAMEWORKS[0] || '';
}

function normalizeEvidenceGaps(raw: unknown, source: string): EvidenceGapItem[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => {
      if (typeof item === 'string') {
        return {
          evidenceName: item,
          reason: 'Identified in compliance gap analysis',
          priority: 'Medium' as const,
          source,
        };
      }
      const obj = item as {
        name?: string;
        evidenceName?: string;
        reason?: string;
        priority?: string;
      };
      const priority =
        obj.priority === 'High' || obj.priority === 'Low' ? obj.priority : 'Medium';
      return {
        evidenceName: obj.evidenceName || obj.name || 'Unnamed evidence',
        reason: obj.reason || 'Missing attestation or artifact',
        priority,
        source,
      };
    });
  }
  return [];
}

export function AuditReadiness() {
  const { profile, loading } = useAuth();
  const [assessments, setAssessments] = useState<AuditAssessment[]>([]);
  const assessmentsRef = React.useRef<AuditAssessment[]>([]);
  assessmentsRef.current = assessments;
  const [complianceFrameworks, setComplianceFrameworks] = useState<ComplianceFramework[]>([]);
  const [selectedFramework, setSelectedFramework] = useState(
    () => FALLBACK_FRAMEWORKS[0] || ''
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isScanning, setIsScanning] = useState(false);
  const [selectedAudit, setSelectedAudit] = useState<AuditAssessment | null>(null);
  const [scanError, setScanError] = useState('');
  const [scanNotice, setScanNotice] = useState('');
  // Id of the report the last scan wrote, so the page opens it as soon as it arrives
  // instead of leaving an older report on screen.
  const pendingSelectId = React.useRef<string | null>(null);
  const [ticketState, setTicketState] = useState<Record<string, 'creating' | 'created' | 'error'>>({});
  // Tickets created from this page had nowhere to be viewed (docs/KNOWN_ISSUES.md #15).
  // `remediation` swaps the main panel for the org-wide list; `remediationKey` forces a
  // remount so switching back to it re-fetches rather than showing a stale list after
  // new tickets were created.
  const [mainView, setMainView] = useState<'audits' | 'remediation'>('audits');
  const [remediationKey, setRemediationKey] = useState(0);

  // Closes the loop between a detected gap and an actionable remediation task: generates
  // a real AI plan (server /api/ai/remediation-plan, same service the frozen legacy
  // vendor-risk board already uses) and persists it to the remediations collection.
  // These gaps are org-wide (not tied to one vendor), so tickets are recorded against
  // the organization rather than a specific vendorId.
  const handleCreateTicket = async (key: string, finding: string, recommendation: string) => {
    if (!profile?.organizationId) return;
    setTicketState((prev) => ({ ...prev, [key]: 'creating' }));
    try {
      const plan = await RemediationService.generateAIPlan(finding, recommendation, undefined);
      await RemediationService.createTicket({
        vendorId: 'org-wide',
        vendorName: profile.organizationName || 'Organization',
        ...plan,
        status: 'Backlog',
        createdAt: new Date().toISOString(),
        organizationId: profile.organizationId,
      });
      setTicketState((prev) => ({ ...prev, [key]: 'created' }));
      // Invalidate the remediation list so it reflects this ticket when next opened.
      setRemediationKey((k) => k + 1);
    } catch (e) {
      console.error('Create remediation ticket failed:', e);
      setTicketState((prev) => ({ ...prev, [key]: 'error' }));
    }
  };

  useEffect(() => {
    if (loading) return;
    if (!profile?.organizationId) {
      setIsLoading(false);
      return;
    }

    const q = query(
      collection(db, 'audit_readiness'),
      where('organizationId', '==', profile.organizationId)
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const data: AuditAssessment[] = [];
        snapshot.forEach((d) => {
          data.push({ id: d.id, ...d.data() } as AuditAssessment);
        });
        // Reports with a missing or bad createdAt sort last instead of breaking the order.
        data.sort((a, b) => reportTime(b.createdAt) - reportTime(a.createdAt));
        setAssessments(data);
        setSelectedAudit((prev) => {
          const pending = pendingSelectId.current;
          if (pending) {
            const fresh = data.find((a) => a.id === pending);
            if (fresh) {
              pendingSelectId.current = null;
              return fresh;
            }
          }
          if (prev && data.some((a) => a.id === prev.id)) {
            return data.find((a) => a.id === prev.id) || data[0] || null;
          }
          return data[0] || null;
        });
        setIsLoading(false);
      },
      (error) => {
        console.error('Audit Readiness loading error:', error);
        setIsLoading(false);
      }
    );

    return () => unsubscribe();
  }, [profile?.organizationId, loading]);

  useEffect(() => {
    if (!profile?.organizationId) return;
    const q = query(
      collection(db, 'compliance'),
      where('organizationId', '==', profile.organizationId)
    );
    return onSnapshot(q, (snap) => {
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() } as ComplianceFramework));
      setComplianceFrameworks(rows);
    });
  }, [profile?.organizationId]);

  const frameworkOptions = useMemo(() => {
    // Only names that resolve to a shipped Guardentra pack can be scanned; anything else
    // would give an empty report (and must never overwrite a compliance row with 0).
    const names = complianceFrameworks
      .map((f) => f.name)
      .filter((n): n is string => Boolean(n) && packForDisplayName(n) !== null);
    if (names.length === 0) return FALLBACK_FRAMEWORKS;
    const merged = [...names];
    for (const f of FALLBACK_FRAMEWORKS) {
      if (!merged.includes(f)) merged.push(f);
    }
    return merged;
  }, [complianceFrameworks]);

  useEffect(() => {
    setSelectedFramework((prev) => resolveFrameworkSelection(prev, frameworkOptions));
  }, [frameworkOptions]);

  const runAuditScan = async (frameworkName: string = selectedFramework) => {
    if (!profile?.organizationId) return;
    const orgId = profile.organizationId;
    const resolvedFramework = resolveFrameworkSelection(frameworkName, frameworkOptions);
    if (!resolvedFramework) return;
    setIsScanning(true);
    setScanError('');
    setScanNotice('');

    try {
      const byOrg = (name: string) =>
        getDocs(query(collection(db, name), where('organizationId', '==', orgId)));

      // Vendors and assessments are the evidence; without them there is no report.
      // Remediations, evidence reviews and compliance rows only add detail, so a failed
      // read there (missing index, rules, offline) no longer kills the whole scan.
      const [vendorsRes, assessmentsRes, remediationsRes, evidenceRes, complianceRes] =
        await Promise.allSettled([
          byOrg('vendors'),
          byOrg('assessments'),
          byOrg('remediations'),
          byOrg('evidence_reviews'),
          byOrg('compliance'),
        ]);
      if (vendorsRes.status === 'rejected' || assessmentsRes.status === 'rejected') {
        const reason = vendorsRes.status === 'rejected' ? vendorsRes.reason : (assessmentsRes as PromiseRejectedResult).reason;
        console.error('Audit scan could not read vendors/assessments:', reason);
        throw new Error(
          'Could not read your vendors and assessments. Check your connection and try again; if it keeps failing, contact support.'
        );
      }
      const skipped: string[] = [];
      const docsOf = (res: PromiseSettledResult<{ docs: { id: string; data: () => unknown }[] }>, label: string) => {
        if (res.status === 'fulfilled') return res.value.docs;
        console.warn(`Audit scan skipped ${label}:`, res.reason);
        skipped.push(label);
        return [];
      };

      const vendors = docsOf(vendorsRes, 'vendors').map((d) => ({ id: d.id, ...(d.data() as object) }));
      const assessments = docsOf(assessmentsRes, 'assessments').map((d) => ({
        id: d.id,
        ...(d.data() as object),
      }));
      const remediations = docsOf(remediationsRes, 'remediation tickets').map((d) => d.data() as object);
      const evidenceGaps: { evidenceName?: string; reason?: string; priority?: string; vendorName?: string }[] = [];
      docsOf(evidenceRes, 'evidence reviews').forEach((d) => {
        const data = d.data() as { missingEvidence?: EvidenceGapItem[]; vendorName?: string };
        (data.missingEvidence || []).forEach((g) =>
          evidenceGaps.push({ ...g, vendorName: data.vendorName })
        );
      });
      const matchingCompliance = docsOf(complianceRes, 'compliance')
        .map((d) => ({ id: d.id, ...(d.data() as object) } as ComplianceFramework))
        .find((f) => f.name === resolvedFramework);
      normalizeEvidenceGaps(matchingCompliance?.gapAnalysis?.evidence_gaps, 'compliance').forEach((g) =>
        evidenceGaps.push(g)
      );

      const report = computeReadiness({
        framework: resolvedFramework,
        vendors: vendors as ReadinessVendorInput[],
        assessments: assessments as ReadinessAssessmentInput[],
        remediations: remediations as ReadinessRemediationInput[],
        evidenceGaps,
      });

      // Optional plain-language notes. They never change the computed numbers, and a
      // failure here still saves the report with the deterministic summary.
      let auditorOpinion = report.summary;
      let aiNotes = false;
      if (report.metrics.activeVendors > 0) {
        try {
          const prompt = `Act as a readiness reviewer for a Guardentra-authored assessment pack labelled ${resolvedFramework}. You are not an auditor of record; do not claim an audit or a compliance determination, and do not invent publisher control IDs.
The numbers below were computed from the organization's own vendor assessments and are final. Do not change or re-estimate them.
Facts: ${readinessFactsForAi(report)}
If controlsMeasured is false, say control coverage is not measured yet; never call it 0%.
Write 3-6 short sentences of plain-language readiness notes: what the score means, the biggest third-party risk to fix first, and what to do next.`;
          const response = await fetch('/api/ai/generate', {
            method: 'POST',
            headers: await authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ prompt }),
          });
          if (response.ok) {
            const { text } = await response.json();
            if (typeof text === 'string' && text.trim()) {
              auditorOpinion = `${text.trim()}\n\n_${report.summary}_`;
              aiNotes = true;
            }
          }
        } catch (e) {
          console.warn('AI readiness notes unavailable:', e);
        }
      }

      const { summary: _summary, ...stored } = report;
      const ref = await addDoc(
        collection(db, 'audit_readiness'),
        stripUndefined({
          ...stored,
          auditorOpinion,
          aiNotes,
          source: 'assessments',
          // Sources that could not be read, so a partial report is never mistaken for a full one.
          ...(skipped.length ? { partialSources: skipped } : {}),
          organizationId: orgId,
          createdAt: new Date().toISOString(),
        })
      );

      // A partial report (some sources unreadable) must not move the compliance status,
      // or a missing remediation list could mark a framework Compliant.
      // Neither may a report in which no control was measured: its score has no control part.
      const controlsMeasured = report.metrics.totalControls > report.metrics.notAskedControls;
      if (
        matchingCompliance?.id &&
        report.packId &&
        report.metrics.activeVendors > 0 &&
        !skipped.length &&
        controlsMeasured
      ) {
        try {
          await updateDoc(doc(db, 'compliance', matchingCompliance.id), {
            progress: report.readinessScore,
            status:
              report.readinessScore >= 85
                ? 'Compliant'
                : report.readinessScore >= 50
                  ? 'In Progress'
                  : 'Needs Attention',
            lastAuditReadinessAt: new Date().toISOString(),
          });
        } catch (e) {
          console.warn('Compliance progress sync skipped:', e);
        }
      }
      if (ref?.id) {
        // The listener may already hold the new doc (local writes fire first). Select it
        // now; only wait for the next snapshot when it has not arrived yet.
        const arrived = assessmentsRef.current.find((a) => a.id === ref.id);
        if (arrived) {
          pendingSelectId.current = null;
          setSelectedAudit(arrived);
        } else {
          pendingSelectId.current = ref.id;
        }
      }
      setMainView('audits');
      if (skipped.length) {
        setScanNotice(`Report saved without ${skipped.join(', ')} (could not be read). Compliance status was not updated.`);
      } else if (!controlsMeasured && matchingCompliance?.id && report.packId && report.metrics.activeVendors > 0) {
        setScanNotice(
          'Report saved. Compliance status was not updated because no submitted questionnaire contains the controls of this pack yet.'
        );
      } else if (!aiNotes && report.metrics.activeVendors > 0) {
        setScanNotice('Report saved. AI notes were unavailable, so the summary is shown instead.');
      }
    } catch (error) {
      console.error('Audit scan failed:', error);
      setScanError(error instanceof Error ? error.message : 'Audit scan failed.');
    } finally {
      setIsScanning(false);
    }
  };

  const coverageStatusClass = (status: string) => {
    const s = status.toLowerCase();
    if (s === 'met') return 'border-emerald-500/30 bg-emerald-500/5 text-emerald-300';
    if (s === 'partial') return 'border-amber-500/30 bg-amber-500/5 text-amber-300';
    if (s === 'not asked') return 'border-white/10 bg-white/5 text-slate-400';
    return 'border-rose-500/30 bg-rose-500/5 text-rose-300';
  };

  const priorityClass = (priority: string) => {
    if (priority === 'High') return 'bg-rose-500/10 text-rose-400 border-rose-500/20';
    if (priority === 'Low') return 'bg-sky-500/10 text-sky-400 border-sky-500/20';
    return 'bg-amber-500/10 text-amber-400 border-amber-500/20';
  };

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-700 lg:h-[calc(100vh-8rem)] lg:flex-row">
      <div className="flex w-full flex-col gap-4 lg:w-80">
        <h1 className={PAGE_TITLE_CLASS}>Audit Lab</h1>

        <div className="space-y-2">
          <label htmlFor="audit-lab-framework" className="text-xs font-bold uppercase tracking-widest text-slate-400">
            Framework
          </label>
          <SelectMenu
            id="audit-lab-framework"
            className="block w-full"
            value={selectedFramework}
            onChange={setSelectedFramework}
            options={frameworkOptions.map((name) => ({ value: name, label: name }))}
          />
          <p
            className="text-xs text-slate-400"
            data-testid="audit-lab-framework-note"
            data-compliance-rows={complianceFrameworks.length}
          >
            These are the Guardentra assessment packs.
          </p>
        </div>

        {/* A labelled button: the old icon-only button gave no hint that it starts a scan. */}
        <Button
          onClick={() => runAuditScan(selectedFramework)}
          disabled={isScanning}
          data-testid="run-readiness-scan"
          className="w-full bg-primary text-white hover:bg-primary/90"
        >
          {isScanning ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Scanning…
            </>
          ) : (
            <>
              <RefreshCw className="mr-2 h-4 w-4" />
              {assessments.length ? 'Run a new readiness scan' : 'Run readiness scan'}
            </>
          )}
        </Button>

        {scanError && (
          <p role="alert" className="text-xs text-rose-400">
            {scanError}
          </p>
        )}
        {scanNotice && !scanError && <p className="text-xs text-amber-300">{scanNotice}</p>}

        {/* Assessments vs the org-wide remediation list. Tickets created from a readiness
            report used to have no view anywhere in the active app (KNOWN_ISSUES #15). */}
        <div className="flex gap-1 rounded-lg border border-white/10 bg-black/20 p-1">
          {([
            { id: 'audits' as const, label: 'Reports' },
            { id: 'remediation' as const, label: 'Remediation' },
          ]).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMainView(tab.id)}
              className={cn(
                'flex-1 rounded-md px-3 py-1.5 text-xs font-bold uppercase tracking-widest transition-colors',
                mainView === tab.id
                  ? 'bg-white/10 text-white'
                  : 'text-slate-400 hover:text-slate-300'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="custom-scrollbar max-h-72 flex-1 space-y-3 overflow-y-auto pr-2 lg:max-h-none">
          {isLoading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="h-8 w-8 animate-spin text-slate-700" />
            </div>
          ) : assessments.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/5 bg-white/5 py-12 text-center">
              <Scale className="mx-auto mb-2 h-8 w-8 text-slate-700" />
              <p className="mx-auto max-w-[180px] text-xs text-slate-400">
                No reports yet. Pick a framework and run a readiness scan.
              </p>
            </div>
          ) : (
            assessments.map((audit) => (
              <button
                key={audit.id}
                type="button"
                onClick={() => {
                  setSelectedAudit(audit);
                  // Picking a report while the remediation list is showing should bring
                  // the report forward, otherwise the click appears to do nothing.
                  setMainView('audits');
                }}
                className={cn(
                  'group relative w-full overflow-hidden rounded-xl border p-4 text-left transition-all',
                  selectedAudit?.id === audit.id
                    ? 'border-white/10 bg-white/10 shadow-xl'
                    : 'border-white/5 bg-white/5 hover:bg-white/10'
                )}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-widest text-slate-400">
                    {audit.framework || 'Older estimate'}
                  </span>
                  <span
                    className={cn(
                      'font-mono text-xs',
                      nothingMeasured(audit)
                        ? 'text-amber-400'
                        : audit.readinessScore > 80
                        ? 'text-emerald-400'
                        : audit.readinessScore > 50
                          ? 'text-amber-400'
                          : 'text-rose-400'
                    )}
                  >
                    {typeof audit.readinessScore === 'number' ? `${audit.readinessScore}%` : '—'}
                  </span>
                </div>
                <h3 className="mb-1 text-sm font-bold text-white">
                  {reportTime(audit.createdAt) ? `Report of ${formatReportDate(audit.createdAt, false)}` : 'Undated report'}
                </h3>
                <p className="font-mono text-xs text-slate-400">
                  Status:{' '}
                  <span className={audit.status === 'Ready' ? 'text-emerald-400' : 'text-amber-400'}>
                    {audit.status || 'Older estimate'}
                  </span>
                </p>
                {selectedAudit?.id === audit.id && (
                  <motion.div
                    layoutId="active-indicator"
                    className="absolute bottom-0 left-0 top-0 w-1 bg-primary"
                  />
                )}
              </button>
            ))
          )}
        </div>
      </div>

      <div className="glass-panel flex min-h-[32rem] flex-1 flex-col overflow-hidden rounded-2xl border border-white/5">
        <AnimatePresence mode="wait">
          {mainView === 'remediation' ? (
            <motion.div
              key={`remediation-${remediationKey}`}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="flex flex-1 flex-col overflow-hidden"
            >
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center gap-2 py-24 text-slate-400">
                    <Loader2 className="h-5 w-5 animate-spin" />
                    Loading remediation board…
                  </div>
                }
              >
                <RemediationBoard
                  organizationId={profile?.organizationId || ''}
                  canDelete={profile?.role === 'admin'}
                />
              </Suspense>
            </motion.div>
          ) : selectedAudit ? (
            <motion.div
              key={selectedAudit.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="flex flex-1 flex-col overflow-hidden"
            >
              <div className="flex flex-wrap items-center justify-between gap-6 border-b border-white/5 bg-white/5 p-6 lg:p-8">
                <div>
                  <div className="mb-1 flex items-center gap-3">
                    <h2 className="text-2xl font-bold text-white">
                      {[selectedAudit.framework, 'Readiness Report'].filter(Boolean).join(' ')}
                    </h2>
                    {selectedAudit.status && (
                      <div
                        className={cn(
                          'rounded-full border bg-white/5 px-3 py-1 text-xs font-bold uppercase tracking-widest',
                          selectedAudit.status === 'Ready'
                            ? 'border-emerald-500/30 text-emerald-400'
                            : 'border-amber-500/30 text-amber-400'
                        )}
                      >
                        {selectedAudit.status}
                      </div>
                    )}
                  </div>
                  <p className="text-sm text-slate-400">
                    Generated {formatReportDate(selectedAudit.createdAt, true)} ·{' '}
                    {selectedAudit.source === 'assessments'
                      ? `computed from your vendor assessments${selectedAudit.aiNotes ? ', notes by AI' : ''}`
                      : 'older AI estimate'}
                  </p>
                </div>
                <div className="flex items-center gap-8">
                  {typeof selectedAudit.coveragePercent === 'number' && (
                    <div className="text-right">
                      <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
                        Estimated coverage
                      </p>
                      {nothingMeasured(selectedAudit) ? (
                        <p className="text-sm font-semibold text-slate-300">
                          Not measured yet
                        </p>
                      ) : (
                        <p className="font-mono text-2xl font-bold text-sky-300">
                          {selectedAudit.coveragePercent}%
                        </p>
                      )}
                    </div>
                  )}
                  <div className="text-right">
                    <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
                      Readiness Score
                    </p>
                    {/* The ring is coloured only for a score computed from assessments; an
                        older estimate keeps its number but gets a muted ring. */}
                    <ScoreRing
                      value={nothingMeasured(selectedAudit) ? null : selectedAudit.readinessScore}
                      size={104}
                      stroke={8}
                      className={cn(
                        'mt-2',
                        selectedAudit.source === 'assessments' ? readinessTone(selectedAudit) : 'text-slate-500',
                      )}
                    >
                      <p
                        className={cn('font-mono text-2xl font-bold', readinessTone(selectedAudit))}
                        data-testid="audit-readiness-score"
                      >
                        {selectedAudit.readinessScore}%
                      </p>
                    </ScoreRing>
                    {nothingMeasured(selectedAudit) && (
                      <p className="text-xs text-amber-300" data-testid="score-controls-not-measured">
                        Controls not measured yet
                      </p>
                    )}
                  </div>
                </div>
              </div>

              <div className="custom-scrollbar flex-1 overflow-y-auto p-8">
                <div className="mx-auto grid max-w-5xl grid-cols-1 gap-8 lg:grid-cols-2">
                  {selectedAudit.metrics && (
                    <MetricsStrip metrics={selectedAudit.metrics} />
                  )}
                  {selectedAudit.source !== 'assessments' && (
                    <div
                      className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-500/20 bg-amber-500/5 p-6 lg:col-span-2"
                      data-testid="older-report-notice"
                    >
                      <p className="max-w-xl text-sm text-slate-300">
                        This is an older estimate that was not calculated from your vendor assessments, so it has
                        no control coverage or vendor details. Run a new scan to get a report based on your
                        vendors' submitted answers.
                      </p>
                      <Button
                        onClick={() => runAuditScan(selectedFramework)}
                        disabled={isScanning}
                        className="bg-primary text-white hover:bg-primary/90"
                      >
                        {isScanning ? 'Scanning…' : `Run a new ${selectedFramework} scan now`}
                      </Button>
                    </div>
                  )}
                  {selectedAudit.auditorOpinion && (
                  <div className="rounded-2xl border border-white/5 bg-white/5 p-6 lg:col-span-2">
                    <h3 className="mb-4 flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-slate-400">
                      <Scale className="h-4 w-4 text-primary-text" />
                      Readiness notes
                    </h3>
                    <div className="prose prose-invert prose-sm max-w-none leading-relaxed text-slate-300">
                      <ReactMarkdown>{selectedAudit.auditorOpinion}</ReactMarkdown>
                    </div>
                  </div>
                  )}

                  {(selectedAudit.controlCoverage?.length || 0) > 0 && (
                    <div className="space-y-4 lg:col-span-2">
                      <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-sky-400">
                        <ListChecks className="h-4 w-4" />
                        Estimated coverage
                      </h3>
                      {nothingMeasured(selectedAudit) && (
                        <p className="rounded-xl border border-white/10 bg-white/5 p-4 text-sm text-slate-300">
                          No submitted vendor questionnaire contains the controls of this pack yet, so
                          coverage cannot be measured. Send a {selectedAudit.framework} assessment to a
                          vendor; coverage appears here once they submit it.
                        </p>
                      )}
                      <div className="grid gap-3 md:grid-cols-2">
                        {selectedAudit.controlCoverage!.filter((c) => c.status !== 'Not asked').map((c) => (
                          <div
                            key={c.id}
                            className={cn('rounded-xl border p-4', coverageStatusClass(c.status))}
                          >
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-white">{c.name}</span>
                              <span className="text-xs font-bold uppercase tracking-wide">
                                {c.status}
                              </span>
                            </div>
                            <p className="text-xs uppercase tracking-wide text-slate-400">
                              {c.category || c.id}
                            </p>
                            <p className="mt-2 text-xs text-slate-400">{c.evidenceHint}</p>
                          </div>
                        ))}
                      </div>
                      <NotAskedControls items={selectedAudit.controlCoverage!.filter((c) => c.status === 'Not asked')} />
                    </div>
                  )}

                  {(selectedAudit.vendorCoverage?.length || 0) > 0 && (
                    <VendorCoverageTable rows={selectedAudit.vendorCoverage!} />
                  )}

                  {(selectedAudit.evidenceGaps?.length || 0) > 0 && (
                    <div className="space-y-4 lg:col-span-2">
                      <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-amber-400">
                        <FileQuestion className="h-4 w-4" />
                        Evidence Gaps
                      </h3>
                      <div className="space-y-3">
                        {selectedAudit.evidenceGaps!.map((gap, i) => {
                          const key = `gap-${i}-${gap.evidenceName}`;
                          const state = ticketState[key];
                          return (
                            <div
                              key={key}
                              className="flex items-start justify-between gap-4 rounded-xl border border-white/5 bg-slate-950/40 p-4"
                            >
                              <div>
                                <p className="text-sm font-medium text-white">{gap.evidenceName}</p>
                                <p className="mt-1 text-xs text-slate-400">{gap.reason}</p>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <span
                                  className={cn(
                                    'rounded-full border px-2 py-0.5 text-xs font-mono',
                                    priorityClass(gap.priority)
                                  )}
                                >
                                  {gap.priority}
                                </span>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-7 border-white/10 px-2 text-xs"
                                  disabled={state === 'creating' || state === 'created'}
                                  onClick={() =>
                                    void handleCreateTicket(key, `Evidence gap: ${gap.evidenceName}`, gap.reason)
                                  }
                                >
                                  {state === 'creating' ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : state === 'created' ? (
                                    <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                                  ) : (
                                    <Sparkles className="h-3 w-3" />
                                  )}
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-6">
                    <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-rose-500">
                      <Flame className="h-4 w-4" />
                      Audit Red Flags
                    </h3>
                    <div className="space-y-4">
                      {(selectedAudit.redFlags || []).length === 0 && (
                        <p className="text-sm text-slate-400">No red flags in this report.</p>
                      )}
                      {(selectedAudit.redFlags || []).map((flag, i) => (
                        <div
                          key={i}
                          className="flex gap-4 rounded-xl border border-rose-500/10 bg-rose-500/5 p-4"
                        >
                          <AlertCircle className="h-5 w-5 shrink-0 text-rose-500" />
                          <p className="text-sm text-slate-300">{flag}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-6">
                    <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-emerald-500">
                      <ClipboardCheck className="h-4 w-4" />
                      Remediation Checklist
                    </h3>
                    <div className="space-y-4">
                      {(selectedAudit.recommendations || []).length === 0 && (
                        <p className="text-sm text-slate-400">No recommended actions in this report.</p>
                      )}
                      {(selectedAudit.recommendations || []).map((rec, i) => {
                        const key = `rec-${i}`;
                        const state = ticketState[key];
                        return (
                          <div
                            key={key}
                            className="flex items-start justify-between gap-4 rounded-xl border border-emerald-500/10 bg-emerald-500/5 p-4"
                          >
                            <div className="flex gap-4">
                              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />
                              <p className="text-sm text-slate-300">{rec}</p>
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 shrink-0 border-white/10 px-2 text-xs"
                              disabled={state === 'creating' || state === 'created'}
                              onClick={() => void handleCreateTicket(key, rec, rec)}
                              title={state === 'created' ? 'Remediation ticket created' : 'Create remediation ticket'}
                            >
                              {state === 'creating' ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : state === 'created' ? (
                                <>
                                  <CheckCircle2 className="mr-1 h-3 w-3 text-emerald-400" /> Ticket created
                                </>
                              ) : (
                                <>
                                  <Sparkles className="mr-1 h-3 w-3" /> Create Ticket
                                </>
                              )}
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-12 text-center text-slate-400">
              <ShieldCheck className="mb-6 h-16 w-16 text-slate-700 opacity-20" />
              <h2 className="mb-2 text-xl font-bold text-white">No report open</h2>
              <p className="mx-auto mb-8 max-w-xs text-sm">
                A scan compares the pack you pick with the answers your vendors submitted. The report
                lists the gaps, the vendors not assessed yet, and open decisions and tickets.
              </p>
              <Button
                onClick={() => runAuditScan(selectedFramework)}
                disabled={isScanning}
                className="min-w-[200px] bg-primary text-white hover:bg-primary/90"
              >
                {isScanning ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Analyzing…
                  </>
                ) : (
                  <>
                    <Zap className="mr-2 h-4 w-4" />
                    Start Readiness Scan
                  </>
                )}
              </Button>
            </div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

/** True when a scan ran but no submitted questionnaire contained any control of the pack. */
function readinessTone(audit: AuditAssessment): string {
  if (nothingMeasured(audit)) return 'text-amber-400';
  return audit.readinessScore > 80 ? 'text-emerald-400' : 'text-rose-400';
}

function nothingMeasured(audit: AuditAssessment): boolean {
  const m = audit.metrics;
  return Boolean(m && m.totalControls > 0 && (m.notAskedControls ?? 0) >= m.totalControls);
}

/** Controls no vendor was asked: one collapsed list instead of a wall of identical cards. */
function NotAskedControls({ items }: { items: ControlCoverageItem[] }) {
  if (items.length === 0) return null;
  return (
    <details className="rounded-xl border border-white/10 bg-white/5 p-4">
      <summary className="cursor-pointer text-sm font-semibold text-slate-200">
        {items.length} {items.length === 1 ? 'control was' : 'controls were'} not in any submitted
        questionnaire (left out of coverage)
      </summary>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-slate-400">
        {items.map((c) => (
          <li key={c.id}>
            {c.name}
            {c.category ? ` (${c.category})` : ''}
          </li>
        ))}
      </ul>
    </details>
  );
}

function MetricsStrip({ metrics }: { metrics: ReadinessMetrics }) {
  const measured = metrics.totalControls - (metrics.notAskedControls ?? 0);
  // Reports saved before the score change (no scoreWeights) keep the weights they were scored with.
  const weights = metrics.scoreWeights ?? READINESS_WEIGHTS;
  const tiles: { label: string; value: string; tone?: 'bad' | 'warn' | 'good' }[] = [
    {
      label: 'Vendors assessed',
      value: `${metrics.assessedVendors}/${metrics.activeVendors}`,
      tone: metrics.activeVendors > 0 && metrics.assessedVendors === metrics.activeVendors ? 'good' : 'warn',
    },
    {
      label: 'Controls met',
      // Out of the controls that could be measured; never-asked controls are listed separately.
      value: measured > 0 ? `${metrics.metControls}/${measured}` : '—',
      tone: measured > 0 && metrics.gapControls === 0 ? 'good' : 'warn',
    },
    { label: 'Open controls', value: String(metrics.gapControls), tone: metrics.gapControls ? 'bad' : 'good' },
    {
      label: 'Critical/High unassessed',
      value: String(metrics.criticalUnassessed),
      tone: metrics.criticalUnassessed ? 'bad' : 'good',
    },
    {
      label: 'Awaiting decision',
      value: String(metrics.pendingDecisions),
      tone: metrics.pendingDecisions ? 'warn' : 'good',
    },
    {
      label: 'Overdue (assess./review)',
      value: String(metrics.overdueAssessments + metrics.overdueReviews),
      tone: metrics.overdueAssessments + metrics.overdueReviews ? 'bad' : 'good',
    },
    {
      label: 'Open remediation',
      value: `${metrics.openRemediations}${metrics.overdueRemediations ? ` (${metrics.overdueRemediations} late)` : ''}`,
      tone: metrics.overdueRemediations ? 'bad' : metrics.openRemediations ? 'warn' : 'good',
    },
  ];
  const toneClass = (t?: string) =>
    t === 'bad' ? 'text-rose-300' : t === 'warn' ? 'text-amber-300' : 'text-emerald-300';
  return (
    <div className="space-y-3 lg:col-span-2" data-testid="readiness-metrics">
      {/* Four in a row only from 1536px: beside the app menu and the report list the
          panel is too narrow on a small laptop and the labels ran into each other. */}
      <div className="grid grid-cols-2 gap-3 2xl:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="min-w-0 rounded-xl border border-white/5 bg-white/5 p-3">
            <p className="break-words text-xs font-bold uppercase tracking-wide text-slate-400">{t.label}</p>
            <p className={cn('mt-1 font-mono text-lg font-bold', toneClass(t.tone))}>{t.value}</p>
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-400">
        How the score is calculated:{' '}
        {weights.controls > 0
          ? `${Math.round(weights.controls * 100)}% control coverage + `
          : 'control coverage is not measured yet and is left out, so it is '}
        {Math.round(weights.vendors * 100)}% vendors assessed ({metrics.vendorCoveragePercent}%, Critical/High
        count double) + {Math.round(weights.hygiene * 100)}% follow-up hygiene ({metrics.hygienePercent}%).
        A readiness estimate from your own data, not an audit opinion.
      </p>
    </div>
  );
}

function VendorCoverageTable({ rows }: { rows: VendorCoverageResult[] }) {
  const stateClass = (s: VendorCoverageResult['state']) =>
    s === 'Assessed'
      ? 'text-emerald-300'
      : s === 'Awaiting decision' || s === 'In progress'
        ? 'text-amber-300'
        : 'text-rose-300';
  return (
    <div className="space-y-4 lg:col-span-2">
      <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-violet-300">
        <ShieldCheck className="h-4 w-4" />
        Vendor coverage
      </h3>
      <div className="overflow-x-auto rounded-xl border border-white/5">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/5 text-xs uppercase tracking-widest text-slate-400">
            <tr>
              <th className="px-4 py-2">Vendor</th>
              <th className="px-4 py-2">Criticality</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Decision</th>
              <th className="px-4 py-2 text-right">Answered</th>
              <th className="px-4 py-2 text-right">&quot;No&quot; answers</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.vendorId} className="border-t border-white/5">
                <td className="px-4 py-2 text-white">{r.vendorName}</td>
                <td className="px-4 py-2 text-slate-400">{r.criticality}</td>
                <td className={cn('px-4 py-2 font-semibold', stateClass(r.state))}>{r.state}</td>
                <td className="px-4 py-2 capitalize text-slate-400">{r.decisionOutcome || '—'}</td>
                <td className="px-4 py-2 text-right font-mono text-slate-300">{r.answeredControls}</td>
                <td className={cn('px-4 py-2 text-right font-mono', r.gapControls ? 'text-rose-300' : 'text-slate-400')}>
                  {r.gapControls}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
