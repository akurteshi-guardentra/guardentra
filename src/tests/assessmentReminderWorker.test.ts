import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  assessmentGet: vi.fn(),
  markerSet: vi.fn(),
  mailCreate: vi.fn(),
  mailDoc: vi.fn(),
  auditCreate: vi.fn(),
  mailGet: vi.fn(),
  auditGet: vi.fn(),
  auditDoc: vi.fn(),
  collection: vi.fn(),
  vendorGet: vi.fn(),
  orgGet: vi.fn(),
  linkGet: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  startAfter: vi.fn(),
}));

vi.mock('../../server/lib/adminDb.ts', () => ({
  getAdminDb: () => ({
    collection: h.collection,
    // One transaction: reads first, then every buffered create is applied, or
    // none when the callback throws.
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const ops: Array<() => Promise<unknown>> = [];
      const result = await fn({
        get: (ref: { get: () => Promise<unknown> }) => ref.get(),
        create: (ref: { create: (doc: unknown) => Promise<unknown> }, doc: unknown) => {
          ops.push(() => ref.create(doc));
        },
      });
      for (const op of ops) await op();
      return result;
    },
  }),
}));

import {
  assessmentReminderQueueId,
  buildReminderMail,
  processAssessmentReminders,
  resetReminderScanForTests,
} from '../../server/lib/reminders/worker';
import { buildPortalUrl } from '../../server/lib/portalLink';
import { FieldValue } from 'firebase-admin/firestore';
import { createMailWorker, type MailRecord } from '../../server/lib/mailWorker/worker';
import { validateMailInput } from '../../server/lib/mailQueue';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-20T12:00:00.000Z');

function buildDbFixture() {
  const assessmentQuery = {
    where: h.where,
    orderBy: h.orderBy,
    limit: h.limit,
    startAfter: h.startAfter,
    get: h.assessmentGet,
  };
  h.where.mockReturnValue(assessmentQuery);
  h.orderBy.mockReturnValue(assessmentQuery);
  h.limit.mockReturnValue(assessmentQuery);
  h.startAfter.mockReturnValue(assessmentQuery);

  h.mailDoc.mockImplementation((id: string) => ({ id, get: () => h.mailGet(id), create: h.mailCreate }));
  h.auditDoc.mockImplementation((id: string) => ({ id, get: () => h.auditGet(id), create: h.auditCreate }));

  h.collection.mockImplementation((name: string) => {
    if (name === 'assessments') return assessmentQuery;
    if (name === 'mail') return { doc: h.mailDoc };
    if (name === 'audit_material_intents') return { doc: h.auditDoc };
    if (name === 'vendors') return { doc: (id: string) => ({ get: () => h.vendorGet(id) }) };
    if (name === 'organizations') return { doc: (id: string) => ({ get: () => h.orgGet(id) }) };
    if (name === 'assessment_portal_links') return { doc: (id: string) => ({ get: () => h.linkGet(id) }) };
    throw new Error(`unexpected collection ${name}`);
  });
}

type Fields = Record<string, unknown>;

function assessment(overrides: Fields = {}, id = 'asm_123') {
  return {
    id,
    data: () => ({
      dueAt: new Date(NOW - 1_000).toISOString(),
      dueDate: '2026-12-20',
      status: 'Sent',
      portalOpen: true,
      inviteEmail: 'vendor@example.com',
      vendorId: 'ven_1',
      vendorName: 'Example Vendor',
      frameworkName: 'SOC 2 readiness',
      organizationId: 'org_123',
      requesterOrgName: 'Northwind Health',
      reminderScheduleId: 'before_due_after',
      reminderSchedule: { daysBeforeDue: 3, onDue: true, daysAfterDue: 3 },
      ...overrides,
    }),
    ref: { update: h.markerSet },
  };
}

function overdue(daysLate: number, overrides: Fields = {}, id = 'asm_123') {
  const dueMs = NOW - daysLate * DAY - 3_600_000;
  return assessment(
    {
      dueAt: new Date(dueMs).toISOString(),
      dueDate: new Date(dueMs).toISOString().slice(0, 10),
      ...overrides,
    },
    id,
  );
}

function queuedMail(call = 0) {
  return h.mailCreate.mock.calls[call]?.[0] as {
    to: string[];
    message: { subject: string; text: string; html?: string };
    source: string;
    notification: Record<string, unknown>;
  };
}

beforeEach(() => {
  resetReminderScanForTests();
  process.env.ASSESSMENT_REMINDER_WORKER_ENABLED = 'true';
  process.env.APP_ENV = 'staging';
  process.env.PUBLIC_APP_URL = 'https://app.example.test';
  for (const fn of Object.values(h)) fn.mockReset();
  buildDbFixture();
  h.assessmentGet.mockResolvedValue({ docs: [assessment()] });
  h.markerSet.mockResolvedValue(undefined);
  h.mailCreate.mockResolvedValue(undefined);
  h.auditCreate.mockResolvedValue(undefined);
  h.mailGet.mockResolvedValue({ exists: false });
  h.auditGet.mockResolvedValue({ exists: false });
  h.vendorGet.mockResolvedValue({
    exists: true,
    data: () => ({
      organizationId: 'org_123',
      name: 'Example Vendor Inc',
      primaryContactEmail: 'Security@Example.com',
      primaryContactName: 'Dana',
    }),
  });
  h.orgGet.mockResolvedValue({ exists: true, data: () => ({ name: 'Northwind Health' }) });
  // Default: an assessment from before private links (no record).
  h.linkGet.mockResolvedValue({ exists: false, data: () => undefined });
});

describe('#152 assessment reminder idempotency', () => {
  it('builds one deterministic queue id per assessment and reminder kind', () => {
    expect(assessmentReminderQueueId('asm_123', 'on_due')).toBe(
      'assessment-reminder_asm_123_on_due',
    );
    expect(assessmentReminderQueueId('asm_123', 'on_due')).toBe(
      assessmentReminderQueueId('asm_123', 'on_due'),
    );
  });

  it('creates one durable mail intent before marking the reminder complete', async () => {
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);

    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_123_on_due');
    expect(h.mailCreate).toHaveBeenCalledTimes(1);
    expect(queuedMail()).toMatchObject({
      to: ['security@example.com'],
      source: 'guardentra.notify',
      notification: {
        intentType: 'assessment_reminder',
        assessmentId: 'asm_123',
        organizationId: 'org_123',
        reminderKind: 'on_due',
      },
    });
    expect(h.markerSet).toHaveBeenCalledTimes(1);
    expect(h.markerSet).toHaveBeenCalledWith({
      lastReminderKind: 'on_due',
      lastReminderAt: new Date(NOW).toISOString(),
      vendorMailHeld: FieldValue.delete(),
    });
    expect(h.mailCreate.mock.invocationCallOrder[0]).toBeLessThan(
      h.markerSet.mock.invocationCallOrder[0],
    );
  });

  it('treats an existing deterministic mail intent as deduplicated and repairs the marker', async () => {
    h.mailGet.mockResolvedValue({ exists: true });

    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);

    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_123_on_due');
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerSet).toHaveBeenCalledTimes(1);
  });

  it('does not duplicate mail when marker persistence fails after the first queue write', async () => {
    h.markerSet
      .mockRejectedValueOnce(new Error('marker unavailable'))
      .mockResolvedValueOnce(undefined);

    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).toHaveBeenCalledTimes(1);

    h.mailGet.mockResolvedValue({ exists: true });
    h.auditGet.mockResolvedValue({ exists: true });

    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);

    expect(h.mailDoc).toHaveBeenNthCalledWith(1, 'assessment-reminder_asm_123_on_due');
    expect(h.mailDoc).toHaveBeenNthCalledWith(2, 'assessment-reminder_asm_123_on_due');
    expect(h.mailCreate).toHaveBeenCalledTimes(1);
    expect(h.markerSet).toHaveBeenCalledTimes(2);
  });

  it('queues a reminder the self-managed mail worker will deliver (#191)', async () => {
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    const data = structuredClone(queuedMail()) as unknown as Record<string, unknown>;
    const record: MailRecord = { data, createdAtMs: 2_000 };
    const send = vi.fn().mockResolvedValue({ outcome: 'accepted' });
    const worker = createMailWorker({
      store: {
        async transact(_id, fn) {
          const change = fn(structuredClone(record));
          if (change.delivery) record.data.delivery = change.delivery;
          return change.value;
        },
        async due() { return []; },
      },
      provider: { send },
      options: { enabled: true, cutoverMs: 1_000 },
      now: () => 3_000,
    });

    await expect(worker.process('assessment-reminder_asm_123_on_due')).resolves.toBe('SUCCESS');
    expect(send).toHaveBeenCalledTimes(1);
    // Only recipient and content reach the provider; reminder metadata stays on the queue doc.
    expect(send.mock.calls[0]?.[0]).toEqual({
      to: ['security@example.com'],
      message: { subject: expect.any(String), text: expect.any(String), html: expect.any(String) },
    });
  });
});

describe('#365 overdue reminders', () => {
  it('stays off unless the switch is set', async () => {
    delete process.env.ASSESSMENT_REMINDER_WORKER_ENABLED;
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.collection).not.toHaveBeenCalled();
  });

  it.each([
    [3, 'after_3'],
    [5, 'after_3'],
    [7, 'after_7'],
    [12, 'after_7'],
    [14, 'after_14'],
    [20, 'after_14'],
  ])('queues the %i-days-late reminder as %s', async (daysLate, kind) => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(daysLate)] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith(`assessment-reminder_asm_123_${kind}`);
    expect(queuedMail().notification.reminderKind).toBe(kind);
  });

  it('writes an email the vendor can act on: who asked, what, how late, and the link', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(7)] });
    await processAssessmentReminders(NOW);
    const { message } = queuedMail();
    expect(message.subject).toBe('Overdue: security assessment for Northwind Health');
    expect(message.text).toBe(
      'Hi Dana,\n\nNorthwind Health asked Example Vendor Inc to complete SOC 2 readiness. ' +
        'It was due on 13 December 2026 and is now 7 days overdue.\n\n' +
        'Complete it here: https://app.example.test/portal/asm_123\n\n' +
        'Your progress saves automatically, so you can continue where you stopped.\n\n' +
        'If you need more time, please contact Northwind Health directly.',
    );
    // The HTML part says the same and carries the same link, as a button and in full.
    expect(message.html).toContain('It was due on 13 December 2026 and is now 7 days overdue.');
    expect(message.html).toContain('<a href="https://app.example.test/portal/asm_123"');
    expect(message.html).toContain('>https://app.example.test/portal/asm_123</a>');
    expect(message.html).not.toMatch(/<script|<img|<form|<link|@import|url\(/i);
    expect(validateMailInput({ to: 'a@b.co', ...message })).toBeNull();
  });

  it('says so on the last reminder', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(14)] });
    await processAssessmentReminders(NOW);
    expect(queuedMail().message.text).toContain('is now 14 days overdue');
    expect(queuedMail().message.text).toContain('This is the last automatic reminder.');
  });

  it('sends each step once: the marker stops a second queue attempt', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(4, { lastReminderKind: 'after_3' })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.vendorGet).not.toHaveBeenCalled();
  });

  it('moves on to the next step after an earlier one was sent', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(8, { lastReminderKind: 'after_3' })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_123_after_7');
  });

  it.each([
    ['the schedule is "none"', { reminderScheduleId: 'none' }],
    ['the schedule has no overdue step', { reminderSchedule: { daysBeforeDue: 3, onDue: true, daysAfterDue: 0 } }],
    ['there is no schedule', { reminderSchedule: null }],
    ['the vendor already submitted', { status: 'Under Review', portalOpen: false }],
    ['a submission time is recorded', { submittedAt: '2026-12-15T00:00:00.000Z' }],
    ['a receipt is recorded', { completedAt: '2026-12-15T00:00:00.000Z' }],
    ['it was reopened for a correction', { status: 'In Progress', correctionReopenedAt: '2026-12-18T00:00:00.000Z' }],
    ['the assessment is completed', { status: 'Completed' }],
    ['the invite was never sent', { status: 'Not Started' }],
    ['the portal is closed', { portalOpen: false }],
    ['the portal flag is not a boolean', { portalOpen: 'true' }],
    ['the organization is missing', { organizationId: '' }],
    ['the due date is not a string', { dueAt: 1_766_000_000_000 }],
    ['the due date is unreadable', { dueAt: 'soon' }],
  ])('queues nothing when %s', async (_label, overrides) => {
    const base = overdue(5).data();
    h.assessmentGet.mockResolvedValue({ docs: [assessment({ ...base, ...overrides })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerSet).not.toHaveBeenCalled();
  });

  it('queues nothing once the last step window has passed', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(21)] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
  });

  it('still reminds an assessment whose stored status is "Overdue"', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, { status: 'Overdue' })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
  });

  it('queues nothing when the vendor record belongs to another organization', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3)] });
    h.vendorGet.mockResolvedValue({
      exists: true,
      data: () => ({
        organizationId: 'org_other',
        name: 'Other Org Vendor',
        primaryContactEmail: 'someone@other.example',
        primaryContactName: 'Mallory',
      }),
    });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerSet).not.toHaveBeenCalled();
  });

  it('queues nothing when the vendor record was deleted', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3)] });
    h.vendorGet.mockResolvedValue({ exists: false, data: () => undefined });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
  });

  it.each([[''], [null], ['not an address']])(
    'does not fall back to the old address when the customer removed the contact (%j)',
    async (primaryContactEmail) => {
      h.assessmentGet.mockResolvedValue({ docs: [overdue(3)] });
      h.vendorGet.mockResolvedValue({
        exists: true,
        data: () => ({ organizationId: 'org_123', name: 'Example Vendor Inc', primaryContactEmail }),
      });
      await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
      expect(h.mailCreate).not.toHaveBeenCalled();
      expect(h.markerSet).not.toHaveBeenCalled();
    },
  );

  it('never mails the address copied onto the assessment: no vendor record means no reminder', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, { vendorId: '' })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.vendorGet).not.toHaveBeenCalled();
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerSet).not.toHaveBeenCalled();
  });

  it('does not send "due in 3 days" right after the invitation', async () => {
    const dueMs = NOW + 3 * DAY - 60_000;
    const fresh = assessment({
      dueAt: new Date(dueMs).toISOString(),
      dueDate: new Date(dueMs).toISOString().slice(0, 10),
      sentAt: new Date(NOW - 5 * 60_000).toISOString(),
    });
    h.assessmentGet.mockResolvedValue({ docs: [fresh] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();

    const older = assessment({ ...fresh.data(), sentAt: new Date(NOW - 11 * DAY).toISOString() });
    h.assessmentGet.mockResolvedValue({ docs: [older] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_123_before_3');
  });

  it('does not say "due today" once the due day is over', async () => {
    // Due late on 19 Dec UTC; the tick comes at noon on 20 Dec, still inside the 24 hour window.
    const late = assessment({ dueAt: '2026-12-19T22:00:00.000Z', dueDate: '2026-12-19' });
    h.assessmentGet.mockResolvedValue({ docs: [late] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_123_on_due');
    const { message } = queuedMail();
    expect(message.subject).toBe('Due 19 December 2026: security assessment for Northwind Health');
    expect(message.text).toContain('It was due on 19 December 2026.');
    expect(message.text).not.toContain('today');
  });

  it('queues nothing without any usable address', async () => {
    h.assessmentGet.mockResolvedValue({
      docs: [overdue(3, { vendorId: '', inviteEmail: 'not an address' })],
    });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerSet).not.toHaveBeenCalled();
  });

  it('reads the organization name when the assessment does not carry it', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, { requesterOrgName: null })] });
    h.orgGet.mockResolvedValue({ exists: true, data: () => ({ name: '  Contoso\r\nLabs ' }) });
    await processAssessmentReminders(NOW);
    expect(h.orgGet).toHaveBeenCalledWith('org_123');
    expect(queuedMail().message.subject).toBe('Overdue: security assessment for Contoso Labs');
  });

  it('keeps a line break in a stored name out of the subject', async () => {
    h.assessmentGet.mockResolvedValue({
      docs: [overdue(3, { requesterOrgName: 'Northwind\r\nBcc: x@evil.example' })],
    });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(queuedMail().message.subject).not.toMatch(/[\r\n]/);
  });

  it('queues nothing when the public address of the app is not configured', async () => {
    delete process.env.PUBLIC_APP_URL;
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3)] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.collection).not.toHaveBeenCalled();
  });

  it('one unreadable record does not stop the reminders behind it', async () => {
    h.assessmentGet.mockResolvedValue({
      docs: [overdue(3, {}, 'asm_bad'), overdue(3, {}, 'asm_good')],
    });
    h.vendorGet.mockRejectedValueOnce(new Error('unavailable'));
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledTimes(1);
    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_good_after_3');
  });

  it('scans by due date in order, inside the window a schedule can act on', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [] });
    await processAssessmentReminders(NOW);
    expect(h.where).toHaveBeenCalledWith('dueAt', '>=', new Date(NOW - 22 * DAY).toISOString());
    expect(h.where).toHaveBeenCalledWith('dueAt', '<=', new Date(NOW + 31 * DAY).toISOString());
    expect(h.orderBy).toHaveBeenCalledWith('dueAt');
    expect(h.limit).toHaveBeenCalledWith(200);
    expect(h.startAfter).not.toHaveBeenCalled();
  });

  it('pages through a full page and stops at the scan limit', async () => {
    const fullPage = Array.from({ length: 200 }, (_, i) =>
      overdue(3, { lastReminderKind: 'after_3' }, `asm_${i}`),
    );
    h.assessmentGet
      .mockResolvedValueOnce({ docs: fullPage })
      .mockResolvedValueOnce({ docs: [overdue(3, {}, 'asm_next')] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.assessmentGet).toHaveBeenCalledTimes(2);
    expect(h.startAfter).toHaveBeenCalledWith(fullPage[199]);

    h.assessmentGet.mockReset();
    h.assessmentGet.mockResolvedValue({ docs: fullPage });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.assessmentGet).toHaveBeenCalledTimes(10);
  });

  it('continues behind the scan limit on the next tick, then starts from the oldest again', async () => {
    const fullPage = Array.from({ length: 200 }, (_, i) =>
      overdue(3, { lastReminderKind: 'after_3' }, `asm_${i}`),
    );
    h.assessmentGet.mockResolvedValue({ docs: fullPage });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);

    h.assessmentGet.mockReset();
    h.startAfter.mockClear();
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, {}, 'asm_behind_the_limit')] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.startAfter).toHaveBeenCalledExactlyOnceWith(fullPage[199]);

    h.startAfter.mockClear();
    await processAssessmentReminders(NOW);
    expect(h.startAfter).not.toHaveBeenCalled();
  });

  it('keeps its place when a page cannot be read, and drops a place that left the window', async () => {
    const fullPage = Array.from({ length: 200 }, (_, i) =>
      overdue(3, { lastReminderKind: 'after_3' }, `asm_${i}`),
    );
    h.assessmentGet.mockResolvedValueOnce({ docs: fullPage }).mockRejectedValueOnce(new Error('unavailable'));
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    h.startAfter.mockClear();
    h.assessmentGet.mockReset();
    h.assessmentGet.mockResolvedValueOnce({ docs: fullPage }).mockRejectedValueOnce(new Error('unavailable'));
    await processAssessmentReminders(NOW);
    expect(h.startAfter).toHaveBeenNthCalledWith(1, fullPage[199]);

    h.startAfter.mockClear();
    h.assessmentGet.mockReset();
    h.assessmentGet.mockResolvedValue({ docs: [] });
    await processAssessmentReminders(NOW + 30 * DAY);
    expect(h.startAfter).not.toHaveBeenCalled();
  });
});

describe('#365 reminder wording', () => {
  const base = {
    organizationName: 'Northwind Health',
    vendorName: 'Example Vendor',
    contactName: '',
    frameworkName: 'SOC 2 readiness',
    dueDay: '2026-12-23',
    portalUrl: buildPortalUrl('https://app.example.test', 'asm 1/x', null),
  };

  it('encodes the assessment id in the link', () => {
    expect(base.portalUrl).toBe('https://app.example.test/portal/asm%201%2Fx');
  });

  it('words the before and due-day reminders with the due day and the link', () => {
    const before = buildReminderMail({
      ...base,
      planned: { kind: 'before_3', phase: 'before', daysUntilDue: 3 },
    });
    expect(before.subject).toBe('Due in 3 days: security assessment for Northwind Health');
    expect(before.text).toContain('Hello,\n\nNorthwind Health asked Example Vendor to complete SOC 2 readiness. It is due on 23 December 2026, in 3 days.');
    expect(before.text).toContain(`Complete it here: ${base.portalUrl}`);

    const due = buildReminderMail({
      ...base,
      planned: { kind: 'on_due', phase: 'due', dueIsToday: true },
    });
    expect(due.subject).toBe('Due today: security assessment for Northwind Health');
    expect(due.text).toContain('It is due today.');
    expect(due.text).toContain(`Complete it here: ${base.portalUrl}`);
  });

  it('uses the singular for one day', () => {
    const one = buildReminderMail({
      ...base,
      planned: { kind: 'before_1', phase: 'before', daysUntilDue: 1 },
    });
    expect(one.subject).toBe('Due in 1 day: security assessment for Northwind Health');
    const late = buildReminderMail({
      ...base,
      dueDay: '',
      planned: { kind: 'after_1', phase: 'overdue', daysLate: 1, step: 1, isLast: false },
    });
    expect(late.text).toContain('It was due and is now 1 day overdue.');
  });
});

describe('#360 private vendor link in reminders', () => {
  const KEY = 'k3yK3yk3yK3yk3yK3yk3yK3yk3yK3yk3yK3yk3yK3y0';
  const record = (overrides: Fields = {}) => ({
    exists: true,
    data: () => ({
      organizationId: 'org_123',
      key: KEY,
      recipientEmail: 'security@example.com',
      version: 0,
      ...overrides,
    }),
  });

  it('reads the link record of the assessment and sends the private link to the fixed recipient', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, { portalLinkProtected: true })] });
    h.linkGet.mockResolvedValue(record());
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.linkGet).toHaveBeenCalledWith('asm_123');
    expect(queuedMail().to).toEqual(['security@example.com']);
    expect(queuedMail().message.text).toContain(`https://app.example.test/portal/asm_123#k=${KEY}\n`);
  });

  it('uses the key that is current at send time after a re-address', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, { portalLinkProtected: true })] });
    h.linkGet.mockResolvedValue(record({ key: 'newKeyAfterReaddress', version: 1 }));
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(queuedMail().message.text).toContain('/portal/asm_123#k=newKeyAfterReaddress\n');
    expect(queuedMail().message.text).not.toContain(KEY);
  });

  it.each([
    ['the vendor contact was changed after the link was issued', record({ recipientEmail: 'first-contact@example.com' }), 'contact_changed'],
    ['the record names no recipient', record({ recipientEmail: null }), 'contact_changed'],
    ['the record belongs to another organization', record({ organizationId: 'org_other' }), 'link_other_organization'],
    ['the record holds no key', record({ key: '' }), 'link_no_key'],
    ['the record of a protected assessment is missing', { exists: false, data: () => undefined }, 'link_record_missing'],
  ])('queues nothing and notes the hold once when %s', async (_label, link, reason) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, { portalLinkProtected: true })] });
    h.linkGet.mockResolvedValue(link);
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    // The hold is recorded, the reminder step is not marked as sent.
    expect(h.markerSet).toHaveBeenCalledTimes(1);
    expect(h.markerSet).toHaveBeenCalledWith({ vendorMailHeld: reason });
    expect(warn).toHaveBeenCalledWith(`[reminder-worker] assessment asm_123: vendor email held (${reason})`);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('@');

    // Later passes with the hold already noted: no write, no log line.
    h.markerSet.mockClear();
    warn.mockClear();
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, { portalLinkProtected: true, vendorMailHeld: reason })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.markerSet).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('after a re-address: new queue id, new link, and the hold is cleared', async () => {
    h.assessmentGet.mockResolvedValue({
      docs: [overdue(3, { portalLinkProtected: true, vendorMailHeld: 'contact_changed' })],
    });
    h.linkGet.mockResolvedValue(record({ key: 'newKeyAfterReaddress', version: 2 }));
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_123_after_3_v2');
    expect(h.markerSet).toHaveBeenCalledWith(
      expect.objectContaining({ lastReminderKind: 'after_3', vendorMailHeld: FieldValue.delete() }),
    );
  });

  it.each([
    ['the vendor has submitted', { status: 'Under Review', portalOpen: false }],
    ['reminders were switched off', { reminderScheduleId: 'none' }],
  ])('clears a stale hold once nothing is due to the vendor because %s', async (_label, overrides) => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3, { vendorMailHeld: 'contact_changed', ...overrides })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.markerSet).toHaveBeenCalledTimes(1);
    expect(h.markerSet).toHaveBeenCalledWith({ vendorMailHeld: FieldValue.delete() });
  });

  it('keeps the plain queue id while the link was never re-addressed', () => {
    expect(assessmentReminderQueueId('asm_123', 'after_3')).toBe('assessment-reminder_asm_123_after_3');
    expect(assessmentReminderQueueId('asm_123', 'after_3', 0)).toBe('assessment-reminder_asm_123_after_3');
    expect(assessmentReminderQueueId('asm_123', 'after_3', 3)).toBe('assessment-reminder_asm_123_after_3_v3');
  });

  it('keeps the id-only link for an assessment from before private links', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [overdue(3)] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(queuedMail().message.text).toContain('https://app.example.test/portal/asm_123\n');
    expect(queuedMail().message.text).not.toContain('#k=');
  });
});

describe('reminders after the due date was moved (#436 B1)', () => {
  it('queues under an id that carries the due revision and stamps the revision on the marker', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [assessment({ dueRevision: 2 })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_123_on_due_d2');
    expect(h.markerSet).toHaveBeenCalledWith({
      lastReminderKind: 'on_due',
      lastReminderAt: new Date(NOW).toISOString(),
      lastReminderRevision: 2,
      vendorMailHeld: FieldValue.delete(),
    });
  });

  it('records the reminder for a moved date under its own mail id', async () => {
    h.assessmentGet.mockResolvedValue({ docs: [assessment({ dueRevision: 2 })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    const moved = h.auditCreate.mock.calls[0]?.[0] as { eventId: string; envelope: { payload: { mailId: string } } };
    expect(moved.envelope.payload.mailId).toBe('assessment-reminder_asm_123_on_due_d2');
    // A different entry from the one for the same reminder before the date moved.
    h.auditCreate.mockClear();
    h.assessmentGet.mockResolvedValue({ docs: [assessment()] });
    await processAssessmentReminders(NOW);
    const original = h.auditCreate.mock.calls[0]?.[0] as { eventId: string };
    expect(original.eventId).not.toBe(moved.eventId);
  });

  it('a marker written for the old date does not hide the same reminder for the new date', async () => {
    // What a pass that overlapped the change leaves behind: the old kind, no (or an older) revision.
    h.assessmentGet.mockResolvedValue({ docs: [assessment({ dueRevision: 2, lastReminderKind: 'on_due' })] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    h.mailCreate.mockClear();
    h.assessmentGet.mockResolvedValue({
      docs: [assessment({ dueRevision: 2, lastReminderKind: 'on_due', lastReminderRevision: 1 })],
    });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
  });

  it('a marker for the current date still stops a second reminder of the same kind', async () => {
    h.assessmentGet.mockResolvedValue({
      docs: [assessment({ dueRevision: 2, lastReminderKind: 'on_due', lastReminderRevision: 2 })],
    });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
  });

  it('holds back "due in 3 days" for a day after the new date was announced, then sends it', async () => {
    const dueAt = new Date(NOW + 3 * DAY - 3_600_000).toISOString();
    const moved = (agoMs: number) =>
      assessment({
        dueAt,
        dueDate: dueAt.slice(0, 10),
        dueRevision: 1,
        sentAt: new Date(NOW - 20 * DAY).toISOString(),
        dueDateChangedAt: new Date(NOW - agoMs).toISOString(),
      });
    h.assessmentGet.mockResolvedValue({ docs: [moved(10 * 60_000)] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    h.assessmentGet.mockResolvedValue({ docs: [moved(DAY + 60_000)] });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailDoc).toHaveBeenCalledWith('assessment-reminder_asm_123_before_3_d1');
  });
});

describe('#436 B4: an automatic reminder is recorded with its email', () => {
  const auditEntry = (call = 0) =>
    h.auditCreate.mock.calls[call]?.[0] as {
      eventId: string;
      state: string;
      envelope: Record<string, any>;
    };

  it('queues the email and one audit entry together', async () => {
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);

    expect(h.mailCreate).toHaveBeenCalledTimes(1);
    expect(h.auditCreate).toHaveBeenCalledTimes(1);
    const entry = auditEntry();
    expect(entry.eventId).toMatch(/^mat_[0-9a-f]{64}$/);
    expect(h.auditDoc).toHaveBeenCalledWith(entry.eventId);
    expect(entry.state).toBe('pending');
    expect(entry.envelope).toMatchObject({
      tenantId: 'org_123',
      eventType: 'assessment.reminder_queued',
      actorId: null,
      actorType: 'worker',
      objectType: 'assessment',
      objectId: 'asm_123',
      createdAt: new Date(NOW).toISOString(),
      payload: {
        vendorId: 'ven_1',
        reminderKind: 'on_due',
        mailId: 'assessment-reminder_asm_123_on_due',
        toDomain: 'example.com',
        automatic: true,
      },
    });
  });

  it('never puts the vendor link or the email text into the audit entry', async () => {
    const key = 'PRIVATEKEY'.padEnd(43, 'x');
    h.assessmentGet.mockResolvedValue({ docs: [assessment({ portalLinkProtected: true })] });
    h.linkGet.mockResolvedValue({
      exists: true,
      data: () => ({ organizationId: 'org_123', key, recipientEmail: 'security@example.com', version: 0 }),
    });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(queuedMail().message.text).toContain(key);
    const text = JSON.stringify(auditEntry());
    expect(text).not.toContain(key);
    expect(text).not.toContain('security@example.com');
    expect(text).not.toContain('/portal/');
  });

  it('gives the same reminder the same entry id on every pass', async () => {
    await processAssessmentReminders(NOW);
    await processAssessmentReminders(NOW + 60_000);
    expect(auditEntry(0).eventId).toBe(auditEntry(1).eventId);
  });

  it('uses a different entry for a different reminder of the same assessment', async () => {
    await processAssessmentReminders(NOW);
    h.assessmentGet.mockResolvedValue({ docs: [overdue(7, { reminderSchedule: { daysBeforeDue: 3, onDue: true, daysAfterDue: 7 } })] });
    await processAssessmentReminders(NOW);
    expect(auditEntry(0).eventId).not.toBe(auditEntry(1).eventId);
  });

  it('sets no marker when the transaction fails', async () => {
    h.auditCreate.mockRejectedValueOnce(new Error('unavailable'));
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.markerSet).not.toHaveBeenCalled();
  });

  it('adds the missing entry when the email was queued earlier, without a second email', async () => {
    h.mailGet.mockResolvedValue({ exists: true });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.auditCreate).toHaveBeenCalledTimes(1);
    expect(auditEntry().envelope.eventType).toBe('assessment.reminder_queued');
    expect(h.markerSet).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when both already exist', async () => {
    h.mailGet.mockResolvedValue({ exists: true });
    h.auditGet.mockResolvedValue({ exists: true });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.auditCreate).not.toHaveBeenCalled();
    expect(h.markerSet).toHaveBeenCalledTimes(1);
  });

  it('still queues the email when only the entry exists: an entry never stands in for an email', async () => {
    h.auditGet.mockResolvedValue({ exists: true });
    await expect(processAssessmentReminders(NOW)).resolves.toBe(1);
    expect(h.mailCreate).toHaveBeenCalledTimes(1);
    expect(h.auditCreate).not.toHaveBeenCalled();
  });
});
