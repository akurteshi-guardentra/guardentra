import React, { useCallback, useEffect, useState } from 'react';
import { Handshake } from 'lucide-react';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { ReportBrandingSection } from './ReportBrandingSection';
import { SELECT_CLASS } from './ui/select';
import { useAuth } from '../lib/AuthContext';
import { listenOrgMembers, type OrgMemberRow } from '../lib/orgInvites';
import {
  acceptPartner,
  assignPartnerStaff,
  confirmPartnerRequest,
  declinePartnerRequest,
  fetchPartnerOverview,
  normalizePartnerCode,
  removePartner,
  staffCountLine,
  unassignPartnerStaff,
  type PartnerOverview,
} from '../lib/partner/partnerClient';

/**
 * Settings card for partner (MSP) workspaces, slice P4a. Shown only while the
 * browser flag is on, and it renders nothing while the server switch is off.
 *
 * As a client: ask for a partner company by its code, see whether it has
 * confirmed and how many of its people have access, remove it. As a partner:
 * show the code to give to clients, confirm or decline a client's request, and
 * choose which of your own team members may work for each confirmed client.
 * Only organization admins can change anything.
 */
export function PartnerWorkspacesCard() {
  const { profile } = useAuth();
  const isAdmin = profile?.role === 'admin' || profile?.role === 'owner';
  const [overview, setOverview] = useState<PartnerOverview | null>(null);
  const [hidden, setHidden] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [members, setMembers] = useState<OrgMemberRow[]>([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmRemove, setConfirmRemove] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const result = await fetchPartnerOverview();
      if (!result.available) {
        setHidden(true);
        return;
      }
      setOverview(result.overview);
      setLoadError('');
    } catch (e: unknown) {
      setLoadError(e instanceof Error ? e.message : 'Partner settings could not be loaded.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!profile?.organizationId || !isAdmin) return;
    return listenOrgMembers(profile.organizationId, setMembers);
  }, [profile?.organizationId, isAdmin]);

  const change = async (key: string, run: () => Promise<void>) => {
    setError('');
    setBusy(key);
    try {
      await run();
      setConfirmRemove('');
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'The change could not be saved.');
    } finally {
      setBusy('');
    }
  };

  const accept = () => {
    const normalized = normalizePartnerCode(code);
    if (!normalized) {
      setError('Enter the partner code exactly as your partner gave it to you.');
      return;
    }
    void change('accept', async () => {
      await acceptPartner(normalized);
      setCode('');
    });
  };

  if (hidden) return null;

  const memberName = (uid: string) => {
    const m = members.find((row) => row.uid === uid);
    return m ? m.displayName || m.email || 'Team member' : 'Team member';
  };

  return (
    <Card className="bg-slate-900/50 border-white/10 backdrop-blur-xl" data-testid="partner-workspaces-card">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="text-lg flex items-center gap-2">
          <Handshake className="h-5 w-5 text-primary-text" aria-hidden="true" />
          Partners
        </CardTitle>
        <CardDescription>
          A partner is another company, such as a managed service provider, whose named people may work on your
          vendors and assessments. They never see billing, your team or these settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-6 space-y-6">
        {loadError && (
          <p role="alert" className="text-sm text-rose-300">
            {loadError}
          </p>
        )}
        {!overview && !loadError && <p className="text-sm text-slate-400">Loading…</p>}
        {overview && !isAdmin && (
          <p className="text-sm text-slate-400">Only organization admins can manage partners. Contact your admin.</p>
        )}

        {overview && isAdmin && (
          <>
            <section aria-labelledby="partners-have-access" className="space-y-3">
              <h3 id="partners-have-access" className="text-sm font-semibold text-white">
                Partners with access to this workspace
              </h3>
              {overview.partners.length === 0 ? (
                <p className="text-sm text-slate-400">No partner has access.</p>
              ) : (
                <ul className="space-y-2" data-testid="partner-list">
                  {overview.partners.map((p) => (
                    <li
                      key={p.partnerOrgId}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-white/10 p-3"
                    >
                      <div>
                        {p.status !== 'active' ? (
                          <>
                            <p className="text-sm text-white">
                              {p.partnerName ? `${p.partnerName} · ` : ''}Partner code{' '}
                              <code className="rounded bg-white/10 px-1.5 py-0.5">{p.partnerOrgId}</code>
                            </p>
                            <p className="text-xs text-amber-200">
                              {p.status !== 'declined'
                                ? 'Waiting for the partner to confirm. It has no access until it does.'
                                : p.wasConnected
                                  ? 'This partner ended the connection. It has no access. You can ask again with the code.'
                                  : 'This partner declined your request. It has no access. You can ask again with the code.'}
                            </p>
                          </>
                        ) : (
                          <>
                            <p className="text-sm text-white">{p.partnerName}</p>
                            <p className="text-xs text-slate-400">{staffCountLine(p.staffCount)}</p>
                          </>
                        )}
                      </div>
                      {p.status !== 'active' ? (
                        <Button
                          size="sm"
                          className="h-auto min-h-9 max-w-full whitespace-normal break-words py-1.5 text-left"
                          variant="outline"
                          disabled={busy !== ''}
                          onClick={() => void change(`remove:${p.partnerOrgId}`, () => removePartner(p.partnerOrgId))}
                        >
                          {p.status === 'declined' ? 'Clear' : 'Withdraw'} request to {p.partnerOrgId}
                        </Button>
                      ) : confirmRemove === p.partnerOrgId ? (
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-300">Remove and end all its access?</span>
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={busy !== ''}
                            onClick={() => void change(`remove:${p.partnerOrgId}`, () => removePartner(p.partnerOrgId))}
                          >
                            Yes, remove
                          </Button>
                          <Button size="sm" variant="outline" disabled={busy !== ''} onClick={() => setConfirmRemove('')}>
                            Keep
                          </Button>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          className="h-auto min-h-9 max-w-full whitespace-normal break-words py-1.5 text-left"
                          variant="outline"
                          disabled={busy !== ''}
                          onClick={() => setConfirmRemove(p.partnerOrgId)}
                        >
                          Remove {p.partnerName}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  accept();
                }}
              >
                <div className="grow">
                  <label htmlFor="partner-code" className="mb-1 block text-xs text-slate-300">
                    Partner code
                  </label>
                  <Input
                    id="partner-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <Button type="submit" disabled={busy !== ''}>
                  Ask this partner
                </Button>
              </form>
              <p className="text-xs text-slate-400">
                Your partner finds its code on this same page. Once the partner confirms, it chooses which of its
                people work here; you can remove the partner at any time.
              </p>
            </section>

            <section aria-labelledby="partner-for-others" className="space-y-3 border-t border-white/5 pt-5">
              <h3 id="partner-for-others" className="text-sm font-semibold text-white">
                Working for other companies
              </h3>
              {overview.partnerCode && (
                <p className="text-sm text-slate-300">
                  Your partner code:{' '}
                  <code data-testid="own-partner-code" className="rounded bg-white/10 px-1.5 py-0.5 text-white">
                    {overview.partnerCode}
                  </code>
                  . Give it to a client so they can ask for your company.
                </p>
              )}
              {overview.requests.length > 0 && (
                <ul className="space-y-2" data-testid="partner-request-list">
                  {overview.requests.map((r) => (
                    <li
                      key={r.clientOrgId}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300/30 p-3"
                    >
                      <div>
                        <p className="text-sm text-white">{r.clientName}</p>
                        <p className="text-xs text-slate-300">
                          Asks your company to work on its vendors and assessments. Confirm only if you know this
                          client.
                        </p>
                        {r.declinedBefore && (
                          <p className="text-xs text-amber-200">Your company declined an earlier request from this client.</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          disabled={busy !== ''}
                          onClick={() => void change(`confirm:${r.clientOrgId}`, () => confirmPartnerRequest(r.clientOrgId))}
                        >
                          Confirm {r.clientName}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy !== ''}
                          onClick={() => void change(`decline:${r.clientOrgId}`, () => declinePartnerRequest(r.clientOrgId))}
                        >
                          Decline {r.clientName}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {overview.partnerPlan && (
                <p className="rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-sm text-slate-300" data-testid="partner-plan-use">
                  Partner plan {overview.partnerPlan.name}: {overview.partnerPlan.clientOrganizations.used}
                  {overview.partnerPlan.clientOrganizations.limit === null
                    ? ' client organizations'
                    : ` of ${overview.partnerPlan.clientOrganizations.limit} client organizations`}
                  , {overview.partnerPlan.pooledVendors.used.toLocaleString('en-US')} of{' '}
                  {overview.partnerPlan.pooledVendors.limit.toLocaleString('en-US')} pooled vendors used.
                </p>
              )}
              {overview.clients.length === 0 ? (
                <p className="text-sm text-slate-400">No client is connected to your company yet.</p>
              ) : (
                <ul className="space-y-3" data-testid="client-list">
                  {overview.clients.map((c) => {
                    const assigned = new Set(c.staff.map((s) => s.uid));
                    const free = members.filter((m) => !assigned.has(m.uid));
                    const choice = picked[c.clientOrgId] || '';
                    return (
                      <li key={c.clientOrgId} className="space-y-2 rounded-md border border-white/10 p-3">
                        <p className="text-sm text-white">{c.clientName}</p>
                        {c.staff.length === 0 ? (
                          <p className="text-xs text-slate-400">None of your team members is assigned.</p>
                        ) : (
                          <ul className="space-y-1">
                            {c.staff.map((s) => (
                              <li key={s.uid} className="flex items-center justify-between gap-3 text-sm text-slate-300">
                                <span>{memberName(s.uid)}</span>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy !== ''}
                                  onClick={() =>
                                    void change(`unassign:${c.clientOrgId}:${s.uid}`, () =>
                                      unassignPartnerStaff(c.clientOrgId, s.uid),
                                    )
                                  }
                                >
                                  End access for {memberName(s.uid)}
                                </Button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {free.length > 0 && (
                          <div className="flex flex-wrap items-end gap-2">
                            <div>
                              <label htmlFor={`assign-${c.clientOrgId}`} className="mb-1 block text-xs text-slate-300">
                                Team member for {c.clientName}
                              </label>
                              <select
                                id={`assign-${c.clientOrgId}`}
                                className={SELECT_CLASS}
                                value={choice}
                                onChange={(e) => setPicked((prev) => ({ ...prev, [c.clientOrgId]: e.target.value }))}
                              >
                                <option value="">Choose a team member</option>
                                {free.map((m) => (
                                  <option key={m.uid} value={m.uid}>
                                    {m.displayName || m.email || 'Team member'}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <Button
                              size="sm"
                              disabled={busy !== '' || !choice}
                              onClick={() =>
                                void change(`assign:${c.clientOrgId}`, async () => {
                                  await assignPartnerStaff(c.clientOrgId, choice);
                                  setPicked((prev) => ({ ...prev, [c.clientOrgId]: '' }));
                                })
                              }
                            >
                              Give access
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Only a company that works for clients has client reports to brand. */}
            {overview.clients.length > 0 && <ReportBrandingSection />}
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
