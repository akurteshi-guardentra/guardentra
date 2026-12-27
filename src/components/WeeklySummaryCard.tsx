import React, { useEffect, useState } from 'react';
import { Loader2, Mail } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { useAuth } from '../lib/AuthContext';
import { loadWeeklySummary, saveOrgSettings } from '../lib/orgSettingsClient';

/**
 * Settings, "Weekly summary email" (#436 B9). The workspace's own switch for the
 * Monday email to its admins. On until an administrator turns it off. The card is
 * not shown where the deployment sends no weekly summary, so it never offers a
 * switch that does nothing.
 */
export function WeeklySummaryCard() {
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
    loadWeeklySummary()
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
      await saveOrgSettings({ weeklySummaryEmail: enabled });
      setState({ available: true, enabled });
      setMessage(enabled ? 'The weekly summary email is on again, starting with the next one.' : 'The weekly summary email is off.');
    } catch (err: any) {
      setMessage(
        err?.status === 403
          ? 'Only an admin of this workspace can change this setting.'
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
          <Mail className="h-5 w-5 text-primary-text" aria-hidden="true" />
          Weekly summary email
        </CardTitle>
        <CardDescription>
          One email every Monday to the admins of this workspace.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-slate-300" data-testid="weekly-summary-state">
          {state.enabled ? 'On.' : 'Off.'}{' '}
          {state.enabled
            ? 'It lists the answers waiting for your decision, the questionnaires that are overdue or due in the next 7 days, and the vendor reviews that are due. In a week with nothing to report, no email is sent.'
            : 'The admins of this workspace get no weekly summary. Emails about single events, such as “Answers are in”, are not affected.'}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => void change(!state.enabled)} disabled={!isAdmin || saving}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {state.enabled ? 'Turn off the weekly summary' : 'Turn on the weekly summary'}
          </Button>
          {!isAdmin ? <p className="text-xs text-slate-400">Only admins of this workspace can change this setting.</p> : null}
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
