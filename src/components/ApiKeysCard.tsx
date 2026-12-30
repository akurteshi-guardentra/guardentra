import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { useAuth } from '../lib/AuthContext';
import {
  apiKeyDay,
  createApiKey,
  fetchApiKeys,
  revokeApiKey,
  type ApiKeyListResult,
} from '../lib/publicApi/apiKeysClient';

/**
 * Settings card for API keys (#529). Shown only while the browser flag is on,
 * and it renders nothing while the server switch is off.
 *
 * An administrator names and creates a key, copies it once, and revokes it
 * when it is no longer needed. The key reads vendors, assessments and
 * decisions; it cannot change anything.
 */
export function ApiKeysCard() {
  const { profile } = useAuth();
  const isAdmin = profile?.role === 'admin' || profile?.role === 'owner';
  const [result, setResult] = useState<ApiKeyListResult | null>(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [fresh, setFresh] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState('');

  const load = useCallback(async () => {
    try {
      setResult(await fetchApiKeys());
      setLoadError('');
    } catch (e: unknown) {
      setLoadError(e instanceof Error ? e.message : 'API keys could not be loaded.');
    }
  }, []);

  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);

  const create = async () => {
    const wanted = name.trim();
    if (!wanted) {
      setError('Give the key a name, for example the system that will use it.');
      return;
    }
    setError('');
    setBusy('create');
    try {
      const key = await createApiKey(wanted);
      setFresh(key);
      setCopied(false);
      setName('');
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'The key could not be created.');
    } finally {
      setBusy('');
    }
  };

  const revoke = async (keyId: string) => {
    setError('');
    setBusy(`revoke:${keyId}`);
    try {
      await revokeApiKey(keyId);
      setConfirmRevoke('');
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'The key could not be revoked.');
    } finally {
      setBusy('');
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fresh);
      setCopied(true);
    } catch {
      setCopied(false);
      setError('Copying did not work. Select the key and copy it by hand.');
    }
  };

  // The deployment has no API: nothing to show. Members who are not administrators see nothing either.
  if (!isAdmin || result?.state === 'off' || result?.state === 'not_admin') return null;

  // Counted as the server counts them: not revoked and not expired.
  const working = result?.state === 'ok' ? result.keys.filter((k) => k.active).length : 0;
  const full = result?.state === 'ok' && working >= result.maxActive;

  return (
    <Card className="bg-slate-900/50 border-white/10 backdrop-blur-xl" data-testid="api-keys-card">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="text-lg flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-primary-text" aria-hidden="true" />
          API keys
        </CardTitle>
        <CardDescription>
          A key lets another system read this workspace&apos;s vendors, assessments and decisions. It cannot change
          anything, and it never returns answers, files or contact details.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-6 space-y-6">
        {loadError && (
          <p role="alert" className="text-sm text-rose-300">
            {loadError}
          </p>
        )}
        {!result && !loadError && <p className="text-sm text-slate-400">Loading…</p>}

        {result?.state === 'ok' && (
          <>
            {fresh && (
              <div className="space-y-2 rounded-md border border-amber-300/40 bg-amber-300/5 p-4" data-testid="api-key-fresh">
                <p className="text-sm font-semibold text-white">Copy your new key now</p>
                <p className="text-xs text-amber-100">
                  It is shown this one time. We keep no readable copy, so it cannot be shown again.
                </p>
                <code className="block break-all rounded bg-black/40 px-2 py-1.5 text-xs text-white">{fresh}</code>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" onClick={() => void copy()}>
                    {copied ? 'Copied' : 'Copy key'}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setFresh('')}>
                    I have saved it
                  </Button>
                </div>
              </div>
            )}

            <section aria-labelledby="api-keys-list" className="space-y-3">
              <h3 id="api-keys-list" className="text-sm font-semibold text-white">
                Keys of this workspace
              </h3>
              {result.keys.length === 0 ? (
                <p className="text-sm text-slate-400">No key has been created.</p>
              ) : (
                <ul className="space-y-2" data-testid="api-key-list">
                  {result.keys.map((k) => (
                    <li
                      key={k.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-white/10 p-3"
                    >
                      <div className="min-w-0">
                        <p className="break-words text-sm text-white">
                          {k.name} <span className="text-xs text-slate-400">ends in {k.hint}</span>
                        </p>
                        <p className="text-xs text-slate-400">
                          {k.revokedAt
                            ? `Revoked ${apiKeyDay(k.revokedAt)}`
                            : !k.active
                              ? `Expired ${apiKeyDay(k.expiresAt)}`
                              : !k.creatorActive
                                ? 'Not working: the person who created it is no longer an administrator. Revoke it.'
                              : `Created ${apiKeyDay(k.createdAt)} · works until ${apiKeyDay(k.expiresAt)} · ${
                                  k.lastUsedOn ? `last used ${apiKeyDay(k.lastUsedOn)}` : 'not used yet'
                                }`}
                        </p>
                      </div>
                      {k.active &&
                        (confirmRevoke === k.id ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs text-slate-300">Revoke? Systems using it stop working at once.</span>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={busy !== ''}
                              onClick={() => void revoke(k.id)}
                            >
                              Yes, revoke
                            </Button>
                            <Button size="sm" variant="outline" disabled={busy !== ''} onClick={() => setConfirmRevoke('')}>
                              Keep
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            className="h-auto min-h-9 max-w-full whitespace-normal break-words py-1.5 text-left"
                            variant="outline"
                            disabled={busy !== ''}
                            onClick={() => setConfirmRevoke(k.id)}
                          >
                            Revoke {k.name}
                          </Button>
                        ))}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="api-keys-new" className="space-y-3">
              <h3 id="api-keys-new" className="text-sm font-semibold text-white">
                Create a key
              </h3>
              {!result.canCreate ? (
                <p className="text-sm text-slate-400" data-testid="api-keys-not-in-plan">
                  API access is part of the Enterprise plan and the Elite partner plan. Keys made earlier do not work until the plan includes it; you can still revoke them here.
                </p>
              ) : full ? (
                <p className="text-sm text-slate-400">
                  This workspace has {result.maxActive} working keys, the most it can have. Revoke one to create another.
                </p>
              ) : (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <label htmlFor="api-key-name" className="text-xs text-slate-300">
                      Name (what will use this key)
                    </label>
                    <Input
                      id="api-key-name"
                      value={name}
                      maxLength={60}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="For example: Reporting system"
                    />
                  </div>
                  <Button disabled={busy !== ''} onClick={() => void create()}>
                    {busy === 'create' ? 'Creating…' : 'Create key'}
                  </Button>
                </div>
              )}
              <p className="text-xs text-slate-400">
                A key works for one year and only while you are an administrator of this workspace. Each key and its
                use are recorded in the activity history.
              </p>
            </section>
          </>
        )}

        {error && (
          <p role="alert" className="text-sm text-rose-300">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
