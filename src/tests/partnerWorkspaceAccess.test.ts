import { describe, expect, it, vi } from 'vitest';
import {
  orgMembershipDocId,
  partnerLinkDocId,
  partnerWorkspacesEnabled,
  resolveWorkspaceAccess,
  type OrgMembershipRecord,
  type PartnerLinkRecord,
} from '../../server/lib/partner/workspaceAccess';

const UID = 'staff-1';
const PARTNER = 'partnerOrg';
const CLIENT = 'clientOrg';

const goodMembership: OrgMembershipRecord = {
  uid: UID,
  organizationId: CLIENT,
  partnerOrgId: PARTNER,
  role: 'member',
  status: 'active',
};
const goodLink: PartnerLinkRecord = { partnerOrgId: PARTNER, clientOrgId: CLIENT, status: 'active' };

function resolve(over: {
  requested?: string | null;
  home?: string | null;
  enabled?: boolean;
  membership?: OrgMembershipRecord | null;
  link?: PartnerLinkRecord | null;
  uid?: string;
} = {}) {
  const loadMembership = vi.fn(async () => ('membership' in over ? over.membership : goodMembership));
  const loadPartnerLink = vi.fn(async () => ('link' in over ? over.link : goodLink));
  const result = resolveWorkspaceAccess({
    uid: over.uid ?? UID,
    homeOrganizationId: 'home' in over ? over.home : PARTNER,
    requestedOrganizationId: 'requested' in over ? over.requested : CLIENT,
    enabled: over.enabled ?? true,
    loadMembership,
    loadPartnerLink,
  });
  return { result, loadMembership, loadPartnerLink };
}

describe('partner workspace access', () => {
  it('allows the home organization without reading partner records, switch on or off', async () => {
    for (const enabled of [true, false]) {
      for (const requested of [undefined, null, '', PARTNER]) {
        const r = resolve({ requested, enabled });
        await expect(r.result).resolves.toEqual({ allowed: true, organizationId: PARTNER, via: 'home' });
        expect(r.loadMembership).not.toHaveBeenCalled();
        expect(r.loadPartnerLink).not.toHaveBeenCalled();
      }
    }
  });

  it('refuses a caller with no home organization', async () => {
    for (const home of [null, undefined, '']) {
      await expect(resolve({ home }).result).resolves.toEqual({ allowed: false, reason: 'no_home_organization' });
    }
  });

  it('refuses every other organization while the switch is off, without reading records', async () => {
    const r = resolve({ enabled: false });
    await expect(r.result).resolves.toEqual({ allowed: false, reason: 'partner_workspaces_disabled' });
    expect(r.loadMembership).not.toHaveBeenCalled();
  });

  it('allows an active membership under an active partner link, as member only', async () => {
    const r = resolve();
    await expect(r.result).resolves.toEqual({
      allowed: true, organizationId: CLIENT, via: 'partner', partnerOrgId: PARTNER, role: 'member',
    });
    expect(r.loadMembership).toHaveBeenCalledWith(`${UID}_${CLIENT}`);
    expect(r.loadPartnerLink).toHaveBeenCalledWith(`${PARTNER}_${CLIENT}`);
  });

  it('refuses when there is no membership record', async () => {
    await expect(resolve({ membership: null }).result).resolves.toEqual({ allowed: false, reason: 'no_membership' });
  });

  it.each([
    ['another person', { uid: 'someone-else' }],
    ['another organization', { organizationId: 'otherOrg' }],
    ['another partner', { partnerOrgId: 'otherPartner' }],
    ['an admin role', { role: 'admin' }],
    ['a missing role', { role: undefined }],
  ])('refuses a membership record that names %s', async (_label, patch) => {
    await expect(resolve({ membership: { ...goodMembership, ...patch } }).result)
      .resolves.toEqual({ allowed: false, reason: 'membership_mismatch' });
  });

  it.each(['revoked', 'pending', undefined, true])('refuses membership status %s', async (status) => {
    await expect(resolve({ membership: { ...goodMembership, status } }).result)
      .resolves.toEqual({ allowed: false, reason: 'membership_inactive' });
  });

  it('refuses when the client has not accepted, or has removed, the partner', async () => {
    await expect(resolve({ link: null }).result).resolves.toEqual({ allowed: false, reason: 'no_partner_link' });
    await expect(resolve({ link: { ...goodLink, status: 'revoked' } }).result)
      .resolves.toEqual({ allowed: false, reason: 'partner_link_inactive' });
    await expect(resolve({ link: { ...goodLink, clientOrgId: 'otherOrg' } }).result)
      .resolves.toEqual({ allowed: false, reason: 'partner_link_mismatch' });
    await expect(resolve({ link: { ...goodLink, partnerOrgId: 'otherPartner' } }).result)
      .resolves.toEqual({ allowed: false, reason: 'partner_link_mismatch' });
  });

  it('refuses ids that could collide or escape the document path', async () => {
    for (const requested of ['a_b', 'a/b', '../x', ' ', 'x'.repeat(129)]) {
      const r = resolve({ requested });
      await expect(r.result).resolves.toEqual({ allowed: false, reason: 'invalid_organization' });
      expect(r.loadMembership).not.toHaveBeenCalled();
    }
    await expect(resolve({ uid: 'u_1' }).result).resolves.toEqual({ allowed: false, reason: 'invalid_organization' });
  });

  it('never allows when a record cannot be read: the promise rejects', async () => {
    const boom = async () => { throw new Error('firestore unavailable'); };
    await expect(resolveWorkspaceAccess({
      uid: UID, homeOrganizationId: PARTNER, requestedOrganizationId: CLIENT, enabled: true,
      loadMembership: boom, loadPartnerLink: async () => goodLink,
    })).rejects.toThrow('firestore unavailable');
    await expect(resolveWorkspaceAccess({
      uid: UID, homeOrganizationId: PARTNER, requestedOrganizationId: CLIENT, enabled: true,
      loadMembership: async () => goodMembership, loadPartnerLink: boom,
    })).rejects.toThrow('firestore unavailable');
  });

  it('builds document ids only from safe parts', () => {
    expect(orgMembershipDocId('u1', 'o1')).toBe('u1_o1');
    expect(partnerLinkDocId('p1', 'c1')).toBe('p1_c1');
    expect(() => orgMembershipDocId('u_1', 'o1')).toThrow();
    expect(() => partnerLinkDocId('p1', 'c/1')).toThrow();
    expect(() => partnerLinkDocId('same', 'same')).toThrow();
  });

  it('server switch is on only for "true"', () => {
    expect(partnerWorkspacesEnabled({})).toBe(false);
    expect(partnerWorkspacesEnabled({ PARTNER_WORKSPACES_ENABLED: '1' })).toBe(false);
    expect(partnerWorkspacesEnabled({ PARTNER_WORKSPACES_ENABLED: 'false' })).toBe(false);
    expect(partnerWorkspacesEnabled({ PARTNER_WORKSPACES_ENABLED: ' TRUE ' })).toBe(true);
  });
});
