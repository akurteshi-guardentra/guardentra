import React, { useEffect, useState } from 'react';
import {
  REPORT_BRAND_CHOICES,
  fetchOwnReportBranding,
  saveReportBranding,
  type ReportBrandMode,
} from '../lib/partner/partnerClient';

/**
 * Part of the Partners card, for admins of a partner company: whose name and
 * logo stand on the PDF vendor reports made in its clients' workspaces. Renders
 * nothing while the server switch (PARTNER_REPORT_BRANDING_ENABLED) is off.
 */
export function ReportBrandingSection() {
  const [mode, setMode] = useState<ReportBrandMode | null>(null);
  const [hasLogo, setHasLogo] = useState(true);
  const [needsPlan, setNeedsPlan] = useState<Partial<Record<ReportBrandMode, string>>>({});
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchOwnReportBranding().then(
      (result) => {
        if (!alive) return;
        if (!result.available) return setHidden(true);
        setMode(result.mode);
        setHasLogo(result.hasLogo);
        setNeedsPlan(result.needsPlan);
      },
      (e: unknown) => alive && setError(e instanceof Error ? e.message : 'Report branding could not be loaded.'),
    );
    return () => {
      alive = false;
    };
  }, []);

  if (hidden) return null;

  const choose = async (next: ReportBrandMode) => {
    if (busy || next === mode) return;
    const before = mode;
    setError('');
    setSaved(false);
    setBusy(true);
    setMode(next);
    try {
      await saveReportBranding(next);
      setSaved(true);
    } catch (e: unknown) {
      setMode(before);
      setError(e instanceof Error ? e.message : 'The change could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="partner-report-branding" className="space-y-3" data-testid="report-branding-section">
      <h3 id="partner-report-branding" className="text-sm font-semibold text-white">
        Your brand on client reports
      </h3>
      <p className="text-sm text-slate-400">
        Choose whose name and logo stand on the PDF vendor reports made in your clients' workspaces.
      </p>
      {mode !== null && (
        <fieldset disabled={busy} className="space-y-2">
          <legend className="sr-only">Report style</legend>
          {REPORT_BRAND_CHOICES.map((choice) => {
            const plan = needsPlan[choice.mode];
            return (
              <label
                key={choice.mode}
                className={`flex items-start gap-3 rounded-md border border-white/10 p-3 text-sm ${
                  plan ? 'opacity-70' : 'cursor-pointer'
                }`}
              >
                <input
                  type="radio"
                  name="partner-report-brand"
                  className="mt-1"
                  checked={mode === choice.mode}
                  disabled={Boolean(plan)}
                  onChange={() => void choose(choice.mode)}
                />
                <span>
                  <span className="block text-white">{choice.label}</span>
                  <span className="block text-xs text-slate-400">{choice.hint}</span>
                  {plan && (
                    <span className="block text-xs text-amber-200">
                      Part of the {plan} partner plan.
                      {mode === choice.mode ? ' Until then, reports use the plainer style your plan includes.' : ''}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      {mode !== null && mode !== 'none' && !hasLogo && (
        <p className="text-xs text-amber-200">
          Your company has no logo yet, so reports show your name only. Add a logo under Company logo.
        </p>
      )}
      {saved && (
        <p role="status" className="text-xs text-emerald-300">
          Saved. New reports use this style.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-rose-300">
          {error}
        </p>
      )}
    </section>
  );
}
