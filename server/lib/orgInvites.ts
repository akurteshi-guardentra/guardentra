import type { Request, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from './adminDb.ts';
import { HttpError, requireVerifiedToken, type EvidenceDeps } from './evidenceAccess.ts';
import { inviteSeatUnclaimed } from './inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';

/**
 * Inviting a teammate and withdrawing an invitation (#436 B4).
 *
 * An invitation decides who may join the workspace and with which role, so it
 * is made here, on the server, by an administrator of the same organization,
 * and written to the audit journal in the same transaction. The checks are the
 * ones firestore.rules apply to a browser write of `org_invites`: administrator
 * of the organization, an allowed role, and a free seat.
 */

export const INVITE_COLLECTION = 'org_invites';
export const INVITE_EMAIL_MAX = 254;
export type InviteRole = 'admin' | 'member';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The address as stored on an invitation, or null when it is not one. */
export function normalizeInviteEmail(value: unknown): string | null {
  const email = text(value).toLowerCase();
  if (!email || email.length > INVITE_EMAIL_MAX || !EMAIL.test(email)) return null;
  return email;
}

/** The administrator's organization, or null when the caller may not manage invitations. */
export function inviteAdminOrganization(actor: Record<string, unknown> | null | undefined): string | null {
  const organizationId = text(actor?.organizationId);
  if (!actor || !organizationId || text(actor.role) !== 'admin' || inviteSeatUnclaimed(actor)) return null;
  return organizationId;
}

/**
 * Same numbers and defaults as the seat check in firestore.rules. An open
 * invitation holds a seat too: with more invitations than free seats the last
 * person to accept could sign up but never get in.
 */
export function seatAvailable(
  organization: Record<string, unknown> | null | undefined,
  openInvitations = 0,
): boolean {
  const seatCount = typeof organization?.seatCount === 'number' ? organization.seatCount : 1;
  const seatCap = typeof organization?.seatCap === 'number' ? organization.seatCap : 3;
  return seatCount + Math.max(0, openInvitations) < seatCap;
}

/** More open invitations than this are never needed to know that no seat is free. */
const OPEN_INVITATION_SCAN = 200;

export type InviteCreateResult =
  | { outcome: 'created'; inviteId: string; organizationId: string }
  /** The same address already has an open invitation; nothing new is written. */
  | { outcome: 'already_pending'; inviteId: string; organizationId: string; role: string }
  | { outcome: 'not_admin' }
  | { outcome: 'no_seat' };

export type InviteRevokeResult =
  | { outcome: 'revoked'; organizationId: string }
  /** Already withdrawn; nothing new is written. */
  | { outcome: 'unchanged' }
  | { outcome: 'not_admin' }
  | { outcome: 'not_found' }
  /** Accepted or closed with a removed member: no longer an open invitation. */
  | { outcome: 'closed' };

export type OrgInviteStore = {
  create(input: {
    actorUid: string;
    actorEmail: string | null;
    email: string;
    role: InviteRole;
    at: string;
  }): Promise<InviteCreateResult>;
  revoke(input: { actorUid: string; inviteId: string; at: string }): Promise<InviteRevokeResult>;
};

export function liveOrgInviteStore(
  getDb: () => Firestore = () => {
    ensureAdmin();
    return getAdminDb();
  },
): OrgInviteStore {
  return {
    async create({ actorUid, actorEmail, email, role, at }) {
      const db = getDb();
      const actorRef = db.collection('users').doc(actorUid);
      const inviteRef = db.collection(INVITE_COLLECTION).doc();
      return db.runTransaction(async (tx): Promise<InviteCreateResult> => {
        // The administrator's profile is read in the transaction, so a role
        // taken away a moment ago no longer invites anyone.
        const actorSnap = await tx.get(actorRef);
        const organizationId = inviteAdminOrganization(actorSnap.exists ? actorSnap.data() : null);
        if (!organizationId) return { outcome: 'not_admin' };

        const pending = await tx.get(
          db
            .collection(INVITE_COLLECTION)
            .where('organizationId', '==', organizationId)
            .where('email', '==', email)
            .where('status', '==', 'pending')
            .limit(1),
        );
        if (!pending.empty) {
          return {
            outcome: 'already_pending',
            inviteId: pending.docs[0].id,
            organizationId,
            role: String(pending.docs[0].get('role') || ''),
          };
        }

        const orgSnap = await tx.get(db.collection('organizations').doc(organizationId));
        const open = await tx.get(
          db
            .collection(INVITE_COLLECTION)
            .where('organizationId', '==', organizationId)
            .where('status', '==', 'pending')
            .limit(OPEN_INVITATION_SCAN),
        );
        if (!seatAvailable(orgSnap.exists ? orgSnap.data() : null, open.size)) return { outcome: 'no_seat' };

        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, 'member.invited', inviteRef.id]),
          tenantId: organizationId,
          eventType: 'member.invited',
          actorId: actorUid,
          actorType: 'user',
          objectType: 'organization',
          objectId: organizationId,
          payload: { inviteId: inviteRef.id, memberEmail: email, toRole: role },
          createdAt: at,
        });
        tx.create(inviteRef, {
          organizationId,
          email,
          role,
          status: 'pending',
          createdAt: at,
          invitedByUid: actorUid,
          ...(actorEmail ? { invitedByEmail: actorEmail } : {}),
        });
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome: 'created', inviteId: inviteRef.id, organizationId };
      });
    },

    async revoke({ actorUid, inviteId, at }) {
      const db = getDb();
      const actorRef = db.collection('users').doc(actorUid);
      const inviteRef = db.collection(INVITE_COLLECTION).doc(inviteId);
      return db.runTransaction(async (tx): Promise<InviteRevokeResult> => {
        const [actorSnap, inviteSnap] = await Promise.all([tx.get(actorRef), tx.get(inviteRef)]);
        const organizationId = inviteAdminOrganization(actorSnap.exists ? actorSnap.data() : null);
        if (!organizationId) return { outcome: 'not_admin' };
        const invite = inviteSnap.exists ? inviteSnap.data() || {} : null;
        // An invitation of another organization is reported exactly like a missing one.
        if (!invite || text(invite.organizationId) !== organizationId) return { outcome: 'not_found' };
        const status = text(invite.status);
        if (status === 'revoked') return { outcome: 'unchanged' };
        if (status !== 'pending') return { outcome: 'closed' };

        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          // An invitation is withdrawn at most once.
          eventId: materialAuditEventId([organizationId, 'member.invite_revoked', inviteId]),
          tenantId: organizationId,
          eventType: 'member.invite_revoked',
          actorId: actorUid,
          actorType: 'user',
          objectType: 'organization',
          objectId: organizationId,
          payload: {
            inviteId,
            memberEmail: normalizeInviteEmail(invite.email),
            toRole: text(invite.role) || null,
          },
          createdAt: at,
        });
        tx.update(inviteRef, { status: 'revoked', revokedAt: at, revokedByUid: actorUid });
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome: 'revoked', organizationId };
      });
    },
  };
}

const NOT_ADMIN = 'Administrator permission required';

async function organizationCaller(
  req: Request,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
) {
  const decoded = await requireVerifiedToken(req, deps);
  if (decoded.portalAssessmentId !== undefined || !decoded.uid) {
    // A vendor's portal session learns nothing about organization routes.
    throw new HttpError(404, 'Not found.');
  }
  return decoded;
}

function fail(res: Response, err: unknown, fallback: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error('[org-invites] request failed', err instanceof Error ? err.name : 'error');
  res.status(500).json({ error: fallback });
}

/** POST /api/org/member-invite { email, role }: an administrator invites a teammate. */
export async function handleOrgMemberInvite(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  store: OrgInviteStore = liveOrgInviteStore(),
  now: () => Date = () => new Date(),
): Promise<void> {
  try {
    const decoded = await organizationCaller(req, deps);
    const email = normalizeInviteEmail(req.body?.email);
    if (!email) throw new HttpError(400, 'Enter a valid email address.');
    const role = req.body?.role;
    if (role !== 'admin' && role !== 'member') throw new HttpError(400, 'The role must be admin or member.');

    const result = await store.create({
      actorUid: decoded.uid,
      actorEmail: normalizeInviteEmail(decoded.email),
      email,
      role,
      at: now().toISOString(),
    });
    res.setHeader('Cache-Control', 'no-store');
    if (result.outcome === 'not_admin') {
      res.status(403).json({ error: NOT_ADMIN, code: 'not_admin' });
      return;
    }
    if (result.outcome === 'no_seat') {
      res.status(409).json({
        error: 'Every seat of your plan is in use or held by an open invitation. Withdraw an invitation, remove a member or change the plan.',
        code: 'no_seat',
      });
      return;
    }
    if (result.outcome === 'already_pending' && result.role !== role) {
      // Reusing it would look like the new role was applied.
      res.status(409).json({
        error: `This address already has an open invitation as ${result.role === 'admin' ? 'an administrator' : 'a member'}. Withdraw it first to invite with another role.`,
        code: 'pending_other_role',
      });
      return;
    }
    if (result.outcome === 'created') {
      console.info('[org-invites] invitation created', { by: decoded.uid });
    }
    res.json({ inviteId: result.inviteId, created: result.outcome === 'created' });
  } catch (err) {
    fail(res, err, 'Could not save the invitation.');
  }
}

/** POST /api/org/member-invite-revoke { inviteId }: an administrator withdraws an open invitation. */
export async function handleOrgMemberInviteRevoke(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  store: OrgInviteStore = liveOrgInviteStore(),
  now: () => Date = () => new Date(),
): Promise<void> {
  try {
    const decoded = await organizationCaller(req, deps);
    const inviteId = text(req.body?.inviteId);
    if (!/^(?!__)[A-Za-z0-9_-]{1,128}$/.test(inviteId)) {
      throw new HttpError(400, 'A valid invitation is required.');
    }
    const result = await store.revoke({ actorUid: decoded.uid, inviteId, at: now().toISOString() });
    res.setHeader('Cache-Control', 'no-store');
    switch (result.outcome) {
      case 'revoked':
        console.info('[org-invites] invitation revoked', { by: decoded.uid });
        res.json({ revoked: true });
        return;
      case 'unchanged':
        res.json({ revoked: false });
        return;
      case 'not_admin':
        res.status(403).json({ error: NOT_ADMIN, code: 'not_admin' });
        return;
      case 'not_found':
        res.status(404).json({ error: 'Invitation not found.', code: 'not_found' });
        return;
      default:
        res.status(409).json({ error: 'This invitation is no longer open.', code: 'closed' });
    }
  } catch (err) {
    fail(res, err, 'Could not withdraw the invitation.');
  }
}
