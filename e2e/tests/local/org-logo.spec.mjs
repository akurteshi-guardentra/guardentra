import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, getDocFields, waitForProfile } from '../../lib/emulatorAdmin.mjs';

// Issue #359: a company admin uploads a logo; it shows in the app header, on the
// vendor's questionnaire and on the PDF report, always served by this site.
// Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `org-logo-${run}@example.test`;
const vendorName = `Logo Vendor ${run}`;
const LOGO_ADDRESS = /^\/api\/branding\/logo\/[A-Za-z0-9_-]+\/[a-f0-9]{16}\.png$/;
let orgId = '';
let assessmentId = '';

function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

/** A small solid-colour PNG, built here so the test needs no image file. */
function solidPng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, 0)]);
  for (let x = 0; x < width; x += 1) row.set([20, 110, 230, 255], 1 + x * 4);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function signIn(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

async function expectImageLoaded(locator) {
  await expect(locator).toBeVisible();
  await expect
    .poll(() => locator.evaluate((img) => img.complete && img.naturalWidth > 0))
    .toBe(true);
}

test('B1 an admin uploads a logo in Settings and it shows in the app header', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Brand Admin');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  const { uid } = await emulatorSignIn(email, PASSWORD);
  orgId = (await waitForProfile(uid)).organizationId;

  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Upload logo' })).toBeVisible();
  await expect(page.getByTestId('org-brand-logo')).toHaveCount(0);

  const [saved] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/logo') && r.request().method() === 'POST'),
    page.getByTestId('org-logo-file').setInputFiles({
      name: 'logo.png',
      mimeType: 'image/png',
      buffer: solidPng(240, 80),
    }),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  await expect(page.getByText('Logo saved.')).toBeVisible();
  // What went to the server is the browser's own PNG copy.
  expect(saved.request().headers()['content-type']).toBe('image/png');

  const stored = String((await getDocFields(`organizations/${orgId}`)).logoUrl || '');
  expect(stored).toMatch(LOGO_ADDRESS);
  expect(stored).toContain(`/${orgId}/`);

  // The header shows it straight away, and again after a reload.
  const headerLogo = page.getByTestId('org-brand-logo');
  await expectImageLoaded(headerLogo);
  await expect(headerLogo).toHaveAttribute('src', stored);
  await page.reload();
  await expectImageLoaded(page.getByTestId('org-brand-logo'));

  // The image answers as a PNG that a browser will not reinterpret, without a session.
  const image = await page.request.get(stored, { headers: { Authorization: '' } });
  expect(image.status()).toBe(200);
  expect(image.headers()['content-type']).toBe('image/png');
  expect(image.headers()['x-content-type-options']).toBe('nosniff');
  expect((await image.body()).subarray(1, 4).toString('latin1')).toBe('PNG');
});

test('B1b a large JPG is shrunk in the browser and saved as a PNG', async ({ page }) => {
  expect(orgId, 'B1 must run first').not.toBe('');
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await signIn(page);
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Replace logo' })).toBeVisible();
  // A real 2400 x 1200 JPG, made by this browser so the test needs no image file.
  const jpgBase64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400;
    canvas.height = 1200;
    const context = canvas.getContext('2d');
    context.fillStyle = '#c81e1e';
    context.fillRect(0, 0, 2400, 1200);
    context.fillStyle = '#ffffff';
    context.fillRect(300, 300, 1800, 600);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  });
  const jpg = Buffer.from(jpgBase64, 'base64');
  expect(jpg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));

  const [saved] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/logo') && r.request().method() === 'POST'),
    page.getByTestId('org-logo-file').setInputFiles({ name: 'logo.jpg', mimeType: 'image/jpeg', buffer: jpg }),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  expect(saved.request().headers()['content-type']).toBe('image/png');
  const body = await saved.json();
  expect([body.width, body.height]).toEqual([512, 256]);
  const headerLogo = page.getByTestId('org-brand-logo');
  await expect(headerLogo).toHaveAttribute('src', body.logoUrl);
  await expectImageLoaded(headerLogo);
  expect(await headerLogo.evaluate((img) => [img.naturalWidth, img.naturalHeight])).toEqual([512, 256]);
});

test('B2 the server refuses what is not a logo from an admin', async ({ page }) => {
  expect(orgId, 'B1 must run first').not.toBe('');
  const { idToken } = await emulatorSignIn(email, PASSWORD);
  const before = String((await getDocFields(`organizations/${orgId}`)).logoUrl);
  const post = (headers, data) => page.request.post('/api/org/logo', { headers, data });
  const auth = { Authorization: `Bearer ${idToken}` };

  const noSession = await post({ 'Content-Type': 'image/png' }, solidPng(8, 8));
  expect(noSession.status()).toBe(401);

  const svg = await post(
    { ...auth, 'Content-Type': 'image/svg+xml' },
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
  );
  expect(svg.status()).toBe(415);

  // An SVG that claims to be a PNG is still refused: the bytes decide.
  const disguised = await post(
    { ...auth, 'Content-Type': 'image/png' },
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  );
  expect(disguised.status()).toBe(415);

  const link = await page.request.post('/api/org/logo', {
    headers: auth,
    data: { logoUrl: 'https://outside.example/pixel.png' },
  });
  expect(link.status()).toBe(415);

  // A JPG sent straight to the server is refused: only the browser's PNG copy is read.
  const jpg = await post(
    { ...auth, 'Content-Type': 'image/jpeg' },
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]),
  );
  expect(jpg.status()).toBe(415);

  const tooWide = await post({ ...auth, 'Content-Type': 'image/png' }, solidPng(513, 4));
  expect(tooWide.status()).toBe(413);
  expect((await tooWide.json()).code).toBe('image_too_large');

  // Image data cut short: refused, never served with unwritten pixels.
  const cut = solidPng(64, 64);
  const short = await post(
    { ...auth, 'Content-Type': 'image/png' },
    Buffer.concat([cut.subarray(0, 45), cut.subarray(cut.length - 12)]),
  );
  expect(short.status()).toBe(415);

  const tooBig = await post(
    { ...auth, 'Content-Type': 'image/png' },
    Buffer.concat([solidPng(8, 8), Buffer.alloc(1536 * 1024 + 1)]),
  );
  expect(tooBig.status()).toBe(413);
  expect((await tooBig.json()).code).toBe('file_too_large');

  for (const path of [
    `/api/branding/logo/${orgId}/0000000000000000.png`,
    '/api/branding/logo/no-such-company/0000000000000000.png',
    `/api/branding/logo/${orgId}/logo.svg`,
  ]) {
    expect((await page.request.get(path)).status(), path).toBe(404);
  }

  expect(String((await getDocFields(`organizations/${orgId}`)).logoUrl)).toBe(before);
});

test('B3 the vendor sees the logo on the questionnaire and it prints on the PDF report', async ({
  page,
  browser,
}) => {
  expect(orgId, 'B1 must run first').not.toBe('');
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await signIn(page);
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`logo-contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });

  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await expect(page.getByText('Selected vendor')).toBeVisible();
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const [created] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), await created.text()).toBe(200);
  assessmentId = String((await created.json()).assessmentId || '');
  expect(assessmentId).not.toBe('');
  await page.waitForURL(/\/assessments\?/);

  // The assessment carries this site's logo address, never an outside link.
  const stamped = String((await getDocFields(`assessments/${assessmentId}`)).requesterLogoUrl || '');
  expect(stamped).toMatch(LOGO_ADDRESS);
  expect(stamped).toContain(`/${orgId}/`);

  // PDF report: the logo is embedded as an image.
  await page.goto('/assessments');
  await page.getByPlaceholder('Search assessments...').fill(vendorName);
  await page.getByRole('row').filter({ hasText: vendorName }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-vendor-report').click(),
  ]);
  const pdf = await readFile(await download.path());
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(pdf.toString('latin1')).toContain('/Subtype /Image');
  await expect(page.getByText('PDF report downloaded.')).toBeVisible();

  // The vendor, in a clean browser with no company session, sees the logo and the
  // page asks no other host for an image.
  const vendorContext = await browser.newContext();
  const vendorPage = await vendorContext.newPage();
  const imageHosts = new Set();
  vendorPage.on('request', (request) => {
    if (request.resourceType() === 'image' && /^https?:/.test(request.url())) {
      imageHosts.add(new URL(request.url()).host);
    }
  });
  // The vendor's link is private (#360): the id alone does not open the portal.
  // The signed-in administrator fetches the link the invitation email carries.
  const issued = await page.request.post('/api/org/portal-link', {
    data: { assessmentId },
    headers: { Authorization: (await created.request().allHeaders()).authorization || '' },
  });
  expect(issued.status()).toBe(200);
  const vendorLink = new URL(String((await issued.json()).url));
  expect(vendorLink.hash).toMatch(/^#k=/);
  await vendorPage.goto(vendorLink.pathname + vendorLink.hash);
  await expectImageLoaded(vendorPage.getByTestId('portal-requester-logo').first());
  await expect(vendorPage.getByTestId('portal-requester-logo').first()).toHaveAttribute('src', stamped);
  expect([...imageHosts]).toEqual([new URL(vendorPage.url()).host]);
  await vendorContext.close();
});

test('B4 removing the logo clears the header but a sent questionnaire keeps its logo', async ({
  page,
}) => {
  expect(assessmentId, 'B3 must run first').not.toBe('');
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await signIn(page);
  await page.goto('/settings');
  await expectImageLoaded(page.getByTestId('org-brand-logo'));
  await page.getByRole('button', { name: 'Remove logo' }).click();
  await expect(page.getByText(/Logo removed/)).toBeVisible();
  await expect(page.getByTestId('org-brand-logo')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Upload logo' })).toBeVisible();
  expect((await getDocFields(`organizations/${orgId}`)).logoUrl ?? null).toBeNull();

  const stamped = String((await getDocFields(`assessments/${assessmentId}`)).requesterLogoUrl || '');
  expect(stamped).toMatch(LOGO_ADDRESS);
  expect((await page.request.get(stamped)).status()).toBe(200);

  // A logo no questionnaire was sent with is taken down when it is removed.
  const [saved] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/logo') && r.request().method() === 'POST'),
    page.getByTestId('org-logo-file').setInputFiles({
      name: 'second.png',
      mimeType: 'image/png',
      buffer: solidPng(120, 60),
    }),
  ]);
  const unused = String((await saved.json()).logoUrl);
  expect(unused).not.toBe(stamped);
  expect((await page.request.get(unused)).status()).toBe(200);
  await page.getByRole('button', { name: 'Remove logo' }).click();
  await expect(page.getByText(/Logo removed/)).toBeVisible();
  expect((await page.request.get(unused)).status()).toBe(404);
  expect((await page.request.get(stamped)).status()).toBe(200);
});
