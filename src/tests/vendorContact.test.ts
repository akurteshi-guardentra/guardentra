// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  handleOrgVendorContact,
  parseVendorContactInput,
  VendorContactError,
  type VendorContactDeps,
} from '../../server/lib/vendorContact';

const good = { vendorId: 'v1', primaryContactEmail: ' New.Person@Vendor.test ', primaryContactName: '  New   Person ' };

describe('change vendor contact: input', () => {
  it('normalizes the email and the name', () => {
    expect(parseVendorContactInput(good)).toEqual({
      vendorId: 'v1',
      primaryContactEmail: 'new.person@vendor.test',
      primaryContactName: 'New Person',
    });
  });
  it.each([
    ['no vendor', { ...good, vendorId: '' }],
    ['a path as vendor id', { ...good, vendorId: 'a/b' }],
    ['no email', { ...good, primaryContactEmail: '' }],
    ['not an email', { ...good, primaryContactEmail: 'someone' }],
    ['two addresses', { ...good, primaryContactEmail: 'a@b.test, c@d.test' }],
    ['a look-alike letter in the domain', { ...good, primaryContactEmail: 'a@vend\u043er.test' }],
    ['a look-alike letter before the @', { ...good, primaryContactEmail: 'j\u0430ne@vendor.test' }],
    ['a line break in the address', { ...good, primaryContactEmail: 'a@b.test\nbcc:x@y.test' }],
    ['an address that is too long', { ...good, primaryContactEmail: `${'a'.repeat(250)}@b.test` }],
    ['a name that is too long', { ...good, primaryContactName: 'x'.repeat(121) }],
    ['a body that is not an object', 'x'],
  ])('refuses %s', (_label, body) => {
    expect(() => parseVendorContactInput(body)).toThrow(VendorContactError);
  });
  it.each(['a,b@vendor.test', 'a@.vendor.test', 'a@vendor..test', 'a@-vendor.test', '<a>@vendor.test', 'a;b@vendor.test', '.a@vendor.test', 'a..b@vendor.test'])(
    'refuses an address the mail service could not deliver to: %s',
    (email) => {
      expect(() => parseVendorContactInput({ ...good, primaryContactEmail: email })).toThrow(VendorContactError);
    },
  );

  it.each(["first.o'last+tag@mail.vendor.co.uk", 'a_b-c@xn--bcher-kva.example', 'x@vendor.xn--p1ai', 'ops@sub-domain.vendor.io'])(
    'accepts a common valid address: %s',
    (email) => {
      expect(parseVendorContactInput({ ...good, primaryContactEmail: email }).primaryContactEmail).toBe(email.toLowerCase());
    },
  );

  it('removes control characters from the name', () => {
    expect(parseVendorContactInput({ ...good, primaryContactName: 'Jane\r\nDoe\u0000' }).primaryContactName).toBe('Jane Doe');
  });
});

function setup(user: Record<string, unknown> | null, token: Record<string, unknown> = { uid: 'u1' }) {
  const changeContact = vi.fn(async (args: { contact: { vendorId: string; primaryContactEmail: string; primaryContactName: string } }) => ({
    ...args.contact,
    changed: true,
  }));
  const deps = {
    verifyIdToken: vi.fn(async (t: string) => {
      if (t !== 'ok') throw new Error('bad');
      return token;
    }),
    getUser: vi.fn(async () => user),
    changeContact,
  } as unknown as VendorContactDeps;
  const call = async (body: unknown, headers: Record<string, string> = { authorization: 'Bearer ok' }) => {
    const res = {
      statusCode: 200,
      body: undefined as unknown,
      setHeader: vi.fn(),
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.body = payload;
        return this;
      },
    };
    await handleOrgVendorContact({ headers, body } as never, res as never, deps);
    return res;
  };
  return { call, changeContact };
}

const admin = { organizationId: 'org1', role: 'admin' };

describe('change vendor contact: who may', () => {
  it('an administrator changes the contact in their own organization', async () => {
    const { call, changeContact } = setup(admin);
    const res = await call(good);
    expect(res.statusCode).toBe(200);
    expect(changeContact).toHaveBeenCalledWith({
      organizationId: 'org1',
      actorId: 'u1',
      contact: { vendorId: 'v1', primaryContactEmail: 'new.person@vendor.test', primaryContactName: 'New Person' },
    });
  });
  it('the organization always comes from the profile, never from the request', async () => {
    const { call, changeContact } = setup(admin);
    await call({ ...good, organizationId: 'org2' });
    expect(changeContact.mock.calls[0][0]).toMatchObject({ organizationId: 'org1' });
  });
  it.each([
    ['no token', admin, {}, {}, 401],
    ['a bad token', admin, { authorization: 'Bearer nope' }, {}, 401],
    ['a team member', { organizationId: 'org1', role: 'member' }, undefined, {}, 403],
    ['a profile with no role', { organizationId: 'org1' }, undefined, {}, 403],
    ['someone with no profile', null, undefined, {}, 403],
    ['someone with no organization', { role: 'admin' }, undefined, {}, 403],
    ['an invited administrator who has not claimed the seat', { ...admin, seatCountApplied: false }, undefined, {}, 403],
    ['a vendor portal session', admin, undefined, { uid: 'p', portalAssessmentId: 'a1' }, 403],
  ])('refuses %s', async (_label, user, headers, token, status) => {
    const { call, changeContact } = setup(user as never, { uid: 'u1', ...(token as object) });
    const res = await call(good, headers as never);
    expect(res.statusCode).toBe(status);
    expect(changeContact).not.toHaveBeenCalled();
  });
  it('refuses an administrator acting in another workspace (partner staff)', async () => {
    const { call, changeContact } = setup(admin);
    const res = await call(good, { authorization: 'Bearer ok', 'x-guardentra-workspace': 'client-org' });
    expect(res.statusCode).toBe(403);
    expect(changeContact).not.toHaveBeenCalled();
  });
  it('accepts the workspace header when it names the home organization', async () => {
    const { call } = setup(admin);
    expect((await call(good, { authorization: 'Bearer ok', 'x-guardentra-workspace': 'org1' })).statusCode).toBe(200);
  });
  it('answers 400 for a bad address and 500 without detail for an unexpected failure', async () => {
    const { call, changeContact } = setup(admin);
    expect((await call({ ...good, primaryContactEmail: 'x' })).statusCode).toBe(400);
    changeContact.mockRejectedValueOnce(new Error('database detail'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await call(good);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('database detail');
  });
});
