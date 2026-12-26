import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Loader2, Mail, UserPlus } from 'lucide-react';
import { COLLEAGUE_LINK_WARNING } from '../../lib/vendor/portalColleague';

/**
 * Two things a vendor may do with their own questionnaire (#436 B8): save a copy
 * of the answers, and hand the questionnaire to a colleague by sending their own
 * private link. The link panel opens in the page (no pop-up), shows the warning
 * before the link, and never sends anything itself.
 */
export function PortalKeepAndShare({
  colleagueLink,
  mailtoHref,
  questionLabel,
  onDownloadCopy,
}: {
  /** The vendor's own link, pointed at the current question. */
  colleagueLink: string;
  mailtoHref: string;
  /** Short words for where the link opens, such as "question 12". */
  questionLabel: string;
  onDownloadCopy: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
  const [copyState, setCopyState] = useState<'idle' | 'working' | 'failed'>('idle');
  const linkBox = useRef<HTMLInputElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
  }, []);
  // A link for another question is a different link: the tick must not stay.
  useEffect(() => setCopied('idle'), [colleagueLink]);

  const copyLink = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(colleagueLink);
      setCopied('done');
    } catch {
      // No clipboard permission: select the text so the vendor can copy it by hand.
      linkBox.current?.focus();
      linkBox.current?.select();
      setCopied('failed');
    }
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied('idle'), 4000);
  };

  const downloadCopy = async () => {
    if (copyState === 'working') return;
    setCopyState('working');
    try {
      await onDownloadCopy();
      setCopyState('idle');
    } catch (err) {
      console.error('Answer copy could not be created', err);
      setCopyState('failed');
    }
  };

  const tool =
    'inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-sm font-medium text-slate-200 transition hover:bg-white/5 disabled:opacity-60';

  return (
    <section
      className="rounded-xl border border-white/5 bg-card p-3"
      aria-label="Copy of your answers and help from a colleague"
      data-testid="portal-keep-and-share"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={tool}
          aria-expanded={open}
          aria-controls="portal-colleague-panel"
          data-testid="portal-ask-colleague"
          onClick={() => setOpen((value) => !value)}
        >
          <UserPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
          Ask a colleague
        </button>
        <button
          type="button"
          className={tool}
          disabled={copyState === 'working'}
          data-testid="portal-download-copy"
          onClick={() => void downloadCopy()}
        >
          {copyState === 'working' ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          Download a copy of your answers
        </button>
        <span className="text-xs text-rose-300" role="status">
          {copyState === 'failed' ? 'The copy could not be created. Please try again.' : ''}
        </span>
      </div>
      {open && (
        <div id="portal-colleague-panel" className="mt-3 border-t border-white/5 pt-3 text-sm text-slate-300">
          <p>
            Someone else in your company knows the answer? Send them your private link. It opens this questionnaire
            at {questionLabel}, without an account. Their answers are saved into this same questionnaire, and you
            still review everything before you submit.
          </p>
          <p
            className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-100"
            data-testid="portal-colleague-warning"
          >
            {COLLEAGUE_LINK_WARNING}
          </p>
          <label className="mt-3 block text-xs font-medium text-slate-400" htmlFor="portal-colleague-link">
            Your private link
          </label>
          <input
            id="portal-colleague-link"
            ref={linkBox}
            readOnly
            value={colleagueLink}
            onFocus={(e) => e.currentTarget.select()}
            className="mt-1 w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 font-mono text-xs text-slate-200"
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className={tool} data-testid="portal-colleague-copy" onClick={() => void copyLink()}>
              {copied === 'done' ? (
                <Check className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              Copy link
            </button>
            <a className={tool} href={mailtoHref} data-testid="portal-colleague-email">
              <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
              Write an email
            </a>
            <span className="text-xs text-slate-400" role="status">
              {copied === 'done' && 'Link copied.'}
              {copied === 'failed' && 'Copy the selected link by hand.'}
            </span>
          </div>
          <p className="mt-3 text-xs text-slate-400">
            The email opens in your own mail program and you choose who gets it. Guardentra sends nothing.
          </p>
        </div>
      )}
    </section>
  );
}
