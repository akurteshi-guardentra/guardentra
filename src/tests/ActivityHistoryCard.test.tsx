import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityHistoryCard } from '../components/ActivityHistoryCard';
import {
  activityActor,
  activitySentence,
  activityTime,
  fetchActivityPage,
  type ActivityItem,
} from '../lib/activityHistory';

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: { organizationId: 'org-1', role: 'admin' }, loading: false }),
}));
vi.mock('../lib/authHeaders', () => ({ authHeaders: async () => ({ Authorization: 'Bearer test' }) }));

function item(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    eventId: 'e1',
    eventType: 'vendor.created',
    at: '2026-12-20T10:00:00.000001Z',
    actorType: 'user',
    actorName: 'Ada Admin',
    objectType: 'vendor',
    objectName: 'Acme Hosting',
    detail: {},
    sealed: true,
    ...overrides,
  };
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('activity wording', () => {
  it('writes one plain sentence per event', () => {
    expect(activitySentence(item())).toBe('Ada Admin added Acme Hosting.');
    expect(
      activitySentence(item({ eventType: 'decision.finalized', detail: { outcome: 'approved_with_conditions' } })),
    ).toBe('Ada Admin recorded the decision for Acme Hosting: approved with conditions.');
    expect(
      activitySentence(
        item({ eventType: 'evidence.uploaded', actorType: 'portal', actorName: null, detail: { fileName: 'soc2.pdf' } }),
      ),
    ).toBe('The vendor uploaded the file "soc2.pdf" for Acme Hosting.');
    expect(activitySentence(item({ eventType: 'ai_review.finding_decided', detail: { decision: 'rejected' } }))).toBe(
      'Ada Admin rejected an AI finding for Acme Hosting.',
    );
    expect(activitySentence(item({ eventType: 'organization.vendor_standard_changed' }))).toBe(
      'Ada Admin changed the vendor standard.',
    );
    expect(
      activitySentence(item({ eventType: 'standard_check.requirement_judged', detail: { verdict: 'not_met' } })),
    ).toBe('Ada Admin marked a requirement of the vendor standard as not met for Acme Hosting.');
    expect(
      activitySentence(item({ eventType: 'standard_check.requirement_judged', detail: { verdict: 'cleared' } })),
    ).toBe('Ada Admin withdrew a verdict on a requirement of the vendor standard for Acme Hosting.');
    expect(activitySentence(item({ eventType: 'standard_check.ai_drafted' }))).toBe(
      'Ada Admin ran an AI check against the vendor standard for Acme Hosting.',
    );
    expect(activitySentence(item({ eventType: 'report.exported' }))).toBe(
      'Ada Admin exported a report for Acme Hosting.',
    );
    expect(activitySentence(item({ eventType: 'vendor.imported' }))).toBe(
      'Ada Admin imported Acme Hosting from a file.',
    );
    // The record does not say how the check ended, so the line does not claim it.
    expect(activitySentence(item({ eventType: 'audit.chain_verified', objectName: null }))).toBe(
      'Ada Admin checked the audit trail.',
    );
    expect(activitySentence(item({ eventType: 'triage.completed', detail: { tier: 'HIGH' } }))).toBe(
      'Ada Admin completed triage for Acme Hosting (tier: high).',
    );
  });

  it('words reminders, link copies and archived assessments (#436 B4)', () => {
    expect(
      activitySentence(item({ eventType: 'assessment.reminder_queued', actorType: 'worker', actorName: null })),
    ).toBe('Guardentra queued a reminder email for Acme Hosting.');
    expect(activitySentence(item({ eventType: 'assessment.link_issued' }))).toBe(
      'Ada Admin took a copy of the vendor link for Acme Hosting.',
    );
    expect(activitySentence(item({ eventType: 'assessment.archived', objectName: null }))).toBe(
      'Ada Admin archived an empty assessment.',
    );
    expect(
      activitySentence(item({ eventType: 'member.invited', objectName: null, detail: { memberEmail: 'new@example.test', toRole: 'admin' } })),
    ).toBe('Ada Admin invited new@example.test as administrator.');
    expect(
      activitySentence(item({ eventType: 'member.invite_revoked', objectName: null, detail: { memberEmail: 'new@example.test' } })),
    ).toBe('Ada Admin withdrew the invitation for new@example.test.');
    expect(activitySentence(item({ eventType: 'vendor.impact_assessed', detail: { impactLevel: 'High' } as any }))).toBe(
      'Ada Admin set the business impact of Acme Hosting to high.',
    );
    expect(
      activitySentence(item({ eventType: 'organization.settings_changed', objectName: null, detail: { change: 'ai_file_reading_on' } })),
    ).toBe('Ada Admin turned on AI reading of uploaded files.');
    expect(
      activitySentence(item({ eventType: 'organization.settings_changed', objectName: null, detail: { change: 'ai_file_reading_off' } })),
    ).toBe('Ada Admin turned off AI reading of uploaded files.');
    expect(
      activitySentence(item({ eventType: 'organization.settings_changed', objectName: null, detail: { change: 'weekly_summary_off' } })),
    ).toBe('Ada Admin turned off the weekly summary email.');
    expect(
      activitySentence(item({ eventType: 'organization.settings_changed', objectName: null, detail: { change: 'weekly_summary_on' } })),
    ).toBe('Ada Admin turned on the weekly summary email.');
    expect(activitySentence(item({ eventType: 'organization.settings_changed', objectName: null }))).toBe(
      'Ada Admin changed the workspace settings.',
    );
    expect(activitySentence(item({ eventType: 'member.invited', objectName: null }))).toBe(
      'Ada Admin invited a teammate as member.',
    );
  });

  it('words the server entries for an uploaded file (#436 B4)', () => {
    const portal = { actorType: 'portal', actorName: null };
    const system = { actorType: 'system', actorName: null };
    expect(activitySentence(item({ eventType: 'evidence.registered', ...portal, detail: { validation: 'validated' } as any }))).toBe(
      'The vendor uploaded a file for Acme Hosting.',
    );
    expect(activitySentence(item({ eventType: 'evidence.registered', ...portal, detail: { validation: 'rejected' } as any }))).toBe(
      'The vendor uploaded a file that was refused for its type or size for Acme Hosting.',
    );
    expect(activitySentence(item({ eventType: 'evidence.scan_recorded', ...system, detail: { verdict: 'clean' } as any }))).toBe(
      'Guardentra scanned an uploaded file and found it clean for Acme Hosting.',
    );
    expect(activitySentence(item({ eventType: 'evidence.scan_recorded', ...system, detail: { verdict: 'infected' } as any }))).toBe(
      'Guardentra blocked an uploaded file after the malware scan for Acme Hosting.',
    );
    expect(activitySentence(item({ eventType: 'evidence.scan_recorded', ...system, detail: { verdict: 'error' } as any }))).toBe(
      'Guardentra could not scan an uploaded file for Acme Hosting.',
    );
  });

  it('words partner events; staff changes by the partner are not called a team member', () => {
    const partner = (eventType: string, actorName: string | null) =>
      activitySentence(item({ eventType, actorName, objectType: 'org_membership', objectName: null }));
    expect(partner('partner.accepted', 'Ada Admin')).toBe('Ada Admin asked a partner organization to work in this workspace.');
    // The partner's admin is not a member of this workspace, so the trail has no name for them.
    expect(partner('partner.confirmed', null)).toBe('A partner administrator confirmed the connection to this workspace.');
    expect(partner('partner.declined', null)).toBe('A partner administrator declined or ended the connection to this workspace.');
    expect(partner('partner.removed', 'Ada Admin')).toBe('Ada Admin removed a partner organization and ended its access.');
    // A request that was never confirmed gave no access, so none is said to have ended.
    const removal = (change: string) =>
      activitySentence(item({ eventType: 'partner.removed', actorName: 'Ada Admin', objectType: 'partner_link', objectName: null, detail: { change } as any }));
    expect(removal('request_withdrawn')).toBe('Ada Admin withdrew a request to a partner organization.');
    expect(removal('declined_cleared')).toBe('Ada Admin cleared a request that the partner organization had declined.');
    expect(removal('partner_removed')).toBe('Ada Admin removed a partner organization and ended its access.');
    expect(partner('partner.staff_assigned', null)).toBe(
      'A partner administrator gave a partner team member access to this workspace.',
    );
    expect(partner('partner.staff_removed', null)).toBe(
      "A partner administrator ended a partner team member's access to this workspace.",
    );
  });

  it('never guesses a name and never hides an unknown event', () => {
    expect(activitySentence(item({ actorName: null, objectName: null }))).toBe('A team member added a vendor.');
    expect(activityActor({ actorType: 'worker', actorName: null })).toBe('Guardentra');
    expect(activitySentence(item({ eventType: 'future.event', objectName: null }))).toBe(
      'Ada Admin did something recorded as "future.event".',
    );
    expect(activityTime('not a date')).toBe('Time not available');
    expect(activityTime('2026-12-20T10:00:00.000001Z', 'en-US')).toMatch(/Dec 20, 2026/);
  });
});

describe('fetchActivityPage', () => {
  it('maps the server answers to states and sends tenant, filter and cursor', async () => {
    const calls: string[] = [];
    const answer = (res: Response) =>
      (async (url: RequestInfo | URL) => {
        calls.push(String(url));
        return res;
      }) as typeof fetch;
    const opts = { tenantId: 'org 1', filter: 'decisions' as const, cursor: 'abc' };
    expect(
      await fetchActivityPage(opts, {}, answer(json(503, { error: 'Audit spine disabled', code: 'audit_spine_disabled' }))),
    ).toEqual({ state: 'off' });
    // An outage 503 is an error to retry, never "nothing is being recorded".
    expect((await fetchActivityPage(opts, {}, answer(json(503, { error: 'Service Unavailable' })))).state).toBe('error');
    expect((await fetchActivityPage(opts, {}, answer(new Response('upstream', { status: 503 })))).state).toBe('error');
    expect(calls[0]).toBe('/api/audit/activity?tenantId=org+1&filter=decisions&cursor=abc');
    expect((await fetchActivityPage(opts, {}, answer(json(403, {})))).state).toBe('error');
    expect((await fetchActivityPage(opts, {}, answer(json(200, { nope: true })))).state).toBe('error');
    const failing = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect((await fetchActivityPage(opts, {}, failing)).state).toBe('error');
    const ok = await fetchActivityPage(opts, {}, answer(json(200, { items: [item()], nextCursor: 'n1' })));
    expect(ok).toEqual({ state: 'ok', page: { items: [item()], nextCursor: 'n1' } });
  });
});

describe('ActivityHistoryCard', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('says plainly when the audit trail is off and offers no controls', async () => {
    fetchMock.mockResolvedValue(json(503, { error: 'Audit spine disabled', code: 'audit_spine_disabled' }));
    render(<ActivityHistoryCard />);
    expect(await screen.findByTestId('activity-off')).toHaveTextContent(/not switched on for this workspace yet/);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText(/Audit spine|AUDIT_/)).not.toBeInTheDocument();
  });

  it('lists events, loads older ones without duplicates and marks unsealed rows', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { items: [item(), item({ eventId: 'e2', sealed: false })], nextCursor: 'c1' }))
      .mockResolvedValueOnce(
        json(200, { items: [item({ eventId: 'e2' }), item({ eventId: 'e3', eventType: 'vendor.archived' })], nextCursor: null }),
      );
    render(<ActivityHistoryCard />);
    const list = await screen.findByTestId('activity-list');
    expect(list.querySelectorAll('li')).toHaveLength(2);
    expect(screen.getAllByText(/Being added to the audit trail/)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Show older activity' }));
    expect(await screen.findByText('Ada Admin archived Acme Hosting.')).toBeInTheDocument();
    expect(screen.getByTestId('activity-list').querySelectorAll('li')).toHaveLength(3);
    expect(String(fetchMock.mock.calls[1][0])).toContain('cursor=c1');
    expect(screen.queryByRole('button', { name: 'Show older activity' })).not.toBeInTheDocument();
    expect(screen.getByTestId('activity-announce')).toHaveTextContent(
      '1 older event shown. That is the start of the history.',
    );
  });

  it('does not leave "Show older activity" busy when the filter changes mid-load', async () => {
    let releaseOlder: (res: Response) => void = () => {};
    fetchMock
      .mockResolvedValueOnce(json(200, { items: [item()], nextCursor: 'c1' }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (releaseOlder = resolve)))
      .mockResolvedValueOnce(json(200, { items: [item({ eventId: 'e9', eventType: 'vendor.archived' })], nextCursor: 'c9' }));
    render(<ActivityHistoryCard />);
    await screen.findByTestId('activity-list');
    fireEvent.click(screen.getByRole('button', { name: 'Show older activity' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByLabelText('Show'));
    fireEvent.click(screen.getByRole('option', { name: 'Vendors and triage' }));
    expect(await screen.findByText('Ada Admin archived Acme Hosting.')).toBeInTheDocument();
    // The answer to the old request arrives late and must change nothing.
    releaseOlder(json(200, { items: [item({ eventId: 'old' })], nextCursor: null }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId('activity-list').querySelectorAll('li')).toHaveLength(1);
    const button = screen.getByRole('button', { name: 'Show older activity' });
    expect(button).toHaveAttribute('aria-busy', 'false');
    expect(button).toHaveAttribute('aria-disabled', 'false');
  });

  it('reloads from the top when the filter changes and shows an empty note', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { items: [item()], nextCursor: null }))
      .mockResolvedValueOnce(json(200, { items: [], nextCursor: null }));
    render(<ActivityHistoryCard />);
    await screen.findByTestId('activity-list');
    fireEvent.click(screen.getByLabelText('Show'));
    fireEvent.click(screen.getByRole('option', { name: 'AI evidence review' }));
    expect(await screen.findByTestId('activity-empty')).toHaveTextContent('Nothing recorded for this filter.');
    expect(String(fetchMock.mock.calls[1][0])).toContain('filter=ai');
    expect(String(fetchMock.mock.calls[1][0])).not.toContain('cursor=');
  });

  it('shows an error with a way to try again', async () => {
    fetchMock.mockResolvedValueOnce(json(502, { error: 'x' })).mockResolvedValueOnce(json(200, { items: [item()], nextCursor: null }));
    render(<ActivityHistoryCard />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByTestId('activity-list')).toBeInTheDocument());
  });
});
