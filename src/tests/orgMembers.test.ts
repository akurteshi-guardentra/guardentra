// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  decideMemberChange,
  handleOrgMemberRemove,
  handleOrgMemberRole,
  type MemberAction,
  type MemberChangeStore,
} from '../../server/lib/orgMembers';

const admin = { organizationId: 'org-a', role: 'admin' };
const member = { organizationId: 'org-a', role: 'member', email: 'm@example.test' };
const decide = (over: Partial<Parameters<typeof decideMemberChange>[0]> = {}) =>
  decideMemberChange({ actorUid: 'a1', actor: admin, targetUid: 'm1', target: member, action: { type: 'remove' }, ...over });

describe('who may remove a member or change a role', () => {
  it('an administrator may remove a member or change the role', () => {
    expect(decide()).toBe('changed');
    expect(decide({ action: { type: 'role', role: 'admin' } })).toBe('changed');
    expect(decide({ action: { type: 'role', role: 'member' } })).toBe('unchanged');
    expect(decide({ target: { ...admin }, action: { type: 'role', role: 'member' } })).toBe('changed');
  });

  it('nobody else may', () => {
    for (const actor of [
      null,
      { organizationId: 'org-a', role: 'member' },
      { organizationId: 'org-a', role: 'viewer' },
      { organizationId: 'org-a' },
      { organizationId: '', role: 'admin' },
      { role: 'admin' },
      { organizationId: 'org-a', role: 'admin', seatCountApplied: false },
      { organizationId: 'org-a', role: 'Admin' },
    ]) {
      expect(decide({ actor }), JSON.stringify(actor)).toBe('not_admin');
    }
  });

  it('a member of another organization looks exactly like a missing one', () => {
    expect(decide({ target: null })).toBe('not_found');
    expect(decide({ target: { ...member, organizationId: 'org-b' } })).toBe('not_found');
    expect(decide({ target: { role: 'member' } })).toBe('not_found');
  });

  it('nobody changes their own access', () => {
    for (const action of [{ type: 'remove' }, { type: 'role', role: 'member' }, { type: 'role', role: 'admin' }] as MemberAction[]) {
      expect(decide({ targetUid: 'a1', target: admin, action })).toBe('self');
    }
  });

  it('the profile that holds the subscription is not removed, and unknown roles are left alone', () => {
    expect(decide({ target: { ...admin, stripeCustomerId: 'cus_1' } })).toBe('billing_owner');
    expect(decide({ target: { ...member, stripeSubscriptionId: 'sub_1' } })).toBe('billing_owner');
    expect(decide({ target: { ...admin, stripeCustomerId: 'cus_1' }, action: { type: 'role', role: 'member' } })).toBe('billing_owner');
    expect(decide({ target: { ...member, stripeCustomerId: 'cus_1' }, action: { type: 'role', role: 'admin' } })).toBe('changed');
    expect(decide({ target: { organizationId: 'org-a', role: 'owner' } })).toBe('protected_role');
    expect(decide({ target: { organizationId: 'org-a' } })).toBe('protected_role');
  });
});

function call(
  handler: typeof handleOrgMemberRole | typeof handleOrgMemberRemove,
  body: unknown,
  opts: {
    token?: Record<string, unknown> | null;
    outcome?: string;
    endSessions?: (uid: string) => Promise<void>;
    actor?: Record<string, unknown> | null;
    signInEmail?: (uid: string) => Promise<string | null>;
  } = {},
) {
  const apply = vi.fn(async () => ({ outcome: opts.outcome ?? 'changed' }));
  const store = { apply } as unknown as MemberChangeStore;
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    setHeader: vi.fn(),
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; return this; },
  };
  const req = { headers: opts.token === null ? {} : { authorization: 'Bearer t' }, body } as unknown as Request;
  const signInEmail = vi.fn(opts.signInEmail ?? (async () => 'signin@example.test'));
  const deps = {
    getUser: async () => (opts.actor === undefined ? { organizationId: 'org-a', role: 'admin' } : opts.actor),
    verifyIdToken: async () => {
      if (opts.token === undefined) return { uid: 'a1' };
      return opts.token as never;
    },
  };
  const endSessions = opts.endSessions ?? vi.fn(async () => undefined);
  const done =
    handler === handleOrgMemberRemove
      ? handleOrgMemberRemove(req, res as unknown as Response, deps as never, store, () => new Date('2026-12-20T12:00:00Z'), endSessions, signInEmail)
      : handleOrgMemberRole(req, res as unknown as Response, deps as never, store, () => new Date('2026-12-20T12:00:00Z'), signInEmail);
  return done.then(() => ({ res, apply, endSessions, signInEmail }));
}

describe('POST /api/org/member-role and /member-remove', () => {
  it('needs a sign-in, and a vendor portal session is told nothing', async () => {
    const anon = await call(handleOrgMemberRemove, { uid: 'm1' }, { token: null });
    expect(anon.res.statusCode).toBe(401);
    expect(anon.apply).not.toHaveBeenCalled();
    for (const handler of [handleOrgMemberRemove, handleOrgMemberRole]) {
      const portal = await call(handler, { uid: 'm1', role: 'admin' }, { token: { uid: 'p1', portalAssessmentId: 'x' } });
      expect(portal.res.statusCode).toBe(404);
      expect(portal.apply).not.toHaveBeenCalled();
    }
  });

  it('refuses malformed requests before touching anything', async () => {
    for (const body of [{}, { uid: '' }, { uid: 'a/b' }, { uid: 'a b' }, { uid: 'x'.repeat(129) }, null]) {
      const r = await call(handleOrgMemberRemove, body);
      expect(r.res.statusCode).toBe(400);
      expect(r.apply).not.toHaveBeenCalled();
    }
    for (const role of ['owner', 'viewer', '', undefined, 'ADMIN', ['admin']]) {
      const r = await call(handleOrgMemberRole, { uid: 'm1', role });
      expect(r.res.statusCode).toBe(400);
      expect(r.apply).not.toHaveBeenCalled();
    }
  });

  it('acts as the signed-in person, never as someone named in the request', async () => {
    const r = await call(handleOrgMemberRole, { uid: 'm1', role: 'admin', actorUid: 'someone-else', organizationId: 'org-b' });
    expect(r.apply).toHaveBeenCalledWith({
      actorUid: 'a1',
      targetUid: 'm1',
      action: { type: 'role', role: 'admin' },
      at: '2026-12-20T12:00:00.000Z',
      targetSignInEmail: 'signin@example.test',
    });
    expect(r.res.body).toEqual({ changed: true });
  });

  it('ends the removed account sign-ins, and only after a real removal', async () => {
    const removed = await call(handleOrgMemberRemove, { uid: 'm1' });
    expect(removed.endSessions).toHaveBeenCalledWith('m1');
    expect(removed.res.body).toEqual({ changed: true });
    for (const outcome of ['not_admin', 'not_found', 'self', 'billing_owner', 'protected_role']) {
      const r = await call(handleOrgMemberRemove, { uid: 'm1' }, { outcome });
      expect(r.endSessions).not.toHaveBeenCalled();
      expect(r.res.statusCode).toBeGreaterThanOrEqual(403);
    }
    const role = await call(handleOrgMemberRole, { uid: 'm1', role: 'member' });
    expect(role.endSessions).not.toHaveBeenCalled();
  });

  it('a removal still succeeds when ending the sign-ins fails', async () => {
    const r = await call(handleOrgMemberRemove, { uid: 'm1' }, { endSessions: async () => { throw new Error('x'); } });
    expect(r.res.statusCode).toBe(200);
    expect(r.res.body).toEqual({ changed: true });
  });

  it('maps each refusal to its status', async () => {
    const expected: Record<string, number> = { not_admin: 403, not_found: 404, self: 409, billing_owner: 409, protected_role: 409 };
    for (const [outcome, status] of Object.entries(expected)) {
      const r = await call(handleOrgMemberRole, { uid: 'm1', role: 'admin' }, { outcome });
      expect(r.res.statusCode, outcome).toBe(status);
    }
    expect((await call(handleOrgMemberRole, { uid: 'm1', role: 'admin' }, { outcome: 'unchanged' })).res.body).toEqual({ changed: false });
  });

  it('only an administrator causes a lookup of the member, and a non-administrator is refused first', async () => {
    for (const actor of [null, { organizationId: 'org-a', role: 'member' }, { organizationId: 'org-a', role: 'admin', seatCountApplied: false }]) {
      for (const handler of [handleOrgMemberRemove, handleOrgMemberRole]) {
        const r = await call(handler, { uid: 'm1', role: 'admin' }, { actor });
        expect(r.res.statusCode).toBe(403);
        expect(r.signInEmail).not.toHaveBeenCalled();
        expect(r.apply).not.toHaveBeenCalled();
      }
    }
  });

  it('removes nobody when the member lookup fails; a role change goes on without the address', async () => {
    const failing = async () => { throw new Error('unavailable'); };
    const removal = await call(handleOrgMemberRemove, { uid: 'm1' }, { signInEmail: failing });
    expect(removal.res.statusCode).toBe(503);
    expect(removal.apply).not.toHaveBeenCalled();
    expect(removal.endSessions).not.toHaveBeenCalled();
    const role = await call(handleOrgMemberRole, { uid: 'm1', role: 'admin' }, { signInEmail: failing });
    expect(role.res.statusCode).toBe(200);
    expect(role.apply).toHaveBeenCalledWith(expect.objectContaining({ targetSignInEmail: null }));
  });
});
