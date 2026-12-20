import React from 'react';
import { FileText, Loader2, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { EvidenceState } from '../../lib/vendor/evidenceTrust';
import { EVIDENCE_TONE_TEXT_CLASS, evidenceStatusCopy } from '../../lib/vendor/evidenceStatusCopy';

type PortalFile = { fileName: string; storagePath: string };

/**
 * The vendor's uploaded files for one question: name, check status in plain
 * words, the next step when a file is blocked, and a remove button. The next
 * step is shown only while the vendor can act on it (uploads on). Renders
 * nothing without files.
 */
export function PortalEvidenceFiles<F extends PortalFile>({
  files,
  stateOf,
  canRemove,
  onOpen,
  onRemove,
}: {
  files: F[];
  stateOf: (file: F) => EvidenceState;
  canRemove: boolean;
  onOpen: (file: F) => void;
  onRemove: (file: F) => void;
}) {
  if (!files.length) return null;
  // One spoken summary for the whole list, so a status change is read once.
  const summary = files.map((f) => `${f.fileName}: ${evidenceStatusCopy(stateOf(f), 'vendor').label}`).join('. ');
  return (
    <>
    <p className="sr-only" role="status" aria-live="polite" data-testid="portal-evidence-status">
      {summary}
    </p>
    <ul className="mt-2 space-y-2" data-testid="portal-evidence-files">
      {files.map((f) => {
        const status = evidenceStatusCopy(stateOf(f), 'vendor');
        return (
          <li
            key={f.storagePath}
            className={cn(
              'rounded-lg border px-3 py-2 text-xs text-slate-300',
              status.tone === 'blocked' ? 'border-rose-500/40 bg-rose-500/5' : 'border-white/10',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <FileText className="h-3.5 w-3.5 shrink-0 text-primary-text" aria-hidden="true" />
                <button
                  type="button"
                  className="min-w-0 truncate text-left text-primary-text hover:underline"
                  onClick={() => onOpen(f)}
                >
                  {f.fileName}
                </button>
                <span
                  className={cn('inline-flex shrink-0 items-center gap-1 font-medium', EVIDENCE_TONE_TEXT_CLASS[status.tone])}
                >
                  {status.busy && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                  {status.label}
                </span>
              </span>
              {canRemove && (
                <button
                  type="button"
                  aria-label={`Remove ${f.fileName}`}
                  className="shrink-0 text-slate-400 hover:text-rose-400"
                  onClick={() => onRemove(f)}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            {canRemove && status.help && status.tone !== 'ok' && <p className="mt-1 text-slate-400">{status.help}</p>}
          </li>
        );
      })}
    </ul>
    </>
  );
}
