import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { useDialogFocus } from '../../lib/useDialogFocus';
import {
  OUTSIDE_CHECK_ORDER,
  outsideCheckSentence,
  outsideCheckTitle,
  type OutsideCheckResult,
  type OutsideCheckStatus,
  type OutsideDetail,
} from '../../lib/vendor/outsideChecks';
import {
  fetchOutsideDetail,
  runOutsideCheckNow,
  saveOutsideWebsite,
  type OutsideDetailResponse,
} from '../../lib/vendor/outsideChecksClient';

type OutsideChecksDialogProps = {
  vendorId: string;
  vendorName: string;
  onClose: () => void;
  /** Called after a check or a website change, so the list can refresh its line. */
  onChanged?: () => void;
  /** Injected in tests. */
  api?: {
    load: (vendorId: string) => Promise<OutsideDetailResponse>;
    saveWebsite: (vendorId: string, website: string) => Promise<OutsideDetailResponse>;
    checkNow: (vendorId: string) => Promise<OutsideDetailResponse>;
  };
};

const liveApi = { load: fetchOutsideDetail, saveWebsite: saveOutsideWebsite, checkNow: runOutsideCheckNow };

const STATUS_WORD: Record<OutsideCheckStatus, string> = {
  ok: 'Fine',
  note: 'Good to know',
  warn: 'Look at this',
  alert: 'Needs attention',
  unknown: 'Not checked',
};

const STATUS_STYLE: Record<OutsideCheckStatus, string> = {
  ok: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200',
  note: 'border-sky-400/30 bg-sky-400/10 text-sky-200',
  warn: 'border-amber-400/30 bg-amber-400/10 text-amber-200',
  alert: 'border-rose-400/40 bg-rose-400/10 text-rose-200',
  unknown: 'border-white/15 bg-white/5 text-slate-300',
};

function day(iso: string | null): string {
  if (!iso) return '';
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ''
    : at.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function ordered(checks: OutsideCheckResult[]): OutsideCheckResult[] {
  const rank = new Map(OUTSIDE_CHECK_ORDER.map((id, index) => [id, index]));
  return [...checks].sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99));
}

/**
 * What can be seen about a vendor from outside, between two reviews.
 * Deliberately its own dialog: these checks sit beside the rating and never
 * change it, and the first paragraph says so.
 */
export function OutsideChecksDialog({ vendorId, vendorName, onClose, onChanged, api = liveApi }: OutsideChecksDialogProps) {
  const [detail, setDetail] = useState<OutsideDetail | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState<'' | 'check' | 'save'>('');
  const [editing, setEditing] = useState(false);
  const [website, setWebsite] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, () => {
    if (!busy) onClose();
  });

  useEffect(() => {
    let cancelled = false;
    api
      .load(vendorId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res.detail);
        setCanEdit(res.canEdit);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Could not load the outside checks.');
      });
    return () => {
      cancelled = true;
    };
  }, [api, vendorId]);

  const act = async (kind: 'check' | 'save', run: () => Promise<OutsideDetailResponse>) => {
    setActionError('');
    setBusy(kind);
    try {
      const res = await run();
      setDetail(res.detail);
      setCanEdit(res.canEdit);
      if (kind === 'save') setEditing(false);
      onChanged?.();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy('');
    }
  };

  const hasBreach = Boolean(detail?.checks.some((c) => c.id === 'breach'));
  const recentChanges = (detail?.changes || []).slice(0, 5);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="outside-checks-title"
        className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-xl border border-white/10 bg-slate-900 shadow-xl"
      >
        <div className="border-b border-white/10 p-6 pb-4">
          <h2 id="outside-checks-title" className="text-lg font-semibold text-white">
            Outside checks for {vendorName}
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            What anyone can see about this vendor from the internet, looked at again about once a day. These checks do
            not change the vendor&apos;s rating or its review result. Use them to decide whether to ask the vendor a
            question or bring a review forward.
          </p>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6 pt-4">
          {loadError && <p role="alert" className="text-sm text-rose-400">{loadError}</p>}
          {!detail && !loadError && <p className="text-sm text-slate-400">Loading…</p>}

          {detail && (
            <>
              <div className="rounded-lg border border-white/10 bg-black/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-400">Website checked</p>
                    <p className="truncate text-sm text-slate-100" data-testid="outside-domain">
                      {detail.domain || 'None yet'}
                    </p>
                  </div>
                  {canEdit && !editing && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setWebsite(detail.domainSource === 'manual' ? detail.domain : '');
                        setActionError('');
                        setEditing(true);
                      }}
                    >
                      {detail.domain ? 'Change' : 'Add website'}
                    </Button>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {detail.domainSource === 'manual' && 'Set by an administrator.'}
                  {detail.domainSource === 'contact_email' && 'Taken from the contact’s email address.'}
                  {detail.domainSource === 'none' &&
                    (canEdit
                      ? 'The contact uses a general mailbox provider, so the vendor’s website is not known. Add it to start the checks.'
                      : 'The vendor’s website is not known. An administrator can add it.')}
                </p>
                {editing && (
                  <form
                    className="mt-3 space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void act('save', () => api.saveWebsite(vendorId, website.trim()));
                    }}
                  >
                    <label htmlFor="outside-website" className="text-xs font-medium text-slate-400">
                      Vendor website
                    </label>
                    <Input
                      id="outside-website"
                      data-autofocus
                      autoComplete="off"
                      inputMode="url"
                      maxLength={253}
                      placeholder="vendor.com"
                      value={website}
                      onChange={(e) => setWebsite(e.target.value)}
                      className="border-white/10 bg-black/20 text-white"
                    />
                    <p className="text-xs text-slate-400">
                      Leave empty to use the domain of the contact&apos;s email address.
                    </p>
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="outline" size="sm" disabled={busy !== ''} onClick={() => setEditing(false)}>
                        Cancel
                      </Button>
                      <Button type="submit" size="sm" disabled={busy !== ''}>
                        {busy === 'save' ? 'Saving…' : 'Save'}
                      </Button>
                    </div>
                  </form>
                )}
              </div>

              {actionError && <p role="alert" className="text-sm text-rose-400">{actionError}</p>}

              {detail.state === 'pending' && (
                <p className="text-sm text-slate-300">
                  The first check has not run yet. It runs on its own within a few minutes, or you can run it now.
                </p>
              )}

              {detail.state === 'checked' && (
                <ul className="space-y-2" aria-label="Outside checks">
                  {ordered(detail.checks).map((check) => (
                    <li key={check.id} className="rounded-lg border border-white/10 bg-black/20 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-medium text-slate-100">{outsideCheckTitle(check.id)}</p>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[check.status]}`}
                        >
                          {STATUS_WORD[check.status]}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-300">{outsideCheckSentence(check)}</p>
                      {check.facts?.stale === 1 && (
                        <p className="mt-1 text-xs text-slate-400">
                          Could not be checked again this time; this is the last known answer.
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {recentChanges.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-slate-400">What changed</p>
                  <ul className="mt-1 space-y-1">
                    {recentChanges.map((change) => (
                      <li key={`${change.id}-${change.at}`} className="text-xs text-slate-300">
                        {day(change.at)}: {outsideCheckTitle(change.id)} went from “{STATUS_WORD[change.from]}” to “
                        {STATUS_WORD[change.to]}”.
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {hasBreach && (
                <p className="text-xs text-slate-400">
                  Breach list:{' '}
                  <a
                    href="https://haveibeenpwned.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary-text underline"
                  >
                    Have I Been Pwned
                  </a>{' '}
                  (CC BY 4.0). Only companies whose own systems were breached are listed; a missing entry is not proof
                  that nothing happened.
                </p>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 p-4 px-6">
          <p className="text-xs text-slate-400">
            {detail?.checkedAt ? `Last checked ${day(detail.checkedAt)}` : ''}
          </p>
          <div className="flex gap-2">
            {detail && detail.state !== 'no_website' && (
              <Button
                type="button"
                variant="outline"
                disabled={busy !== ''}
                onClick={() => void act('check', () => api.checkNow(vendorId))}
              >
                {busy === 'check' ? 'Checking…' : 'Check now'}
              </Button>
            )}
            <Button type="button" disabled={busy !== ''} onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
