import React, { useState } from 'react';
import { ShieldCheck, Loader2 } from 'lucide-react';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { useAuth } from '../lib/AuthContext';
import { authHeaders } from '../lib/authHeaders';
import { emitAuditBestEffort } from '../lib/auditClient';

export type AuditTrailState = 'checking' | 'on' | 'off' | 'unknown';

/**
 * Settings control for audit trail verify + export.
 * `trail` says whether the trail is switched on for this deployment: while it is
 * off (or still being checked) the buttons are not offered, because pressing them
 * could only answer "not available". 'unknown' keeps the buttons, which then
 * report their own result.
 */
export function AuditSpineCard({ trail = 'unknown' }: { trail?: AuditTrailState } = {}) {
  const { user, profile } = useAuth();
  const orgId = profile?.organizationId;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState<'ok' | 'warn' | 'err'>('ok');

  const verify = async () => {
    if (!orgId) return;
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch(`/api/audit/verify?tenantId=${encodeURIComponent(orgId)}`, {
        headers: await authHeaders(),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 503) {
        setTone('warn');
        setMessage('Audit chain verification is not available in this workspace yet. Contact support if you need it enabled.');
        return;
      }
      if (!res.ok) {
        const verifiedBrokenChain = res.status === 409 && body.ok === false;
        setTone('err');
        setMessage(body.message || body.error || `Verify failed (${res.status})`);
        if (verifiedBrokenChain) {
          void emitAuditBestEffort({
            tenantId: orgId,
            eventType: 'audit.chain_verification_failed',
            actorId: user?.uid || null,
            objectType: 'organization',
            objectId: orgId,
            payload: {
              ok: false,
              checked: body.checked ?? null,
              firstBreakSeq: body.firstBreakSeq ?? null,
            },
          });
        }
        return;
      }
      const ok = Boolean(body.ok);
      setTone(ok ? 'ok' : 'err');
      setMessage(
        ok
          ? body.message || `Chain OK — ${body.checked ?? 0} link(s).`
          : body.message || body.error || 'Chain verification failed'
      );
      void emitAuditBestEffort({
        tenantId: orgId,
        eventType: 'audit.chain_verified',
        actorId: user?.uid || null,
        objectType: 'organization',
        objectId: orgId,
        payload: { ok, checked: body.checked ?? null },
      });
    } catch (err: any) {
      setTone('err');
      setMessage(err?.message || 'Verify request failed');
    } finally {
      setBusy(false);
    }
  };

  const exportTrail = async (format: 'json' | 'csv') => {
    if (!orgId) return;
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch(
        `/api/audit/export?tenantId=${encodeURIComponent(orgId)}&format=${format}`,
        { headers: await authHeaders() }
      );
      if (res.status === 503) {
        setTone('warn');
        setMessage('The audit trail is not enabled, so export is unavailable.');
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setTone('err');
        setMessage(body.error || `Export failed (${res.status})`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `audit-${orgId}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      setTone('ok');
      setMessage(`Exported audit trail (${format}).`);
    } catch (err: any) {
      setTone('err');
      setMessage(err?.message || 'Export failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="border-white/10 bg-slate-900/50 backdrop-blur-xl">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="flex items-center gap-2 text-lg">
          <ShieldCheck className="h-5 w-5 text-primary-text" />
          Audit trail
        </CardTitle>
        <CardDescription>
          Check that this organization&apos;s tamper-evident audit trail is intact, and export it
          (passwords, tokens and other secrets removed) for your auditors.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 p-6">
        {trail === 'off' ? (
          <p className="text-sm text-slate-300" data-testid="audit-trail-off">
            The audit trail is not switched on for this workspace yet, so there is nothing to check
            or export. The buttons for checking and exporting appear here once it is switched on.
          </p>
        ) : trail === 'checking' ? (
          <p className="flex items-center gap-2 text-sm text-slate-400" aria-live="polite">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Checking whether the audit trail is switched on
          </p>
        ) : (
          <>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy || !orgId} onClick={() => void verify()}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Verify chain
          </Button>
          <Button
            type="button"
            variant="outline"
            className="border-white/10"
            disabled={busy || !orgId}
            onClick={() => void exportTrail('json')}
          >
            Export JSON
          </Button>
          <Button
            type="button"
            variant="outline"
            className="border-white/10"
            disabled={busy || !orgId}
            onClick={() => void exportTrail('csv')}
          >
            Export CSV
          </Button>
        </div>
        {message ? (
          <p
            className={
              tone === 'ok'
                ? 'text-sm text-emerald-300'
                : tone === 'warn'
                  ? 'text-sm text-amber-200'
                  : 'text-sm text-rose-300'
            }
          >
            {message}
          </p>
        ) : (
          <p className="text-xs text-slate-500">
            Verification recomputes the hash of every recorded event. If any record was altered,
            the check fails and tells you where.
          </p>
        )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
