import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ListChecks, Loader2, Sparkles } from 'lucide-react';
import { Button } from '../ui/button';
import { cn } from '../../lib/utils';
import {
  loadStandardCheck,
  runStandardAiCheck,
  saveStandardVerdict,
  type StandardCheckCitation,
  type StandardCheckItem,
  type StandardCheckView,
} from '../../lib/vendorStandardClient';
import {
  MAX_VERDICT_NOTE_CHARS,
  summarySentence,
  verdictsAsNotes,
  type AiReading,
  type StandardVerdict,
} from '../../lib/vendorStandard/standard';

/**
 * "Your vendor standard" on the assessment review screen (#436 B11).
 *
 * Lists the workspace's own requirements. The reviewer marks each one as met, not
 * met or not applicable for this vendor; only that is recorded as a verdict. The AI
 * can prepare a first reading with quotes from the vendor's answers. It is a draft
 * next to the buttons and never presses one.
 *
 * Renders nothing where the feature is off or the workspace has no standard.
 */

const VERDICT_LABEL: Record<StandardVerdict, string> = {
  met: 'Met',
  not_met: 'Not met',
  not_applicable: 'Not applicable',
};

const VERDICT_CLASS: Record<StandardVerdict, string> = {
  met: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-100',
  not_met: 'border-rose-500/40 bg-rose-500/15 text-rose-100',
  not_applicable: 'border-slate-400/40 bg-white/10 text-slate-100',
};

const READING_LABEL: Record<AiReading, string> = {
  supports: 'The vendor’s answers speak for this',
  conflicts: 'The vendor’s answers speak against this',
  not_addressed: 'Not covered by the vendor’s answers',
};

const READING_CLASS: Record<AiReading, string> = {
  supports: 'text-emerald-200',
  conflicts: 'text-rose-200',
  not_addressed: 'text-amber-200',
};

/** The vendor's sentence with the cited words marked, so a fragment is never read alone. */
function CitedText({ citation }: { citation: StandardCheckCitation }) {
  const context = citation.context || citation.quote;
  const at = citation.context ? citation.contextStart || 0 : 0;
  const cited = context.slice(at, at + citation.quote.length);
  if (cited !== citation.quote) return <q className="text-slate-100">{citation.quote}</q>;
  return (
    <q className="text-slate-300">
      {context.slice(0, at)}
      <mark className="rounded-sm bg-blue-400/20 px-0.5 text-slate-50">{cited}</mark>
      {context.slice(at + citation.quote.length)}
    </q>
  );
}

export type StandardCheckCardProps = {
  assessmentId: string;
  /** Local demo assessments never reach the server. */
  isLocal: boolean;
  /** Nothing is asked of the server while the vendor has answered nothing: there is nothing to judge yet. */
  hasAnswers: boolean;
  /** Puts the reviewer's verdicts into the decision notes; `replaces` is the text this card added before, if any. */
  onAddToNotes?: (text: string, replaces: string) => void;
};

export function StandardCheckCard({ assessmentId, isLocal, hasAnswers, onAddToNotes }: StandardCheckCardProps) {
  const [check, setCheck] = useState<StandardCheckView | null>(null);
  const [busy, setBusy] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [aiGone, setAiGone] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [noteOpen, setNoteOpen] = useState('');
  const [notesAdded, setNotesAdded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const lastAdded = useRef('');
  const current = useRef(assessmentId);
  current.current = assessmentId;

  const reload = useCallback(async () => {
    try {
      const next = await loadStandardCheck(assessmentId);
      if (current.current !== assessmentId) return;
      setCheck(next);
      setLoadFailed(false);
    } catch {
      // Not loaded is said out loud: a reviewer must not take silence for "no standard".
      if (current.current === assessmentId) setLoadFailed(true);
    }
  }, [assessmentId]);

  useEffect(() => {
    setCheck(null);
    setError('');
    setAiGone(false);
    setNotes({});
    setNoteOpen('');
    setNotesAdded(false);
    setLoadFailed(false);
    setBusy('');
    setRunning(false);
    lastAdded.current = '';
    if (isLocal || !hasAnswers) return;
    void reload();
  }, [assessmentId, isLocal, hasAnswers, reload]);

  const judge = useCallback(
    async (item: StandardCheckItem, verdict: StandardVerdict | 'clear', note?: string) => {
      if (!check) return;
      setBusy(item.id);
      setError('');
      setNotesAdded(false);
      try {
        const next = await saveStandardVerdict({
          assessmentId,
          requirementId: item.id,
          standardVersion: check.standardVersion,
          verdict,
          // A reason belongs to the verdict it was written for: a different verdict starts without one.
          ...(verdict === 'clear' ? {} : { note: note ?? (verdict === item.verdict ? item.note : '') }),
        });
        if (current.current !== assessmentId) return;
        setCheck(next);
        setNoteOpen('');
      } catch (err: any) {
        if (current.current !== assessmentId) return;
        setError(err?.message || 'Your verdict was not saved. Try again.');
        // The standard changed, the decision was recorded, or the requirement is gone: show the real state.
        if (err?.status === 409 || err?.status === 404) await reload();
      } finally {
        if (current.current === assessmentId) setBusy('');
      }
    },
    [assessmentId, check, reload],
  );

  const runAi = useCallback(async () => {
    setRunning(true);
    setError('');
    try {
      const next = await runStandardAiCheck(assessmentId);
      if (current.current === assessmentId) setCheck(next);
    } catch (err: any) {
      if (current.current !== assessmentId) return;
      if (err?.status === 503 && err?.code === 'manual_review') setAiGone(true);
      else setError(err?.message || 'The AI check did not finish. Nothing was saved.');
    } finally {
      if (current.current === assessmentId) setRunning(false);
    }
  }, [assessmentId]);

  if (isLocal || !hasAnswers) return null;
  if (loadFailed && !check) {
    return (
      <section data-testid="standard-check-load-failed" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-100">
        <p role="alert">
          The check against your vendor standard could not be loaded. Your workspace may have requirements that are not
          shown here.
        </p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => void reload()}>
          Try again
        </Button>
      </section>
    );
  }
  if (!check || check.items.length === 0) return null;

  const { locked, items, ai } = check;
  const canRunAi = check.aiAvailable && check.hasAnswers && !aiGone && (!ai || ai.stale);
  const judged = check.summary.total - check.summary.open;

  return (
    <section
      aria-labelledby={`standard-check-${assessmentId}`}
      data-testid="standard-check"
      className="rounded-xl border border-white/10 bg-white/5 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`standard-check-${assessmentId}`} className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <ListChecks className="h-4 w-4" aria-hidden="true" />
            Your vendor standard
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            {locked
              ? `Your vendor standard as it stood when this vendor was last judged (version ${check.standardVersion}). The decision is recorded, so nothing here can be changed.`
              : `Your company’s own requirements (version ${check.standardVersion}). Mark each one for this vendor. You still record the decision yourself.`}
          </p>
          <p className="mt-1 text-xs text-slate-300" data-testid="standard-check-summary">
            {summarySentence(check.summary)}
          </p>
        </div>
        {canRunAi ? (
          <Button size="sm" className="shrink-0 bg-primary text-white hover:bg-primary/90" disabled={running} onClick={() => void runAi()}>
            {running ? (
              <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
            )}
            {running ? 'Reading…' : ai ? 'Ask the AI again' : 'Ask the AI for a first reading'}
          </Button>
        ) : null}
      </div>
      {canRunAi ? (
        <p className="mt-1 text-xs text-slate-400" data-testid="standard-check-ai-notice">
          This sends your requirements and the vendor’s written answers to our AI provider, Google. Uploaded files are
          not read for this.
        </p>
      ) : null}

      <div aria-live="polite">
        {aiGone ? (
          <p className="mt-3 text-xs text-slate-300">
            The AI is not available right now. You can still mark each requirement yourself.
          </p>
        ) : null}
        {ai?.stale && !locked ? (
          <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100" data-testid="standard-check-stale">
            The vendor’s answers or your standard changed after the AI read them, so its earlier reading is no longer shown.
          </p>
        ) : null}
        {error ? (
          <p className="mt-3 flex items-start gap-2 text-xs text-rose-200" role="alert">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {error}
          </p>
        ) : null}
      </div>

      <ol className="mt-4 space-y-3">
        {items.map((item, index) => (
          <li key={item.id} data-testid="standard-check-item" className="rounded-lg border border-white/10 bg-black/20 p-3">
            <p className="text-sm text-slate-100">
              <span className="text-slate-400">{index + 1}. </span>
              {item.text}
            </p>

            {item.draft ? (
              <div className="mt-2 border-l-2 border-blue-400/40 pl-3" data-testid="standard-check-draft">
                <p className="text-xs">
                  <span className="rounded border border-blue-400/30 px-1.5 py-0.5 text-[11px] uppercase tracking-wide text-blue-200">
                    AI draft, not a verdict
                  </span>{' '}
                  <span className={cn('font-semibold', READING_CLASS[item.draft.reading])}>
                    {READING_LABEL[item.draft.reading]}
                  </span>
                </p>
                <p className="mt-1 text-xs text-slate-300">{item.draft.detail}</p>
                {item.draft.citations.map((c, i) => (
                  <p key={i} className="mt-1 text-xs text-slate-400">
                    Question {c.questionNumber}, {c.field}: <CitedText citation={c} />
                  </p>
                ))}
              </div>
            ) : null}

            {item.rewordedSinceJudged && !locked ? (
              <p className="mt-2 text-xs text-amber-200">
                This requirement was reworded after it was judged for this vendor. Mark it again.
              </p>
            ) : null}
            {item.answersChangedSince && item.verdict ? (
              <p className="mt-2 text-xs text-amber-200">
                The vendor changed their answers after this was marked. Check that it still holds.{' '}
                <button
                  type="button"
                  className="min-h-10 underline underline-offset-2 hover:text-white disabled:opacity-60"
                  disabled={Boolean(busy)}
                  onClick={() => void judge(item, item.verdict as StandardVerdict, item.note)}
                >
                  It still holds
                </button>
              </p>
            ) : null}

            <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label={`Verdict for requirement ${index + 1}`}>
              {locked ? (
                <span
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs font-semibold',
                    item.verdict ? VERDICT_CLASS[item.verdict] : 'border-white/10 text-slate-400',
                  )}
                >
                  {item.verdict ? VERDICT_LABEL[item.verdict] : 'Not judged'}
                </span>
              ) : (
                (Object.keys(VERDICT_LABEL) as StandardVerdict[]).map((verdict) => (
                  <button
                    key={verdict}
                    type="button"
                    aria-pressed={item.verdict === verdict}
                    // One request at a time, so an answer that arrives late never overwrites a newer one.
                    disabled={Boolean(busy)}
                    onClick={() => void judge(item, item.verdict === verdict ? 'clear' : verdict)}
                    className={cn(
                      'min-h-10 rounded-md border px-3 text-xs font-semibold transition-colors disabled:opacity-60',
                      item.verdict === verdict
                        ? VERDICT_CLASS[verdict]
                        : 'border-white/15 text-slate-300 hover:bg-white/10 hover:text-white',
                    )}
                  >
                    {VERDICT_LABEL[verdict]}
                  </button>
                ))
              )}
              {busy === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" aria-hidden="true" /> : null}
              {!locked && item.verdict && noteOpen !== item.id ? (
                <button
                  type="button"
                  className="min-h-10 px-2 text-xs text-slate-300 underline underline-offset-2 hover:text-white"
                  onClick={() => {
                    setNotes((all) => ({ ...all, [item.id]: item.note }));
                    setNoteOpen(item.id);
                  }}
                >
                  {item.note ? 'Change the reason' : 'Add a reason'}
                </button>
              ) : null}
            </div>

            {item.verdict && item.decidedByName ? (
              <p className="mt-2 text-xs text-slate-400">
                Marked by {item.decidedByName}
                {item.decidedAt ? ` on ${new Date(item.decidedAt).toLocaleDateString()}` : ''}
                {item.note && noteOpen !== item.id ? `: ${item.note}` : '.'}
              </p>
            ) : null}

            {!locked && noteOpen === item.id && item.verdict ? (
              <div className="mt-2 space-y-2">
                <textarea
                  value={notes[item.id] ?? ''}
                  onChange={(e) => setNotes((all) => ({ ...all, [item.id]: e.target.value }))}
                  rows={2}
                  maxLength={MAX_VERDICT_NOTE_CHARS}
                  aria-label={`Reason for requirement ${index + 1}`}
                  placeholder="Why, in a sentence. Shown to your team, not to the vendor."
                  className="w-full rounded-md border border-white/10 bg-white/5 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-primary"
                />
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={Boolean(busy)}
                    onClick={() => void judge(item, item.verdict as StandardVerdict, (notes[item.id] ?? '').trim())}
                  >
                    Save reason
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setNoteOpen('')}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}
          </li>
        ))}
      </ol>

      {!locked && onAddToNotes && judged > 0 ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const text = verdictsAsNotes(check.standardVersion, items);
              onAddToNotes(text, lastAdded.current);
              lastAdded.current = text;
              setNotesAdded(true);
            }}
          >
            Add the result to the decision notes
          </Button>
          {notesAdded ? (
            <p className="text-xs text-slate-300" role="status">
              Added. Check the decision notes before you record the decision.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
