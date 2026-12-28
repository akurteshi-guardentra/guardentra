import type { Request, Response } from 'express';
import { getAuth } from 'firebase-admin/auth';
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
 * Removing a member and changing a member's role.
 *
 * firestore.rules keep `role` and `organizationId` on a profile unchangeable
 * from any browser, so these two actions exist only here, on the server, for
 * an administrator of the same organization. Every change is written to the
 * audit journal in the same transaction.
 */

export type MemberRole = 'admin' | 'member';
export type MemberAction = { type: 'role'; role: MemberRole } | { type: 'remove' };

export type MemberChangeOutcome =
  | 'changed'
  | 'unchanged'
  | 'not_admin'
  | 'not_found'
  | 'self'
  | 'billing_owner'
  | 'protected_role';

const BILLING_KEYS = ['stripeCustomerId', 'stripeSubscriptionId'] as const;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Pure decision for one request; the store applies it inside a transaction. */
export function decideMemberChange(input: {
  actorUid: string;
  actor: Record<string, unknown> | null;
  targetUid: string;
  target: Record<string, unknown> | null;
  action: MemberAction;
}): MemberChangeOutcome {
  const { actor, target } = input;
  const organizationId = text(actor?.organizationId);
  if (!actor || !organizationId || text(actor.role) !== 'admin' || inviteSeatUnclaimed(actor)) return 'not_admin';
  // A profile of another organization is reported exactly like a missing one.
  if (!target || text(target.organizationId) !== organizationId) return 'not_found';
  // Nobody changes their own access, so the acting administrator always remains.
  if (input.targetUid === input.actorUid) return 'self';
  const role = text(target.role);
  if (role !== 'admin' && role !== 'member') return 'protected_role';
  if (input.action.type === 'role' && input.action.role === role) return 'unchanged';
  // The profile that carries the subscription is what billing events are
  // matched to, and only an administrator can manage billing: it is neither
  // removed nor made a plain member.
  const leavesAdmin = input.action.type === 'remove' || input.action.role !== 'admin';
  if (leavesAdmin && BILLING_KEYS.some((key) => text(target[key]))) return 'billing_owner';
  return 'changed';
}

export type MemberChangeResult = { outcome: MemberChangeOutcome; organizationId?: string };

export type MemberChangeStore = {
  apply(input: {
    actorUid: string;
    targetUid: string;
    action: MemberAction;
    at: string;
    /**
     * The member's sign-in address as the identity provider knows it. The
     * address on the profile is written by the member and is not relied on.
     */
    targetSignInEmail?: string | null;
  }): Promise<MemberChangeResult>;
};

export function liveMemberChangeStore(
  getDb: () => Firestore = () => {
    ensureAdmin();
    return getAdminDb();
  },
): MemberChangeStore {
  return {
    async apply({ actorUid, targetUid, action, at, targetSignInEmail }) {
      const db = getDb();
      const actorRef = db.collection('users').doc(actorUid);
      const targetRef = db.collection('users').doc(targetUid);
      return db.runTransaction(async (tx) => {
        // Both profiles are read in the transaction: two administrators who
        // demote each other at the same moment cannot both succeed.
        const [actorSnap, targetSnap] = await Promise.all([tx.get(actorRef), tx.get(targetRef)]);
        const actor = actorSnap.exists ? actorSnap.data() || {} : null;
        const target = targetSnap.exists ? targetSnap.data() || {} : null;
        const outcome = decideMemberChange({ actorUid, actor, targetUid, target, action });
        if (outcome !== 'changed' || !actor || !target) return { outcome };

        const organizationId = text(actor.organizationId);
        const memberEmail = text(targetSignInEmail).toLowerCase() || null;
        const fromRole = text(target.role);

        if (action.type === 'role') {
          const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
            eventId: materialAuditEventId([organizationId, 'member.role_changed', targetUid, at]),
            tenantId: organizationId,
            eventType: 'member.role_changed',
            actorId: actorUid,
            actorType: 'user',
            objectType: 'organization',
            objectId: organizationId,
            payload: { memberUid: targetUid, memberEmail, fromRole, toRole: action.role },
            createdAt: at,
          });
          tx.update(targetRef, { role: action.role, roleChangedAt: at, roleChangedBy: actorUid });
          commitPreparedMaterialAuditIntent(tx, preparedAudit);
          return { outcome, organizationId };
        }

        const orgRef = db.collection('organizations').doc(organizationId);
        const orgSnap = await tx.get(orgRef);
        // Every invitation of this person in this organization, whatever its
        // status: found by the sign-in address and by who accepted it.
        const invites = db.collection('org_invites').where('organizationId', '==', organizationId);
        const profileInviteId = text(target.inviteId);
        const [byEmail, byAcceptor, byProfile] = await Promise.all([
          memberEmail ? tx.get(invites.where('email', '==', memberEmail)) : Promise.resolve(null),
          tx.get(invites.where('acceptedByUid', '==', targetUid)),
          profileInviteId && !/[/]/.test(profileInviteId)
            ? tx.get(db.collection('org_invites').doc(profileInviteId))
            : Promise.resolve(null),
        ]);
        // The invitation named on the profile counts only when it is this
        // organization's and was accepted by this person (the profile field is
        // written by the member and could point at a colleague's invitation).
        const fromProfile =
          byProfile?.exists &&
          text(byProfile.data()?.organizationId) === organizationId &&
          text(byProfile.data()?.status) === 'accepted' &&
          (!memberEmail || text(byProfile.data()?.email).toLowerCase() === memberEmail)
            ? [byProfile]
            : [];
        const inviteDocs = new Map(
          [...(byEmail?.docs ?? []), ...byAcceptor.docs, ...fromProfile].map((d) => [d.ref.path, d] as const),
        );
        // Work this person does for client workspaces through this organization
        // (docs/adr/partner-workspaces.md). An assignment left active would open
        // the clients again if the person is invited back. Ended whether or not
        // the partner switch is on, each with an entry in the client's own trail.
        const assignments = await tx.get(
          db.collection('org_memberships')
            .where('uid', '==', targetUid)
            .where('partnerOrgId', '==', organizationId)
            .where('status', '==', 'active'),
        );
        const assignmentAudits = await Promise.all(
          assignments.docs.map((assignment) => {
            const clientOrgId = text(assignment.data().organizationId);
            return prepareMaterialAuditIntent(tx, db, {
              eventId: materialAuditEventId([clientOrgId, 'partner.staff_removed', assignment.id, at]),
              tenantId: clientOrgId,
              eventType: 'partner.staff_removed',
              actorId: actorUid,
              actorType: 'user',
              objectType: 'org_membership',
              objectId: assignment.id,
              payload: {
                homeOrganizationId: organizationId,
                actingOrganizationId: clientOrgId,
                partnerOrgId: organizationId,
                occurredAt: at,
                staffUid: targetUid,
              },
              createdAt: at,
            });
          }),
        );
        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, 'member.removed', targetUid, at]),
          tenantId: organizationId,
          eventType: 'member.removed',
          actorId: actorUid,
          actorType: 'user',
          objectType: 'organization',
          objectId: organizationId,
          payload: { memberUid: targetUid, memberEmail, role: fromRole },
          createdAt: at,
        });
        // With the profile gone, firestore.rules and every server route refuse
        // this account for the organization's data.
        tx.delete(targetRef);
        // Without its address a closed invitation matches nobody. firestore.rules
        // also keep every used or closed invitation unchangeable, so one this
        // transaction did not find cannot be reopened either.
        for (const invite of inviteDocs.values()) {
          tx.update(invite.ref, {
            status: 'removed',
            email: '',
            removedEmail: text(invite.data()?.email) || null,
            removedAt: at,
            removedBy: actorUid,
          });
        }
        for (const assignment of assignments.docs) {
          tx.update(assignment.ref, { status: 'removed', removedBy: actorUid, removedAt: at, updatedAt: at });
        }
        for (const prepared of assignmentAudits) commitPreparedMaterialAuditIntent(tx, prepared);
        // A seat that was counted is given back; an unclaimed invite seat never was.
        const seatCount = orgSnap.exists ? orgSnap.data()?.seatCount : undefined;
        if (!inviteSeatUnclaimed(target) && typeof seatCount === 'number' && seatCount > 1) {
          tx.update(orgRef, { seatCount: seatCount - 1 });
        }
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome, organizationId };
      });
    },
  };
}

/**
 * The member's sign-in address, only when the identity provider has verified
 * it. `null` means the account has no verified address. A failed lookup throws:
 * a removal must not go ahead without knowing whose invitations to close.
 */
async function signInEmailOf(uid: string): Promise<string | null> {
  ensureAdmin();
  try {
    const record = await getAuth().getUser(uid);
    return record.emailVerified === true && record.email ? record.email : null;
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === 'auth/user-not-found') return null;
    throw err;
  }
}

/** Ends the removed account's sign-ins so it cannot keep refreshing its session. */
async function endMemberSessions(uid: string): Promise<void> {
  ensureAdmin();
  await getAuth().revokeRefreshTokens(uid);
}

const REFUSALS: Record<Exclude<MemberChangeOutcome, 'changed' | 'unchanged'>, { status: number; error: string }> = {
  not_admin: { status: 403, error: 'Administrator permission required' },
  not_found: { status: 404, error: 'Member not found.' },
  self: { status: 409, error: 'You cannot change your own access. Ask another administrator.' },
  billing_owner: {
    status: 409,
    error:
      'This member holds the subscription for the workspace and stays an administrator. Contact support to move the subscription first.',
  },
  protected_role: { status: 409, error: "This member's access cannot be changed here." },
};

function parseTargetUid(body: unknown): string {
  const uid = text((body as { uid?: unknown } | null)?.uid);
  if (!uid || uid.length > 128 || /[/\s]/.test(uid)) throw new HttpError(400, 'A valid member is required.');
  return uid;
}

async function handle(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  store: MemberChangeStore,
  now: () => Date,
  endSessions: (uid: string) => Promise<void>,
  parseAction: (body: unknown) => MemberAction,
  signInEmail: (uid: string) => Promise<string | null>,
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) {
      // A vendor's portal session learns nothing about organization routes.
      throw new HttpError(404, 'Member not found.');
    }
    const targetUid = parseTargetUid(req.body);
    const action = parseAction(req.body);
    // Checked again inside the transaction; this early check keeps anyone but
    // an administrator from causing an identity-provider lookup.
    const actor = await deps.getUser(decoded.uid);
    if (!actor || text(actor.role) !== 'admin' || inviteSeatUnclaimed(actor)) {
      throw new HttpError(403, REFUSALS.not_admin.error);
    }
    let targetSignInEmail: string | null;
    try {
      targetSignInEmail = await signInEmail(targetUid);
    } catch {
      if (action.type === 'remove') {
        // Fail closed: nobody is removed while their invitations cannot be found.
        throw new HttpError(503, 'The member could not be removed right now. Try again in a moment.');
      }
      targetSignInEmail = null;
    }
    const result = await store.apply({
      actorUid: decoded.uid,
      targetUid,
      action,
      at: now().toISOString(),
      targetSignInEmail,
    });
    res.setHeader('Cache-Control', 'no-store');
    if (result.outcome === 'changed') {
      if (action.type === 'remove') {
        await endSessions(targetUid).catch(() => {
          console.warn('[org-members] could not end the removed account sessions');
        });
      }
      console.info('[org-members] member changed', { action: action.type, by: decoded.uid });
      res.json({ changed: true });
      return;
    }
    if (result.outcome === 'unchanged') {
      res.json({ changed: false });
      return;
    }
    const refusal = REFUSALS[result.outcome];
    res.status(refusal.status).json({ error: refusal.error, code: result.outcome });
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[org-members] change failed', err instanceof Error ? err.name : 'error');
    res.status(500).json({ error: 'Could not change the member.' });
  }
}

/** POST /api/org/member-role { uid, role }: an administrator makes a member an administrator, or the reverse. */
export function handleOrgMemberRole(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  store: MemberChangeStore = liveMemberChangeStore(),
  now: () => Date = () => new Date(),
  signInEmail: (uid: string) => Promise<string | null> = signInEmailOf,
): Promise<void> {
  return handle(
    req,
    res,
    deps,
    store,
    now,
    async () => undefined,
    (body) => {
      const role = (body as { role?: unknown } | null)?.role;
      if (role !== 'admin' && role !== 'member') throw new HttpError(400, 'The role must be admin or member.');
      return { type: 'role', role };
    },
    signInEmail,
  );
}

/** POST /api/org/member-remove { uid }: an administrator removes a member from the organization. */
export function handleOrgMemberRemove(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  store: MemberChangeStore = liveMemberChangeStore(),
  now: () => Date = () => new Date(),
  endSessions: (uid: string) => Promise<void> = endMemberSessions,
  signInEmail: (uid: string) => Promise<string | null> = signInEmailOf,
): Promise<void> {
  return handle(req, res, deps, store, now, endSessions, () => ({ type: 'remove' }), signInEmail);
}
