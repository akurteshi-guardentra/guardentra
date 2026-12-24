import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BulkSendDialog } from '../components/vendor/BulkSendDialog';
import {
  BULK_SEND_MAX,
  planBulkSend,
  runBulkSend,
  summarizeBulk,
  toApiReply,
  type ApiReply,
  type BulkSendDeps,
  type BulkVendor,
} from '../lib/vendor/bulkSend';

const vendor = (n: number, extra: Partial<BulkVendor> = {}): BulkVendor => ({
  id: `v${n}`,
  name: `Vendor ${n}`,
  status: 'Active',
  primaryContactEmail: `contact${n}@example.com`,
  ...extra,
});
const ok = (body: ApiReply['body'] = {}): ApiReply => ({ ok: true, status: 200, body });
const fail = (status: number, body: ApiReply['body'] = {}, retryAfterSeconds?: number): ApiReply => ({
  ok: false,
  status,
  body,
  retryAfterSeconds,
});

function deps(overrides: Partial<BulkSendDeps> = {}) {
  const calls: string[] = [];
  const base: BulkSendDeps = {
    createAssessment: vi.fn(async (body) => {
      calls.push(`create ${body.vendorId} ${body.requestId}`);
      return ok({ assessmentId: `asm_${body.vendorId}` });
    }),
    sendInvite: vi.fn(async (id) => {
      calls.push(`invite ${id}`);
      return ok();
    }),
    loadTriage: vi.fn(async () => null),
    wait: vi.fn(async (seconds) => {
      calls.push(`wait ${seconds}`);
    }),
    now: () => new Date('2026-12-23T13:00:00.000Z'),
    ...overrides,
  };
  return { deps: base, calls };
}
const input = (vendors: BulkVendor[]) => ({
  vendors,
  frameworks: ['soc2' as const],
  dueInDays: 14,
  reminderScheduleId: 'before_due_after' as const,
  requestIds: Object.fromEntries(vendors.map((v) => [v.id, `req-${v.id}`])),
});

describe('bulk send: who is included', () => {
  it('leaves out vendors without a contact, with an open assessment, archived or local, and says why', () => {
    const vendors = [
      vendor(1),
      vendor(2, { primaryContactEmail: '  ' }),
      vendor(3),
      vendor(4, { status: 'Archived' }),
      vendor(5, { id: 'local_5' }),
      vendor(6),
    ];
    const byVendor = new Map([
      ['v3', [{ status: 'Sent' }]],
      ['v6', [{ status: 'Completed' }]],
    ]);
    expect(planBulkSend(vendors, byVendor).map((r) => r.excluded)).toEqual([
      null,
      'no_email',
      'open_assessment',
      'archived',
      'local',
      null,
    ]);
  });

  it('includes at most the limit and marks the rest', () => {
    const vendors = Array.from({ length: BULK_SEND_MAX + 3 }, (_, i) => vendor(i + 1));
    const plan = planBulkSend(vendors, new Map());
    expect(plan.filter((r) => !r.excluded)).toHaveLength(BULK_SEND_MAX);
    expect(plan.slice(BULK_SEND_MAX).every((r) => r.excluded === 'over_limit')).toBe(true);
  });
});

describe('bulk send: the run', () => {
  it('creates and invites each vendor in turn with the same questionnaire, due date and its own request id', async () => {
    const { deps: d, calls } = deps({
      loadTriage: vi.fn(async (id) => (id === 'v2' ? { tier: 'Lite', reviewCadence: 'annual' } : null)),
    });
    const results = await runBulkSend(input([vendor(1), vendor(2)]), d);
    expect(results.map((r) => r.outcome)).toEqual(['sent', 'sent']);
    expect(calls).toEqual(['create v1 req-v1', 'invite asm_v1', 'create v2 req-v2', 'invite asm_v2']);
    const bodies = (d.createAssessment as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(bodies[0]).toMatchObject({
      frameworks: ['soc2'],
      dueAt: '2027-01-06T13:00:00.000Z',
      triageTier: null,
      reminderScheduleId: 'before_due_after',
      reminderSchedule: { daysBeforeDue: 3, onDue: true, daysAfterDue: 3 },
    });
    expect(bodies[1]).toMatchObject({ dueAt: bodies[0].dueAt, triageTier: 'Lite', reviewCadence: 'annual' });
    // Nothing the browser could use to choose a recipient or the text of the email.
    expect(Object.keys(bodies[0]).sort()).toEqual(
      ['dueAt', 'frameworks', 'reminderSchedule', 'reminderScheduleId', 'requestId', 'reviewCadence', 'triageTier', 'vendorId'],
    );
  });

  it('one vendor failing does not stop the others', async () => {
    const { deps: d } = deps({
      createAssessment: vi.fn(async (body) =>
        body.vendorId === 'v1' ? fail(404, { error: 'Vendor not found.' }) : ok({ assessmentId: `asm_${body.vendorId}` }),
      ),
      sendInvite: vi.fn(async (id) =>
        id === 'asm_v2' ? fail(403, { error: 'Contact changed.', code: 'recipient_changed' }) : ok(),
      ),
    });
    const results = await runBulkSend(input([vendor(1), vendor(2), vendor(3)]), d);
    expect(results).toEqual([
      { vendorId: 'v1', outcome: 'failed', reason: 'Vendor not found.' },
      { vendorId: 'v2', outcome: 'created_not_sent', assessmentId: 'asm_v2', reason: 'Contact changed.' },
      { vendorId: 'v3', outcome: 'sent', assessmentId: 'asm_v3' },
    ]);
    expect(summarizeBulk(results)).toEqual({ sent: 1, notSent: 2 });
  });

  it('waits as long as the server asks when told to slow down, then carries on', async () => {
    let invites = 0;
    const { deps: d, calls } = deps({
      sendInvite: vi.fn(async (id) => {
        invites += 1;
        calls.push(`invite ${id}`);
        return invites === 2 ? fail(429, { error: 'Too many requests, please slow down.' }, 37) : ok();
      }),
    });
    const results = await runBulkSend(input([vendor(1), vendor(2)]), d);
    expect(results.map((r) => r.outcome)).toEqual(['sent', 'sent']);
    expect(calls).toEqual(['create v1 req-v1', 'invite asm_v1', 'create v2 req-v2', 'invite asm_v2', 'wait 37', 'invite asm_v2']);
  });

  it('never waits longer than about a minute and stops when the server still says slow down', async () => {
    const { deps: d, calls } = deps({
      sendInvite: vi.fn(async () => fail(429, { error: 'Too many requests, please slow down.' }, 900)),
    });
    const results = await runBulkSend(input([vendor(1), vendor(2)]), d);
    expect(calls.filter((c) => c.startsWith('wait'))).toEqual(['wait 65']);
    expect(results.map((r) => r.outcome)).toEqual(['created_not_sent', 'not_attempted']);
    expect(d.createAssessment).toHaveBeenCalledTimes(1);
  });

  it('stops at the daily email limit without creating more assessments', async () => {
    const { deps: d } = deps({
      sendInvite: vi.fn(async (id) =>
        id === 'asm_v2' ? fail(429, { error: 'This workspace has reached its email limit for today.', code: 'daily_limit' }) : ok(),
      ),
    });
    const results = await runBulkSend(input([vendor(1), vendor(2), vendor(3)]), d);
    expect(results.map((r) => r.outcome)).toEqual(['sent', 'created_not_sent', 'not_attempted']);
    expect(results[2].reason).toBe('This workspace has reached its email limit for today.');
    expect(d.createAssessment).toHaveBeenCalledTimes(2);
    expect(d.wait).not.toHaveBeenCalled();
  });

  it('stops when the session is no longer valid or the connection is lost', async () => {
    const expired = deps({ createAssessment: vi.fn(async () => fail(401, { error: 'Invalid or expired session.' })) });
    expect((await runBulkSend(input([vendor(1), vendor(2)]), expired.deps)).map((r) => r.outcome)).toEqual([
      'failed',
      'not_attempted',
    ]);
    expect(expired.deps.createAssessment).toHaveBeenCalledTimes(1);

    const offline = deps({
      createAssessment: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    });
    const results = await runBulkSend(input([vendor(1), vendor(2)]), offline.deps);
    expect(results.map((r) => r.outcome)).toEqual(['failed', 'not_attempted']);
    expect(offline.deps.createAssessment).toHaveBeenCalledTimes(1);
  });

  it('a triage record that cannot be read does not block the send', async () => {
    const { deps: d } = deps({
      loadTriage: vi.fn(async () => {
        throw new Error('permission-denied');
      }),
    });
    expect((await runBulkSend(input([vendor(1)]), d))[0].outcome).toBe('sent');
  });

  it('reads the pause from the Retry-After header', async () => {
    const reply = await toApiReply(
      new Response(JSON.stringify({ error: 'Too many requests, please slow down.' }), {
        status: 429,
        headers: { 'Retry-After': '12' },
      }),
    );
    expect(reply).toEqual({ ok: false, status: 429, retryAfterSeconds: 12, body: { error: 'Too many requests, please slow down.' } });
  });
});

describe('BulkSendDialog', () => {
  const open = (d: BulkSendDeps, vendors = [vendor(1), vendor(2), vendor(3, { primaryContactEmail: '' })]) => {
    const onSent = vi.fn();
    const onClose = vi.fn();
    render(
      <BulkSendDialog vendors={vendors} assessmentsByVendor={new Map()} deps={d} onClose={onClose} onSent={onSent} />,
    );
    return { onSent, onClose };
  };

  it('shows who receives it and who is left out, then sends and reports each vendor', async () => {
    const { deps: d } = deps();
    const { onSent } = open(d);
    expect(screen.getByRole('heading', { name: 'Send one questionnaire to 2 vendors' })).toBeTruthy();
    expect(screen.getByTestId('bulk-send-excluded').textContent).toContain('Vendor 3');
    expect(screen.getByTestId('bulk-send-excluded').textContent).toContain('No contact email');
    fireEvent.click(screen.getByRole('button', { name: 'Send to 2 vendors' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('2 of 2 sent.'));
    expect(d.createAssessment).toHaveBeenCalledTimes(2);
    expect(onSent).toHaveBeenCalledWith(2);
    expect(screen.queryByRole('button', { name: /Try the remaining/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('cannot send without a framework', () => {
    const { deps: d } = deps();
    open(d);
    for (const box of screen.getAllByRole('checkbox') as HTMLInputElement[]) {
      if (box.checked) fireEvent.click(box);
    }
    expect(screen.getByRole('alert').textContent).toBe('Select at least one framework.');
    expect((screen.getByRole('button', { name: 'Send to 2 vendors' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a retry sends only what is missing, with the same request id, and never repeats a sent vendor', async () => {
    let failOnce = true;
    const { deps: d, calls } = deps({
      sendInvite: vi.fn(async (id) => {
        if (id === 'asm_v2' && failOnce) {
          failOnce = false;
          return fail(500, { error: 'Mail queue unavailable.' });
        }
        return ok();
      }),
    });
    open(d);
    fireEvent.click(screen.getByRole('button', { name: 'Send to 2 vendors' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('1 of 2 sent.'));
    expect(screen.getByText('Created, email not sent: Mail queue unavailable.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try the remaining 1 again' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('2 of 2 sent.'));
    const creates = calls.filter((c) => c.startsWith('create'));
    expect(creates.filter((c) => c.startsWith('create v1'))).toHaveLength(1);
    const v2 = creates.filter((c) => c.startsWith('create v2'));
    expect(v2).toHaveLength(2);
    expect(v2[0]).toBe(v2[1]);
  });

  it('offers nothing to send when no selected vendor can receive it', () => {
    const { deps: d } = deps();
    open(d, [vendor(1, { primaryContactEmail: '' })]);
    expect(screen.getByText(/None of the selected vendors can receive a questionnaire/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send to 0 vendors' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
