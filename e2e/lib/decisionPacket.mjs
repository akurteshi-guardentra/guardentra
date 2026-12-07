import { expect } from '@playwright/test';

// The app opens a Print / Save as PDF window, not a Playwright download.
// Verify the printed document and render its PDF bytes in memory only.
export async function expectFinalDecisionPacket(page, { vendorName, notes, owner, dueDate }) {
  const [packet] = await Promise.all([
    page.waitForEvent('popup', { timeout: 30_000 }),
    page.getByRole('button', { name: 'Download decision PDF', exact: true }).click(),
  ]);
  try {
    const packetDay = new Intl.DateTimeFormat('en-US', {
      month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    }).format(new Date(dueDate));
    await expect(packet.getByRole('heading', {
      name: 'Guardentra FastTrack decision packet', exact: true,
    })).toBeVisible();
    await expect(packet.getByText(vendorName, { exact: true })).toBeVisible();
    await expect(packet.getByText('conditional', { exact: true })).toBeVisible();
    await expect(packet.locator('p').filter({ hasText: /^Residual risk: Medium$/ })).toBeVisible();
    await expect(packet.getByText(`Remediation owner: ${owner} · Due: ${packetDay}`, { exact: true })).toBeVisible();
    await expect(packet.getByText(notes, { exact: true })).toBeVisible();
    const pdf = await packet.pdf({ printBackground: true });
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  } finally {
    await packet.close();
  }
}
