import { cn } from '../lib/utils';
import { SelectMenu } from './ui/SelectMenu';
import React, { useEffect, useRef, useState } from 'react';
import { Building2, Loader2 } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useAuth } from '../lib/AuthContext';
import { db } from '../firebase';
import { safeOrgLogoPath } from '../lib/orgLogo';
import { saveOrgSettings } from '../lib/orgSettingsClient';
import {
  announceOrgName,
  orgLogoFileProblem,
  removeOrgLogo,
  uploadOrgLogo,
} from '../lib/orgLogoClient';

const INDUSTRY_OPTIONS = [
  ['FinTech', 'Financial services / FinTech'],
  ['Insurance', 'Insurance'],
  ['HealthTech', 'Healthcare / Life sciences'],
  ['SaaS', 'SaaS / Software'],
  ['E-commerce', 'Retail / E-commerce'],
  ['Manufacturing', 'Manufacturing / Industrial'],
  ['ProfessionalServices', 'Professional services'],
  ['Education', 'Education'],
  ['Energy', 'Energy / Utilities'],
  ['GovTech', 'Government / Public sector'],
  ['Nonprofit', 'Non-profit'],
  ['Other', 'Other'],
] as const;

/** Progressive organization profile. Admins edit shared fields; invited members are read-only. */
export function OrgBrandingCard() {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const isAdmin = profile?.role === 'admin';
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoMessage, setLogoMessage] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  const [loadError, setLoadError] = useState('');
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (!orgId) {
      setLoading(false);
      setLoadError('');
      setName('');
      setIndustry('');
      setLogoUrl('');
      setMessage('');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setMessage('');
    void getDoc(doc(db, 'organizations', orgId))
      .then((snap) => {
        if (cancelled) return;
        const data = snap.data() || {};
        setName(typeof data.name === 'string' ? data.name : '');
        setIndustry(typeof data.industry === 'string' ? data.industry : '');
        // Only a logo uploaded here is shown; an older pasted link is ignored (#359).
        setLogoUrl(safeOrgLogoPath(data.logoUrl, orgId) || '');
        setLoadError('');
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setName('');
        setIndustry('');
        setLogoUrl('');
        setLoadError('Could not load organization profile.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orgId, retryToken]);

  const save = async () => {
    if (!orgId || !isAdmin || loading || loadError) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setMessage('Organization name is required.');
      return;
    }
    if (!industry) {
      setMessage('Select an industry.');
      return;
    }
    setSaving(true);
    setMessage('');
    try {
      await saveOrgSettings({ profile: { name: trimmedName, industry } });
      announceOrgName(trimmedName);
      setMessage('Organization profile saved.');
    } catch (err: any) {
      console.error('Save organization profile failed:', err);
      setMessage(
        err?.status === 403
          ? 'Only an admin of this organization can change the profile.'
          : err?.status === 400 && err?.message
            ? err.message
            : 'Could not save the organization profile. Check your connection and try again.'
      );
    } finally {
      setSaving(false);
    }
  };

  const onLogoChosen = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset so choosing the same file again still fires a change.
    event.target.value = '';
    if (!file || !isAdmin || logoBusy) return;
    const problem = orgLogoFileProblem(file);
    if (problem) {
      setLogoMessage(problem);
      return;
    }
    setLogoBusy(true);
    setLogoMessage('');
    try {
      setLogoUrl(await uploadOrgLogo(file));
      setLogoMessage('Logo saved.');
    } catch (err: any) {
      setLogoMessage(err?.message || 'Could not save the logo. Please try again.');
    } finally {
      setLogoBusy(false);
    }
  };

  const onLogoRemove = async () => {
    if (!isAdmin || logoBusy) return;
    setLogoBusy(true);
    setLogoMessage('');
    try {
      await removeOrgLogo();
      setLogoUrl('');
      setLogoMessage('Logo removed. Questionnaires already sent keep the logo they were sent with.');
    } catch (err: any) {
      setLogoMessage(err?.message || 'Could not remove the logo. Please try again.');
    } finally {
      setLogoBusy(false);
    }
  };

  return (
    <Card className="border-white/10 bg-slate-900/50 backdrop-blur-xl">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Building2 className="h-5 w-5 text-primary-text" />
          Organization profile
        </CardTitle>
        <CardDescription>
          Complete this progressively. Your company name and logo appear in the app, on vendor
          questionnaires and on PDF reports; industry keeps workspace defaults relevant.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 p-6">
        {loading ? (
          <p className="text-sm text-slate-400">Loading…</p>
        ) : loadError ? (
          <div role="alert" data-testid="org-profile-load-error" className="space-y-3">
            <p className="text-sm text-rose-200">{loadError}</p>
            <Button type="button" variant="outline" onClick={() => setRetryToken((n) => n + 1)}>
              Retry
            </Button>
          </div>
        ) : !orgId ? (
          <p className="text-sm text-slate-400">No organization is bound to this profile.</p>
        ) : (
          <>
            <div className="flex items-start gap-4 sm:items-center">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-black/30">
                {logoUrl ? (
                  <img src={logoUrl} alt="" className="h-full w-full object-contain" />
                ) : (
                  <Building2 className="h-6 w-6 text-slate-400" />
                )}
              </div>
              <div className="space-y-2">
                <p className="text-sm text-slate-400">Company logo</p>
                {isAdmin ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg"
                      className="sr-only"
                      aria-label="Logo file"
                      data-testid="org-logo-file"
                      onChange={(e) => void onLogoChosen(e)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={logoBusy}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {logoBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      {logoUrl ? 'Replace logo' : 'Upload logo'}
                    </Button>
                    {logoUrl ? (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={logoBusy}
                        onClick={() => void onLogoRemove()}
                      >
                        Remove logo
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                <p className="text-xs text-slate-400">PNG or JPG, up to 5 MB.</p>
                {logoMessage ? (
                  <p role="status" className="text-xs text-slate-400">{logoMessage}</p>
                ) : null}
              </div>
            </div>
            <label className="block text-sm text-slate-400">
              Company name
              <Input
                value={name}
                disabled={!isAdmin}
                onChange={(e) => setName(e.target.value)}
                className="mt-2 border-white/10 bg-black/20 text-white"
                placeholder="Acme Corp"
              />
            </label>
            <div className="block text-sm text-slate-400">
              <span id="org-industry-label">Industry</span>
              <SelectMenu
                aria-labelledby="org-industry-label"
                className="mt-2 block w-full"
                value={industry}
                disabled={!isAdmin}
                onChange={setIndustry}
                options={[
                  { value: '', label: 'Select industry…' },
                  ...INDUSTRY_OPTIONS.map(([value, label]) => ({ value, label })),
                ]}
              />
            </div>
            <Button type="button" disabled={!isAdmin || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Save organization profile
            </Button>
            {!isAdmin ? <p className="text-xs text-slate-400">Only organization admins can change these shared settings.</p> : null}
            {message ? <p className="text-xs text-slate-400">{message}</p> : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
