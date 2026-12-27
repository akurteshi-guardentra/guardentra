/**
 * Outside checks (#472) against real websites, once they are on for staging.
 * One made-up vendor is pointed at a few public sites in turn. The badssl.com
 * hosts are run for exactly this: testing how a program handles certificates.
 * Only site names from this file and fixed result codes are printed.
 */
import { expect } from '@playwright/test';

export const REAL_SITES = [
  { website: 'www.wikipedia.org', expected: { https: 'valid', cert_expiry: 'plenty', hsts: 'present' } },
  { website: 'expired.badssl.com', expected: { https: 'cert_expired', cert_expiry: 'expired' } },
  { website: 'wrong.host.badssl.com', expected: { https: 'cert_name_mismatch' } },
  { website: 'self-signed.badssl.com', expected: { https: 'cert_untrusted' } },
];
/** Our own site is left to the daily job: nobody presses "Check now". SPF and DMARC are published for it. */
export const DAILY_SITE = {
  website: 'guardentra.com',
  expected: { https: 'valid', spf: 'present', dmarc: 'enforced', breach: 'none' },
};

/** What differs, as "check: code instead of code". Empty when all is as expected. */
export function differences(checks, expected) {
  const codes = new Map((Array.isArray(checks) ? checks : []).map((c) => [c.id, c.code]));
  return Object.entries(expected)
    .filter(([id, code]) => codes.get(id) !== code)
    .map(([id, code]) => `${id}: ${codes.get(id) ?? 'nothing'} instead of ${code}`);
}

const row = (page, name) => page.getByRole('row').filter({ hasText: name });
/** Cells: checkbox, name, contact, rating. */
const rating = (page, name) => row(page, name).locator('td').nth(3).innerText();

/**
 * `authorization` returns the administrator's bearer header. `dailyWaitMs` covers
 * the worker's five-minute pass plus one check.
 */
export async function outsideChecksRound({
  step, page, authorization, vendorId, vendorName, sites = REAL_SITES, daily = DAILY_SITE, dailyWaitMs = 8 * 60_000, pollMs = 5_000,
}) {
  const headers = { Authorization: authorization };
  const send = (path, data) => page.request.post(`/api/org/vendor-signals/${path}`, { headers, data });
  const detail = async () => {
    const response = await page.request.get(`/api/org/vendor-signals/vendor?vendorId=${encodeURIComponent(vendorId)}`, { headers });
    return response.ok() ? (await response.json()).detail : null;
  };
  const settled = async (website, waitMs) => {
    const until = Date.now() + waitMs;
    for (;;) {
      const seen = await detail();
      if (seen?.domain === website && seen.checkedAt) return seen.checks;
      if (Date.now() > until) return null;
      await page.waitForTimeout(pollMs);
    }
  };
  const compare = (website, checks, expected) => {
    const wrong = checks ? differences(checks, expected) : ['no result in time'];
    console.log(`OUTSIDE ${website} ${(checks || []).map((c) => `${c.id}=${c.code}`).join(' ')}`);
    for (const line of wrong) console.log(`OUTSIDE ${website} DIFFERENT ${line}`);
    expect(wrong).toEqual([]);
  };
  const setWebsite = async (website) => expect((await send('website', { vendorId, website })).status()).toBe(200);

  const before = await step('vendor list shows the outside checks', async () => {
    await page.goto('/vendors');
    await page.getByPlaceholder('Search vendors...').fill(vendorName);
    await expect(row(page, vendorName).getByRole('button', { name: /^Outside checks: / })).toBeVisible();
    return rating(page, vendorName);
  });
  await step('an address inside the network is refused', async () => {
    expect((await send('website', { vendorId, website: 'http://169.254.169.254/' })).status()).toBe(400);
  });
  for (const { website, expected } of sites) {
    await step(`real site ${website}`, async () => {
      await setWebsite(website);
      // 409: the daily job was a moment faster and has it already.
      expect([200, 409]).toContain((await send('check', { vendorId })).status());
      compare(website, await settled(website, 90_000), expected);
    });
  }
  if (daily) {
    await step(`daily job checks ${daily.website} without a press`, async () => {
      await setWebsite(daily.website);
      compare(daily.website, await settled(daily.website, dailyWaitMs), daily.expected);
    });
  }
  await step('rating is what it was, results open from the list', async () => {
    await page.goto('/vendors');
    await page.getByPlaceholder('Search vendors...').fill(vendorName);
    const chip = row(page, vendorName).getByRole('button', { name: /^Outside checks: / });
    await expect(chip).toBeVisible();
    expect(await rating(page, vendorName)).toBe(before);
    await chip.click();
    await expect(page.getByRole('dialog').getByRole('list', { name: 'Outside checks' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  });
}
