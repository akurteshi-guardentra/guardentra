import React, { useEffect, useState } from 'react';
import { Building2, Check, Loader2 } from 'lucide-react';
import { auth } from '../firebase';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../lib/brand';
import { usePlanFeature } from '../lib/usePlanFeature';
import { PlanFeatureNotice } from './PlanFeatureNotice';
import {
  checkCompanySignInDomain,
  companySignInEnabled,
  companySignInErrorMessage,
  connectCompanySignIn,
  hasCompanySignIn,
  loadCompanySignIn,
  saveCompanySignInDomain,
  saveCompanySignInProvider,
  setCompanySignInState,
  type CompanySignInAdminSettings,
  type CompanySignInSettings,
} from '../lib/sso';

const FIELD = 'bg-black/20 border-input text-white';
const VALUE = 'rounded-lg border border-white/10 bg-black/20 px-3 py-2 font-mono text-xs text-slate-100 break-all select-all';

function Copyable({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="mb-1 text-slate-400">{label}</p>
      <p className={VALUE}>{value}</p>
    </div>
  );
}

/**
 * Settings card for company sign-in (single sign-on, issue 532).
 * Shown only where the feature is switched on. An administrator sets it up in
 * three steps; every member can connect it to the account they already have.
 */
/**
 * Shown to an administrator whose plan does not include single sign-on. The
 * server decided that (`included`); the shared notice only words it. Mounted
 * only in that case, so nobody else's browser reads the plan for this card.
 */
function NotInPlan() {
  const { decision } = usePlanFeature('singleSignOn');
  if (decision && !decision.allowed) return <PlanFeatureNotice decision={decision} />;
  return (
    <p className="text-slate-300">
      Part of the Enterprise plan. Email{' '}
      <a href={SUPPORT_MAILTO} className="font-medium text-primary-text underline-offset-2 hover:underline">
        {SUPPORT_EMAIL}
      </a>{' '}
      to change your plan.
    </p>
  );
}

export function CompanySignInCard() {
  const enabled = companySignInEnabled();
  const [settings, setSettings] = useState<CompanySignInSettings | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [domain, setDomain] = useState('');
  const [editProvider, setEditProvider] = useState(false);
  const [idpEntityId, setIdpEntityId] = useState('');
  const [ssoUrl, setSsoUrl] = useState('');
  const [certificate, setCertificate] = useState('');
  const [, setLinkedRevision] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    loadCompanySignIn()
      .then((loaded) => {
        if (!active) return;
        setSettings(loaded);
        if (loaded.isAdmin && loaded.domain) setDomain(loaded.domain);
      })
      .catch(() => {
        // Not switched on at the server, or not reachable: the card stays away.
      });
    return () => {
      active = false;
    };
  }, [enabled]);

  if (!enabled || !settings) return null;

  const run = async (name: string, work: () => Promise<CompanySignInSettings | void>, done = '') => {
    setError('');
    setNote('');
    setBusy(name);
    try {
      const next = await work();
      if (next) setSettings(next);
      setNote(done);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'That did not work. Try again.');
    } finally {
      setBusy('');
    }
  };

  const connect = (providerId: string) => {
    setError('');
    setNote('');
    setBusy('connect');
    // Straight from the click, with nothing awaited before it: browsers only then allow the window.
    connectCompanySignIn(providerId)
      .then(() => {
        setLinkedRevision((n) => n + 1);
        setNote('Company sign-in is connected to your account.');
      })
      .catch((e) => setError(companySignInErrorMessage(e) || ''))
      .finally(() => setBusy(''));
  };

  const spinner = (name: string, label: string) => (busy === name ? <Loader2 className="h-4 w-4 animate-spin" /> : label);
  const messages = (
    <>
      {note && <p className="text-emerald-400" role="status">{note}</p>}
      {error && <p className="text-rose-400" role="alert">{error}</p>}
    </>
  );
  const frame = (description: string, body: React.ReactNode) => (
    <Card className="bg-slate-900/50 border-white/10 backdrop-blur-xl">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="text-lg flex items-center gap-2">
          <Building2 className="h-5 w-5 text-primary-text" />
          Company sign-in (SSO)
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="p-6 space-y-4 text-sm">
        {body}
        {messages}
      </CardContent>
    </Card>
  );

  const connected = (providerId: string | null) => hasCompanySignIn(auth.currentUser, providerId);
  const connectRow = (providerId: string) =>
    connected(providerId) ? (
      <p className="flex items-center gap-2 text-emerald-400">
        <Check className="h-4 w-4" aria-hidden="true" /> Connected to your account.
      </p>
    ) : (
      <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => connect(providerId)}>
        {spinner('connect', 'Connect it to my account')}
      </Button>
    );

  if (!settings.isAdmin) {
    if (!settings.on || !settings.providerId) return null;
    return frame(
      'Your company lets you sign in to Guardentra with your company account.',
      connectRow(settings.providerId),
    );
  }

  const s: CompanySignInAdminSettings = settings;
  if (!s.included) {
    return frame(
      'Your team signs in with the company account they already use (Okta, Microsoft Entra, Google Workspace and others).',
      <>
        <NotInPlan />
        {(s.state === 'on' || s.state === 'ready') && (
          <>
            <p className="text-amber-300">
              {s.state === 'on'
                ? `Company sign-in is still on${s.domain ? ` for ${s.domain}` : ''} from your earlier plan.`
                : `A sign-in provider is still connected${s.domain ? ` for ${s.domain}` : ''} from your earlier plan.`}{' '}
              You can turn it off here; turning it on again needs the Enterprise plan.
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={Boolean(busy)}
              onClick={() => run('state', () => setCompanySignInState(false), 'Company sign-in is off.')}
            >
              {spinner('state', 'Turn off')}
            </Button>
          </>
        )}
      </>,
    );
  }

  const verified = s.domainStatus === 'verified';
  const hasProvider = Boolean(s.providerId);
  const ourValues = (
    <>
      {s.spEntityId && <Copyable label="Give your provider this identifier (entity ID)" value={s.spEntityId} />}
      {s.acsUrl && <Copyable label="and this reply address (ACS URL)" value={s.acsUrl} />}
      <p className="text-slate-400">Your provider must send each person's email address as the name ID.</p>
    </>
  );
  const showProviderForm = verified && (!hasProvider || editProvider);

  return frame(
    'Your team signs in with the company account they already use (Okta, Microsoft Entra, Google Workspace and others).',
    <>
      <div className="space-y-3">
        <h3 className="font-medium text-white">1. Confirm your email domain</h3>
        {verified ? (
          <p className="flex items-center gap-2 text-emerald-400">
            <Check className="h-4 w-4" aria-hidden="true" /> {s.domain} is confirmed.
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor="company-sign-in-domain" className="sr-only">
                Company email domain
              </label>
              <Input
                id="company-sign-in-domain"
                placeholder="example.com"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                className={`${FIELD} sm:max-w-xs`}
              />
              <Button
                disabled={Boolean(busy)}
                onClick={() => run('domain', () => saveCompanySignInDomain(domain.trim()))}
                className="bg-primary text-white"
              >
                {spinner('domain', s.dnsRecord ? 'Change' : 'Continue')}
              </Button>
            </div>
            {s.dnsRecord && (
              <div className="space-y-2">
                <p className="text-slate-300">
                  Ask the person who manages {s.dnsRecord.host} to add this TXT record to its DNS, then check.
                </p>
                <Copyable label="TXT record value" value={s.dnsRecord.value} />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => run('check', checkCompanySignInDomain, 'Your domain is confirmed.')}
                >
                  {spinner('check', 'Check the record')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      {verified && (
        <div className="space-y-3 border-t border-white/5 pt-4">
          <h3 className="font-medium text-white">2. Connect your sign-in provider (SAML)</h3>
          {hasProvider && !editProvider ? (
            <>
              <p className="flex items-center gap-2 text-emerald-400">
                <Check className="h-4 w-4" aria-hidden="true" /> Connected.
              </p>
              {ourValues}
              {s.certificates[0] && (
                <p className="text-slate-400">
                  The certificate is valid until {new Date(s.certificates[0].expiresAt).toLocaleDateString()}.
                </p>
              )}
              <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => setEditProvider(true)}>
                Change the details
              </Button>
            </>
          ) : null}
          {showProviderForm && (
            <div className="space-y-3">
              <p className="text-slate-300">Create a SAML application for Guardentra in your provider.</p>
              {!hasProvider && ourValues}
              <p className="text-slate-300">Then copy these three values from it.</p>
              <div>
                <label htmlFor="company-sign-in-entity" className="mb-1 block text-slate-300">
                  Provider identifier (entity ID)
                </label>
                <Input id="company-sign-in-entity" value={idpEntityId} onChange={(e) => setIdpEntityId(e.target.value)} className={FIELD} />
              </div>
              <div>
                <label htmlFor="company-sign-in-url" className="mb-1 block text-slate-300">
                  Sign-in address (SSO URL)
                </label>
                <Input
                  id="company-sign-in-url"
                  placeholder="https://"
                  value={ssoUrl}
                  onChange={(e) => setSsoUrl(e.target.value)}
                  className={FIELD}
                />
              </div>
              <div>
                <label htmlFor="company-sign-in-certificate" className="mb-1 block text-slate-300">
                  Signing certificate
                </label>
                <textarea
                  id="company-sign-in-certificate"
                  rows={5}
                  placeholder="-----BEGIN CERTIFICATE-----"
                  value={certificate}
                  onChange={(e) => setCertificate(e.target.value)}
                  className={`${FIELD} w-full rounded-md border px-3 py-2 font-mono text-xs`}
                />
              </div>
              <div className="flex gap-2">
                <Button
                  disabled={Boolean(busy)}
                  onClick={() =>
                    run(
                      'provider',
                      async () => {
                        const next = await saveCompanySignInProvider({ idpEntityId, ssoUrl, certificate });
                        setEditProvider(false);
                        setCertificate('');
                        return next;
                      },
                      'Saved.',
                    )
                  }
                  className="bg-primary text-white"
                >
                  {spinner('provider', 'Save')}
                </Button>
                {editProvider && (
                  <Button variant="ghost" disabled={Boolean(busy)} onClick={() => setEditProvider(false)}>
                    Cancel
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {verified && hasProvider && s.providerId && (
        <div className="space-y-3 border-t border-white/5 pt-4">
          <h3 className="font-medium text-white">3. Try it, then switch it on</h3>
          {s.state !== 'off' && connectRow(s.providerId)}
          {s.state === 'on' ? (
            <>
              <p className="text-emerald-400">Company sign-in is on for {s.domain}.</p>
              <p className="text-slate-400">
                Anyone your provider lets through joins as a member while a seat is free. To keep someone out, remove
                them in your provider. Passwords and Google still work.
              </p>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => run('state', () => setCompanySignInState(false), 'Company sign-in is off.')}
              >
                {spinner('state', 'Turn off')}
              </Button>
            </>
          ) : (
            <>
              <p className="text-slate-300">
                {s.state === 'off'
                  ? 'Company sign-in is off.'
                  : 'Connect it to your own account first. If that works, switch it on for everyone.'}
              </p>
              <p className="text-slate-400">
                When it is on, anyone your provider lets through with an @{s.domain} address joins as a member while
                a seat is free.
              </p>
              <Button
                disabled={Boolean(busy)}
                onClick={() => run('state', () => setCompanySignInState(true), 'Company sign-in is on.')}
                className="bg-primary text-white"
              >
                {spinner('state', 'Switch on for everyone')}
              </Button>
            </>
          )}
        </div>
      )}
    </>,
  );
}
