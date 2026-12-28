// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { inOrganizationTurn, isWriteConflict } from '../../server/lib/organizationTurn';
import { handleOrgVendorArchive, handleOrgVendorCreate } from '../../server/lib/vendorMutation';

const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));

describe('writes to one organization take turns', () => {
  it('never runs two for the same organization at once, in the order they came', async () => {
    let running = 0;
    const done: number[] = [];
    await Promise.all(Array.from({ length: 20 }, (_, i) => inOrganizationTurn('org-a', async () => {
      running += 1;
      expect(running).toBe(1);
      await tick();
      running -= 1;
      done.push(i);
    })));
    expect(done).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it('does not hold up another organization', async () => {
    let release!: () => void;
    const slow = inOrganizationTurn('org-a', () => new Promise<void>((r) => { release = r; }));
    await expect(inOrganizationTurn('org-b', async () => 'b')).resolves.toBe('b');
    release();
    await slow;
  });

  it('goes on after a failure and passes the failure to its own caller only', async () => {
    const failed = inOrganizationTurn('org-a', async () => { throw new Error('cap reached'); });
    const next = inOrganizationTurn('org-a', async () => 'ok');
    await expect(failed).rejects.toThrow('cap reached');
    await expect(next).resolves.toBe('ok');
  });

  it('stops waiting for a write that hangs', async () => {
    void inOrganizationTurn('org-hang', () => new Promise<void>(() => {}));
    await expect(inOrganizationTurn('org-hang', async () => 'ok', 10)).resolves.toBe('ok');
  });
});

describe('a clash that is left over', () => {
  const conflict = Object.assign(new Error('10 ABORTED'), { code: 10 });
  const run = async (handler: typeof handleOrgVendorCreate, body: unknown) => {
    const res: any = { statusCode: 200, status(n: number) { this.statusCode = n; return this; }, json(b: unknown) { this.body = b; } };
    await handler({ headers: { authorization: 'Bearer t' }, body } as any, res, {
      verifyIdToken: async () => ({ uid: 'u1' }) as any,
      getUser: async () => ({ organizationId: 'org-a', role: 'admin' }),
      createVendor: async () => { throw conflict; },
      archiveVendor: async () => { throw conflict; },
    });
    return res;
  };
  it('asks for another try instead of reporting a fault', async () => {
    expect(isWriteConflict(conflict)).toBe(true);
    expect(isWriteConflict(new Error('other'))).toBe(false);
    for (const res of [
      await run(handleOrgVendorCreate, { name: 'Acme', category: 'SaaS', criticality: 'High' }),
      await run(handleOrgVendorArchive, { vendorId: 'v1' }),
    ]) {
      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('vendor_busy');
    }
  });
});
