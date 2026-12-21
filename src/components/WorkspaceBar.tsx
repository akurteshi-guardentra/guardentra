import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Building2 } from 'lucide-react';
import { Button } from './ui/button';
import { SELECT_CLASS } from './ui/select';
import { useAuth } from '../lib/AuthContext';
import { FEATURES } from '../lib/featureFlags';
import { enterWorkspace, leaveWorkspace, useWorkspace } from '../lib/partner/activeWorkspace';
import { loadWorkspaceList, type WorkspaceRow } from '../lib/partner/partnerClient';

/**
 * Pages that work inside a client workspace today: the vendor list with "add
 * vendor", the risk rating, and the assessments list with review, file
 * download and decision. Everything else keeps
 * showing the person's own organization, so it is not offered while they work
 * for a client.
 */
const CLIENT_WORKSPACE_PATHS = ['/vendors', '/assessments/triage', '/assessments'];

export function pageWorksInClientWorkspace(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  return CLIENT_WORKSPACE_PATHS.includes(path);
}

/**
 * Leaves the client workspace. A page that is not one of the two above may be
 * a record opened by its id, so leaving from there also goes to the person's
 * own vendor list. The move is not instant (the router changes pages in a
 * transition), so `WorkspaceGate` keeps that page unmounted until it happens.
 */
function useLeaveWorkspace(): () => void {
  const navigate = useNavigate();
  const location = useLocation();
  return () => {
    const elsewhere = !pageWorksInClientWorkspace(location.pathname);
    leaveWorkspace();
    if (elsewhere) navigate('/vendors', { replace: true });
  };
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
  const [loaded, setLoaded] = useState<{ uid: string; rows: WorkspaceRow[] } | null>(null);
  const [picked, setPicked] = useState('');
  const uid = user?.uid || '';
  // A list loaded for another person is never used.
  const rows = loaded && loaded.uid === uid ? loaded.rows : null;
  const choice = rows?.some((r) => r.organizationId === picked) ? picked : '';
  const setChoice = setPicked;
  const location = useLocation();
  const leave = useLeaveWorkspace();

  useEffect(() => {
    if (!FEATURES.partnerWorkspaces || !uid) {
      setLoaded(null);
      return;
    }
    let cancelled = false;
    loadWorkspaceList(uid)
      .then((list) => {
        if (!cancelled) setLoaded({ uid, rows: list });
      })
      .catch(() => {
        // A failed request (network, busy server) proves nothing: keep the last answer. The server and the
        // rules still decide every read and write; only an answer that omits the workspace drops it here.
      });
    return () => {
      cancelled = true;
    };
  // Asked again on each page change; the list itself is remembered for a minute, so this is cheap.
  }, [uid, location.pathname]);

  // The server's list is the only source of choices; a stored choice it no longer lists is dropped.
  const stillListed = rows?.some((row) => row.organizationId === workspace.organizationId) ?? null;
  useEffect(() => {
    // `leave` is left out of the dependencies on purpose: it is a new function on every render.
    if (workspace.acting && stillListed === false) leave();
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
        <Button size="sm" variant="outline" onClick={leave}>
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
        value={choice}
        onChange={(e) => setChoice(e.target.value)}
      >
        <option value="">My organization</option>
        {rows?.map((row) => (
          <option key={row.organizationId} value={row.organizationId}>
            {row.name}
          </option>
        ))}
      </select>
      {/* A separate button: choosing in the list alone never changes the page (keyboard users). */}
      <Button
        size="sm"
        variant="outline"
        disabled={!choice}
        onClick={() => {
          const row = rows?.find((r) => r.organizationId === choice);
          if (row && enterWorkspace(uid, row.organizationId, row.name)) setChoice('');
        }}
      >
        Switch
      </Button>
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
  const leave = useLeaveWorkspace();
  // The visit (router location key) on which this gate last hid a page for a client workspace.
  const gatedVisit = useRef<string | null>(null);
  const allowedHere = pageWorksInClientWorkspace(location.pathname);
  const hidden = workspace.acting && !allowedHere;
  // Written and forgotten after commit only, never during render: a move to a hidden page that React
  // starts and then abandons must leave no mark, and a mark must be gone once the person has moved on
  // (so the browser's Back button shows their own page). The comparison below still runs in render,
  // so the render in which the workspace is left already keeps the hidden page unmounted.
  useLayoutEffect(() => {
    if (hidden) gatedVisit.current = location.key;
    else if (gatedVisit.current !== location.key) gatedVisit.current = null;
  });
  if (!workspace.acting && gatedVisit.current === location.key) {
    // The workspace was just left on a page it had hidden. The move to the own vendor list is under
    // way; until it lands, the hidden page (possibly a client's record opened by id) stays unmounted.
    return (
      <p role="status" data-testid="workspace-leaving" className="text-sm text-slate-400">
        Going back to your organization…{' '}
        <Link
          to="/vendors"
          replace
          className="underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
        >
          Open your vendor list
        </Link>
      </p>
    );
  }
  if (!workspace.acting || allowedHere) {
    // Keyed by organization: switching closes open dialogs and half-filled forms, so nothing typed
    // for one organization can be saved into another. The key never changes while the flag is off.
    return (
      <React.Fragment key={workspace.acting ? workspace.organizationId : 'home'}>{children}</React.Fragment>
    );
  }
  return (
    <div data-testid="workspace-gate" className="mx-auto max-w-xl rounded-md border border-white/10 bg-slate-900/50 p-6">
      <h1 className="text-lg font-semibold text-white">Not available in a client workspace yet</h1>
      <p className="mt-2 text-sm text-slate-300">
        While you work in {workspace.name || 'a client workspace'} you can open the vendor list, add vendors,
        rate their risk, and review assessments. This page is not open to partner staff yet.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" onClick={leave}>
          Back to my organization
        </Button>
        <Link
          to="/vendors"
          className="inline-flex min-h-9 items-center rounded-md border border-white/15 px-3 text-sm text-slate-200 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
        >
          Vendor list of {workspace.name || 'the client'}
        </Link>
      </div>
    </div>
  );
}
