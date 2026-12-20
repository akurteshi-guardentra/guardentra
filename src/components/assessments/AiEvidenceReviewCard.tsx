import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Loader2, Quote, Sparkles, X } from 'lucide-react';
import { Button } from '../ui/button';
import { cn } from '../../lib/utils';
import { authHeaders } from '../../lib/authHeaders';
import { buildReviewSources } from '../../lib/aiReview/evidenceReview';
import { hasTerminalOrgDecision } from '../../lib/vendor/assessmentLifecycle';
import type { StoredAssessment } from '../../lib/vendor/localAssessmentStore';

/**
 * AI evidence review on the assessment review screen (#335).
 *
 * The server reads the stored answers, asks the model for findings and keeps only
 * those whose quotes are found in the vendor's own words. What is shown here is a
 * draft: a finding counts as the reviewer's only after the reviewer accepts it, and
 * the assessment decision is still recorded by the reviewer in the decision area.
 */

type Citation = {
  sourceId: string;
  questionId: string;
  questionNumber: number;
  field: 'answer' | 'comment';
  quote: string;
  /** The full sentence around the quote; `contextStart` is where the quote begins in it. */
  context?: string;
  contextStart?: number;
};

type FindingDecision = {
  decision: 'accepted' | 'rejected';
  decidedByName: string;
  decidedAt: string;
  note: string;
};

export type AiReviewFindingView = {
  id: string;
  type: 'gap' | 'contradiction' | 'risk' | 'strength';
  severity: 'high' | 'medium' | 'low' | 'none';
  title: string;
  detail: string;
  citations: Citation[];
  decision: FindingDecision | null;
};

export type AiReviewViewModel = {
  reviewId: string;
  createdAt: string;
  createdByName: string;
  model: string;
  promptVersion: string;
  stale: boolean;
  staleReason?: 'answers' | 'method' | null;
  locked: boolean;
  coverage: { sourcesReviewed: number; sourcesOmitted: number; truncatedFields: number };
  discarded: number;
  findings: AiReviewFindingView[];
};

const TYPE_LABEL: Record<AiReviewFindingView['type'], string> = {
  gap: 'Gap',
  contradiction: 'Contradiction',
  risk: 'Risk',
  strength: 'Strength',
};

const TYPE_CLASS: Record<AiReviewFindingView['type'], string> = {
  gap: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
  contradiction: 'border-rose-500/30 bg-rose-500/10 text-rose-200',
  risk: 'border-rose-500/30 bg-rose-500/10 text-rose-200',
  strength: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
};

const SEVERITY_LABEL: Record<AiReviewFindingView['severity'], string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  none: '',
};

function shortQuote(text: string, max = 160): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Plain-text lines for the reviewer's decision notes. Accepted findings only. */
export function acceptedFindingsAsNotes(findings: AiReviewFindingView[]): string {
  return findings
    .filter((f) => f.decision?.decision === 'accepted')
    .map((f) => {
      const severity = SEVERITY_LABEL[f.severity];
      const tag = severity ? `${TYPE_LABEL[f.type]}, ${severity.toLowerCase()}` : TYPE_LABEL[f.type];
      const cites = f.citations
        .map((c) => {
          // The whole sentence when it fits; otherwise the cited words themselves.
          const text = c.context && c.context.length <= 240 ? c.context : shortQuote(c.quote, 240);
          return `Q${c.questionNumber} ${c.field}: "${text}"`;
        })
        .join('; ');
      return `- [${tag}] ${f.title}. ${f.detail} (${cites})`;
    })
    .join('\n');
}

/** The vendor's sentence with the cited words marked, so a fragment is never read alone. */
function CitedText({ citation }: { citation: Citation }) {
  const context = citation.context || citation.quote;
  const at = citation.context ? citation.contextStart || 0 : 0;
  const before = context.slice(0, at);
  const cited = context.slice(at, at + citation.quote.length);
  const after = context.slice(at + citation.quote.length);
  if (cited !== citation.quote) return <q className="text-slate-100">{citation.quote}</q>;
  return (
    <q className="text-slate-300">
      {before}
      <mark className="rounded-sm bg-blue-400/20 px-0.5 text-slate-50">{cited}</mark>
      {after}
    </q>
  );
}

async function readError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown };
  return typeof body.error === 'string' && body.error ? body.error : fallback;
}

export type AiEvidenceReviewCardProps = {
  assessment: StoredAssessment;
  /** Local demo assessments never reach the server. */
  isLocal: boolean;
  /** Appends accepted findings to the reviewer's decision notes. */
  onAddToNotes?: (text: string) => void;
};

export function AiEvidenceReviewCard({ assessment, isLocal, onAddToNotes }: AiEvidenceReviewCardProps) {
  const assessmentId = assessment.id;
  const decided = hasTerminalOrgDecision(assessment);
  const hasAnswers = buildReviewSources(assessment).sources.length > 0;
  const [review, setReview] = useState<AiReviewViewModel | null>(null);
  // A review can only exist for answers that were there to read, so an assessment
  // with nothing answered makes no request at all.
  const enabled = !isLocal && hasAnswers;
  const [loading, setLoading] = useState(enabled);
  const [running, setRunning] = useState(false);
  const [busyFinding, setBusyFinding] = useState('');
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [notesAdded, setNotesAdded] = useState(false);
  const current = useRef(assessmentId);
  current.current = assessmentId;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setReview(null);
    setError('');
    setUnavailable(false);
    setNotesAdded(false);
    setLoading(true);
    (async () => {
      try {
        const response = await fetch(
          `/api/ai/assessment-review?assessmentId=${encodeURIComponent(assessmentId)}`,
          { headers: await authHeaders() },
        );
        if (!response.ok) return;
        const body = (await response.json()) as { review?: AiReviewViewModel | null };
        if (!cancelled) setReview(body.review || null);
      } catch {
        /* The stored review is optional; the run button below still works. */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [assessmentId, enabled]);

  const run = useCallback(async () => {
    setRunning(true);
    setError('');
    setNotesAdded(false);
    try {
      const response = await fetch('/api/ai/assessment-review', {
        method: 'POST',
        headers: await authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ assessmentId }),
      });
      if (current.current !== assessmentId) return;
      if (response.status === 503) {
        setUnavailable(true);
        return;
      }
      if (!response.ok) {
        setError(await readError(response, 'The AI review did not finish. Nothing was saved.'));
        return;
      }
      const body = (await response.json()) as { review: AiReviewViewModel };
      setReview(body.review);
    } catch {
      if (current.current === assessmentId) {
        setError('The AI review did not finish. Nothing was saved.');
      }
    } finally {
      setRunning(false);
    }
  }, [assessmentId]);

  const decide = useCallback(
    async (finding: AiReviewFindingView, decision: 'accepted' | 'rejected') => {
      if (!review) return;
      setBusyFinding(finding.id);
      setError('');
      setNotesAdded(false);
      try {
        const response = await fetch('/api/ai/assessment-review-decision', {
          method: 'POST',
          headers: await authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            assessmentId,
            reviewId: review.reviewId,
            findingId: finding.id,
            decision,
          }),
        });
        if (current.current !== assessmentId) return;
        if (!response.ok) {
          setError(await readError(response, 'Your choice was not saved. Try again.'));
          if (response.status === 409) {
            // The review was replaced, went out of date or was locked: show its real state.
            const latest = await fetch(
              `/api/ai/assessment-review?assessmentId=${encodeURIComponent(assessmentId)}`,
              { headers: await authHeaders() },
            ).catch(() => null);
            if (latest?.ok && current.current === assessmentId) {
              const body = (await latest.json()) as { review?: AiReviewViewModel | null };
              setReview(body.review || null);
            }
          }
          return;
        }
        const body = (await response.json()) as { review: AiReviewViewModel };
        setReview(body.review);
      } catch {
        if (current.current === assessmentId) setError('Your choice was not saved. Try again.');
      } finally {
        setBusyFinding('');
      }
    },
    [assessmentId, review],
  );

  if (!enabled || loading) return null;
  // Nothing to offer: no stored review, and a new one cannot be run.
  if (!review && decided) return null;

  const locked = decided || Boolean(review?.locked);
  // Findings quote the answers as they were; after a change they cannot be decided.
  const frozen = locked || Boolean(review?.stale);
  const findings = review?.findings || [];
  const accepted = findings.filter((f) => f.decision?.decision === 'accepted').length;
  const rejected = findings.filter((f) => f.decision?.decision === 'rejected').length;
  const open = findings.length - accepted - rejected;
  const canRun = !locked && hasAnswers && !unavailable;

  return (
    <section
      aria-labelledby={`ai-evidence-review-${assessmentId}`}
      data-testid="ai-evidence-review"
      className="rounded-xl border border-blue-500/20 bg-blue-500/5 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3
            id={`ai-evidence-review-${assessmentId}`}
            className="flex items-center gap-2 text-sm font-bold text-blue-200"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            AI evidence review
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Drafted by AI from the vendor&apos;s answers and comments. Each finding quotes the
            vendor&apos;s own words. Nothing counts until you accept it, and you still record the
            decision yourself.
          </p>
        </div>
        {canRun && (!review || review.stale) && (
          <Button
            size="sm"
            className="shrink-0 bg-primary text-white hover:bg-primary/90"
            disabled={running}
            onClick={() => void run()}
          >
            {running ? (
              <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
            )}
            {running ? 'Reviewing…' : review ? 'Run again' : 'Review answers with AI'}
          </Button>
        )}
      </div>

      <div aria-live="polite">
        {unavailable && (
          <p className="mt-3 text-xs text-slate-300" data-testid="ai-evidence-review-unavailable">
            AI review is not available right now. You can still review the answers and record the
            decision.
          </p>
        )}
        {error && (
          <p className="mt-3 flex items-start gap-2 text-xs text-rose-200" role="alert">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {error}
          </p>
        )}
      </div>

      {review && (
        <div className="mt-4 space-y-3">
          {review.stale && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
              {review.staleReason === 'method'
                ? 'The AI review method was updated after this review ran, so these findings can no longer be accepted or rejected. Findings already accepted can still be added to the decision notes; do that before running again.'
                : 'The vendor\u2019s answers changed after this review ran, so these findings can no longer be accepted or rejected.'}
              {canRun ? ' Run it again to review the current answers. This replaces the draft below.' : ''}
            </p>
          )}
          <p className="text-xs text-slate-400">
            {findings.length === 0
              ? `The AI read ${review.coverage.sourcesReviewed} answered question${
                  review.coverage.sourcesReviewed === 1 ? '' : 's'
                } and found nothing it could tie to the vendor's words.`
              : `${open} to review · ${accepted} accepted · ${rejected} rejected`}
            {review.coverage.sourcesOmitted > 0
              ? ` · ${review.coverage.sourcesOmitted} answer${
                  review.coverage.sourcesOmitted === 1 ? ' was' : 's were'
                } too long to include`
              : ''}
            {review.discarded > 0
              ? ` · ${review.discarded} AI suggestion${
                  review.discarded === 1 ? ' was' : 's were'
                } discarded by the checks (for example, a quote that is not in the vendor's answers)`
              : ''}
          </p>

          <ul className="space-y-3">
            {findings.map((finding) => {
              const state = finding.decision?.decision;
              const busy = busyFinding === finding.id;
              return (
                <li
                  key={finding.id}
                  data-testid={`ai-finding-${finding.id}`}
                  className={cn(
                    'rounded-lg border bg-slate-950/40 p-3',
                    state === 'accepted'
                      ? 'border-emerald-500/40'
                      : state === 'rejected'
                        ? 'border-white/5 opacity-70'
                        : 'border-white/10',
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        'rounded-md border px-2 py-0.5 text-[11px] font-semibold',
                        TYPE_CLASS[finding.type],
                      )}
                    >
                      {TYPE_LABEL[finding.type]}
                    </span>
                    {SEVERITY_LABEL[finding.severity] && (
                      <span className="text-[11px] font-medium text-slate-400">
                        {SEVERITY_LABEL[finding.severity]} severity
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-sm font-medium text-slate-100">{finding.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">{finding.detail}</p>
                  <ul className="mt-2 space-y-1.5">
                    {finding.citations.map((c, i) => (
                      <li
                        key={`${c.sourceId}-${c.field}-${i}`}
                        className="flex items-start gap-2 border-l-2 border-blue-400/50 pl-2 text-xs text-slate-300"
                      >
                        <Quote className="mt-0.5 h-3 w-3 shrink-0 text-blue-300" aria-hidden="true" />
                        <span>
                          <CitedText citation={c} />
                          <span className="text-slate-400">
                            {' '}
                            Question {c.questionNumber}, vendor {c.field}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {!frozen && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-pressed={state === 'accepted'}
                          aria-label={`Accept finding: ${finding.title}`}
                          disabled={busy}
                          className={cn(
                            'border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/10',
                            state === 'accepted' && 'bg-emerald-500/20',
                          )}
                          onClick={() => void decide(finding, 'accepted')}
                        >
                          <Check className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                          Accept
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-pressed={state === 'rejected'}
                          aria-label={`Reject finding: ${finding.title}`}
                          disabled={busy}
                          className={cn(
                            'border-white/15 text-slate-300 hover:bg-white/5',
                            state === 'rejected' && 'bg-white/10',
                          )}
                          onClick={() => void decide(finding, 'rejected')}
                        >
                          <X className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                          Reject
                        </Button>
                      </>
                    )}
                    <span className="text-[11px] text-slate-400">
                      {busy
                        ? 'Saving…'
                        : finding.decision
                          ? `${state === 'accepted' ? 'Accepted' : 'Rejected'} by ${finding.decision.decidedByName}`
                          : locked
                            ? 'Not reviewed before the decision was recorded'
                            : review.stale
                              ? review.staleReason === 'method'
                                ? 'AI draft, not reviewed (review method updated since)'
                                : 'AI draft, not reviewed (answers changed since)'
                              : 'AI draft, not reviewed'}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>

          {/* After a method update the quotes still match the answers, so findings a reviewer
              already accepted may still go into the notes. Not after changed answers or a decision. */}
          {(!frozen || (!locked && review.staleReason === 'method')) && onAddToNotes && accepted > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                variant="outline"
                className="border-blue-400/40 text-blue-100 hover:bg-blue-500/10"
                onClick={() => {
                  onAddToNotes(acceptedFindingsAsNotes(findings));
                  setNotesAdded(true);
                }}
              >
                Add accepted findings to decision notes
              </Button>
              <span className="text-[11px] text-slate-400" aria-live="polite">
                {notesAdded ? 'Added to the decision notes.' : ''}
              </span>
            </div>
          )}
          <p className="text-[11px] text-slate-400">
            Reviewed {new Date(review.createdAt).toLocaleString()} · requested by {review.createdByName}
          </p>
        </div>
      )}
    </section>
  );
}
