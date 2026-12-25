import React, { useEffect, useState } from 'react';
import { FileSearch, Loader2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { useAuth } from '../lib/AuthContext';
import { loadAiFileReading, saveOrgSettings } from '../lib/orgSettingsClient';

/**
 * Settings, "AI review of uploaded files" (#437). The workspace's own choice whether
 * an AI review may read the files a vendor uploaded. Off until an administrator
 * turns it on. The card is not shown where the deployment does not read files at
 * all, so it never offers a switch that does nothing.
 *
 * The paragraph about the provider rests on Google's published terms for the paid
 * Gemini API and on the production key's project being on a paid tier (checked
 * 25 Dec 2026, #437). Re-read it when those terms or the key's project change.
 * No lawyer has reviewed it yet.
 */
export function AiFileReadingCard() {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const isAdmin = profile?.role === 'admin';
  const [state, setState] = useState<{ available: boolean; enabled: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    // A value read for another organization must never show for this one.
    setState(null);
    setMessage('');
    if (!orgId) return;
    let cancelled = false;
    loadAiFileReading()
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch(() => {
        // Not knowing is shown as nothing: the choice stays as stored.
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  if (!state?.available) return null;

  const change = async (enabled: boolean) => {
    if (!isAdmin || saving) return;
    setSaving(true);
    setMessage('');
    try {
      await saveOrgSettings({ aiFileReading: enabled });
      setState({ available: true, enabled });
      setMessage(enabled ? 'AI reviews can now read uploaded files.' : 'AI reviews no longer read uploaded files.');
    } catch (err: any) {
      setMessage(
        err?.status === 403
          ? 'Only an admin of this organization can change this setting.'
          : err?.status === 409 && err?.message
            ? err.message
            : 'Could not save the setting. Check your connection and try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileSearch className="h-5 w-5 text-primary-text" aria-hidden="true" />
          AI review of uploaded files
        </CardTitle>
        <CardDescription>
          Decide whether an AI review may read the files a vendor uploaded, for example a SOC 2 report.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-slate-300" data-testid="ai-file-reading-state">
          {state.enabled ? 'On.' : 'Off.'}{' '}
          {state.enabled
            ? 'When a reviewer starts an AI review, the text of the vendor’s uploaded PDF files that passed the virus check is sent to the AI provider together with the written answers.'
            : 'An AI review of an assessment reads the written answers only and sends no text from the vendor’s uploaded files.'}
        </p>
        <p className="text-sm text-slate-400" data-testid="ai-file-reading-provider">
          Our AI provider is Google (Gemini API). Guardentra uses Google’s paid service, under whose terms Google does
          not use this content to improve its products or train its general models. Google keeps a copy for up to 55
          days to detect misuse, and authorized Google staff may look at content its safety systems flag. Google may process this
          content in any country where Google or its agents operate facilities.
        </p>
        <p className="text-sm text-slate-400">
          Vendor reports are often shared under a confidentiality agreement. Turn this on only if your agreements
          with your vendors allow it. A person still accepts or rejects every finding.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => void change(!state.enabled)} disabled={!isAdmin || saving}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {state.enabled ? 'Turn off file reading' : 'Turn on file reading'}
          </Button>
          {!isAdmin ? <p className="text-xs text-slate-400">Only organization admins can change this setting.</p> : null}
        </div>
        {message ? (
          <p className="text-sm text-slate-300" role="status">
            {message}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
