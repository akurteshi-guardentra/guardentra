// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  acsUrlFor,
  decideSsoComplete,
  domainRecordValue,
  emailDomain,
  isSsoProviderId,
  newDomainToken,
  newProviderId,
  normalizeDomain,
  parseDomainInput,
  parseProviderInput,
  planIncludesSso,
  spEntityIdFor,
  ssoDisplayName,
  ssoEnabled,
  txtRecordsProveDomain,
  type SsoDomainRecord,
} from '../../server/lib/sso/ssoPolicy';
import { TEST_EXPIRED_CERTIFICATE, TEST_IDP_CERTIFICATE } from './fixtures/ssoCertificates';

const status = (fn: () => unknown) => {
  try {
    fn();
    return 200;
  } catch (err) {
    return (err as { status?: number }).status;
  }
};

describe('issue 532: the switch and the plan', () => {
  it('is on only for the exact text "true"', () => {
    expect(ssoEnabled({ SSO_ENABLED: 'true' })).toBe(true);
    for (const value of [undefined, '', '1', 'TRUE', 'yes', ' true']) {
      expect(ssoEnabled({ SSO_ENABLED: value }), String(value)).toBe(false);
    }
  });

  it('is included only for a paying Enterprise workspace', () => {
    expect(planIncludesSso({ planId: 'enterprise', subscriptionStatus: 'active' })).toBe(true);
    expect(planIncludesSso({ planId: 'enterprise', subscriptionStatus: 'trialing' })).toBe(true);
    for (const org of [
      null,
      {},
      { planId: 'enterprise' },
      { planId: 'enterprise', subscriptionStatus: 'none' },
      { planId: 'enterprise', subscriptionStatus: 'canceled' },
      { planId: 'business', subscriptionStatus: 'active' },
      { planId: 'starter', subscriptionStatus: 'active' },
      { planId: 'gov', subscriptionStatus: 'active' },
      { planId: ['enterprise'], subscriptionStatus: 'active' },
    ]) {
      expect(planIncludesSso(org as Record<string, unknown> | null), JSON.stringify(org)).toBe(false);
    }
  });
});

describe('issue 532: domains', () => {
  it('accepts a plain host name and lower-cases it', () => {
    expect(normalizeDomain(' Example.COM. ')).toBe('example.com');
    expect(normalizeDomain('mail.sub-domain.example.co.uk')).toBe('mail.sub-domain.example.co.uk');
    expect(normalizeDomain('xn--bcher-kva.example')).toBe('xn--bcher-kva.example');
  });

  it('refuses anything that is not a host name', () => {
    for (const raw of [
      '', 'example', 'localhost', 'exa mple.com', 'example..com', '-a.com', 'a-.com', 'a.com/x', 'a.com:443',
      'https://a.com', 'user@a.com', '*.a.com', '10.0.0.1', 'a_b.com', `${'a'.repeat(64)}.com`,
      `${'a.'.repeat(130)}com`, 5, null, undefined, {}, '../etc', 'a.com\nb.com',
    ]) {
      expect(normalizeDomain(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it('refuses public email services when a domain is typed', () => {
    expect(parseDomainInput('Acme.example')).toBe('acme.example');
    for (const raw of ['gmail.com', 'Outlook.com', 'gmx.at', 'not a domain']) {
      expect(status(() => parseDomainInput(raw)), raw).toBe(400);
    }
  });

  it('reads the domain of a plain address only', () => {
    expect(emailDomain('Dana@Acme.Example')).toBe('acme.example');
    for (const raw of ['', 'dana', '@acme.example', 'a@b@acme.example', 'dana@', 'dana @acme.example', 'dana@acme', null, 7]) {
      expect(emailDomain(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it('is proven only by the exact record, also when DNS hands it over in pieces', () => {
    const token = newDomainToken();
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    const value = domainRecordValue(token);
    expect(txtRecordsProveDomain([['v=spf1 -all'], [value]], token)).toBe(true);
    expect(txtRecordsProveDomain([[value.slice(0, 20), value.slice(20)]], token)).toBe(true);
    expect(txtRecordsProveDomain([[`${value}x`]], token)).toBe(false);
    expect(txtRecordsProveDomain([[`x${value}`]], token)).toBe(false);
    expect(txtRecordsProveDomain([[domainRecordValue(newDomainToken())]], token)).toBe(false);
    expect(txtRecordsProveDomain([], token)).toBe(false);
    expect(txtRecordsProveDomain([[domainRecordValue('')]], '')).toBe(false);
  });
});

describe('issue 532: provider entries', () => {
  it('makes ids that say nothing about the workspace and recognises only its own', () => {
    const id = newProviderId();
    expect(id).toMatch(/^saml\.ge-[0-9a-f]{16}$/);
    expect(isSsoProviderId(id)).toBe(true);
    expect(newProviderId()).not.toBe(id);
    for (const other of ['password', 'google.com', 'saml.other', 'oidc.ge-0123456789abcdef', 'saml.ge-0123', `${id}x`, null, 5]) {
      expect(isSsoProviderId(other), String(other)).toBe(false);
    }
  });

  it('builds our two values for the customer', () => {
    expect(spEntityIdFor('saml.ge-0123456789abcdef', 'https://guardentra.com/app')).toBe('https://guardentra.com/sso/ge-0123456789abcdef');
    expect(spEntityIdFor('saml.ge-0123456789abcdef', undefined)).toBe('https://guardentra.com/sso/ge-0123456789abcdef');
    expect(spEntityIdFor('saml.ge-0123456789abcdef', 'not a url')).toBe('https://guardentra.com/sso/ge-0123456789abcdef');
    expect(acsUrlFor({ GOOGLE_CLOUD_PROJECT: 'guardentra-staging' })).toBe('https://guardentra-staging.firebaseapp.com/__/auth/handler');
    expect(acsUrlFor({ GCLOUD_PROJECT: 'p1', SSO_AUTH_DOMAIN: 'auth.example.test' })).toBe('https://auth.example.test/__/auth/handler');
    expect(acsUrlFor({})).toBeNull();
    expect(acsUrlFor({ SSO_AUTH_DOMAIN: 'evil.test/x?' })).toBeNull();
  });

  const good = { idpEntityId: 'https://idp.example.test/entity', ssoUrl: 'https://idp.example.test/sso', certificate: TEST_IDP_CERTIFICATE };

  it('accepts entity id, https sign-in address and a current certificate', () => {
    const parsed = parseProviderInput(good, new Date('2027-01-10T00:00:00Z'));
    expect(parsed.idpEntityId).toBe(good.idpEntityId);
    expect(parsed.ssoUrl).toBe('https://idp.example.test/sso');
    expect(parsed.certificates).toHaveLength(1);
    expect(parsed.certificates[0]).toContain('BEGIN CERTIFICATE');
    expect(parsed.summaries[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(Date.parse(parsed.summaries[0].expiresAt)).toBeGreaterThan(Date.parse('2030-01-01'));
    // Two certificates, for the time a provider changes its certificate.
    expect(parseProviderInput({ ...good, certificate: `${TEST_IDP_CERTIFICATE}\n${TEST_IDP_CERTIFICATE}` }).certificates).toHaveLength(2);
  });

  it('refuses everything else', () => {
    const now = new Date('2027-01-10T00:00:00Z');
    for (const body of [
      null,
      [],
      'x',
      {},
      { ...good, idpEntityId: '' },
      { ...good, idpEntityId: 'has space' },
      { ...good, idpEntityId: 'x'.repeat(513) },
      { ...good, ssoUrl: 'http://idp.example.test/sso' },
      { ...good, ssoUrl: 'javascript:alert(1)' },
      { ...good, ssoUrl: 'https://user:pw@idp.example.test/sso' },
      { ...good, ssoUrl: 'idp.example.test' },
      { ...good, certificate: '' },
      { ...good, certificate: 'MIIC...' },
      { ...good, certificate: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----' },
      { ...good, certificate: TEST_EXPIRED_CERTIFICATE },
      { ...good, certificate: [TEST_IDP_CERTIFICATE, TEST_IDP_CERTIFICATE, TEST_IDP_CERTIFICATE].join('\n') },
      { ...good, certificate: `${TEST_IDP_CERTIFICATE}${' '.repeat(16_000)}` },
      { ...good, enabled: true },
      { ...good, providerId: 'saml.other' },
      { ...good, spEntityId: 'https://evil.test' },
    ]) {
      expect(status(() => parseProviderInput(body, now)), JSON.stringify(body).slice(0, 80)).toBe(400);
    }
  });
});

describe('issue 532: who a company sign-in lets in', () => {
  const provider = 'saml.ge-00000000000000aa';
  const otherProvider = 'saml.ge-00000000000000bb';
  const record: SsoDomainRecord = { organizationId: 'orgA', providerId: provider, open: true, verifiedAt: 'x' };
  const base = {
    signInProvider: provider,
    email: 'dana@acme.example',
    domain: 'acme.example',
    domainRecord: record,
    profile: null,
    organization: { seatCount: 2, seatCap: 100 },
    onlySignInMethod: true,
  };

  it('a new person from the right provider and domain joins that workspace', () => {
    expect(decideSsoComplete(base)).toEqual({ outcome: 'join', organizationId: 'orgA' });
  });

  it('a provider of another workspace never gets anyone in, whatever address it asserts', () => {
    expect(decideSsoComplete({ ...base, signInProvider: otherProvider })).toEqual({ outcome: 'not_set_up' });
  });

  it('refuses a session that did not come through a company provider', () => {
    for (const signInProvider of ['password', 'google.com', 'custom', 'saml.someone-else', undefined, null]) {
      expect(decideSsoComplete({ ...base, signInProvider }), String(signInProvider)).toEqual({ outcome: 'not_set_up' });
    }
  });

  it('refuses an address outside the domain that was looked up', () => {
    expect(decideSsoComplete({ ...base, email: 'dana@other.example' })).toEqual({ outcome: 'not_set_up' });
    expect(decideSsoComplete({ ...base, email: 'dana@sub.acme.example' })).toEqual({ outcome: 'not_set_up' });
    expect(decideSsoComplete({ ...base, email: 'acme.example' })).toEqual({ outcome: 'not_set_up' });
    expect(decideSsoComplete({ ...base, domain: null })).toEqual({ outcome: 'not_set_up' });
  });

  it('refuses when the domain is unknown, has no provider yet, or the workspace is gone', () => {
    expect(decideSsoComplete({ ...base, domainRecord: null })).toEqual({ outcome: 'not_set_up' });
    expect(decideSsoComplete({ ...base, domainRecord: { ...record, providerId: null } })).toEqual({ outcome: 'not_set_up' });
    expect(decideSsoComplete({ ...base, domainRecord: { ...record, organizationId: '' } })).toEqual({ outcome: 'not_set_up' });
    expect(decideSsoComplete({ ...base, organization: null })).toEqual({ outcome: 'not_set_up' });
  });

  it('lets nobody new in while it is not switched on', () => {
    expect(decideSsoComplete({ ...base, domainRecord: { ...record, open: false } })).toEqual({ outcome: 'not_open' });
    expect(decideSsoComplete({ ...base, domainRecord: { ...record, open: 'true' as unknown as boolean } })).toEqual({ outcome: 'not_open' });
  });

  it('holds the seat limit, with the same defaults as the security rules', () => {
    expect(decideSsoComplete({ ...base, organization: { seatCount: 100, seatCap: 100 } })).toEqual({ outcome: 'no_seat' });
    expect(decideSsoComplete({ ...base, organization: { seatCount: 3 } })).toEqual({ outcome: 'no_seat' });
    expect(decideSsoComplete({ ...base, organization: {} })).toEqual({ outcome: 'join', organizationId: 'orgA' });
  });

  it('never puts in an account that was made another way and had the provider attached later', () => {
    expect(decideSsoComplete({ ...base, onlySignInMethod: false })).toEqual({ outcome: 'not_set_up' });
    expect(decideSsoComplete({ ...base, onlySignInMethod: 'true' as unknown as boolean })).toEqual({ outcome: 'not_set_up' });
    // Someone who is in already may have a password as well.
    expect(decideSsoComplete({ ...base, onlySignInMethod: false, profile: { organizationId: 'orgA' } })).toEqual({ outcome: 'member' });
  });

  it('does not give away a seat that an open invitation holds', () => {
    const organization = { seatCount: 2, seatCap: 4 };
    expect(decideSsoComplete({ ...base, organization, openInvitationsForOthers: 1 })).toEqual({ outcome: 'join', organizationId: 'orgA' });
    expect(decideSsoComplete({ ...base, organization, openInvitationsForOthers: 2 })).toEqual({ outcome: 'no_seat' });
    expect(decideSsoComplete({ ...base, organization, openInvitationsForOthers: -5 })).toEqual({ outcome: 'join', organizationId: 'orgA' });
  });

  it('never moves a person who already has a profile', () => {
    expect(decideSsoComplete({ ...base, profile: { organizationId: 'orgA', role: 'admin' } })).toEqual({ outcome: 'member' });
    expect(decideSsoComplete({ ...base, profile: { organizationId: 'orgB', role: 'admin' } })).toEqual({ outcome: 'other_workspace' });
    // Also not when sign-in is closed or every seat is taken: they are in already.
    expect(
      decideSsoComplete({ ...base, profile: { organizationId: 'orgA' }, domainRecord: { ...record, open: false }, organization: { seatCount: 3 } }),
    ).toEqual({ outcome: 'member' });
  });

  it('cleans the name shown for the new member', () => {
    expect(ssoDisplayName('  Dana\u202e  Lee \n', 'dana@acme.example')).toBe('Dana Lee');
    expect(ssoDisplayName('', 'dana@acme.example')).toBe('dana');
    expect(ssoDisplayName(undefined, 'dana@acme.example')).toBe('dana');
    expect(Array.from(ssoDisplayName('x'.repeat(500), 'a@b.c'))).toHaveLength(120);
  });
});
