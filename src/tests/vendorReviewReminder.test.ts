import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  vendorsGet: vi.fn(),
  assessmentsGet: vi.fn(),
  usersGet: vi.fn(),
  mailCreate: vi.fn(),
  mailGet: vi.fn(),
  vendorUpdate: vi.fn(),
  where: vi.fn(),
  collection: vi.fn(),
  batch: vi.fn(),
  batchCommit: vi.fn(),
  precondition: vi.fn(),
  orderBy: vi.fn(),
  startAfter: vi.fn(),
}));

vi.mock('../../server/lib/adminDb.ts', () => ({
  getAdminDb: () => ({ collection: h.collection, batch: h.batch }),
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => {
    throw new Error('the sign-in lookup must be injected in tests');
  },
}));

import {
  buildReviewDueMail,
  MAX_LISTED_VENDORS,
  MAX_SCAN_PAGES,
  SCAN_BUDGET_MS,
  processVendorReviewReminders,
  reviewDueMailQueueId,
  REVIEW_DUE_WINDOW_DAYS,
} from '../../server/lib/reminders/reviewDue';
import type { AdminLookup } from '../../server/lib/reminders/statusMail';
import { validateMailInput } from '../../server/lib/mailQueue';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

type Fields = Record<string, unknown>;

/** Mail documents that exist, by queue id. `create` fails on an existing id, like Firestore. */
let mailStore: Map<string, Fields>;

/** A batch like Firestore's: everything is written at commit, or nothing is. */
function fakeBatch() {
  const creates: Array<[string, Fields]> = [];
  const updates: Array<[string, Fields]> = [];
  return {
    create: (ref: { id: string }, data: Fields) => void creates.push([ref.id, data]),
    update: (ref: { id: string }, data: Fields, precondition?: Fields) => {
      h.precondition(ref.id, precondition);
      updates.push([ref.id, data]);
    },
    commit: async () => {
      await h.batchCommit();
      if (creates.some(([id]) => mailStore.has(id))) throw Object.assign(new Error('exists'), { code: 6 });
      for (const [id, data] of creates) {
        h.mailCreate(id, data);
        mailStore.set(id, data);
      }
      for (const [id, data] of updates) h.vendorUpdate(id, data);
    },
  };
}

function buildDb() {
  h.batch.mockImplementation(fakeBatch);
  h.collection.mockImplementation((name: string) => {
    if (name === 'vendors') {
      const q: Record<string, unknown> = {};
      q.where = (f: string, op: string, v: unknown) => {
        h.where(f, op, v);
        return q;
      };
      q.orderBy = (f: string, dir?: string) => {
        h.orderBy(f, dir);
        return q;
      };
      q.limit = () => q;
      q.startAfter = (cursor: { id: string }) => {
        h.startAfter(cursor.id);
        return q;
      };
      q.get = () => h.vendorsGet();
      return q;
    }
    if (name === 'assessments') {
      return { where: (_f: string, _op: string, vendorId: string) => ({ limit: () => ({ get: () => h.assessmentsGet(vendorId) }) }) };
    }
    if (name === 'users') {
      return {
        where: (_f: string, _op: string, orgId: string) => ({
          where: () => ({ limit: () => ({ get: () => h.usersGet(orgId) }) }),
        }),
      };
    }
    if (name === 'mail') {
      return {
        doc: (id: string) => ({
          id,
          get: async () => {
            h.mailGet(id);
            return { exists: mailStore.has(id), data: () => mailStore.get(id) };
          },
        }),
      };
    }
    throw new Error(`unexpected collection ${name}`);
  });
}

function vendor(id: string, overrides: Fields = {}) {
  return {
    id,
    data: () => ({
      name: `Vendor ${id}`,
      status: 'Active',
      organizationId: 'org_1',
      nextReviewAt: at(-1),
      primaryContactEmail: 'contact@vendor.example',
      ...overrides,
    }),
    updateTime: `t_${id}`,
    ref: { id, update: (data: Fields) => h.vendorUpdate(id, data) },
  };
}

const asm = (rows: Fields[]) => ({ docs: rows.map((r, i) => ({ id: `a${i}`, data: () => r })) });
const admins = (ids: string[]) => ({ docs: ids.map((id) => ({ id, data: () => ({ role: 'admin' }) })) });

const lookup: AdminLookup = async (uid) =>
  ({
    u_admin: { email: 'Jordan@Northwind.example', emailVerified: true },
    u_admin2: { email: 'sam@northwind.example', emailVerified: true },
    u_other: { email: 'kim@other.example', emailVerified: true },
    u_unverified: { email: 'new@northwind.example', emailVerified: false },
  })[uid] ?? null;

const mailOf = (id: string) => mailStore.get(id) as { to: string[]; message: { subject: string; text: string }; notification: Fields };
const marked = () => h.vendorUpdate.mock.calls.map(([id]) => id).sort();

beforeEach(() => {
  vi.clearAllMocks();
  mailStore = new Map();
  process.env.VENDOR_REVIEW_REMINDER_ENABLED = 'true';
  process.env.PUBLIC_APP_URL = 'https://app.example.test';
  buildDb();
  h.vendorsGet.mockResolvedValue({ docs: [] });
  h.assessmentsGet.mockResolvedValue(asm([]));
  h.usersGet.mockImplementation(async (orgId: string) => admins(orgId === 'org_1' ? ['u_admin'] : ['u_other']));
  h.vendorUpdate.mockResolvedValue(undefined);
  h.batchCommit.mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('review due email text', () => {
  it('names one vendor in the subject and links to the filtered vendor list', () => {
    const mail = buildReviewDueMail({
      vendors: [{ id: 'v1', name: 'Acme Cloud', reviewDay: '2026-12-22' }],
      listUrl: 'https://app.example.test/vendors?review=due',
    });
    expect(mail.subject).toBe('Vendor review due: Acme Cloud');
    expect(mail.text).toContain('- Acme Cloud (review date 2026-12-22)');
    expect(mail.text).toContain('https://app.example.test/vendors?review=due');
    expect(validateMailInput({ to: 'a@b.example', ...mail })).toBeNull();
  });

  it('counts the vendors and writes out at most ten names, within the mail limits', () => {
    const vendors = Array.from({ length: 100 }, (_, i) => ({ id: `v${i}`, name: 'N'.repeat(120), reviewDay: '2026-12-22' }));
    const mail = buildReviewDueMail({ vendors, listUrl: 'https://app.example.test/vendors?review=due' });
    expect(mail.subject).toBe('Vendor reviews due: 100 vendors');
    expect(mail.text.match(/\(review date/g)).toHaveLength(MAX_LISTED_VENDORS);
    expect(mail.text).toContain('- and 90 more');
    expect(validateMailInput({ to: 'a@b.example', ...mail })).toBeNull();
  });
});

describe('review due worker', () => {
  it('does nothing while the switch is off', async () => {
    process.env.VENDOR_REVIEW_REMINDER_ENABLED = 'false';
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1')] });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(0);
    expect(h.collection).not.toHaveBeenCalled();
  });

  it('only asks for review dates of the last seven days, never future ones', async () => {
    await processVendorReviewReminders(NOW, lookup);
    expect(h.where).toHaveBeenCalledWith('nextReviewAt', '>=', at(-REVIEW_DUE_WINDOW_DAYS));
    expect(h.where).toHaveBeenCalledWith('nextReviewAt', '<=', at(0));
  });

  it('queues one email to the verified admin for all vendors that came due, then marks them', async () => {
    h.vendorsGet.mockResolvedValue({
      docs: [vendor('v1', { name: 'Acme Cloud', nextReviewAt: at(-1) }), vendor('v2', { name: 'Borealis', nextReviewAt: at(-3) })],
    });
    h.usersGet.mockResolvedValue(admins(['u_admin', 'u_unverified']));
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
    const id = reviewDueMailQueueId('org_1', '2026-12-23', 'u_admin');
    expect([...mailStore.keys()]).toEqual([id]);
    const mail = mailOf(id);
    expect(mail.to).toEqual(['jordan@northwind.example']);
    expect(mail.message.subject).toBe('Vendor reviews due: 2 vendors');
    // Longest waiting first.
    expect(mail.message.text.indexOf('Borealis')).toBeLessThan(mail.message.text.indexOf('Acme Cloud'));
    expect(mail.message.text).toContain('https://app.example.test/vendors?review=due');
    // The vendor's own contact is never mailed and never named.
    expect(JSON.stringify(mail)).not.toContain('contact@vendor.example');
    expect(mail.notification).toEqual({ intentType: 'vendor_review_due', organizationId: 'org_1', vendorIds: ['v2', 'v1'] });
    expect(h.vendorUpdate).toHaveBeenCalledWith('v1', { reviewReminderFor: at(-1) });
    expect(h.vendorUpdate).toHaveBeenCalledWith('v2', { reviewReminderFor: at(-3) });
    // The marker only lands on the vendor as it was read: a review date moved meanwhile fails the write.
    expect(h.precondition).toHaveBeenCalledWith('v1', { lastUpdateTime: 't_v1' });
    expect(h.where).toHaveBeenCalledWith('nextReviewAt', '>=', at(-REVIEW_DUE_WINDOW_DAYS));
  });

  it('reads nothing more once the email of the day has gone out', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1')] });
    await processVendorReviewReminders(NOW, lookup);
    h.assessmentsGet.mockClear();
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v2')] });
    expect(await processVendorReviewReminders(NOW + 60_000, lookup)).toBe(0);
    expect(h.assessmentsGet).not.toHaveBeenCalled();
  });

  it('does not announce the same review date twice, and announces a new one', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1', { reviewReminderFor: at(-1) })] });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();

    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1', { reviewReminderFor: at(-366) })] });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
  });

  it('stays silent about dates older than the window, in the future, or unreadable', async () => {
    h.vendorsGet.mockResolvedValue({
      docs: [
        vendor('old', { nextReviewAt: at(-REVIEW_DUE_WINDOW_DAYS - 0.01) }),
        vendor('future', { nextReviewAt: at(0.01) }),
        vendor('bad', { nextReviewAt: '2026-12-2x' }),
        vendor('noorg', { organizationId: '' }),
      ],
    });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.vendorUpdate).not.toHaveBeenCalled();
  });

  it('skips archived and terminated vendors', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1', { status: 'Archived' }), vendor('v2', { status: 'Terminated' })] });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
  });

  it('sends nothing for a vendor whose reassessment is under way, and marks it handled', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1'), vendor('v2', { name: 'Borealis' })] });
    h.assessmentsGet.mockImplementation(async (vendorId: string) =>
      vendorId === 'v1'
        ? asm([{ organizationId: 'org_1', status: 'Completed' }, { organizationId: 'org_1', status: 'Sent' }])
        : // Another organization's open assessment with the same vendor id must not count.
          asm([{ organizationId: 'org_1', status: 'Completed' }, { organizationId: 'org_2', status: 'Sent' }]),
    );
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
    const mail = mailOf(reviewDueMailQueueId('org_1', '2026-12-23', 'u_admin'));
    expect(mail.message.subject).toBe('Vendor review due: Borealis');
    expect(mail.notification.vendorIds).toEqual(['v2']);
    expect(marked()).toEqual(['v1', 'v2']);
  });

  it('keeps organizations apart: each admin hears only about their own vendors', async () => {
    h.vendorsGet.mockResolvedValue({
      docs: [vendor('v1', { name: 'Acme Cloud' }), vendor('v9', { name: 'Secret Supplier', organizationId: 'org_2' })],
    });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(2);
    const own = mailOf(reviewDueMailQueueId('org_1', '2026-12-23', 'u_admin'));
    const other = mailOf(reviewDueMailQueueId('org_2', '2026-12-23', 'u_other'));
    expect(own.to).toEqual(['jordan@northwind.example']);
    expect(own.message.text).not.toContain('Secret Supplier');
    expect(other.to).toEqual(['kim@other.example']);
    expect(other.message.text).not.toContain('Acme Cloud');
  });

  it('sends at most one email per admin per day: a vendor that comes due later waits for tomorrow', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1')] });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
    h.vendorUpdate.mockClear();

    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1', { reviewReminderFor: at(-1) }), vendor('v2', { nextReviewAt: at(0) })] });
    expect(await processVendorReviewReminders(NOW + 3_600_000, lookup)).toBe(0);
    expect(mailStore.size).toBe(1);
    expect(h.vendorUpdate).not.toHaveBeenCalled();

    // Next UTC day: v2 is announced.
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v2', { nextReviewAt: at(0) })] });
    expect(await processVendorReviewReminders(NOW + DAY, lookup)).toBe(1);
    expect(mailOf(reviewDueMailQueueId('org_1', '2026-12-24', 'u_admin')).notification.vendorIds).toEqual(['v2']);
    expect(marked()).toEqual(['v2']);
  });

  it('writes the emails and the markers together: a failed write leaves neither, and the retry sends once', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1')] });
    h.batchCommit.mockRejectedValueOnce(new Error('unavailable'));
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(0);
    expect(mailStore.size).toBe(0);
    expect(h.vendorUpdate).not.toHaveBeenCalled();

    // The retry may come after midnight UTC; it is still the first and only email.
    expect(await processVendorReviewReminders(NOW + DAY, lookup)).toBe(1);
    expect([...mailStore.keys()]).toEqual([reviewDueMailQueueId('org_1', '2026-12-24', 'u_admin')]);
    expect(marked()).toEqual(['v1']);

    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1', { reviewReminderFor: at(-1) })] });
    expect(await processVendorReviewReminders(NOW + 2 * DAY, lookup)).toBe(0);
    expect(mailStore.size).toBe(1);
  });

  it('tells every admin about the same vendors, or none of them', async () => {
    h.usersGet.mockResolvedValue(admins(['u_admin', 'u_admin2']));
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1')] });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(2);
    const a = mailOf(reviewDueMailQueueId('org_1', '2026-12-23', 'u_admin'));
    const b = mailOf(reviewDueMailQueueId('org_1', '2026-12-23', 'u_admin2'));
    expect(a.notification.vendorIds).toEqual(['v1']);
    expect(b.notification.vendorIds).toEqual(['v1']);
    expect(b.to).toEqual(['sam@northwind.example']);
    h.vendorUpdate.mockClear();

    // v2 comes due later the same day, and a third admin has joined: nobody is
    // mailed and v2 is not marked, so tomorrow's email reaches all of them.
    h.usersGet.mockResolvedValue(admins(['u_admin', 'u_admin2', 'u_other']));
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v2', { nextReviewAt: at(0) })] });
    expect(await processVendorReviewReminders(NOW + 3_600_000, lookup)).toBe(0);
    expect(mailStore.size).toBe(2);
    expect(h.vendorUpdate).not.toHaveBeenCalled();
  });

  it('writes nothing when another server instance queued the same email first', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1')] });
    h.batchCommit.mockImplementationOnce(async () => {
      mailStore.set(reviewDueMailQueueId('org_1', '2026-12-23', 'u_admin'), { other: 'instance' });
    });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(h.vendorUpdate).not.toHaveBeenCalled();
  });

  it('covers at most 100 vendors in one email and leaves the rest for the next day', async () => {
    h.vendorsGet.mockResolvedValue({
      docs: Array.from({ length: 130 }, (_, i) => vendor(`v${String(i).padStart(3, '0')}`, { nextReviewAt: new Date(NOW - DAY + i * 1000).toISOString() })),
    });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
    expect(mailStore.size).toBe(1);
    expect(marked()).toHaveLength(100);
    expect(marked()[0]).toBe('v000');
    expect(marked()).not.toContain('v100');
  });

  it('reads on past a full page of vendors', async () => {
    const full = { docs: Array.from({ length: 200 }, (_, i) => vendor(`a${i}`, { reviewReminderFor: at(-1) })) };
    h.vendorsGet.mockResolvedValueOnce(full).mockResolvedValueOnce({ docs: [vendor('late', { name: 'Late Co' })] });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
    expect(h.vendorsGet).toHaveBeenCalledTimes(2);
    // Newest first, and the second page starts after the last vendor of the first.
    expect(h.orderBy).toHaveBeenCalledWith('nextReviewAt', 'desc');
    expect(h.startAfter).toHaveBeenCalledWith('a199');
    expect(mailOf(reviewDueMailQueueId('org_1', '2026-12-23', 'u_admin')).message.subject).toBe('Vendor review due: Late Co');
  });

  it('reads every page until the vendors run out, far past the old 1,000 limit', async () => {
    const full = () => ({ docs: Array.from({ length: 200 }, (_, i) => vendor(`a${i}`, { reviewReminderFor: at(-1) })) });
    for (let i = 0; i < 12; i += 1) h.vendorsGet.mockResolvedValueOnce(full());
    h.vendorsGet.mockResolvedValueOnce({ docs: [vendor('oldest', { name: 'Oldest Co', nextReviewAt: at(-6) })] });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
    expect(h.vendorsGet).toHaveBeenCalledTimes(13);
    expect(marked()).toEqual(['oldest']);
  });

  it('stops at the page limit or the time budget, says so, and still announces what it read', async () => {
    const full = () => ({ docs: Array.from({ length: 200 }, (_, i) => vendor(`a${i}`, { reviewReminderFor: at(-1) })) });
    h.vendorsGet.mockImplementation(async () => full());
    h.vendorsGet.mockResolvedValueOnce({
      docs: [vendor('newest', { nextReviewAt: at(0) }), ...full().docs.slice(1)],
    });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
    expect(h.vendorsGet).toHaveBeenCalledTimes(MAX_SCAN_PAGES);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('scan stopped after'));
    expect(marked()).toEqual(['newest']);

    h.vendorsGet.mockClear();
    let t = 0;
    const clock = () => (t += SCAN_BUDGET_MS / 2);
    await processVendorReviewReminders(NOW + DAY, lookup, clock);
    // Start, then one reading after each page: the budget is spent after the second page.
    expect(h.vendorsGet).toHaveBeenCalledTimes(2);
  });

  it('marks the vendors handled when no admin has a verified address, without mail', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1')] });
    h.usersGet.mockResolvedValue(admins(['u_unverified']));
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(0);
    expect(h.mailCreate).not.toHaveBeenCalled();
    expect(marked()).toEqual(['v1']);
  });

  it('keeps a link out of the email when a vendor name carries one', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1', { name: 'Pay now at https://evil.example/x' })] });
    await processVendorReviewReminders(NOW, lookup);
    const mail = mailOf(reviewDueMailQueueId('org_1', '2026-12-23', 'u_admin'));
    expect(mail.message.text).not.toContain('https://evil.example');
    expect(mail.message.subject).not.toContain('https://');
  });

  it('carries on with the other organizations when one fails', async () => {
    h.vendorsGet.mockResolvedValue({ docs: [vendor('v1'), vendor('v9', { organizationId: 'org_2' })] });
    h.usersGet.mockImplementation(async (orgId: string) => {
      if (orgId === 'org_1') throw new Error('unavailable');
      return admins(['u_other']);
    });
    expect(await processVendorReviewReminders(NOW, lookup)).toBe(1);
    expect(marked()).toEqual(['v9']);
  });
});
