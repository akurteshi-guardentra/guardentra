import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Building2 } from 'lucide-react';
import { Button } from './ui/button';
import { SELECT_CLASS } from './ui/select';
import { useAuth } from '../lib/AuthContext';
import { FEATURES } from '../lib/featureFlags';
import { enterWorkspace, leaveWorkspace, useWorkspace } from '../lib/partner/activeWorkspace';
import { fetchPartnerOverview, type WorkspaceRow } from '../lib/partner/partnerClient';

/**
 * Pages that work inside a client workspace today (slice P4b part 1): the
 * vendor list with "add vendor", and the risk rating. Everything else keeps
 * showing the person's own organization, so it is not offered while they work
 * for a client.
 */
const CLIENT_WORKSPACE_PATHS = ['/vendors', '/assessments/triage'];

export function pageWorksInClientWorkspace(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  return CLIENT_WORKSPACE_PATHS.includes(path);
}

/**
 * Lets assigned partner staff choose which client they work for, and always
 * shows which organization is open. Renders nothing, and asks the server
 * nothing, while the browser flag is off; renders nothing for people with no
 * client workspace.
 */
export function WorkspaceBar() {
  const { user } = useAuth();
  const workspace = useWorkspace();
  const [rows, setRows] = useState<WorkspaceRow[] | null>(null);
  const uid = user?.uid || '';

  useEffect(() => {
    if (!FEATURES.partnerWorkspaces || !uid) return;
    let cancelled = false;
    fetchPartnerOverview()
      .then((result) => {
        if (cancelled) return;
        setRows(result.available ? result.overview.workspaces : []);
      })
      .catch(() => {
        // Unknown is treated as "none": a person is never left inside a workspace the server did not confirm.
        if (!cancelled) setRows([]);
      });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  // The server's list is the only source of choices; a stored choice it no longer lists is dropped.
  const stillListed = rows?.some((row) => row.organizationId === workspace.organizationId) ?? null;
  useEffect(() => {
    if (workspace.acting && stillListed === false) leaveWorkspace();
  }, [workspace.acting, stillListed]);

  if (!FEATURES.partnerWorkspaces || !uid) return null;
  if (!workspace.acting && (!rows || rows.length === 0)) return null;

  if (workspace.acting) {
    return (
      <div
        role="status"
        data-testid="workspace-bar"
        className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-400/40 bg-amber-400/10 px-4 py-3"
      >
        <p className="flex items-center gap-2 text-sm text-amber-100">
          <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            You are working in <strong className="font-semibold text-white">{workspace.name || 'a client workspace'}</strong>{' '}
            as partner staff. What you add or change here belongs to this client.
          </span>
        </p>
        <Button size="sm" variant="outline" onClick={() => leaveWorkspace()}>
          Back to my organization
        </Button>
      </div>
    );
  }

  return (
    <div
      data-testid="workspace-bar"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-white/10 bg-white/5 px-4 py-3"
    >
      <label htmlFor="workspace-choice" className="flex items-center gap-2 text-sm text-slate-300">
        <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        Work in
      </label>
      <select
        id="workspace-choice"
        className={SELECT_CLASS}
        value=""
        onChange={(e) => {
          const row = rows?.find((r) => r.organizationId === e.target.value);
          if (row) enterWorkspace(uid, row.organizationId, row.name);
        }}
      >
        <option value="">My organization</option>
        {rows?.map((row) => (
          <option key={row.organizationId} value={row.organizationId}>
            {row.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * While a client workspace is open, pages that would still show the person's
 * own organization are replaced by a short notice, so data from two
 * organizations is never mixed on one screen.
 */
export function WorkspaceGate({ children }: { children: React.ReactNode }) {
  const workspace = useWorkspace();
  const location = useLocation();
  if (!workspace.acting || pageWorksInClientWorkspace(location.pathname)) return <>{children}</>;
  return (
    <div data-testid="workspace-gate" className="mx-auto max-w-xl rounded-md border border-white/10 bg-slate-900/50 p-6">
      <h1 className="text-lg font-semibold text-white">Not available in a client workspace yet</h1>
      <p className="mt-2 text-sm text-slate-300">
        While you work in {workspace.name || 'a client workspace'} you can open the vendor list, add vendors and
        rate their risk. This page shows your own organization, so go back to it first.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => leaveWorkspace()}>
          Back to my organization
        </Button>
        <Link
          to="/vendors"
          className="inline-flex min-h-9 items-center rounded-md border border-white/15 px-3 text-sm text-slate-200 hover:bg-white/5"
        >
          Vendor list of {workspace.name || 'the client'}
        </Link>
      </div>
    </div>
  );
}
