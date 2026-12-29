import { describe, expect, it } from 'vitest';
import { escapeHtml, longDate, renderMailHtml, safeActionUrl } from '../../server/lib/mailHtml';
import { validateMailInput } from '../../server/lib/mailQueue';
import { resolveNotificationIntent, type NotificationAuthorityStore } from '../../server/lib/notificationIntent';

const base = {
  preview: 'Preview line',
  greeting: 'Hi Vera',
  paragraphs: ['Customer Co has asked Vendor One to complete the questionnaire.'],
  organizationName: 'Customer Co',
};

describe('longDate', () => {
  it('writes the month as a word', () => {
    expect(longDate('2027-01-12')).toBe('12 January 2027');
    expect(longDate('2026-12-03')).toBe('3 December 2026');
  });
  it('returns anything else unchanged', () => {
    expect(longDate('')).toBe('');
    expect(longDate('2027-13-01')).toBe('2027-13-01');
    expect(longDate('12/01/2027')).toBe('12/01/2027');
  });
});

describe('safeActionUrl', () => {
  it('accepts plain http and https addresses', () => {
    expect(safeActionUrl('https://guardentra.com/portal/asm_1#k=abc')).toBe('https://guardentra.com/portal/asm_1#k=abc');
    expect(safeActionUrl('http://localhost:8080/login')).toBe('http://localhost:8080/login');
  });
  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'https://a.example/"onmouseover="x',
    "https://a.example/'x",
    'https://a.example/<b>',
    'https://a.example/ path',
    '//a.example',
    '',
  ])('refuses %s', (url) => {
    expect(safeActionUrl(url)).toBeNull();
  });
});

describe('renderMailHtml', () => {
  it('escapes every value, so a name cannot add markup', () => {
    const html = renderMailHtml({
      ...base,
      greeting: 'Hi <b>Vera</b>',
      paragraphs: ['A & B <script>alert(1)</script> "quoted" \'single\''],
      facts: [{ label: '<i>Due</i>', value: '<u>12 January 2027</u>' }],
      closing: ['<img src=x onerror=alert(1)>'],
      organizationName: 'Customer <a href="https://evil.example">Co</a>',
      preview: '<style>x</style>',
    })!;
    expect(html).not.toMatch(/<script|<img|<b>|<i>|<u>|<style|evil\.example"/i);
    expect(html).toContain('A &amp; B &lt;script&gt;alert(1)&lt;/script&gt; &quot;quoted&quot; &#39;single&#39;');
    expect(escapeHtml('<>&"\'')).toBe('&lt;&gt;&amp;&quot;&#39;');
  });

  it('shows the link as a button and in full, and nowhere else', () => {
    const url = 'https://guardentra.com/portal/asm_1#k=abc&x=1';
    const html = renderMailHtml({ ...base, action: { label: 'Open the questionnaire', url } })!;
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual([escapeHtml(url), escapeHtml(url)]);
    expect(html).toContain('>Open the questionnaire</a>');
    expect(html).toContain(`>${escapeHtml(url)}</a>`);
  });

  it('leaves the button out when the link is not a plain web address', () => {
    const html = renderMailHtml({ ...base, action: { label: 'Open', url: 'javascript:alert(1)' } })!;
    expect(html).not.toContain('href=');
    expect(html).not.toContain('javascript:');
  });

  it('loads nothing from anywhere when opened', () => {
    const html = renderMailHtml({ ...base, action: { label: 'Open', url: 'https://guardentra.com/x' } })!;
    expect(html).not.toMatch(/<img|<script|<link|<iframe|<form|<object|@import|url\(|src=/i);
  });

  it('returns null rather than a document the mail queue would refuse', () => {
    expect(renderMailHtml({ ...base, paragraphs: ['x'.repeat(10001)] })).toBeNull();
  });
});

describe('notification emails carry text and HTML with the same link', () => {
  const store: NotificationAuthorityStore = {
    getUser: async () => ({ organizationId: 'org-a', role: 'admin' }),
    getVendor: async () => ({
      organizationId: 'org-a',
      name: 'Vendor <One> & Sons',
      primaryContactEmail: 'vendor@example.com',
      primaryContactName: 'Vera',
    }),
    getAssessment: async () => ({
      organizationId: 'org-a',
      vendorId: 'vendor-1',
      frameworkName: 'Guardentra assessment pack',
      dueAt: '2027-01-12T00:00:00.000Z',
      status: 'Pending',
    }),
    getOrganization: async () => ({ name: 'Customer Co' }),
    getPortalLink: async () => ({ key: 'KEY123', recipientEmail: 'vendor@example.com', version: 0 }),
    getInvite: async () => null,
  } as unknown as NotificationAuthorityStore;

  it('builds the questionnaire request', async () => {
    const mail = await resolveNotificationIntent({
      store,
      uid: 'u1',
      intent: { intentType: 'assessment_invite', objectId: 'asm-1' },
      publicAppUrl: 'https://guardentra.com',
      productionLike: true,
      senderEmailVerified: true,
    } as Parameters<typeof resolveNotificationIntent>[0]);
    expect(mail.text).toContain('Due: 12 January 2027');
    const link = /Complete it here: (\S+)/.exec(mail.text)![1];
    expect(link.startsWith('https://guardentra.com/portal/asm-1')).toBe(true);
    expect(mail.html).toContain(`<a href="${escapeHtml(link)}"`);
    expect(mail.html).toContain('>Open the questionnaire</a>');
    expect(mail.html).toContain('12 January 2027');
    expect(mail.html).not.toContain('<One>');
    expect(validateMailInput({ to: mail.recipient, subject: mail.subject, text: mail.text, html: mail.html })).toBeNull();
  });
});
