import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportBrandingSection } from '../components/ReportBrandingSection';
import { REPORT_BRAND_LOAD_ERROR, fetchOwnReportBranding, fetchReportBrand } from '../lib/partner/partnerClient';

const headers = vi.hoisted(() => ({ signedIn: true }));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) =>
    headers.signedIn ? { Authorization: 'Bearer test', ...extra } : { ...extra },
}));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const PNG = new Uint8Array([1, 2, 3]);

afterEach(() => {
  headers.signedIn = true;
  vi.unstubAllGlobals();
});

describe('fetchReportBrand', () => {
  const answer = { mode: 'whitelabel', partnerName: ' Northwind MSP ', logoPath: '/api/branding/logo/org-msp/0123456789abcdef.png' };

  it('asks for the organization of the report and returns the brand with the logo of that partner', async () => {
    const fetcher = vi.fn(async () => json(200, answer));
    const loadLogo = vi.fn(async () => PNG);
    const brand = await fetchReportBrand('org client/1', fetcher as never, loadLogo as never);
    expect(fetcher).toHaveBeenCalledWith('/api/partner/report-branding?organizationId=org%20client%2F1', {
      headers: { Authorization: 'Bearer test' },
    });
    expect(loadLogo).toHaveBeenCalledWith(answer.logoPath);
    expect(brand).toEqual({ mode: 'whitelabel', partnerName: 'Northwind MSP', partnerLogoPng: PNG });
  });

  it('no brand: switched off, mode none, an unknown mode or no partner name', async () => {
    const loadLogo = vi.fn(async () => PNG);
    expect(await fetchReportBrand('o', (async () => json(404, {})) as never, loadLogo as never)).toBeNull();
    for (const body of [{ mode: 'none' }, { mode: 'platform', partnerName: 'X' }, { mode: 'whitelabel', partnerName: ' ' }, {}]) {
      expect(await fetchReportBrand('o', (async () => json(200, body)) as never, loadLogo as never)).toBeNull();
    }
    expect(loadLogo).not.toHaveBeenCalled();
  });

  it('a logo that is missing leaves the name alone', async () => {
    const brand = await fetchReportBrand('o', (async () => json(200, { ...answer, logoPath: null })) as never, (async () => undefined) as never);
    expect(brand).toEqual({ mode: 'whitelabel', partnerName: 'Northwind MSP', partnerLogoPng: undefined });
  });

  it('fails instead of falling back to a Guardentra report when the check fails', async () => {
    const loadLogo = vi.fn(async () => PNG);
    const failing: Array<() => Promise<Response>> = [
      async () => json(500, {}),
      async () => json(403, { error: 'no' }),
      async () => json(429, {}),
      async () => new Response('not json', { status: 200 }),
      async () => {
        throw new TypeError('network');
      },
    ];
    for (const f of failing) {
      await expect(fetchReportBrand('o', f as never, loadLogo as never, 0)).rejects.toThrow(REPORT_BRAND_LOAD_ERROR);
    }
    headers.signedIn = false;
    await expect(fetchReportBrand('o', (async () => json(200, answer)) as never, loadLogo as never)).rejects.toThrow(
      REPORT_BRAND_LOAD_ERROR,
    );
  });
});

describe('fetchReportBrand when the server is busy', () => {
  const answer = { mode: 'cobranded', partnerName: 'Northwind MSP', logoPath: null };
  const noLogo = (async () => undefined) as never;

  it('tries once more after 429, 5xx or a network error, and not after 403', async () => {
    for (const first of [() => json(429, {}), () => json(503, {}), () => { throw new TypeError('network'); }]) {
      const fetcher = vi.fn().mockImplementationOnce(async () => first()).mockImplementationOnce(async () => json(200, answer));
      expect(await fetchReportBrand('o', fetcher as never, noLogo, 0)).toEqual({
        mode: 'cobranded', partnerName: 'Northwind MSP', partnerLogoPng: undefined,
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
    const refused = vi.fn(async () => json(403, {}));
    await expect(fetchReportBrand('o', refused as never, noLogo, 0)).rejects.toThrow(REPORT_BRAND_LOAD_ERROR);
    expect(refused).toHaveBeenCalledTimes(1);
    const busy = vi.fn(async () => json(429, {}));
    await expect(fetchReportBrand('o', busy as never, noLogo, 0)).rejects.toThrow(REPORT_BRAND_LOAD_ERROR);
    expect(busy).toHaveBeenCalledTimes(2);
  });

  it('switched off after a busy answer still means a plain report', async () => {
    const fetcher = vi.fn().mockImplementationOnce(async () => json(503, {})).mockImplementationOnce(async () => json(404, {}));
    expect(await fetchReportBrand('o', fetcher as never, noLogo, 0)).toBeNull();
  });
});

describe('ReportBrandingSection', () => {
  function stub(first: Response, save: Response = json(200, { mode: 'x' })) {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
        return init.method === 'POST' ? save.clone() : first.clone();
      }),
    );
    return calls;
  }

  it('reads an odd answer as no brand', async () => {
    stub(json(200, { mode: 'platform', hasLogo: 'yes', needsPlan: { cobranded: 7, whitelabel: ' Scale ', none: 'x' } }));
    expect(await fetchOwnReportBranding()).toEqual({
      available: true, mode: 'none', hasLogo: false, needsPlan: { whitelabel: 'Scale' },
    });
  });

  it('renders nothing while the server switch is off', async () => {
    const calls = stub(json(404, { error: 'Not found.' }));
    const { container } = render(<ReportBrandingSection />);
    await waitFor(() => expect(calls.length).toBe(1));
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('shows the three styles, saves a choice and says so', async () => {
    const calls = stub(json(200, { mode: 'none', hasLogo: true }));
    render(<ReportBrandingSection />);
    const white = (await screen.findByLabelText(/Your company only/)) as HTMLInputElement;
    expect((screen.getByLabelText(/Guardentra only/) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByLabelText(/Your company with Guardentra/)).toBeTruthy();
    fireEvent.click(white);
    await screen.findByText('Saved. New reports use this style.');
    expect(calls.filter((c) => c.method === 'POST')).toEqual([
      { url: '/api/partner/branding', method: 'POST', body: { mode: 'whitelabel' } },
    ]);
    expect(white.checked).toBe(true);
    expect(screen.queryByText(/has no logo yet/)).toBeNull();
  });

  it('says when the company has no logo, and puts the choice back when saving fails', async () => {
    stub(json(200, { mode: 'cobranded', hasLogo: false }), json(403, { error: 'Only an organization admin can do this.' }));
    render(<ReportBrandingSection />);
    await screen.findByText(/has no logo yet/);
    fireEvent.click(screen.getByLabelText(/Your company only/));
    expect((await screen.findByRole('alert')).textContent).toBe('Only an organization admin can do this.');
    expect((screen.getByLabelText(/Your company with Guardentra/) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText('Saved. New reports use this style.')).toBeNull();
  });

  it('a style the partner plan does not include cannot be picked and names the plan', async () => {
    const calls = stub(json(200, { mode: 'cobranded', hasLogo: true, needsPlan: { whitelabel: 'Scale' } }));
    render(<ReportBrandingSection />);
    const white = (await screen.findByLabelText(/Your company only/)) as HTMLInputElement;
    expect(white.disabled).toBe(true);
    expect(screen.getByText('Part of the Scale partner plan.')).toBeTruthy();
    expect((screen.getByLabelText(/Your company with Guardentra/) as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(white);
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('says so when the picked style is no longer in the plan', async () => {
    stub(json(200, { mode: 'whitelabel', hasLogo: true, needsPlan: { whitelabel: 'Scale' } }));
    render(<ReportBrandingSection />);
    await screen.findByText(/Until then, reports use the plainer style your plan includes\./);
    // The way back to a plainer style stays open.
    expect((screen.getByLabelText(/Guardentra only/) as HTMLInputElement).disabled).toBe(false);
  });

  it('shows an error when the setting cannot be loaded', async () => {
    stub(json(500, { error: 'Partner settings are temporarily unavailable.' }));
    render(<ReportBrandingSection />);
    expect((await screen.findByRole('alert')).textContent).toBe('Partner settings are temporarily unavailable.');
  });
});
