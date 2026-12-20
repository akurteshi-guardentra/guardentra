import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldValue } from 'firebase-admin/firestore';

const h = vi.hoisted(() => ({
  completedGet: vi.fn(),
  decidedGet: vi.fn(),
  usersGet: vi.fn(),
  vendorGet: vi.fn(),
  orgGet: vi.fn(),
  linkGet: vi.fn(),
  mailCreate: vi.fn(),
  mailDoc: vi.fn(),
  markerUpdate: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  collection: vi.fn(),
}));

vi.mock('../../server/lib/adminDb.ts', () => ({
  getAdminDb: () => ({ collection: h.collection }),
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => {
    throw new Error('the sign-in lookup must be injected in tests');
  },
}));

import {
  buildDecisionMail,
  buildSubmittedMail,
  decisionMailQueueId,
  eventToken,
  processAssessmentStatusMail,
  submittedMailQueueId,
  type AdminLookup,
} from '../../server/lib/reminders/statusMail';
import { validateMailInput } from '../../server/lib/mailQueue';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const HOUR = 3_600_000;
const SUBMITTED_AT = new Date(NOW - HOUR).toISOString();
const DECIDED_AT = new Date(NOW - HOUR / 2).toISOString();

type Fields = Record<string, unknown>;

function assessmentsQuery() {
  // The field of the first `where` decides which scan this chain belongs to.
  let field = '';
  const q: Record<string, unknown> = {};
  q.where = (f: string, op: string, v: unknown) => {
    field = f;
    h.where(f, op, v);
    return q;
  };
  q.orderBy = (f: string, dir: string) => {
    h.orderBy(f, dir);
    return q;
  };
  q.limit = () => q;
  q.startAfter = () => q;
  q.get = () => (field === 'completedAt' ? h.completedGet() : h.decidedGet());
  return q;
}

function buildDb() {
  h.mailDoc.mockImplementation(() => ({ create: h.mailCreate }));
  h.collection.mockImplementation((name: string) => {
    if (name === 'assessments') return assessmentsQuery();
    if (name === 'mail') return { doc: h.mailDoc };
    if (name === 'vendors') return { doc: (id: string) => ({ get: () => h.vendorGet(id) }) };
    if (name === 'organizations') return { doc: (id: string) => ({ get: () => h.orgGet(id) }) };
    if (name === 'assessment_portal_links') return { doc: (id: string) => ({ get: () => h.linkGet(id) }) };
    if (name === 'users') {
      return { where: () => ({ where: () => ({ limit: () => ({ get: h.usersGet }) }) }) };
    }
    throw new Error(`unexpected collection ${name}`);
  });
}

function snap(data: Fields, id = 'asm_1') {
  return { id, data: () => data, ref: { update: h.markerUpdate } };
}

function submitted(overrides: Fields = {}, id = 'asm_1') {
  return snap(
    {
      status: 'Under Review',
      portalOpen: false,
      completedAt: SUBMITTED_AT,
      submittedSnapshot: { submittedAt: SUBMITTED_AT },
      organizationId: 'org_1',
      vendorId: 'ven_1',
      vendorName: 'Acme Cloud Billing',
      frameworkName: 'SOC 2 readiness',
      requesterOrgName: 'Northwind Health',
      inviteEmail: 'old@acme.example',
      ...overrides,
    },
    id,
  );
}

function decided(outcome: string, overrides: Fields = {}, id = 'asm_1') {
  const closes = outcome !== 'remediate';
  return snap(
    {
      status: closes ? 'Completed' : 'Under Review',
      portalOpen: !closes,
      decisionOutcome: outcome,
      decidedAt: DECIDED_AT,
      decisionNotes: 'INTERNAL: their RBAC story is weak, do not renew.',
      residualRiskLevel: 'High',
      submittedSnapshot: { submittedAt: SUBMITTED_AT },
      organizationId: 'org_1',
      vendorId: 'ven_1',
      vendorName: 'Acme Cloud Billing',
      frameworkName: 'SOC 2 readiness',
      requesterOrgName: 'Northwind Health',
      inviteEmail: 'old@acme.example',
      ...overrides,
    },
    id,
  );
}

const users = (rows: Array<[string, string]>) => ({
  docs: rows.map(([id, role]) => ({ id, data: () => ({ role, organizationId: 'org_1', email: 'typed@profile.example' }) })),
});

const lookup: AdminLookup = async (uid) =>
  ({
    u_admin: { email: 'Jordan@Northwind.example', emailVerified: true },
    u_admin2: { email: 'sam@northwind.example', emailVerified: true },
    u_unverified: { email: 'new@northwind.example', emailVerified: false },
    u_disabled: { email: 'gone@northwind.example', emailVerified: true, disabled: true },
  })[uid] ?? null;

const queued = (i = 0) =>
  h.mailCreate.mock.calls[i]?.[0] as {
    to: string[];
    message: { subject: string; text: string; html?: string };
    source: string;
    notification: Record<string, unknown>;
  };

beforeEach(() => {
  process.env.ASSESSMENT_STATUS_MAIL_ENABLED = 'true';
  process.env.APP_ENV = 'staging';
  process.env.PUBLIC_APP_URL = 'https://app.example.test';
  for (const fn of Object.values(h)) fn.mockReset();
  buildDb();
  h.completedGet.mockResolvedValue({ docs: [] });
  h.decidedGet.mockResolvedValue({ docs: [] });
  h.usersGet.mockResolvedValue(users([['u_admin', 'admin'], ['u_member', 'member']]));
  h.vendorGet.mockResolvedValue({
    exists: true,
    data: () => ({
      organizationId: 'org_1',
      name: 'Acme Cloud Billing Inc',
      primaryContactEmail: 'Dana@Acme.example',
      primaryContactName: 'Dana',
    }),
  });
  h.orgGet.mockResolvedValue({ exists: true, data: () => ({ name: 'Northwind Health' }) });
  h.linkGet.mockResolvedValue({ exists: false, data: () => undefined });
  h.mailCreate.mockResolvedValue(undefined);
  h.markerUpdate.mockResolvedValue(undefined);
});

describe('status mail switch and scan', () => {
  it('stays off unless the switch is set', async () => {
    delete process.env.ASSESSMENT_STATUS_MAIL_ENABLED;
    h.completedGet.mockResolvedValue({ docs: [submitted()] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.collection).not.toHaveBeenCalled();
  });

  it('queues nothing when the public address of the app is not configured', async () => {
    delete process.env.PUBLIC_APP_URL;
    h.completedGet.mockResolvedValue({ docs: [submitted()] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.collection).not.toHaveBeenCalled();
  });

  it('looks two days back on each field, newest first', async () => {
    await processAssessmentStatusMail(NOW, lookup);
    const oldest = new Date(NOW - 2 * 24 * HOUR).toISOString();
    expect(h.where).toHaveBeenCalledWith('completedAt', '>=', oldest);
    expect(h.where).toHaveBeenCalledWith('decidedAt', '>=', oldest);
    expect(h.orderBy).toHaveBeenCalledWith('completedAt', 'desc');
    expect(h.orderBy).toHaveBeenCalledWith('decidedAt', 'desc');
  });

  it('builds id-safe, stable queue ids', () => {
    expect(eventToken('2026-12-20T11:00:00.123Z')).toBe('20261220110000123');
    expect(submittedMailQueueId('asm_1', '2026-12-20T11:00:00.123Z', 'u_admin')).toBe(
      'assessment-submitted_asm_1_20261220110000123_u_admin',
    );
    expect(decisionMailQueueId('asm_1', '2026-12-20T11:30:00.000Z')).toBe(
      'assessment-decision_asm_1_20261220113000000',
    );
  });
});

describe('"answers are in" to the customer', () => {
  it('leaves the submission unmarked when the sign-in lookup fails, so the next pass retries', async () => {
    h.completedGet.mockResolvedValue({ docs: [submitted()] });
    h.usersGet.mockResolvedValue(users([['u_admin', 'admin']]));
    const failing: AdminLookup = async () => {
      throw new Error('sign-in service unavailable');
    };
    await expect(processAssessmentStatusMail(NOW, failing)).resolves.toBe(0);
    expect(h.mailDoc).not.toHaveBeenCalled();
    expect(h.markerUpdate).not.toHaveBeenCalled();
  });

  it('mails the verified sign-in address of each admin, then marks the submission', async () => {
    h.completedGet.mockResolvedValue({ docs: [submitted()] });
    h.usersGet.mockResolvedValue(
      users([['u_admin', 'admin'], ['u_member', 'member'], ['u_admin2', 'admin']]),
    );
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(2);

    expect(h.mailDoc).toHaveBeenCalledWith(submittedMailQueueId('asm_1', SUBMITTED_AT, 'u_admin'));
    expect(h.mailDoc).toHaveBeenCalledWith(submittedMailQueueId('asm_1', SUBMITTED_AT, 'u_admin2'));
    expect(queued(0).to).toEqual(['jordan@northwind.example']);
    expect(queued(1).to).toEqual(['sam@northwind.example']);
    expect(queued(0)).toMatchObject({
      source: 'guardentra.notify',
      notification: { intentType: 'assessment_submitted', assessmentId: 'asm_1', organizationId: 'org_1' },
      message: {
        subject: 'Answers are in: Acme Cloud Billing',
        text:
          'Hello,\n\nAcme Cloud Billing has submitted SOC 2 readiness. The answers are ready for your review.\n\n' +
          'Review them here: https://app.example.test/assessments\n\n' +
          'You are receiving this because you are an admin of this Guardentra workspace.',
      },
    });
    expect(h.markerUpdate).toHaveBeenCalledWith({ submittedNoticeFor: SUBMITTED_AT });
    expect(h.mailCreate.mock.invocationCallOrder[1]).toBeLessThan(
      h.markerUpdate.mock.invocationCallOrder[0],
    );
  });

  it('never uses the address typed into a profile, an unverified or a disabled sign-in, or a member', async () => {
    h.completedGet.mockResolvedValue({ docs: [submitted()] });
    h.usersGet.mockResolvedValue(
      users([
        ['u_unverified', 'admin'],
        ['u_disabled', 'admin'],
        ['u_unknown', 'admin'],
        ['u_member', 'member'],
      ]),
    );
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    // Handled all the same, so a later verification does not bring old news.
    expect(h.markerUpdate).toHaveBeenCalledWith({ submittedNoticeFor: SUBMITTED_AT });
  });

  it('tells at most five admins', async () => {
    h.completedGet.mockResolvedValue({ docs: [submitted()] });
    h.usersGet.mockResolvedValue(users(Array.from({ length: 8 }, (_, i) => [`u_${i}`, 'admin'])));
    const many: AdminLookup = async (uid) => ({ email: `${uid}@northwind.example`, emailVerified: true });
    await expect(processAssessmentStatusMail(NOW, many)).resolves.toBe(5);
  });

  it('sends once: the marker stops a second pass, and an existing queue entry is not counted', async () => {
    h.completedGet.mockResolvedValue({ docs: [submitted({ submittedNoticeFor: SUBMITTED_AT })] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();

    h.completedGet.mockResolvedValue({ docs: [submitted()] });
    h.mailCreate.mockRejectedValue(Object.assign(new Error('exists'), { code: 6 }));
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.markerUpdate).toHaveBeenCalledTimes(1);
  });

  it('announces a second submission after a correction', async () => {
    const again = new Date(NOW - 60_000).toISOString();
    h.completedGet.mockResolvedValue({
      docs: [submitted({ submittedNoticeFor: SUBMITTED_AT, submittedSnapshot: { submittedAt: again } })],
    });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith(submittedMailQueueId('asm_1', again, 'u_admin'));
  });

  it.each([
    ['a decision closed it', { status: 'Completed' }],
    ['the vendor is still answering', { status: 'In Progress', portalOpen: true }],
    ['the portal flag is missing', { portalOpen: undefined }],
    ['there is no submission record', { submittedSnapshot: null }],
    ['the submission time is unreadable', { submittedSnapshot: { submittedAt: 'soon' } }],
    ['the organization is missing', { organizationId: '' }],
  ])('queues nothing when %s', async (_label, overrides) => {
    h.completedGet.mockResolvedValue({ docs: [submitted(overrides)] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerUpdate).not.toHaveBeenCalled();
  });

  it('does not mark the submission when queuing fails, so the next pass retries', async () => {
    h.completedGet.mockResolvedValue({ docs: [submitted({}, 'asm_bad'), submitted({}, 'asm_ok')] });
    h.mailCreate.mockRejectedValueOnce(new Error('unavailable'));
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
    expect(h.markerUpdate).toHaveBeenCalledTimes(1);
    expect(h.mailDoc).toHaveBeenLastCalledWith(submittedMailQueueId('asm_ok', SUBMITTED_AT, 'u_admin'));
  });
});

describe('review outcome to the vendor', () => {
  it('sends a remediation request with the questionnaire link to the current vendor contact', async () => {
    h.decidedGet.mockResolvedValue({ docs: [decided('remediate')] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith(decisionMailQueueId('asm_1', DECIDED_AT));
    const mail = queued();
    expect(mail.to).toEqual(['dana@acme.example']);
    expect(mail.notification).toEqual({
      intentType: 'assessment_remediation_request',
      assessmentId: 'asm_1',
      organizationId: 'org_1',
    });
    expect(mail.message.subject).toBe('More detail needed: security assessment for Northwind Health');
    expect(mail.message.text).toBe(
      'Hi Dana,\n\nNorthwind Health has reviewed the answers Acme Cloud Billing Inc gave to SOC 2 readiness ' +
        'and asks for more detail or corrections.\n\n' +
        'Update your answers here: https://app.example.test/portal/asm_1\n\n' +
        'Your earlier answers are still there. For what exactly is needed, please contact Northwind Health directly.',
    );
    expect(h.markerUpdate).toHaveBeenCalledWith({ decisionNoticeFor: DECIDED_AT, vendorMailHeld: FieldValue.delete() });
  });

  it.each(['approved', 'conditional', 'rejected'])(
    'says only that the review is complete for "%s": no outcome, no notes, no risk, no link',
    async (outcome) => {
      h.decidedGet.mockResolvedValue({ docs: [decided(outcome)] });
      await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
      const { message, notification } = queued();
      expect(notification.intentType).toBe('assessment_review_complete');
      expect(message.subject).toBe('Review complete: security assessment for Northwind Health');
      expect(message.text).toBe(
        'Hi Dana,\n\nNorthwind Health has completed its review of the answers Acme Cloud Billing Inc gave to ' +
          'SOC 2 readiness.\n\n' +
          'Northwind Health will contact you about the result and any next steps. ' +
          'For questions, please contact them directly.',
      );
      const all = `${message.subject}\n${message.text}`.toLowerCase();
      for (const secret of ['approv', 'reject', 'condition', 'internal', 'rbac', 'high', '/portal/']) {
        expect(all).not.toContain(secret);
      }
      expect(JSON.stringify(queued())).not.toContain('INTERNAL');
    },
  );

  it('sends once per decision and again for a later decision', async () => {
    h.decidedGet.mockResolvedValue({ docs: [decided('approved', { decisionNoticeFor: DECIDED_AT })] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();

    const earlier = new Date(NOW - 20 * HOUR).toISOString();
    h.decidedGet.mockResolvedValue({ docs: [decided('approved', { decisionNoticeFor: earlier })] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
  });

  it.each([
    ['there is no decision', { decisionOutcome: undefined }],
    ['the outcome is not a known one', { decisionOutcome: 'escalate' }],
    ['the decision time is unreadable', { decidedAt: 'today' }],
    ['the organization is missing', { organizationId: '' }],
  ])('queues nothing when %s', async (_label, overrides) => {
    h.decidedGet.mockResolvedValue({ docs: [decided('approved', overrides)] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerUpdate).not.toHaveBeenCalled();
  });

  it('sends the private link from the link record when the remediation request has one', async () => {
    h.decidedGet.mockResolvedValue({ docs: [decided('remediate', { portalLinkProtected: true })] });
    h.linkGet.mockResolvedValue({
      exists: true,
      data: () => ({ organizationId: 'org_1', key: 'privKey123', recipientEmail: 'dana@acme.example', version: 2 }),
    });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
    expect(h.linkGet).toHaveBeenCalledWith('asm_1');
    expect(h.mailDoc).toHaveBeenCalledWith(`${decisionMailQueueId('asm_1', DECIDED_AT)}_v2`);
    expect(queued().message.text).toContain('https://app.example.test/portal/asm_1#k=privKey123\n');
  });

  it.each([
    ['the vendor contact no longer matches the link record', { exists: true, data: () => ({ organizationId: 'org_1', key: 'privKey123', recipientEmail: 'first@acme.example' }) }, 'contact_changed'],
    ['the record names no recipient', { exists: true, data: () => ({ organizationId: 'org_1', key: 'privKey123', recipientEmail: null }) }, 'contact_changed'],
    ['the record belongs to another organization', { exists: true, data: () => ({ organizationId: 'org_2', key: 'privKey123', recipientEmail: 'dana@acme.example' }) }, 'link_other_organization'],
    ['the record holds no key', { exists: true, data: () => ({ organizationId: 'org_1', key: '', recipientEmail: 'dana@acme.example' }) }, 'link_no_key'],
    ['the record of a protected assessment is missing', { exists: false, data: () => undefined }, 'link_record_missing'],
  ])('sends no remediation request and notes the hold once when %s', async (_label, link, reason) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.decidedGet.mockResolvedValue({ docs: [decided('remediate', { portalLinkProtected: true })] });
    h.linkGet.mockResolvedValue(link);
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    // The hold is recorded; the decision itself stays unannounced.
    expect(h.markerUpdate).toHaveBeenCalledTimes(1);
    expect(h.markerUpdate).toHaveBeenCalledWith({ vendorMailHeld: reason });
    expect(warn).toHaveBeenCalledWith(`[status-mail] assessment asm_1: vendor email held (${reason})`);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('@');

    h.markerUpdate.mockClear();
    warn.mockClear();
    h.decidedGet.mockResolvedValue({
      docs: [decided('remediate', { portalLinkProtected: true, vendorMailHeld: reason })],
    });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.markerUpdate).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('clears a noted hold when the remediation request goes out after a re-address', async () => {
    h.decidedGet.mockResolvedValue({
      docs: [decided('remediate', { portalLinkProtected: true, vendorMailHeld: 'contact_changed' })],
    });
    h.linkGet.mockResolvedValue({
      exists: true,
      data: () => ({ organizationId: 'org_1', key: 'newKey', recipientEmail: 'dana@acme.example', version: 2 }),
    });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
    expect(h.markerUpdate).toHaveBeenCalledWith({ decisionNoticeFor: DECIDED_AT, vendorMailHeld: FieldValue.delete() });
  });

  it('does not read the link record for an email that carries no link', async () => {
    h.decidedGet.mockResolvedValue({ docs: [decided('approved', { portalLinkProtected: true })] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
    expect(h.linkGet).not.toHaveBeenCalled();
  });

  it('sends nothing for an assessment with no vendor record, whatever address it carries', async () => {
    h.decidedGet.mockResolvedValue({ docs: [decided('approved', { vendorId: '' })] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
  });

  it('does not ask for an update the vendor has already sent', async () => {
    h.decidedGet.mockResolvedValue({ docs: [decided('remediate', { portalOpen: false })] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['belongs to another organization', { exists: true, data: () => ({ organizationId: 'org_2', primaryContactEmail: 'x@other.example' }) }],
    ['was deleted', { exists: false, data: () => undefined }],
    ['has no contact any more', { exists: true, data: () => ({ organizationId: 'org_1', primaryContactEmail: '' }) }],
  ])('queues nothing when the vendor record %s', async (_label, vendor) => {
    h.decidedGet.mockResolvedValue({ docs: [decided('remediate')] });
    h.vendorGet.mockResolvedValue(vendor);
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerUpdate).not.toHaveBeenCalled();
  });

  it('handles a submission and a decision in the same pass', async () => {
    h.completedGet.mockResolvedValue({ docs: [submitted({}, 'asm_a')] });
    h.decidedGet.mockResolvedValue({ docs: [decided('approved', {}, 'asm_b')] });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(2);
  });
});

describe('status mail wording', () => {
  it('passes the mail queue limits and carries no line break in a subject', () => {
    const nasty = 'Northwind\r\nBcc: x@evil.example';
    const mails = [
      buildSubmittedMail({ vendorName: 'Acme', frameworkName: 'SOC 2', reviewUrl: 'https://a.test/assessments' }),
      buildDecisionMail({ outcome: 'remediate', organizationName: 'Northwind', vendorName: 'Acme', contactName: '', frameworkName: 'SOC 2', portalUrl: 'https://a.test/portal/x' }),
      buildDecisionMail({ outcome: 'rejected', organizationName: 'Northwind', vendorName: 'Acme', contactName: '', frameworkName: 'SOC 2', portalUrl: null }),
    ];
    for (const m of mails) expect(validateMailInput({ to: 'a@b.co', ...m })).toBeNull();
    expect(mails[1].text.startsWith('Hello,')).toBe(true);
    // A remediation request with no link falls back to the neutral text rather than a dead end.
    expect(
      buildDecisionMail({ outcome: 'remediate', organizationName: 'N', vendorName: 'A', contactName: '', frameworkName: 'F', portalUrl: null }).subject,
    ).toBe('Review complete: security assessment for N');
    expect(nasty).toMatch(/[\r\n]/);
  });

  it('keeps a line break in a stored organization name out of the subject', async () => {
    h.decidedGet.mockResolvedValue({
      docs: [decided('approved', { requesterOrgName: 'Northwind\r\nBcc: x@evil.example' })],
    });
    await expect(processAssessmentStatusMail(NOW, lookup)).resolves.toBe(1);
    expect(queued().message.subject).not.toMatch(/[\r\n]/);
  });
});
