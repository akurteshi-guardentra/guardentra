import { PAGE_INTRO_CLASS, PAGE_TITLE_CLASS } from '../components/ui/typography';
import { SelectMenu } from '../components/ui/SelectMenu';
import React, { useEffect, useState } from 'react';
import {
  Settings as SettingsIcon,
  Users,
  Mail,
  X,
  Loader2,
} from 'lucide-react';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { useAuth } from '../lib/AuthContext';
import {
  changeOrgMemberRole,
  createOrgInvite,
  listenOrgInvites,
  listenOrgMembers,
  removeOrgMember,
  revokeOrgInvite,
  type OrgInviteRole,
  type OrgInviteRow,
  type OrgMemberRow,
} from '../lib/orgInvites';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../lib/brand';
import { sendNotificationIntent } from '../lib/notifications';
import { FrameworkPacksCard } from '../components/FrameworkPacksCard';
import { AuditTrailSection } from '../components/AuditTrailSection';
import { DataRegionCard } from '../components/DataRegionCard';
import { OrgBrandingCard } from '../components/OrgBrandingCard';
import { AiFileReadingCard } from '../components/AiFileReadingCard';
import { VendorStandardCard } from '../components/VendorStandardCard';
import { CustomQuestionnairesCard } from '../components/CustomQuestionnairesCard';
import { WeeklySummaryCard } from '../components/WeeklySummaryCard';
import { PlanUsageCard } from '../components/PlanUsageCard';
import { TwoStepSignInCard } from '../components/TwoStepSignInCard';
import { twoStepSettingsEnabled } from '../lib/twoStep';
import { PartnerWorkspacesCard } from '../components/PartnerWorkspacesCard';
import { ApiKeysCard } from '../components/ApiKeysCard';
import { FEATURES } from '../lib/featureFlags';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function TeamMembersCard() {
  const { user, profile } = useAuth();
  const isAdmin = profile?.role === 'admin';
  const [invites, setInvites] = useState<OrgInviteRow[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<OrgInviteRole>('member');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<false | 'emailed' | 'saved'>(false);
  const [mailNote, setMailNote] = useState('');

  const [members, setMembers] = useState<OrgMemberRow[]>([]);
  const [confirmRemove, setConfirmRemove] = useState('');
  const [memberBusy, setMemberBusy] = useState('');
  const [memberError, setMemberError] = useState('');

  useEffect(() => {
    if (!profile?.organizationId) return;
    return listenOrgInvites(profile.organizationId, setInvites);
  }, [profile?.organizationId]);

  useEffect(() => {
    if (!profile?.organizationId) return;
    return listenOrgMembers(profile.organizationId, setMembers);
  }, [profile?.organizationId]);

  const changeMember = async (uid: string, run: () => Promise<void>) => {
    setMemberError('');
    setMemberBusy(uid);
    try {
      await run();
      setConfirmRemove('');
    } catch (e: unknown) {
      setMemberError(e instanceof Error ? e.message : 'The change could not be saved.');
    } finally {
      setMemberBusy('');
    }
  };

  const handleInvite = async () => {
    setError('');
    setSent(false);
    setMailNote('');
    const trimmed = email.trim();
    if (!trimmed) {
      setError('Enter an email address.');
      return;
    }
    if (!EMAIL_REGEX.test(trimmed)) {
      setError('Enter a valid email address.');
      return;
    }
    if (!profile?.organizationId) return;
    setSending(true);
    try {
      const inviteId = await createOrgInvite({ email: trimmed, role });
      setEmail('');
      try {
        await sendNotificationIntent({ intentType: 'team_invite', objectId: inviteId });
        setSent('emailed');
      } catch (mailEx: unknown) {
        // The invitation itself is saved; only the email was refused.
        setSent('saved');
        setMailNote(mailEx instanceof Error ? mailEx.message : '');
      }
    } catch (e: any) {
      setError(e?.message || 'Could not send invite.');
    } finally {
      setSending(false);
    }
  };

  return (
    <Card className="bg-slate-900/50 border-white/10 backdrop-blur-xl">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="text-lg flex items-center gap-2">
          <Users className="h-5 w-5 text-primary-text" />
          Team members
        </CardTitle>
        <CardDescription>
          {isAdmin
            ? 'Invite a teammate by email — they join this organization instead of creating their own when they sign up with the same address.'
            : 'Only organization admins can invite teammates. Contact your admin.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="p-6 space-y-4">
        {members.length > 0 && (
          <div className="space-y-2" data-testid="team-member-list">
            {members.map((m) => {
              const self = m.uid === user?.uid;
              const editable = isAdmin && !self && (m.role === 'admin' || m.role === 'member');
              const busy = memberBusy === m.uid;
              return (
                <div
                  key={m.uid}
                  className="flex flex-col gap-2 rounded-lg border border-white/5 bg-white/[0.02] px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <span className="text-slate-200 break-all">{m.displayName || m.email || 'Member'}</span>
                    {m.displayName && m.email && <span className="text-slate-400 break-all"> · {m.email}</span>}
                    {self && <span className="text-slate-400"> (you)</span>}
                  </div>
                  {editable ? (
                    confirmRemove === m.uid ? (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-300">Remove from this workspace?</span>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => changeMember(m.uid, () => removeOrgMember(m.uid))}
                          className="bg-rose-600 text-white hover:bg-rose-500"
                        >
                          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Remove'}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmRemove('')}>
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <SelectMenu
                          value={m.role}
                          disabled={busy}
                          onChange={(next) =>
                            changeMember(m.uid, () => changeOrgMemberRole(m.uid, next as OrgInviteRole))
                          }
                          options={[
                            { value: 'member', label: 'Member' },
                            { value: 'admin', label: 'Admin' },
                          ]}
                          aria-label={`Role of ${m.email || 'member'}`}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            setMemberError('');
                            setConfirmRemove(m.uid);
                          }}
                          className="text-slate-300 hover:text-rose-400"
                        >
                          Remove
                        </Button>
                      </div>
                    )
                  ) : (
                    <span className="text-xs text-slate-400">
                      {m.role === 'admin' ? 'Admin' : m.role === 'member' ? 'Member' : m.role}
                    </span>
                  )}
                </div>
              );
            })}
            {memberError && (
              <p className="text-xs text-rose-400" role="alert">
                {memberError}
              </p>
            )}
          </div>
        )}
        {isAdmin && (
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Mail className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <Input
                type="email"
                aria-label="Teammate email"
                placeholder="teammate@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="pl-9 bg-black/20 border-white/10 text-white"
              />
            </div>
            <SelectMenu
              aria-label="Role for the invited teammate"
              className="min-w-[8rem]"
              value={role}
              onChange={(next) => setRole(next as OrgInviteRole)}
              options={[
                { value: 'member', label: 'Member' },
                { value: 'admin', label: 'Admin' },
              ]}
            />
            <Button onClick={handleInvite} disabled={sending} className="bg-primary text-white">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send Invite'}
            </Button>
          </div>
        )}
        {error && <p className="text-xs text-rose-400">{error}</p>}
        {sent === 'emailed' && (
          <p className="text-xs text-emerald-400">
            Invitation emailed. They join this workspace when they sign up with this exact email address.
          </p>
        )}
        {sent === 'saved' && (
          <p className="text-xs text-amber-400">
            Invitation saved, but the email was not sent{mailNote ? ` (${mailNote})` : ''}. Ask them to sign up using
            this exact email address.
          </p>
        )}

        {isAdmin && invites.length > 0 && (
          <div className="space-y-2 pt-2">
            {invites.map((inv) => (
              <div
                key={inv.id}
                className="flex items-center justify-between rounded-lg border border-white/5 bg-white/[0.02] px-3 py-2 text-sm"
              >
                <div>
                  <span className="text-slate-200">{inv.email || inv.removedEmail || 'Removed member'}</span>{' '}
                  <span className="text-slate-400">({inv.role})</span>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={
                      inv.status === 'pending'
                        ? 'text-amber-400 text-xs'
                        : inv.status === 'accepted'
                        ? 'text-emerald-400 text-xs'
                        : 'text-slate-400 text-xs'
                    }
                  >
                    {inv.status}
                  </span>
                  {inv.status === 'pending' && (
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        revokeOrgInvite(inv.id).catch((e: unknown) =>
                          setError(e instanceof Error && e.message ? e.message : 'The invitation could not be withdrawn.'),
                        );
                      }}
                      className="text-slate-400 hover:text-rose-400"
                      aria-label="Revoke invite"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const SECTIONS = [
  { id: 'organization', label: 'Organization profile' },
  { id: 'plan', label: 'Subscription plan' },
  { id: 'frameworks', label: 'Framework versions' },
  { id: 'data-region', label: 'Data region' },
  { id: 'audit-trail', label: 'Audit trail' },
  { id: 'team', label: 'Team members' },
  { id: 'partners', label: 'Partners' },
  { id: 'api-keys', label: 'API keys' },
  { id: 'sign-in', label: 'Two-step sign-in' },
  { id: 'support', label: 'Product support' },
] as const;

function Section({ id, children }: { id: (typeof SECTIONS)[number]['id']; children: React.ReactNode }) {
  const label = SECTIONS.find((s) => s.id === id)!.label;
  return (
    <section id={id} aria-label={label} tabIndex={-1} className="scroll-mt-20">
      {children}
    </section>
  );
}

function goToSection(e: React.MouseEvent<HTMLAnchorElement>, id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  e.preventDefault();
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
  window.history.replaceState(window.history.state, '', `#${id}`);
}

export function Settings() {
  return (
    <div className="mx-auto max-w-5xl space-y-8 animate-in fade-in duration-700">
      <div>
        <h1 className={`${PAGE_TITLE_CLASS} mb-2 flex items-center gap-3`}>
          <SettingsIcon className="h-8 w-8 text-primary-text" aria-hidden="true" />
          Settings
        </h1>
        <p className={PAGE_INTRO_CLASS}>
          Company brand, subscription plan, team access, and product support.
        </p>
      </div>

      <div className="max-w-3xl">
      <nav aria-label="Settings sections" className="mb-6">
        {/* On a phone the links are one row that scrolls sideways (it runs to the screen edge, so a
            cut-off link shows there is more); wrapped, they took half the first screen. */}
        <ul className="-mx-3 flex gap-2 -my-1 overflow-x-auto px-3 py-1 [scrollbar-width:none] sm:mx-0 sm:my-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:py-0 [&::-webkit-scrollbar]:hidden">
          {SECTIONS.filter((s) => s.id !== 'sign-in' || twoStepSettingsEnabled()).filter((s) => s.id !== 'partners' || FEATURES.partnerWorkspaces).filter((s) => s.id !== 'api-keys' || FEATURES.publicApi).map((s) => (
            <li key={s.id} className="shrink-0">
              <a
                href={`#${s.id}`}
                onClick={(e) => goToSection(e, s.id)}
                className="inline-flex min-h-10 items-center whitespace-nowrap rounded-md border border-white/10 px-3 text-sm text-slate-300 hover:bg-white/5 hover:text-white"
              >
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="space-y-6">
        <Section id="organization"><OrgBrandingCard /></Section>
        <Section id="plan"><PlanUsageCard /></Section>
        <Section id="frameworks"><FrameworkPacksCard /></Section>
        {/* No own entry in the section links: the card shows only where files can be read. */}
        <AiFileReadingCard />
        {/* Shown only where the vendor standard is switched on (#436 B11). */}
        <VendorStandardCard />
        {/* Shown only where custom questionnaires are switched on (#528). */}
        <CustomQuestionnairesCard />
        <WeeklySummaryCard />
        <Section id="data-region"><DataRegionCard /></Section>
        <Section id="audit-trail">
          <AuditTrailSection />
        </Section>
        <Section id="team"><TeamMembersCard /></Section>
        {FEATURES.partnerWorkspaces && (
          <Section id="partners"><PartnerWorkspacesCard /></Section>
        )}
        {FEATURES.publicApi && (
          <Section id="api-keys"><ApiKeysCard /></Section>
        )}
        {twoStepSettingsEnabled() && (
          <Section id="sign-in">
            <TwoStepSignInCard />
          </Section>
        )}

        <Section id="support">
        <Card className="bg-slate-900/50 border-white/10 backdrop-blur-xl">
          <CardHeader className="border-b border-white/5">
            <CardTitle className="text-lg flex items-center gap-2">
              <Mail className="h-5 w-5 text-primary-text" />
              Product support
            </CardTitle>
            <CardDescription>Questions about Guardentra, billing, or your workspace.</CardDescription>
          </CardHeader>
          <CardContent className="p-6">
            <p className="text-sm text-slate-400">
              Email us at{' '}
              <a
                href={SUPPORT_MAILTO}
                className="font-medium text-primary-text underline-offset-2 hover:underline"
              >
                {SUPPORT_EMAIL}
              </a>
              .
            </p>
          </CardContent>
        </Card>
        </Section>

        <Card className="bg-slate-900/20 border-dashed border-white/10">
          <CardContent className="p-5 text-xs text-slate-400 leading-relaxed">
            Coming in a later release: {twoStepSettingsEnabled() ? '' : 'multi-factor authentication, '}
            notification preferences and storage quotas.
          </CardContent>
        </Card>
      </div>
      </div>
    </div>
  );
}
