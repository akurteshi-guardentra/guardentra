import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { authHeaders } from './authHeaders';

export type OrgInviteRole = 'admin' | 'member';
export type OrgInviteStatus = 'pending' | 'accepted' | 'revoked' | 'removed';

export interface OrgInviteRow {
  id: string;
  organizationId: string;
  email: string;
  role: OrgInviteRole;
  status: OrgInviteStatus;
  invitedByEmail?: string;
  createdAt: string;
  acceptedAt?: string;
  /** The address of an invitation that was closed when its member was removed. */
  removedEmail?: string;
}

/**
 * An administrator invites a teammate. The server saves the invitation and
 * records it in the activity history; an open invitation for the same address
 * is reused instead of a second one being made.
 */
export async function createOrgInvite(input: { email: string; role: OrgInviteRole }): Promise<string> {
  const response = await fetch('/api/org/member-invite', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ email: input.email.trim().toLowerCase(), role: input.role }),
  });
  const body = (await response.json().catch(() => ({}))) as { inviteId?: string; error?: string };
  if (!response.ok || !body.inviteId) throw new Error(body.error || 'Could not send invite.');
  return body.inviteId;
}

/** Live list of every invite (any status) ever sent for an organization. */
export function listenOrgInvites(
  organizationId: string,
  onChange: (invites: OrgInviteRow[]) => void
): () => void {
  const q = query(collection(db, 'org_invites'), where('organizationId', '==', organizationId));
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() } as OrgInviteRow));
    rows.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    onChange(rows);
  });
}

/** An administrator withdraws an open invitation. Recorded in the activity history. */
export async function revokeOrgInvite(inviteId: string): Promise<void> {
  const response = await fetch('/api/org/member-invite-revoke', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ inviteId }),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail?.error || 'The invitation could not be withdrawn.');
  }
}

export interface OrgMemberRow {
  uid: string;
  email: string;
  displayName: string;
  role: string;
}

/** Live list of the people in an organization. */
export function listenOrgMembers(
  organizationId: string,
  onChange: (members: OrgMemberRow[]) => void
): () => void {
  const q = query(collection(db, 'users'), where('organizationId', '==', organizationId));
  return onSnapshot(
    q,
    (snap) => {
      const rows = snap.docs.map((d) => {
        const data = d.data() as { email?: string; displayName?: string; role?: string };
        return { uid: d.id, email: data.email || '', displayName: data.displayName || '', role: data.role || 'member' };
      });
      rows.sort((a, b) => (a.email || a.uid).localeCompare(b.email || b.uid));
      onChange(rows);
    },
    () => onChange([])
  );
}

async function postMemberChange(path: string, body: Record<string, string>): Promise<void> {
  const response = await fetch(path, {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail?.error || 'The change could not be saved.');
  }
}

/** An administrator makes a member an administrator, or the reverse. Recorded in the activity history. */
export function changeOrgMemberRole(uid: string, role: OrgInviteRole): Promise<void> {
  return postMemberChange('/api/org/member-role', { uid, role });
}

/** An administrator removes a member from the organization. Recorded in the activity history. */
export function removeOrgMember(uid: string): Promise<void> {
  return postMemberChange('/api/org/member-remove', { uid });
}
