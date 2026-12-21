import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/src/components/ui/card';
import { Button } from '@/src/components/ui/button';
import { useAuth } from '../lib/AuthContext';
import { FEATURES } from '../lib/featureFlags';
import { enterWorkspace, useWorkspace } from '../lib/partner/activeWorkspace';
import { fetchClientRollup, type ClientRollup, type ClientRollupRow } from '../lib/partner/partnerClient';

/** "3" or, when the server stopped reading at its limit, "3+". */
const shown = (value: number, partial: boolean) => `${value}${partial ? '+' : ''}`;

/** Clients with work waiting come first: reviews, then late questionnaires, then by name. */
export function sortClientRollup(rows: ClientRollupRow[]): ClientRollupRow[] {
  return [...rows].sort(
    (a, b) => b.toReview - a.toReview || b.overdue - a.overdue || a.name.localeCompare(b.name),
  );
}

/**
 * Partner (MSP) workspaces, slice P5: "Your clients" on the overview page.
 *
 * For a person assigned to client workspaces: one row per client with the
 * number of vendors, answers waiting for a review and late questionnaires, and
 * a button that opens that client. The numbers come from the server
 * (/api/partner/rollup); this browser never reads a client's records to build
 * them. Renders nothing while the feature is off, for people with no client,
 * and while the person is working inside a client workspace.
 */
export function ClientRollupCard() {
  const { user } = useAuth();
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const uid = user?.uid || '';
  const active = FEATURES.partnerWorkspaces && Boolean(uid) && !workspace.acting;
  const [state, setState] = useState<{ uid: string; rollup: ClientRollup } | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    fetchClientRollup().then(
      (rollup) => {
        if (!cancelled) setState({ uid, rollup });
      },
      () => {
        // The overview page works without this card; a failed load shows nothing.
        if (!cancelled) setState(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [active, uid]);

  if (!active || !state || state.uid !== uid || state.rollup.clients.length === 0) return null;
  const rows = sortClientRollup(state.rollup.clients);
  const open = (row: ClientRollupRow) => {
    if (!enterWorkspace(uid, row.organizationId, row.name)) return;
    navigate(row.toReview > 0 || row.overdue > 0 ? '/assessments' : '/vendors');
  };

  return (
    <Card data-testid="client-rollup" className="border-white/10 bg-white/5">
      <CardHeader>
        <CardTitle className="text-white">Your clients</CardTitle>
        <CardDescription className="text-slate-400">
          The client organizations you work for. Numbers only. Open a client to see its vendors and assessments.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-white/10">
          {rows.map((row) => (
            <li
              key={row.organizationId}
              data-testid="client-rollup-row"
              className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-white">{row.name}</p>
                <p className="mt-1 text-sm text-slate-300">
                  <span className={row.toReview > 0 ? 'font-medium text-amber-200' : undefined}>
                    {shown(row.toReview, row.partial)} to review
                  </span>
                  {' · '}
                  <span className={row.overdue > 0 ? 'font-medium text-rose-200' : undefined}>
                    {shown(row.overdue, row.partial)} late
                  </span>
                  {' · '}
                  {shown(row.withVendor, row.partial)} with the vendor
                  {' · '}
                  {shown(row.vendors, row.partial)} {row.vendors === 1 && !row.partial ? 'vendor' : 'vendors'}
                </p>
                {row.partial && (
                  <p className="mt-1 text-xs text-slate-400">
                    This client has more records than the summary reads. Open it for the full lists.
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                className="shrink-0 border-white/10 bg-white/5 text-white hover:bg-white/10"
                aria-label={`Open ${row.name}`}
                onClick={() => open(row)}
              >
                Open
              </Button>
            </li>
          ))}
        </ul>
        {state.rollup.moreClients > 0 && (
          <p className="mt-3 text-xs text-slate-400">
            {state.rollup.moreClients} more {state.rollup.moreClients === 1 ? 'client is' : 'clients are'} not shown
            here. Use the client list at the top of the page to open them.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
