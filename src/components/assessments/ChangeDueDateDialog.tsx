import React, { useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { formatDueDay } from '../../lib/vendor/dueDate';
import { dueDayProblem, earliestDueDay, latestDueDay } from '../../lib/vendor/changeDueDate';

type ChangeDueDateDialogProps = {
  vendorName: string;
  /** Current due day (YYYY-MM-DD) or null when none is stored. */
  currentDay: string | null;
  /** The vendor's contact email, or '' when the vendor has none. */
  contactEmail: string;
  /** False while the vendor has not received the invitation yet; then no email is offered. */
  invitationSent: boolean;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (input: { dueDate: string; notifyVendor: boolean }) => void;
};

/** Move the due date of a questionnaire the vendor has not answered yet, and tell the vendor. */
export function ChangeDueDateDialog({
  vendorName,
  currentDay,
  contactEmail,
  invitationSent,
  saving,
  error,
  onClose,
  onSave,
}: ChangeDueDateDialogProps) {
  const [day, setDay] = useState('');
  const canEmail = Boolean(contactEmail) && invitationSent;
  const [notifyVendor, setNotifyVendor] = useState(canEmail);
  const [touched, setTouched] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => {
    if (!saving) onClose();
  });
  const problem = dueDayProblem(day, currentDay);
  const shownProblem = touched && problem ? problem : '';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="change-due-title" className="w-full max-w-md">
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (problem) return;
            onSave({ dueDate: day, notifyVendor: notifyVendor && canEmail });
          }}
          className="space-y-4 rounded-xl border border-white/10 bg-slate-900 p-6 shadow-xl"
          data-testid="change-due-date-dialog"
        >
          <div>
            <h2 id="change-due-title" className="text-lg font-semibold text-white">Change due date</h2>
            <p className="mt-1 text-sm text-slate-300">
              {vendorName}: currently due {currentDay ? formatDueDay(currentDay) : 'on no set date'}.
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Automatic reminders follow the new date. The change is recorded in the activity history.
            </p>
          </div>
          {(error || shownProblem) && (
            <p role="alert" className="text-sm text-rose-400">{error || shownProblem}</p>
          )}
          <div>
            <label htmlFor="change-due-day" className="text-xs font-medium text-slate-400">New due date</label>
            <Input
              id="change-due-day"
              data-autofocus
              type="date"
              required
              min={earliestDueDay()}
              max={latestDueDay()}
              value={day}
              onChange={(e) => {
                setDay(e.target.value);
                setTouched(true);
              }}
              className="mt-1 border-white/10 bg-black/20 text-white [color-scheme:dark]"
            />
          </div>
          <label className="flex items-start gap-2 text-sm text-slate-200">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-[var(--color-primary,#6366f1)]"
              checked={notifyVendor && canEmail}
              disabled={!canEmail}
              onChange={(e) => setNotifyVendor(e.target.checked)}
            />
            <span>
              Email the new date and the link to the vendor
              <span className="block text-xs text-slate-400">
                {!contactEmail
                  ? 'This vendor has no contact email, so no email can be sent.'
                  : !invitationSent
                    ? 'The vendor has not received the invitation yet. Send it with Remind after saving; it carries the new date.'
                    : `Goes to ${contactEmail}.`}
              </span>
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" className="border-white/10" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" className="bg-primary text-white hover:bg-primary/90" disabled={saving}>
              {saving ? 'Saving…' : 'Save due date'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
