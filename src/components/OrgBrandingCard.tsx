import { cn } from '../lib/utils';
import { SelectMenu } from './ui/SelectMenu';
import React, { useEffect, useState } from 'react';
import { Building2, Loader2 } from 'lucide-react';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useAuth } from '../lib/AuthContext';
import { db } from '../firebase';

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
        setLogoUrl(typeof data.logoUrl === 'string' ? data.logoUrl : '');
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
    const trimmedLogo = logoUrl.trim();
    if (trimmedLogo && !/^https:\/\//i.test(trimmedLogo)) {
      setMessage('Logo URL must start with https://');
      return;
    }
    setSaving(true);
    setMessage('');
    try {
      await updateDoc(doc(db, 'organizations', orgId), {
        name: trimmedName,
        industry,
        logoUrl: trimmedLogo || null,
        autoCreated: false,
      });
      setMessage('Organization profile saved.');
    } catch (err: any) {
      console.error('Save organization profile failed:', err);
      setMessage(
        err?.code === 'permission-denied'
          ? 'Only an admin of this organization can change the profile.'
          : 'Could not save the organization profile. Check your connection and try again.'
      );
    } finally {
      setSaving(false);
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
          Complete this progressively. Your company name and logo appear on vendor questionnaires;
          industry keeps workspace defaults relevant.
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
            <div className="flex items-center gap-4">
              <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-black/30">
                {logoUrl ? (
                  <img src={logoUrl} alt="" className="h-full w-full object-contain" />
                ) : (
                  <Building2 className="h-6 w-6 text-slate-400" />
                )}
              </div>
              <p className="text-xs text-slate-400">Vendor-portal preview</p>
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
            <label className="block text-sm text-slate-400">
              Logo URL (https)
              <Input
                value={logoUrl}
                disabled={!isAdmin}
                onChange={(e) => setLogoUrl(e.target.value)}
                className="mt-2 border-white/10 bg-black/20 text-white"
                placeholder="https://cdn.example.com/logo.png"
              />
            </label>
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
