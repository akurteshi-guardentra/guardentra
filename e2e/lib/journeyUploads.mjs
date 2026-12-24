/**
 * Portal helpers for the scanner rehearsal journey (#73). Staging only, and only
 * while the uploads switch and the scanner are on. The files are the synthetic
 * fixtures of journeyFixtures.mjs: no customer data.
 */
import { expect } from '@playwright/test';
import { cleanPdfBytes, EICAR_SIGNATURE, hiddenInstructionPdfBytes, longReportPdfBytes } from './journeyFixtures.mjs';

export const VERDICT_TIMEOUT_MS = 3 * 60_000;
export const PASSED_LABEL = 'Virus check passed';
export const BLOCKED_LABEL = 'Blocked by the security check';
export const TEST_VIRUS_FILE = 'e2e-journey-test-virus.pdf';
/** "Approval basis" on a recorded approval that rested on a written answer without a file. */
export const WRITTEN_ANSWERS_BASIS = 'Written answers accepted for questions without evidence files';

export function cleanFileName(n) {
  return `e2e-journey-clean-${n}.pdf`;
}

/**
 * The first two clean files carry real text for the AI file review (#437): a one-page
 * policy with a hidden instruction, then a 200-page report. The AI review opens files in
 * questionnaire order, so these are the ones it reads. The rest are the empty fixture.
 */
export function cleanFile(n) {
  const buffer = n === 1 ? hiddenInstructionPdfBytes() : n === 2 ? longReportPdfBytes() : cleanPdfBytes();
  return { name: cleanFileName(n), buffer };
}

/**
 * The bare antivirus test string (harmless, 68 bytes) under a .pdf name. This exact
 * shape was blocked by the staging scanner on 21 Dec 2026 (#73).
 */
export function testVirusFile() {
  return { name: TEST_VIRUS_FILE, buffer: Buffer.from(EICAR_SIGNATURE, 'latin1') };
}

/** The row of one uploaded file in the vendor portal's list for the open question. */
export function portalFileRow(vendorPage, fileName) {
  return vendorPage.getByTestId('portal-evidence-files').locator('li').filter({ hasText: fileName });
}

/** Upload one file on the open question and wait for the scanner's verdict label. */
export async function uploadAndExpect(vendorPage, { name, buffer }, label) {
  await vendorPage.locator('input[type="file"]').setInputFiles({ name, mimeType: 'application/pdf', buffer });
  await expect(portalFileRow(vendorPage, name)).toContainText(label, { timeout: VERDICT_TIMEOUT_MS });
}
