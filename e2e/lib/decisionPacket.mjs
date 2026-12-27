import { expect } from '@playwright/test';

// The app opens a Print / Save as PDF window, not a Playwright download.
// Verify the printed document and render its PDF bytes in memory only.
export async function expectFinalDecisionPacket(page, { vendorName, notes, owner, dueDate, outcome = 'conditional' }) {
  // Intercept only the native dialog for this click. The app must still request
  // printing normally; the test renders PDF bytes without opening browser UI.
  const printProbe = await page.evaluateHandle(() => {
    const open = window.open;
    const probe = { requested: false, restore: () => { window.open = open; } };
    window.open = function (...args) {
      const popup = open.apply(this, args);
      if (popup) popup.print = () => { probe.requested = true; };
      return popup;
    };
    return probe;
  });
  let packet;
  let timeout;
  try {
    await Promise.all([
      page.waitForEvent('popup', { timeout: 30_000 }).then((popup) => { packet = popup; }),
      page.getByRole('button', { name: 'Download decision PDF', exact: true }).click(),
    ]);
    await expect.poll(() => printProbe.evaluate((probe) => probe.requested), {
      timeout: 10_000,
    }).toBe(true);
    const packetDay = new Intl.DateTimeFormat('en-US', {
      month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    }).format(new Date(dueDate));
    await expect(packet.getByRole('heading', {
      // The first name is the one used before the wording change; an older release may still serve it.
      name: /^(Guardentra FastTrack decision packet|Vendor decision record)$/,
    })).toBeVisible();
    await expect(packet.getByText(vendorName, { exact: true })).toBeVisible();
    await expect(packet.getByText(outcome, { exact: true })).toBeVisible();
    await expect(packet.locator('p').filter({ hasText: /^Residual risk: Medium$/ })).toBeVisible();
    // Only a conditional decision carries a remediation owner and due date.
    if (outcome === 'conditional') {
      await expect(packet.getByText(`Remediation owner: ${owner} · Due: ${packetDay}`, { exact: true })).toBeVisible();
    }
    await expect(packet.getByText(notes, { exact: true })).toBeVisible();
    const pdf = await Promise.race([
      packet.pdf({ printBackground: true }),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Decision PDF rendering timed out.')), 15_000);
      }),
    ]);
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  } finally {
    clearTimeout(timeout);
    await printProbe.evaluate((probe) => probe.restore()).finally(async () => {
      await printProbe.dispose();
      await packet?.close();
    });
  }
}
