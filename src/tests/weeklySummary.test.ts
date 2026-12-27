import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Fields = Record<string, unknown>;

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('../../server/lib/adminDb.ts', () => ({ getAdminDb: () => h.db }));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => {
    throw new Error('the sign-in lookup must be injected in tests');
  },
}));

import {
  buildWeeklySummaryMail,
  MAX_LISTED,
  MAX_RECORDS_PER_ORG,
  openWeek,
  processWeeklySummaries,
  resetWeeklySummaryState,
  SEND_WINDOW_HOURS,
  summarize,
  weeklySummaryQueueId,
  worthSending,
} from '../../server/lib/reminders/weeklySummary';
import type { AdminLookup } from '../../server/lib/reminders/statusMail';
import { weeklySummaryMayMail } from '../../server/lib/reminders/weeklySummarySettings';
import { validateMailInput } from '../../server/lib/mailQueue';

// Monday 28 Dec 2026, 14:00 UTC: one hour into the send window.
const NOW = Date.parse('2026-12-28T14:00:00.000Z');
const WEEK = '2026-12-28';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

const waiting = (o: Fields = {}) => ({
  vendorId: 'v1', vendorName: 'Acme Hosting', frameworkName: 'SOC 2 questionnaire',
  status: 'Under Review', portalOpen: false, sentAt: at(-20), completedAt: at(-3), ...o,
});
const open = (o: Fields = {}) => ({
  vendorId: 'v2', vendorName: 'Borealis Mail', frameworkName: 'Security basics',
  status: 'In Progress', sentAt: at(-20), dueAt: at(-2), dueDate: undefined as string | undefined, ...o,
});

describe('#436 B9: when the weekly summary may be sent', () => {
  it('opens on Monday at the hour and stays open for the catch-up window only', () => {
    const monday13 = Date.parse('2026-12-28T13:00:00.000Z');
    expect(openWeek(monday13 - 1, 13)).toBeNull();
    expect(openWeek(monday13, 13)).toBe(WEEK);
    expect(openWeek(monday13 + SEND_WINDOW_HOURS * HOUR - 1, 13)).toBe(WEEK);
    expect(openWeek(monday13 + SEND_WINDOW_HOURS * HOUR, 13)).toBeNull();
    for (const day of ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']) {
      expect(openWeek(Date.parse(`${day}T13:30:00.000Z`), 13), day).toBeNull();
    }
    expect(openWeek(Date.parse('2027-01-04T13:00:00.000Z'), 13)).toBe('2027-01-04');
  });

  it('a late hour keeps its window open into the next days, also across Monday midnight', () => {
    // Hour 23: the window runs from Monday 23:00 to Wednesday 11:00.
    expect(openWeek(Date.parse('2026-12-28T22:59:00.000Z'), 23)).toBeNull();
    expect(openWeek(Date.parse('2026-12-29T09:00:00.000Z'), 23)).toBe(WEEK);
    expect(openWeek(Date.parse('2026-12-30T10:59:00.000Z'), 23)).toBe(WEEK);
    expect(openWeek(Date.parse('2026-12-30T11:00:00.000Z'), 23)).toBeNull();
    expect(openWeek(Number.NaN, 13)).toBeNull();
  });

  it('gives each admin one queue id per workspace and week', () => {
    expect(weeklySummaryQueueId('org/1', WEEK, 'u 1')).toBe('weekly-summary_org-1_20261228_u-1');
  });
});

describe('#436 B9: what the weekly summary says', () => {
  it('sorts each assessment into what waits for the customer and what waits for the vendor', () => {
    const s = summarize(
      [
        waiting(),
        waiting({ vendorName: 'Older', completedAt: at(-9) }),
        // Reopened for corrections: with the vendor again, not waiting for a decision.
        waiting({ vendorName: 'Reopened', status: 'In Progress', portalOpen: true, dueAt: at(30) }),
        open(),
        open({ vendorName: 'Due soon', dueAt: at(3) }),
        open({ vendorName: 'Due later', dueAt: at(8) }),
        open({ vendorName: 'Never sent', status: 'Not Started', sentAt: undefined }),
        open({ vendorName: 'Archived', status: 'Archived', sentAt: at(-1) }),
        open({ vendorName: 'Done', status: 'Completed', completedAt: at(-2), decidedAt: at(-1) }),
        // Answered weeks ago, decided this week: the decision moved completedAt, the snapshot keeps the submission.
        open({ vendorName: 'Old answers', status: 'Completed', completedAt: at(-1), decidedAt: at(-1), submittedSnapshot: { submittedAt: at(-30) } }),
        open({ vendorName: 'Sent this week', status: 'Sent', sentAt: at(-1), dueAt: at(20) }),
      ],
      [],
      NOW,
    );
    expect(s.waitingForDecision).toEqual([
      { vendorName: 'Older', detail: 'SOC 2 questionnaire, waiting 9 days' },
      { vendorName: 'Acme Hosting', detail: 'SOC 2 questionnaire, waiting 3 days' },
    ]);
    expect(s.overdue).toEqual([{ vendorName: 'Borealis Mail', detail: 'Security basics, due 2026-12-26, 2 days late' }]);
    expect(s.dueSoon).toEqual([{ vendorName: 'Due soon', detail: 'Security basics, due 2026-12-31' }]);
    // Archived assessments are counted nowhere; answers handed in and then reopened still count as answered.
    expect(s.lastWeek).toEqual({ sent: 1, answered: 3, decided: 2 });
  });

  it('an older row that does not say whether the portal is open waits for a decision, unless it was sent back', () => {
    const s = summarize(
      [
        waiting({ vendorName: 'Older row', portalOpen: undefined }),
        waiting({ vendorName: 'Older row sent back', portalOpen: undefined, decisionOutcome: 'remediate' }),
      ],
      [],
      NOW,
    );
    expect(s.waitingForDecision.map((l) => l.vendorName)).toEqual(['Older row']);
  });

  it('counts waiting by calendar day, as the dashboard does', () => {
    const s = summarize(
      [
        waiting({ vendorName: 'Friday evening', completedAt: '2026-12-25T18:00:00.000Z' }),
        waiting({ vendorName: 'Sunday evening', completedAt: '2026-12-27T20:00:00.000Z' }),
        waiting({ vendorName: 'This morning', completedAt: '2026-12-28T06:00:00.000Z' }),
      ],
      [],
      NOW,
    );
    expect(s.waitingForDecision.map((l) => l.detail)).toEqual([
      'SOC 2 questionnaire, waiting 3 days',
      'SOC 2 questionnaire, waiting 1 day',
      'SOC 2 questionnaire, answers came in today',
    ]);
  });

  it('an archived empty assessment is no activity and causes no email', () => {
    const s = summarize([open({ status: 'Completed', archivedAt: at(-1), completedAt: at(-1), decidedAt: at(-1) })], [], NOW);
    expect(s.lastWeek).toEqual({ sent: 0, answered: 0, decided: 0 });
    expect(worthSending(s)).toBe(false);
  });

  it('counts overdue by calendar day and prefers the stored due day', () => {
    // Due dates are stored at noon UTC; the summary goes out at 13:00 UTC.
    const s = summarize(
      [
        open({ vendorName: 'Today', dueAt: '2026-12-28T12:00:00.000Z' }),
        open({ vendorName: 'Yesterday', dueAt: '2026-12-27T12:00:00.000Z' }),
        open({ vendorName: 'Stored day', dueAt: '2026-12-27T23:30:00.000Z', dueDate: '2026-12-28' }),
        open({ vendorName: 'In a week', dueAt: '2027-01-04T12:00:00.000Z' }),
        open({ vendorName: 'In eight days', dueAt: '2027-01-05T12:00:00.000Z' }),
      ],
      [],
      NOW,
    );
    expect(s.overdue).toEqual([{ vendorName: 'Yesterday', detail: 'Security basics, due 2026-12-27, 1 day late' }]);
    expect(s.dueSoon).toEqual([
      { vendorName: 'Today', detail: 'Security basics, due today' },
      { vendorName: 'Stored day', detail: 'Security basics, due today' },
      { vendorName: 'In a week', detail: 'Security basics, due 2027-01-04' },
    ]);
  });

  it('a questionnaire sent back for corrections is not overdue, and waits for a decision once it is submitted again', () => {
    const back = { decisionOutcome: 'remediate', decidedAt: at(-10), dueAt: at(-30) };
    const s = summarize(
      [
        waiting({ vendorName: 'Sent back', ...back, portalOpen: true }),
        open({ vendorName: 'Correcting', ...back, portalOpen: true }),
        waiting({ vendorName: 'Submitted again', ...back, completedAt: at(-1), submittedSnapshot: { submittedAt: at(-1) } }),
      ],
      [],
      NOW,
    );
    expect(s.overdue).toEqual([]);
    expect(s.dueSoon).toEqual([]);
    expect(s.waitingForDecision).toEqual([{ vendorName: 'Submitted again', detail: 'SOC 2 questionnaire, waiting 1 day' }]);
  });

  it('lists a vendor review as due only while no assessment of that vendor is under way', () => {
    const vendors = [
      { id: 'v1', name: 'Has open assessment', status: 'Active', nextReviewAt: at(-5) },
      { id: 'v3', name: 'Due vendor', status: 'Active', nextReviewAt: at(-40) },
      { id: 'v4', name: 'Not yet', status: 'Active', nextReviewAt: at(5) },
      { id: 'v5', name: 'Retired', status: 'Archived', nextReviewAt: at(-5) },
    ];
    const s = summarize([waiting()], vendors, NOW);
    expect(s.reviewsDue).toEqual([{ vendorName: 'Due vendor', detail: 'review date 2026-11-18' }]);
  });

  it('has nothing to send for a quiet workspace', () => {
    const quiet = summarize([open({ status: 'Completed', completedAt: at(-30), decidedAt: at(-29) })], [], NOW);
    expect(worthSending(quiet)).toBe(false);
    expect(worthSending(summarize([open({ status: 'Completed', decidedAt: at(-1) })], [], NOW))).toBe(true);
    expect(worthSending(summarize([open({ dueAt: at(3) })], [], NOW))).toBe(true);
  });

  it('writes a short plain email with links only to the application', () => {
    const many = Array.from({ length: MAX_LISTED + 3 }, (_, i) => waiting({ vendorName: `Vendor ${i}` }));
    const mail = buildWeeklySummaryMail({
      organizationName: 'Northwind',
      summary: summarize([...many, open()], [{ id: 'v9', name: 'Cobalt', status: 'Active', nextReviewAt: at(-1) }], NOW),
      baseUrl: 'https://app.example',
    });
    expect(mail.subject).toBe('Your weekly summary: 8 waiting for your decision, 1 overdue, 1 vendor review due');
    expect(mail.text).toContain("this week's vendor review summary for Northwind");
    expect(mail.text).toContain('Waiting for your decision (8)\n- Vendor 0: SOC 2 questionnaire, waiting 3 days');
    expect(mail.text).toContain('- and 3 more\nReview the answers: https://app.example/assessments');
    expect(mail.text).toContain('Overdue with the vendor (1)\n- Borealis Mail: Security basics, due 2026-12-26, 2 days late');
    expect(mail.text).toContain('Vendor reviews due (1)\n- Cobalt: review date 2026-12-27\nStart a review: https://app.example/vendors?review=due');
    expect(mail.text).toContain('In the last 7 days: 0 questionnaires sent, 8 answered by vendors, 0 decisions recorded.');
    expect(mail.text).not.toContain('Due in the next 7 days');
    expect(mail.text).toContain('An admin can turn this weekly email off in Settings.');
    expect(validateMailInput({ to: 'a@b.example', ...mail })).toBeNull();
  });

  it('stays within the mail size limit with every section full of long names, and carries no link a customer typed', () => {
    const long = 'N'.repeat(300);
    const rows = Array.from({ length: 40 }, (_, i) => [
      waiting({ vendorName: `${long}${i}`, frameworkName: long }),
      open({ vendorName: `https://evil.example/${i}`, frameworkName: long }),
      open({ vendorName: long, frameworkName: long, dueAt: at(2) }),
    ]).flat();
    const vendors = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, name: long, status: 'Active', nextReviewAt: at(-1) }));
    const mail = buildWeeklySummaryMail({ organizationName: long, summary: summarize(rows, vendors, NOW), baseUrl: 'https://app.example' });
    expect(validateMailInput({ to: 'a@b.example', ...mail })).toBeNull();
    expect(mail.text).not.toContain('evil.example');
    expect(mail.subject).toBe('Your weekly summary: 40 waiting for your decision, 40 overdue, 40 vendor reviews due');
  });
});

/** An in-memory stand-in with just the calls the worker makes. */
function fakeDb(seed: {
  orgs: Record<string, Fields>;
  settings?: Record<string, Fields>;
  assessments?: Fields[];
  vendors?: Array<Fields & { id: string }>;
  admins?: Record<string, string[]>;
}) {
  const settings = new Map(Object.entries(seed.settings ?? {}));
  const mail = new Map<string, Fields>();
  const reads = { assessments: 0, organizations: 0 };
  const fail = { org: '' };
  const selected: Record<string, string[]> = {};
  const rows = (list: Fields[], orgId: string) => ({
    docs: list.filter((r) => r.organizationId === orgId).map((r, i) => ({ id: String(r.id ?? `a${i}`), data: () => r })),
  });
  const settingsRef = (orgId: string) => ({
    kind: 'settings' as const,
    id: orgId,
    get: async () => ({ exists: settings.has(orgId), data: () => settings.get(orgId) }),
    set: async (data: Fields, options: { merge?: boolean }) => {
      expect(options).toEqual({ merge: true });
      settings.set(orgId, { ...settings.get(orgId), ...data });
    },
  });
  const db = {
    collection: (name: string) => {
      if (name === 'organizations') {
        const ids = Object.keys(seed.orgs).sort();
        let after = '';
        const q = {
          orderBy: () => q,
          limit: () => q,
          startAfter: (cursor: { id: string }) => {
            after = cursor.id;
            return q;
          },
          get: async () => {
            reads.organizations += 1;
            return { docs: ids.filter((id) => id > after).slice(0, 200).map((id) => ({ id, data: () => seed.orgs[id] })) };
          },
          doc: (orgId: string) => ({ collection: () => ({ doc: () => settingsRef(orgId) }) }),
        };
        return q;
      }
      if (name === 'assessments' || name === 'vendors') {
        return {
          where: (_f: string, _op: string, orgId: string) => ({
            select: (...fields: string[]) => {
              selected[name] = fields;
              return {
            limit: () => ({
              get: async () => {
                if (name === 'assessments') reads.assessments += 1;
                if (fail.org === orgId) throw new Error('read failed');
                return rows(name === 'assessments' ? seed.assessments ?? [] : seed.vendors ?? [], orgId);
              },
            }),
              };
            },
          }),
        };
      }
      if (name === 'users') {
        return {
          where: (_f: string, _op: string, orgId: string) => ({
            where: () => ({
              limit: () => ({
                get: async () => ({
                  docs: (seed.admins?.[orgId] ?? []).map((id) => ({
                    id,
                    data: () => ({ role: 'admin', ...(id === 'u_invited' ? { seatCountApplied: false } : {}) }),
                  })),
                }),
              }),
            }),
          }),
        };
      }
      if (name === 'mail') return { doc: (id: string) => ({ kind: 'mail' as const, id }) };
      throw new Error(`unexpected collection ${name}`);
    },
    batch: () => {
      const ops: Array<() => void> = [];
      const creates: string[] = [];
      return {
        create: (ref: { id: string }, data: Fields) => {
          creates.push(ref.id);
          ops.push(() => mail.set(ref.id, data));
        },
        set: (ref: { id: string }, data: Fields, options: { merge?: boolean }) => {
          expect(options).toEqual({ merge: true });
          ops.push(() => settings.set(ref.id, { ...settings.get(ref.id), ...data }));
        },
        commit: async () => {
          if (creates.some((id) => mail.has(id))) throw Object.assign(new Error('exists'), { code: 6 });
          ops.forEach((op) => op());
        },
      };
    },
  };
  return { db, settings, mail, reads, fail, selected };
}

const lookup: AdminLookup = async (uid) =>
  ({
    u_a: { email: 'Jordan@Northwind.example', emailVerified: true },
    u_b: { email: 'sam@northwind.example', emailVerified: true },
    u_new: { email: 'new@northwind.example', emailVerified: false },
    u_gone: { email: 'gone@northwind.example', emailVerified: true, disabled: true },
    u_other: { email: 'kim@other.example', emailVerified: true },
    u_invited: { email: 'invited@northwind.example', emailVerified: true },
  })[uid] ?? null;

const seed = () => ({
  orgs: { org_1: { name: 'Northwind' }, org_2: { name: 'Other Co' }, org_quiet: { name: 'Quiet' } },
  assessments: [
    { ...waiting(), organizationId: 'org_1' },
    { ...open(), organizationId: 'org_2' },
    { ...open({ status: 'Completed', completedAt: at(-60) }), organizationId: 'org_quiet' },
  ],
  vendors: [{ id: 'v7', organizationId: 'org_1', name: 'Cobalt', status: 'Active', nextReviewAt: at(-2) }],
  admins: { org_1: ['u_a', 'u_b', 'u_new', 'u_gone', 'u_invited'], org_2: ['u_other'], org_quiet: ['u_a'] },
});

describe('#436 B9: the weekly summary worker', () => {
  beforeEach(() => {
    resetWeeklySummaryState();
    process.env.WEEKLY_SUMMARY_ENABLED = 'true';
    process.env.PUBLIC_APP_URL = 'https://app.example';
    delete process.env.WEEKLY_SUMMARY_HOUR_UTC;
    delete process.env.WEEKLY_SUMMARY_ONLY_DOMAIN;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('does nothing unless the deployment switch is on', async () => {
    delete process.env.WEEKLY_SUMMARY_ENABLED;
    const f = fakeDb(seed());
    h.db = f.db;
    expect(await processWeeklySummaries(NOW, lookup)).toBe(0);
    expect(f.reads.organizations).toBe(0);
  });

  it('does nothing outside the send window', async () => {
    const f = fakeDb(seed());
    h.db = f.db;
    expect(await processWeeklySummaries(Date.parse('2026-12-31T14:00:00.000Z'), lookup)).toBe(0);
    expect(f.reads.organizations).toBe(0);
  });

  it('queues one email per verified admin, each workspace with its own content, and none for a quiet workspace', async () => {
    const f = fakeDb(seed());
    h.db = f.db;
    expect(await processWeeklySummaries(NOW, lookup)).toBe(3);
    expect([...f.mail.keys()].sort()).toEqual([
      `weekly-summary_org_1_20261228_u_a`,
      `weekly-summary_org_1_20261228_u_b`,
      `weekly-summary_org_2_20261228_u_other`,
    ]);
    const one = f.mail.get('weekly-summary_org_1_20261228_u_a') as { to: string[]; message: { subject: string; text: string }; notification: Fields; source: string };
    // The verified sign-in address, lower-cased.
    expect(one.to).toEqual(['jordan@northwind.example']);
    expect(one.source).toBe('guardentra.notify');
    expect(one.notification).toEqual({ intentType: 'weekly_summary', organizationId: 'org_1', week: WEEK });
    expect(one.message.subject).toBe('Your weekly summary: 1 waiting for your decision, 1 vendor review due');
    expect(one.message.text).toContain('Northwind');
    expect(one.message.text).toContain('Acme Hosting');
    // Nothing of another workspace.
    expect(one.message.text).not.toContain('Borealis');
    const other = f.mail.get('weekly-summary_org_2_20261228_u_other') as typeof one;
    expect(other.to).toEqual(['kim@other.example']);
    expect(other.message.text).toContain('Borealis Mail');
    expect(other.message.text).not.toContain('Acme');
    // Every workspace is marked, the quiet one too, so no pass does the work twice.
    for (const org of ['org_1', 'org_2', 'org_quiet']) expect(f.settings.get(org)).toEqual({ weeklySummaryFor: WEEK });
    // Answers, findings and contact details are never read.
    expect(f.selected.assessments).not.toContain('answers');
    expect(f.selected.assessments).toEqual(expect.arrayContaining(['submittedSnapshot.submittedAt', 'decisionOutcome', 'portalOpen', 'dueDate']));
    expect(f.selected.vendors).toEqual(['name', 'status', 'nextReviewAt']);
  });

  it('sends a week once: not on later passes, not from a restarted server, not when another instance was first', async () => {
    const f = fakeDb(seed());
    h.db = f.db;
    await processWeeklySummaries(NOW, lookup);
    const reads = { ...f.reads };
    // Same process: the finished week costs no read at all.
    expect(await processWeeklySummaries(NOW + HOUR, lookup)).toBe(0);
    expect(f.reads).toEqual(reads);
    // A restarted server reads the markers and no assessments.
    resetWeeklySummaryState();
    expect(await processWeeklySummaries(NOW + 2 * HOUR, lookup)).toBe(0);
    expect(f.reads.assessments).toBe(reads.assessments);
    expect(f.mail.size).toBe(3);
    // Another instance queued the email and has not written its marker yet: nothing is written here.
    resetWeeklySummaryState();
    f.settings.delete('org_1');
    expect(await processWeeklySummaries(NOW + 3 * HOUR, lookup)).toBe(0);
    expect(f.settings.has('org_1')).toBe(false);
    expect(f.mail.size).toBe(3);
  });

  it('sends again the next week', async () => {
    const f = fakeDb(seed());
    h.db = f.db;
    await processWeeklySummaries(NOW, lookup);
    expect(await processWeeklySummaries(NOW + 7 * DAY, lookup)).toBe(3);
    expect(f.mail.has('weekly-summary_org_1_20270104_u_a')).toBe(true);
    expect(f.settings.get('org_1')).toEqual({ weeklySummaryFor: '2027-01-04' });
  });

  it('sends nothing to a workspace whose administrator turned it off, and keeps that choice', async () => {
    const f = fakeDb({ ...seed(), settings: { org_1: { weeklySummaryEmail: false, weeklySummaryFor: '2026-12-21' } } });
    h.db = f.db;
    expect(await processWeeklySummaries(NOW, lookup)).toBe(1);
    expect([...f.mail.keys()]).toEqual(['weekly-summary_org_2_20261228_u_other']);
    expect(f.settings.get('org_1')).toEqual({ weeklySummaryEmail: false, weeklySummaryFor: WEEK });
    // Turned on again on the same Monday, and the server restarted: the next email is next week's.
    f.settings.set('org_1', { ...f.settings.get('org_1'), weeklySummaryEmail: true });
    resetWeeklySummaryState();
    expect(await processWeeklySummaries(NOW + HOUR, lookup)).toBe(0);
    expect(await processWeeklySummaries(NOW + 7 * DAY, lookup)).toBe(3);
  });

  it('the marker is merged into the stored choice, never written over it', async () => {
    const f = fakeDb({ ...seed(), settings: { org_1: { weeklySummaryEmail: true, weeklySummaryEmailUpdatedBy: 'u_a' } } });
    h.db = f.db;
    await processWeeklySummaries(NOW, lookup);
    expect(f.settings.get('org_1')).toEqual({ weeklySummaryEmail: true, weeklySummaryEmailUpdatedBy: 'u_a', weeklySummaryFor: WEEK });
  });

  it('a workspace without a verified admin gets no email and is not read further', async () => {
    const f = fakeDb({ ...seed(), admins: { org_1: ['u_new', 'u_gone', 'u_unknown', 'u_invited'] } });
    h.db = f.db;
    expect(await processWeeklySummaries(NOW, lookup)).toBe(0);
    expect(f.mail.size).toBe(0);
    expect(f.reads.assessments).toBe(0);
    expect(f.settings.get('org_1')).toEqual({ weeklySummaryFor: WEEK });
  });

  it('with a domain limit, mails only addresses at exactly that domain', async () => {
    process.env.WEEKLY_SUMMARY_ONLY_DOMAIN = 'other.example';
    const f = fakeDb(seed());
    h.db = f.db;
    expect(await processWeeklySummaries(NOW, lookup)).toBe(1);
    expect([...f.mail.keys()]).toEqual(['weekly-summary_org_2_20261228_u_other']);
  });

  it('the domain limit matches the whole domain, and an empty or broken value allows nobody', () => {
    const may = (email: string | undefined, domain?: string) =>
      weeklySummaryMayMail(email, domain === undefined ? {} : { WEEKLY_SUMMARY_ONLY_DOMAIN: domain });
    expect(may('a@anything.example')).toBe(true);
    expect(may('Admin+Test@Guardentra.com', ' guardentra.com ')).toBe(true);
    for (const outside of [
      'a@gmail.com', 'a@notguardentra.com', 'a@guardentra.com.evil.example', 'a@sub.guardentra.com',
      'guardentra.com@evil.example', '@guardentra.com', 'guardentra.com', '', undefined,
    ]) {
      expect(may(outside, 'guardentra.com'), String(outside)).toBe(false);
    }
    for (const broken of ['', ' ', '*', 'com', '@guardentra.com', 'guardentra.com,gmail.com']) {
      expect(may('a@guardentra.com', broken), broken).toBe(false);
    }
  });

  it('staging switches the email on only together with the limit to our own domain', () => {
    const staging = readFileSync('apphosting.staging.yaml', 'utf8');
    expect(staging).toMatch(/- variable: WEEKLY_SUMMARY_ENABLED\n {4}value: "true"/);
    expect(staging).toMatch(/- variable: WEEKLY_SUMMARY_ONLY_DOMAIN\n {4}value: "guardentra\.com"/);
  });

  it('a workspace that fails does not stop the others and is retried on the next pass', async () => {
    const f = fakeDb(seed());
    h.db = f.db;
    f.fail.org = 'org_1';
    expect(await processWeeklySummaries(NOW, lookup)).toBe(1);
    expect(f.settings.has('org_1')).toBe(false);
    f.fail.org = '';
    expect(await processWeeklySummaries(NOW + HOUR, lookup)).toBe(2);
    expect(f.mail.size).toBe(3);
  });

  it('lists no vendor review as due when not all assessments could be read', async () => {
    const base = seed();
    const filler = Array.from({ length: MAX_RECORDS_PER_ORG }, () => ({ ...open({ status: 'Completed' }), organizationId: 'org_1' }));
    const f = fakeDb({ ...base, assessments: [base.assessments[0], ...filler] });
    h.db = f.db;
    await processWeeklySummaries(NOW, lookup);
    const mail = f.mail.get('weekly-summary_org_1_20261228_u_a') as { message: { text: string } };
    expect(mail.message.text).toContain('Acme Hosting');
    expect(mail.message.text).not.toContain('Vendor reviews due');
  });

  it('reads every workspace across pages', async () => {
    const orgs: Record<string, Fields> = {};
    const assessments: Fields[] = [];
    const admins: Record<string, string[]> = {};
    for (let i = 0; i < 450; i += 1) {
      const id = `org_${String(i).padStart(3, '0')}`;
      orgs[id] = { name: `Org ${i}` };
      assessments.push({ ...waiting(), organizationId: id });
      admins[id] = ['u_a'];
    }
    const f = fakeDb({ orgs, assessments, admins });
    h.db = f.db;
    expect(await processWeeklySummaries(NOW, lookup)).toBe(450);
    expect(f.reads.organizations).toBe(3);
  });

  it('a pass cut short by its time budget is finished by the next one', async () => {
    const orgs: Record<string, Fields> = {};
    const assessments: Fields[] = [];
    const admins: Record<string, string[]> = {};
    for (let i = 0; i < 250; i += 1) {
      const id = `org_${String(i).padStart(3, '0')}`;
      orgs[id] = { name: `Org ${i}` };
      assessments.push({ ...waiting(), organizationId: id });
      admins[id] = ['u_a'];
    }
    const f = fakeDb({ orgs, assessments, admins });
    h.db = f.db;
    let t = 0;
    // The budget is checked before each workspace, so the pass stops inside the first page.
    expect(await processWeeklySummaries(NOW, lookup, () => (t += 1_200))).toBe(99);
    expect(await processWeeklySummaries(NOW + HOUR, lookup)).toBe(151);
    expect(f.mail.size).toBe(250);
  });
});
