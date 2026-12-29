// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  handleOrgMemberInvite,
  handleOrgMemberInviteRevoke,
  inviteAdminOrganization,
  normalizeInviteEmail,
  seatAvailable,
  type OrgInviteStore,
} from '../../server/lib/orgInvites';

function mockRes() {
  const res: any = { statusCode: 200, body: undefined, headers: {} as Record<string, string> };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; return res; };
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  return res as Response & { statusCode: number; body: any; headers: Record<string, string> };
}
const req = (body: unknown, authorization: string | null = 'Bearer t') =>
  ({ headers: authorization ? { authorization } : {}, body }) as unknown as Request;
const now = () => new Date('2026-12-23T12:00:00.000Z');

function setup(opts: { token?: Record<string, unknown>; create?: any; revoke?: any } = {}) {
  const store: OrgInviteStore = {
    create: vi.fn(async () => opts.create ?? { outcome: 'created', inviteId: 'inv_1', organizationId: 'org-a' }),
    revoke: vi.fn(async () => opts.revoke ?? { outcome: 'revoked', organizationId: 'org-a' }),
  };
  const deps = {
    verifyIdToken: vi.fn(async () => ({ uid: 'a1', email: 'Admin@Example.test', ...(opts.token || {}) }) as any),
    getUser: vi.fn(async () => ({ organizationId: 'org-a', role: 'admin' })),
  };
  return { store, deps };
}

describe('#436 B4: who may invite, and the seat check', () => {
  it('only a seated administrator of an organization', () => {
    expect(inviteAdminOrganization({ organizationId: 'org-a', role: 'admin' })).toBe('org-a');
    for (const actor of [
      null,
      undefined,
      { organizationId: 'org-a', role: 'member' },
      { organizationId: 'org-a', role: 'Admin' },
      { organizationId: 'org-a' },
      { organizationId: ' ', role: 'admin' },
      { role: 'admin' },
      { organizationId: 'org-a', role: 'admin', seatCountApplied: false },
    ]) {
      expect(inviteAdminOrganization(actor as any), JSON.stringify(actor)).toBeNull();
    }
  });

  it('uses the same numbers and defaults as the rules', () => {
    expect(seatAvailable({ seatCount: 2, seatCap: 3 })).toBe(true);
    expect(seatAvailable({ seatCount: 3, seatCap: 3 })).toBe(false);
    expect(seatAvailable({ seatCount: 4, seatCap: 3 })).toBe(false);
    expect(seatAvailable({})).toBe(true); // 1 of 3
    expect(seatAvailable(null)).toBe(true);
    expect(seatAvailable({ seatCount: 3 })).toBe(false);
    expect(seatAvailable({ seatCount: 9, seatCap: 10 })).toBe(true);
    // An open invitation holds a seat.
    expect(seatAvailable({ seatCount: 1, seatCap: 3 }, 1)).toBe(true);
    expect(seatAvailable({ seatCount: 1, seatCap: 3 }, 2)).toBe(false);
    expect(seatAvailable({ seatCount: 2, seatCap: 3 }, 1)).toBe(false);
    expect(seatAvailable({}, 2)).toBe(false);
    expect(seatAvailable({ seatCount: 2, seatCap: 3 }, -4)).toBe(true);
  });

  it('stores addresses lower-case and refuses what is not an address', () => {
    expect(normalizeInviteEmail('  New.Person@Example.TEST ')).toBe('new.person@example.test');
    for (const bad of ['', 'nobody', 'a@b', 'a b@c.de', `${'x'.repeat(250)}@e.te`, 7, null, undefined, {}]) {
      expect(normalizeInviteEmail(bad), String(bad)).toBeNull();
    }
  });
});

describe('#436 B4: POST /api/org/member-invite', () => {
  it('saves the invitation with the caller as inviter and returns its id', async () => {
    const { store, deps } = setup();
    const res = mockRes();
    await handleOrgMemberInvite(req({ email: ' New@Example.test ', role: 'member' }), res, deps, store, now);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ inviteId: 'inv_1', created: true });
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(store.create).toHaveBeenCalledWith({
      actorUid: 'a1',
      actorEmail: 'admin@example.test',
      email: 'new@example.test',
      role: 'member',
      at: '2026-12-23T12:00:00.000Z',
    });
  });

  it('takes nothing about the organization or the inviter from the request body', async () => {
    const { store, deps } = setup();
    await handleOrgMemberInvite(
      req({ email: 'new@example.test', role: 'admin', organizationId: 'org-b', invitedByEmail: 'boss@example.test', status: 'accepted' }),
      mockRes(),
      deps,
      store,
      now,
    );
    const input = (store.create as any).mock.calls[0][0];
    expect(Object.keys(input).sort()).toEqual(['actorEmail', 'actorUid', 'at', 'email', 'role']);
    expect(input.actorEmail).toBe('admin@example.test');
  });

  it('returns the open invitation instead of making a second one', async () => {
    const { store, deps } = setup({ create: { outcome: 'already_pending', inviteId: 'inv_0', organizationId: 'org-a', role: 'member' } });
    const res = mockRes();
    await handleOrgMemberInvite(req({ email: 'new@example.test', role: 'member' }), res, deps, store, now);
    expect(res.body).toEqual({ inviteId: 'inv_0', created: false });
  });

  it('does not pretend a new role was applied to an open invitation', async () => {
    const { store, deps } = setup({ create: { outcome: 'already_pending', inviteId: 'inv_0', organizationId: 'org-a', role: 'member' } });
    const res = mockRes();
    await handleOrgMemberInvite(req({ email: 'new@example.test', role: 'admin' }), res, deps, store, now);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('pending_other_role');
    expect(res.body.error).toContain('as a member');
    expect(res.body.inviteId).toBeUndefined();
  });

  it('refuses anyone who is not an administrator', async () => {
    const { store, deps } = setup({ create: { outcome: 'not_admin' } });
    const res = mockRes();
    await handleOrgMemberInvite(req({ email: 'new@example.test', role: 'member' }), res, deps, store, now);
    expect(res.statusCode).toBe(403);
    expect(res.body.inviteId).toBeUndefined();
  });

  it('refuses when every seat is in use', async () => {
    const { store, deps } = setup({ create: { outcome: 'no_seat' } });
    const res = mockRes();
    await handleOrgMemberInvite(req({ email: 'new@example.test', role: 'member' }), res, deps, store, now);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('no_seat');
  });

  it('refuses a bad address or a role outside admin and member before touching the store', async () => {
    for (const body of [
      { email: 'nobody', role: 'member' },
      { role: 'member' },
      { email: 'new@example.test', role: 'owner' },
      { email: 'new@example.test', role: 'super_admin' },
      { email: 'new@example.test' },
      null,
    ]) {
      const { store, deps } = setup();
      const res = mockRes();
      await handleOrgMemberInvite(req(body), res, deps, store, now);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(store.create).not.toHaveBeenCalled();
    }
  });

  it('refuses a request without a sign-in and a vendor portal session', async () => {
    const a = setup();
    const resA = mockRes();
    await handleOrgMemberInvite(req({ email: 'new@example.test', role: 'member' }, null), resA, a.deps, a.store, now);
    expect(resA.statusCode).toBe(401);
    expect(a.store.create).not.toHaveBeenCalled();

    const b = setup({ token: { portalAssessmentId: 'asm_1' } });
    const resB = mockRes();
    await handleOrgMemberInvite(req({ email: 'new@example.test', role: 'member' }), resB, b.deps, b.store, now);
    expect(resB.statusCode).toBe(404);
    expect(b.store.create).not.toHaveBeenCalled();
  });

  it('answers a store failure with a plain error and no detail', async () => {
    const { store, deps } = setup();
    (store.create as any).mockRejectedValueOnce(new Error('secret internal detail'));
    const res = mockRes();
    await handleOrgMemberInvite(req({ email: 'new@example.test', role: 'member' }), res, deps, store, now);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret');
  });
});

describe('#436 B4: POST /api/org/member-invite-revoke', () => {
  it('withdraws an open invitation', async () => {
    const { store, deps } = setup();
    const res = mockRes();
    await handleOrgMemberInviteRevoke(req({ inviteId: 'inv_1' }), res, deps, store, now);
    expect(res.body).toEqual({ revoked: true });
    expect(store.revoke).toHaveBeenCalledWith({ actorUid: 'a1', inviteId: 'inv_1', at: '2026-12-23T12:00:00.000Z' });
  });

  it('maps each refusal', async () => {
    for (const [outcome, status] of [['not_admin', 403], ['not_found', 404], ['closed', 409]] as const) {
      const { store, deps } = setup({ revoke: { outcome } });
      const res = mockRes();
      await handleOrgMemberInviteRevoke(req({ inviteId: 'inv_1' }), res, deps, store, now);
      expect(res.statusCode, outcome).toBe(status);
      expect(res.body.code).toBe(outcome);
    }
    const { store, deps } = setup({ revoke: { outcome: 'unchanged' } });
    const res = mockRes();
    await handleOrgMemberInviteRevoke(req({ inviteId: 'inv_1' }), res, deps, store, now);
    expect(res.body).toEqual({ revoked: false });
  });

  it('refuses a malformed id and a vendor portal session before touching the store', async () => {
    for (const inviteId of ['', 'a/b', 'a b', '.', '..', '__reserved__', 'a.b', 'x'.repeat(129), 5, undefined]) {
      const { store, deps } = setup();
      const res = mockRes();
      await handleOrgMemberInviteRevoke(req({ inviteId }), res, deps, store, now);
      expect(res.statusCode, String(inviteId)).toBe(400);
      expect(store.revoke).not.toHaveBeenCalled();
    }
    const { store, deps } = setup({ token: { portalAssessmentId: 'asm_1' } });
    const res = mockRes();
    await handleOrgMemberInviteRevoke(req({ inviteId: 'inv_1' }), res, deps, store, now);
    expect(res.statusCode).toBe(404);
    expect(store.revoke).not.toHaveBeenCalled();
  });
});
