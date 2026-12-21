import { describe, expect, it, vi } from 'vitest';
import {
  NotificationIntentError,
  parseNotificationIntentRequest,
  resolveNotificationIntent,
  resolvePublicAppUrl,
  type NotificationAuthorityStore,
} from '../../server/lib/notificationIntent';

function store(overrides: Partial<NotificationAuthorityStore> = {}): NotificationAuthorityStore {
  return {
    getUser: async () => ({ organizationId: 'org-a', role: 'admin' }),
    getVendor: async () => ({
      organizationId: 'org-a',
      name: 'Vendor One',
      primaryContactEmail: 'vendor@example.com',
      primaryContactName: 'Vera',
    }),
    getAssessment: async () => ({
      organizationId: 'org-a',
      vendorId: 'vendor-1',
      vendorName: 'Untrusted snapshot name',
      frameworkName: 'Guardentra assessment pack',
      inviteEmail: 'attacker@example.net',
      dueAt: '2026-10-20T00:00:00.000Z',
      status: 'Pending',
    }),
    getOrganization: async () => ({ name: 'Customer Co' }),
    getPortalLink: async () => null,
    getInvite: async () => null,
    ...overrides,
  };
}

async function expectIntentError(
  promise: Promise<unknown> | (() => unknown),
  status: number,
  code: string
) {
  try {
    if (typeof promise === 'function') {
      promise();
    } else {
      await promise;
    }
    throw new Error('expected NotificationIntentError');
  } catch (err) {
    expect(err).toBeInstanceOf(NotificationIntentError);
    expect((err as NotificationIntentError).status).toBe(status);
    expect((err as NotificationIntentError).code).toBe(code);
  }
}

describe('#86 tenant-authorized notification intents', () => {
  it('rejects the old arbitrary-recipient/body shape', async () => {
    await expectIntentError(
      () =>
        parseNotificationIntentRequest({
          intentType: 'vendor_welcome',
          objectId: 'vendor-1',
          to: 'attacker@example.net',
          subject: 'arbitrary',
          text: 'relay me',
        }),
      400,
      'invalid_intent_shape'
    );
  });

  it('derives vendor welcome recipient and content from same-tenant authoritative state', async () => {
    const resolved = await resolveNotificationIntent({
      uid: 'user-1',
      senderEmailVerified: true,
      intent: { intentType: 'vendor_welcome', objectId: 'vendor-1' },
      store: store(),
      now: new Date('2026-10-04T00:00:00.000Z'),
    });

    expect(resolved.recipient).toBe('vendor@example.com');
    expect(resolved.organizationId).toBe('org-a');
    expect(resolved.text).toContain('Customer Co');
    expect(resolved.text).toContain('Vendor One');
    expect(resolved.queueId).toBe('notify_vendor_welcome_vendor-1');
  });

  it('refuses cross-tenant vendor intent', async () => {
    await expectIntentError(
      resolveNotificationIntent({
        uid: 'user-1',
        senderEmailVerified: true,
        intent: { intentType: 'vendor_welcome', objectId: 'vendor-1' },
        store: store({
          getVendor: async () => ({
            organizationId: 'org-b',
            primaryContactEmail: 'victim@example.com',
          }),
        }),
      }),
      404,
      'object_unavailable'
    );
  });

  it('refuses missing/deleted authoritative object', async () => {
    await expectIntentError(
      resolveNotificationIntent({
        uid: 'user-1',
        senderEmailVerified: true,
        intent: { intentType: 'assessment_invite', objectId: 'assessment-1' },
        store: store({ getAssessment: async () => null }),
        publicAppUrl: 'https://app.guardentra.test',
      }),
      404,
      'assessment_missing'
    );
  });

  it('refuses an unclaimed invite seat before reading the vendor', async () => {
    const getVendor = vi.fn(async () => ({
      organizationId: 'org-a',
      name: 'Vendor One',
      primaryContactEmail: 'vendor@example.com',
    }));
    await expectIntentError(
      resolveNotificationIntent({
        uid: 'user-1',
        senderEmailVerified: true,
        intent: { intentType: 'vendor_welcome', objectId: 'vendor-1' },
        store: store({
          getUser: async () => ({ organizationId: 'org-a', role: 'admin', seatCountApplied: false }),
          getVendor,
        }),
      }),
      403,
      'seat_unclaimed'
    );
    expect(getVendor).not.toHaveBeenCalled();
  });

  it('refuses missing/unknown role even when uid and object exist', async () => {
    await expectIntentError(
      resolveNotificationIntent({
        uid: 'user-1',
        senderEmailVerified: true,
        intent: { intentType: 'vendor_welcome', objectId: 'vendor-1' },
        store: store({ getUser: async () => ({ organizationId: 'org-a', role: 'viewer' }) }),
      }),
      403,
      'role_not_authorized'
    );
  });

  it('assessment invite ignores assessment.inviteEmail and derives vendor contact', async () => {
    const resolved = await resolveNotificationIntent({
      uid: 'user-1',
      senderEmailVerified: true,
      intent: { intentType: 'assessment_invite', objectId: 'assessment-1' },
      store: store(),
      publicAppUrl: 'https://app.guardentra.test',
      now: new Date('2026-10-04T00:00:00.000Z'),
    });

    expect(resolved.recipient).toBe('vendor@example.com');
    expect(resolved.recipient).not.toBe('attacker@example.net');
    expect(resolved.text).toContain('https://app.guardentra.test/portal/assessment-1');
    expect(resolved.queueId).toBe('notify_assessment_invite_assessment-1');
  });

  it('assessment requires vendor and assessment to share actor tenant', async () => {
    await expectIntentError(
      resolveNotificationIntent({
        uid: 'user-1',
        senderEmailVerified: true,
        intent: { intentType: 'assessment_invite', objectId: 'assessment-1' },
        store: store({
          getVendor: async () => ({
            organizationId: 'org-b',
            primaryContactEmail: 'victim@example.com',
          }),
        }),
        publicAppUrl: 'https://app.guardentra.test',
      }),
      404,
      'object_unavailable'
    );
  });

  it('same-day reminder retries deduplicate while later-day reminder gets a new id', async () => {
    const first = await resolveNotificationIntent({
      uid: 'user-1',
      senderEmailVerified: true,
      intent: { intentType: 'assessment_reminder', objectId: 'assessment-1' },
      store: store(),
      publicAppUrl: 'https://app.guardentra.test',
      now: new Date('2026-10-04T01:00:00.000Z'),
    });
    const retry = await resolveNotificationIntent({
      uid: 'user-1',
      senderEmailVerified: true,
      intent: { intentType: 'assessment_reminder', objectId: 'assessment-1' },
      store: store(),
      publicAppUrl: 'https://app.guardentra.test',
      now: new Date('2026-10-04T20:00:00.000Z'),
    });
    const nextDay = await resolveNotificationIntent({
      uid: 'user-1',
      senderEmailVerified: true,
      intent: { intentType: 'assessment_reminder', objectId: 'assessment-1' },
      store: store(),
      publicAppUrl: 'https://app.guardentra.test',
      now: new Date('2026-10-05T01:00:00.000Z'),
    });

    expect(retry.queueId).toBe(first.queueId);
    expect(nextDay.queueId).not.toBe(first.queueId);
  });

  it('refuses reminder for completed assessment', async () => {
    await expectIntentError(
      resolveNotificationIntent({
        uid: 'user-1',
        senderEmailVerified: true,
        intent: { intentType: 'assessment_reminder', objectId: 'assessment-1' },
        store: store({
          getAssessment: async () => ({
            organizationId: 'org-a',
            vendorId: 'vendor-1',
            status: 'Completed',
          }),
        }),
        publicAppUrl: 'https://app.guardentra.test',
      }),
      409,
      'assessment_complete'
    );
  });

  it('requires canonical https public URL in production-like mode', async () => {
    expect(resolvePublicAppUrl('https://guardentra.example/path', true)).toBe(
      'https://guardentra.example'
    );
    await expectIntentError(
      () => resolvePublicAppUrl('http://guardentra.example', true),
      503,
      'public_app_url_insecure'
    );
    expect(resolvePublicAppUrl(undefined, false)).toBe('http://localhost:8080');
  });
  it('refuses every intent from an account whose email is not verified', async () => {
    const getUser = vi.fn(async () => ({ organizationId: 'org-a', role: 'admin' }));
    for (const intentType of ['vendor_welcome', 'assessment_invite', 'assessment_reminder', 'team_invite'] as const) {
      await expect(
        resolveNotificationIntent({
          uid: 'user-1',
          senderEmailVerified: false,
          intent: { intentType, objectId: 'object-1' },
          store: store({ getUser }),
          publicAppUrl: 'https://app.guardentra.test',
        }),
      ).rejects.toMatchObject({ status: 403, code: 'sender_unverified' });
    }
    // Refused before anything is read.
    expect(getUser).not.toHaveBeenCalled();
  });

  it('a name with a link in it cannot put the link into an email', async () => {
    const resolved = await resolveNotificationIntent({
      uid: 'user-1',
      senderEmailVerified: true,
      intent: { intentType: 'vendor_welcome', objectId: 'vendor-1' },
      store: store({
        getOrganization: async () => ({ name: 'Your bank: sign in at https://evil.example/login now' }),
        getVendor: async () => ({
          organizationId: 'org-a',
          name: 'www.evil.example',
          primaryContactEmail: 'vendor@example.com',
          primaryContactName: 'Vera\n\nevil.example/pay',
        }),
      }),
    });
    for (const part of [resolved.subject, resolved.text]) {
      expect(part).not.toMatch(/evil\.example/i);
      expect(part).not.toMatch(/https?:\/\/evil/i);
    }
  });
});

describe('teammate invitation email', () => {
  const invite = (over: Record<string, unknown> = {}) => ({
    organizationId: 'org-a',
    email: 'new.teammate@example.com',
    status: 'pending',
    ...over,
  });
  const send = (overrides: Partial<NotificationAuthorityStore> = {}) =>
    resolveNotificationIntent({
      uid: 'user-1',
      senderEmailVerified: true,
      intent: { intentType: 'team_invite', objectId: 'invite-1' },
      store: store({ getInvite: async () => invite(), ...overrides }),
      publicAppUrl: 'https://app.guardentra.test',
      productionLike: true,
    });

  it('goes to the address on the invitation with fixed text and one email per invitation', async () => {
    const resolved = await send();
    expect(resolved.recipient).toBe('new.teammate@example.com');
    expect(resolved.organizationId).toBe('org-a');
    expect(resolved.queueId).toBe('notify_team_invite_invite-1');
    expect(resolved.subject).toBe("You're invited to join Customer Co on Guardentra");
    expect(resolved.text).toContain('https://app.guardentra.test/login');
    expect(resolved.text.match(/https?:\/\//g)).toHaveLength(1);
  });

  it('only an administrator can send it', async () => {
    for (const role of ['member', 'viewer']) {
      await expect(
        send({ getUser: async () => ({ organizationId: 'org-a', role }) }),
      ).rejects.toMatchObject({ status: 403, code: 'role_not_authorized' });
    }
  });

  it('refuses a missing invitation and one that belongs to another workspace', async () => {
    await expect(send({ getInvite: async () => null })).rejects.toMatchObject({ status: 404 });
    await expect(send({ getInvite: async () => invite({ organizationId: 'org-b' }) })).rejects.toMatchObject({
      status: 404,
      code: 'object_unavailable',
    });
  });

  it('refuses an invitation that is accepted or revoked', async () => {
    for (const status of ['accepted', 'revoked', undefined]) {
      await expect(send({ getInvite: async () => invite({ status }) })).rejects.toMatchObject({
        status: 409,
        code: 'invite_not_pending',
      });
    }
  });

  it('refuses an address that is not plain ASCII or not an address', async () => {
    for (const email of ['teammate@exаmple.com', 'not-an-address', '', null]) {
      await expect(send({ getInvite: async () => invite({ email }) })).rejects.toMatchObject({ status: 409 });
    }
  });

  it('fails closed when the public address of the app is not configured', async () => {
    await expect(
      resolveNotificationIntent({
        uid: 'user-1',
        senderEmailVerified: true,
        intent: { intentType: 'team_invite', objectId: 'invite-1' },
        store: store({ getInvite: async () => invite() }),
        productionLike: true,
      }),
    ).rejects.toMatchObject({ status: 503 });
  });
});
