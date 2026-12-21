import { addDoc, collection, doc, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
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

export async function createOrgInvite(input: {
  organizationId: string;
  email: string;
  role: OrgInviteRole;
  invitedByEmail?: string;
}): Promise<string> {
  const ref = await addDoc(collection(db, 'org_invites'), {
    organizationId: input.organizationId,
    email: input.email.trim().toLowerCase(),
    role: input.role,
    invitedByEmail: input.invitedByEmail,
    status: 'pending' as OrgInviteStatus,
    createdAt: new Date().toISOString(),
  });
  return ref.id;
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

export async function revokeOrgInvite(inviteId: string): Promise<void> {
  await updateDoc(doc(db, 'org_invites', inviteId), { status: 'revoked' as OrgInviteStatus });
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
