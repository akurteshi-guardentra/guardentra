import React, { useMemo, useRef, useState } from 'react';
import { CheckCircle2, Loader2, TriangleAlert } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { SelectMenu } from '../ui/SelectMenu';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { FRAMEWORK_CATALOG } from '../../lib/vendor/constants';
import type { FrameworkId } from '../../lib/vendor/types';
import { DEFAULT_WIZARD_FRAMEWORKS } from '../../lib/vendor/fastTrackTriage';
import {
  DEFAULT_REMINDER_SCHEDULE_ID,
  REMINDER_SCHEDULES,
  type ReminderScheduleId,
} from '../../lib/vendor/reminderSchedule';
import {
  EXCLUSION_TEXT,
  planBulkSend,
  runBulkSend,
  summarizeBulk,
  type BulkResult,
  type BulkSendDeps,
  type BulkVendor,
} from '../../lib/vendor/bulkSend';

type BulkSendDialogProps = {
  vendors: readonly BulkVendor[];
  assessmentsByVendor: ReadonlyMap<string, readonly { status?: unknown }[]>;
  /** Server calls; the page supplies the real ones. */
  deps: Omit<BulkSendDeps, 'onProgress'>;
  onClose: () => void;
  /** Called once when at least one questionnaire went out, so the page can clear its selection. */
  onSent?: (sentCount: number) => void;
};

const OUTCOME_TEXT: Record<BulkResult['outcome'], string> = {
  sent: 'Sent',
  created_not_sent: 'Created, email not sent',
  failed: 'Not sent',
  not_attempted: 'Not sent',
};

/** One questionnaire, many vendors: each gets its own assessment and its own private link. */
export function BulkSendDialog({ vendors, assessmentsByVendor, deps, onClose, onSent }: BulkSendDialogProps) {
  // Fixed when the dialog opens: a vendor that receives its assessment during the run must not drop out of the list.
  const [plan] = useState(() => planBulkSend(vendors, assessmentsByVendor));
  const [requestIds] = useState<Record<string, string>>(() =>
    Object.fromEntries(vendors.map((v) => [v.id, crypto.randomUUID()])),
  );
  const [frameworks, setFrameworks] = useState<FrameworkId[]>([...DEFAULT_WIZARD_FRAMEWORKS]);
  const [dueInDays, setDueInDays] = useState(14);
  const [reminderId, setReminderId] = useState<ReminderScheduleId>(DEFAULT_REMINDER_SCHEDULE_ID);
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState<{ vendorId: string; waiting: boolean } | null>(null);
  const [results, setResults] = useState<Record<string, BulkResult>>({});
  const [finished, setFinished] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => {
    if (!running) onClose();
  });

  const included = useMemo(() => plan.filter((row) => !row.excluded).map((row) => row.vendor), [plan]);
  const excluded = useMemo(() => plan.filter((row) => row.excluded), [plan]);
  const remaining = included.filter((v) => results[v.id]?.outcome !== 'sent');
  const choices = FRAMEWORK_CATALOG.filter((f) => f.id !== 'custom');
  const summary = summarizeBulk(included.map((v) => results[v.id]).filter(Boolean) as BulkResult[]);

  const toggle = (id: FrameworkId) =>
    setFrameworks((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const start = async () => {
    if (running || !frameworks.length || !remaining.length) return;
    setRunning(true);
    setFinished(false);
    const before = summary.sent;
    const run = await runBulkSend(
      { vendors: remaining, frameworks, dueInDays, reminderScheduleId: reminderId, requestIds },
      {
        ...deps,
        onProgress: (event) => {
          if (event.phase === 'done' && event.result) {
            const result = event.result;
            setResults((prev) => ({ ...prev, [event.vendorId]: result }));
          } else {
            setCurrent({ vendorId: event.vendorId, waiting: event.phase === 'waiting' });
          }
        },
      },
    );
    setCurrent(null);
    setRunning(false);
    setFinished(true);
    const sentNow = run.filter((r) => r.outcome === 'sent').length;
    if (sentNow > 0) onSent?.(before + sentNow);
  };

  const started = running || finished;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-send-title"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-white/10 bg-slate-900 shadow-xl"
        data-testid="bulk-send-dialog"
      >
        <div className="border-b border-white/5 p-6 pb-4">
          <h2 id="bulk-send-title" className="text-lg font-semibold text-white">
            Send one questionnaire to {included.length} {included.length === 1 ? 'vendor' : 'vendors'}
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Each vendor gets its own assessment and its own private link by email. A vendor that went through triage
            keeps the question limit of its tier.
          </p>
        </div>

        <div className="space-y-5 overflow-y-auto p-6">
          {!started && (
            <>
              <fieldset>
                <legend className="text-xs font-bold uppercase tracking-widest text-slate-400">Questionnaire</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {choices.map((f) => (
                    <label
                      key={f.id}
                      className="flex min-h-11 items-start gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-slate-100"
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-white/20 bg-black/20"
                        checked={frameworks.includes(f.id)}
                        onChange={() => toggle(f.id)}
                      />
                      <span>{f.name}</span>
                    </label>
                  ))}
                </div>
                {!frameworks.length && (
                  <p role="alert" className="mt-2 text-sm text-rose-400">Select at least one framework.</p>
                )}
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Due in (days)</span>
                  <Input
                    type="number"
                    min={1}
                    max={180}
                    value={dueInDays}
                    onChange={(e) => setDueInDays(Math.min(180, Math.max(1, Number(e.target.value) || 14)))}
                    className="mt-2 border-white/10 bg-black/20 text-white"
                  />
                </label>
                <div className="block text-sm">
                  <span id="bulk-reminder-label" className="text-xs font-bold uppercase tracking-widest text-slate-400">
                    Reminder schedule
                  </span>
                  <SelectMenu
                    aria-labelledby="bulk-reminder-label"
                    className="mt-2 block w-full"
                    value={reminderId}
                    onChange={(next) => setReminderId(next as ReminderScheduleId)}
                    options={REMINDER_SCHEDULES.map((s) => ({ value: s.id, label: s.label }))}
                  />
                </div>
              </div>
            </>
          )}

          <div>
            <h3 className="text-xs font-bold uppercase tracking-widest text-slate-400">
              {started ? 'Result' : 'Will receive it'}
            </h3>
            {included.length === 0 ? (
              <p className="mt-2 text-sm text-slate-300">None of the selected vendors can receive a questionnaire right now.</p>
            ) : (
              <ul className="mt-2 divide-y divide-white/5 rounded-lg border border-white/10" data-testid="bulk-send-included">
                {included.map((v) => {
                  const result = results[v.id];
                  const active = current?.vendorId === v.id;
                  return (
                    <li key={v.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-slate-100">{v.name}</span>
                        <span className="block truncate text-xs text-slate-400">{v.primaryContactEmail}</span>
                      </span>
                      <span className="flex items-center gap-1.5 text-xs">
                        {active && !result && (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin text-slate-300" aria-hidden="true" />
                            <span className="text-slate-300">{current?.waiting ? 'Waiting a moment, then sending' : 'Sending'}</span>
                          </>
                        )}
                        {result?.outcome === 'sent' && (
                          <>
                            <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                            <span className="text-emerald-300">Sent</span>
                          </>
                        )}
                        {result && result.outcome !== 'sent' && (
                          <>
                            <TriangleAlert className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                            <span className="text-amber-200">
                              {OUTCOME_TEXT[result.outcome]}
                              {result.reason ? `: ${result.reason}` : ''}
                            </span>
                          </>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {excluded.length > 0 && (
            <div>
              <h3 className="text-xs font-bold uppercase tracking-widest text-slate-400">Left out ({excluded.length})</h3>
              <ul className="mt-2 divide-y divide-white/5 rounded-lg border border-white/10" data-testid="bulk-send-excluded">
                {excluded.map((row) => (
                  <li key={row.vendor.id} className="flex flex-wrap items-center justify-between gap-x-3 px-3 py-2 text-sm">
                    <span className="truncate text-slate-300">{row.vendor.name}</span>
                    <span className="text-xs text-slate-400">{row.excluded ? EXCLUSION_TEXT[row.excluded] : ''}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {finished && (
            <p role="status" className="text-sm text-slate-200">
              {summary.sent} of {included.length} sent.
              {remaining.length > 0
                ? ' Nothing was sent twice. You can try the rest again; an assessment that was already created is reused.'
                : ' Each vendor has its own private link.'}
            </p>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-white/5 p-4">
          <Button type="button" variant="outline" className="border-white/10" onClick={onClose} disabled={running}>
            {finished ? 'Close' : 'Cancel'}
          </Button>
          {(!finished || remaining.length > 0) && (
            <Button
              type="button"
              className="bg-primary text-white hover:bg-primary/90"
              disabled={running || !frameworks.length || remaining.length === 0}
              onClick={() => void start()}
            >
              {running
                ? 'Sending…'
                : finished
                  ? `Try the remaining ${remaining.length} again`
                  : `Send to ${included.length} ${included.length === 1 ? 'vendor' : 'vendors'}`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
