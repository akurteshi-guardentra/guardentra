import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditTrailSection, CHECK_WAIT_MS } from '../components/AuditTrailSection';
import { AuditSpineCard } from '../components/AuditSpineCard';

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: { organizationId: 'org-1', role: 'admin' }, loading: false }),
}));
vi.mock('../lib/authHeaders', () => ({ authHeaders: async () => ({ Authorization: 'Bearer test' }) }));
vi.mock('../lib/auditClient', () => ({ emitAuditBestEffort: vi.fn() }));

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
const BUTTONS = ['Verify chain', 'Export JSON', 'Export CSV'];
const buttonsShown = () => BUTTONS.filter((name) => screen.queryByRole('button', { name })).length;

describe('Settings audit trail section', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers no check or export buttons while the audit trail is off, and says why', async () => {
    fetchMock.mockResolvedValue(json(503, { error: 'Audit spine disabled', code: 'audit_spine_disabled' }));
    render(<AuditTrailSection />);
    expect(await screen.findByTestId('audit-trail-off')).toHaveTextContent(/not switched on for this workspace yet/);
    expect(buttonsShown()).toBe(0);
    expect(screen.queryByText(/Audit spine|AUDIT_/)).not.toBeInTheDocument();
    // One request told both cards; the buttons' own endpoints were not called.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/audit/activity');
  });

  it('shows no buttons before the answer is known', () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<AuditTrailSection />);
    expect(buttonsShown()).toBe(0);
    expect(screen.getByText(/Checking whether the audit trail is switched on/)).toBeInTheDocument();
  });

  it('offers the buttons again when the answer never comes', () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockReturnValue(new Promise(() => {}));
      render(<AuditTrailSection />);
      expect(buttonsShown()).toBe(0);
      act(() => {
        vi.advanceTimersByTime(CHECK_WAIT_MS + 1);
      });
      expect(buttonsShown()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers the buttons when the audit trail is on', async () => {
    fetchMock.mockResolvedValue(json(200, { items: [], nextCursor: null }));
    render(<AuditTrailSection />);
    await waitFor(() => expect(buttonsShown()).toBe(3));
    expect(screen.queryByTestId('audit-trail-off')).not.toBeInTheDocument();
  });

  it('keeps the buttons when the state could not be told (an outage is not "off")', async () => {
    fetchMock.mockResolvedValue(json(503, { error: 'upstream' }));
    render(<AuditTrailSection />);
    await waitFor(() => expect(buttonsShown()).toBe(3));
    expect(screen.queryByTestId('audit-trail-off')).not.toBeInTheDocument();
  });

  it('the card alone keeps its buttons by default', () => {
    render(<AuditSpineCard />);
    expect(buttonsShown()).toBe(3);
  });
});
