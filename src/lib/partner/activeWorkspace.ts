/**
 * Partner (MSP) workspaces, slice P4b: which organization this browser tab is
 * working in.
 *
 * A partner staff member has a home organization and may be assigned to client
 * organizations. The choice is kept per tab (sessionStorage), never in the
 * profile, and it only ever names a workspace the server listed for this
 * person in /api/partner/overview. The server and the security rules decide
 * access on every request; this value only says which workspace to ask for.
 *
 * While the browser flag is off nothing here is ever set, so every caller gets
 * the home organization and no request carries the workspace header.
 */
import { useSyncExternalStore } from 'react';
import { FEATURES } from '../featureFlags';
import { useAuth } from '../AuthContext';
import { WORKSPACE_STORAGE_KEY } from './workspaceStorage';

export const WORKSPACE_HEADER = 'X-Guardentra-Workspace';
const STORAGE_KEY = WORKSPACE_STORAGE_KEY;
const ID = /^[A-Za-z0-9-]{1,128}$/;

export interface ActiveWorkspace {
  /** The signed-in person the choice belongs to; a different person never inherits it. */
  uid: string;
  organizationId: string;
  name: string;
}

let current: ActiveWorkspace | null | undefined;
const listeners = new Set<() => void>();

function parse(raw: string | null): ActiveWorkspace | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ActiveWorkspace>;
    if (typeof v.uid !== 'string' || !v.uid) return null;
    if (typeof v.organizationId !== 'string' || !ID.test(v.organizationId)) return null;
    return { uid: v.uid, organizationId: v.organizationId, name: typeof v.name === 'string' ? v.name.slice(0, 200) : '' };
  } catch {
    return null;
  }
}

function read(): ActiveWorkspace | null {
  if (!FEATURES.partnerWorkspaces) return null;
  if (current === undefined) {
    try {
      current = parse(window.sessionStorage.getItem(STORAGE_KEY));
    } catch {
      current = null;
    }
  }
  return current;
}

function write(next: ActiveWorkspace | null) {
  current = next;
  try {
    if (next) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode: the choice lasts until the page reloads */
  }
  listeners.forEach((fn) => fn());
}

/** The stored choice, whoever made it. Prefer `activeWorkspaceFor(uid)`. */
export function getActiveWorkspace(): ActiveWorkspace | null {
  return read();
}

/** The client workspace this person chose, or null for their own organization. */
export function activeWorkspaceFor(uid: string | null | undefined): ActiveWorkspace | null {
  const value = read();
  return value && uid && value.uid === uid ? value : null;
}

/** Start working in a client workspace. Refused (returns false) while the flag is off or the id is not an id. */
export function enterWorkspace(uid: string, organizationId: string, name: string): boolean {
  if (!FEATURES.partnerWorkspaces || !uid || !ID.test(organizationId)) return false;
  write({ uid, organizationId, name: String(name || '').slice(0, 200) });
  return true;
}

/** Back to the person's own organization. */
export function leaveWorkspace(): void {
  if (read() !== null) write(null);
}

/**
 * Header for the /api/org routes that accept a client workspace. Empty for the
 * home organization, so those requests stay byte-for-byte what they were.
 */
export function workspaceHeaders(uid: string | null | undefined): Record<string, string> {
  const value = activeWorkspaceFor(uid);
  return value ? { [WORKSPACE_HEADER]: value.organizationId } : {};
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * The organization the current screen should show, plus whether that is a
 * client workspace. `organizationId` is the home organization unless this
 * person chose a client workspace in this tab.
 */
export function useWorkspace(): {
  organizationId: string | undefined;
  homeOrganizationId: string | undefined;
  acting: boolean;
  name: string;
  headers: Record<string, string>;
} {
  const { user, profile } = useAuth();
  const stored = useSyncExternalStore(subscribe, read, () => null);
  const active = stored && user?.uid && stored.uid === user.uid ? stored : null;
  const home = profile?.organizationId || undefined;
  // A choice that points at the home organization is no choice.
  const acting = Boolean(active && home && active.organizationId !== home);
  return {
    organizationId: acting ? active!.organizationId : home,
    homeOrganizationId: home,
    acting,
    name: acting ? active!.name : '',
    headers: acting ? { [WORKSPACE_HEADER]: active!.organizationId } : {},
  };
}

/** Test hook: forget the cached value so the next read comes from storage. */
export function resetActiveWorkspaceForTests(): void {
  current = undefined;
}
