/**
 * The HTML part of the emails Guardentra sends to people (vendor contacts,
 * invited teammates). The plain text part stays the complete message: this is
 * the same content in a readable layout, with a button for the link.
 *
 * Rules that keep it safe and deliverable:
 * - Every value is escaped here. Callers pass the same cleaned labels they put
 *   in the plain text (see mailText.ts); nothing is trusted as markup.
 * - The only link is the action link, and only when it is a plain http(s)
 *   address. It is also printed in full under the button, so a reader can see
 *   where it goes and copy it when the button does not work.
 * - No pictures, scripts, forms, web fonts or tracking: nothing is loaded from
 *   anywhere when the email is opened.
 * - Table layout and inline styles only, because mail programs ignore the rest.
 */

import { BRAND_LINE } from '../../src/lib/brand.ts';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * "2027-01-12" becomes "12 January 2027". Any other value is returned as it
 * came, so an unknown format is never turned into a wrong date.
 */
export function longDate(isoDay: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
  if (!m) return isoDay;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return isoDay;
  return `${day} ${MONTHS[month - 1]} ${m[1]}`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A link that may be placed in an href: http(s), no spaces, quotes or angle brackets. */
export function safeActionUrl(url: string): string | null {
  if (typeof url !== 'string' || url.length > 2000) return null;
  if (!/^https?:\/\/[^\s"'<>`\\]+$/i.test(url)) return null;
  return url;
}

export type MailHtmlInput = {
  /** Shown in the inbox list after the subject. */
  preview: string;
  greeting: string;
  /** Plain sentences, one paragraph each. */
  paragraphs: string[];
  /** Short label and value rows, for example the due date. */
  facts?: { label: string; value: string }[];
  action?: { label: string; url: string };
  /** Paragraphs after the button. */
  closing?: string[];
  /** Whose request this is; named in the footer. */
  organizationName: string;
};

const FONT = "font-family:Arial,Helvetica,sans-serif;";
const P = `margin:0 0 16px 0;${FONT}font-size:16px;line-height:24px;color:#0f172a;`;
const SMALL = `margin:0 0 12px 0;${FONT}font-size:13px;line-height:20px;color:#475569;`;

/** Returns the HTML document, or null when it would be longer than the mail queue accepts. */
export function renderMailHtml(input: MailHtmlInput, maxLength = 10000): string | null {
  const e = escapeHtml;
  const url = input.action ? safeActionUrl(input.action.url) : null;
  const paragraphs = input.paragraphs.map((t) => `<p style="${P}">${e(t)}</p>`).join('');
  const facts = input.facts && input.facts.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px 0;border-collapse:collapse;">${input.facts
        .map(
          (f) =>
            `<tr><td style="padding:4px 16px 4px 0;${FONT}font-size:14px;line-height:20px;color:#475569;">${e(f.label)}</td>` +
            `<td style="padding:4px 0;${FONT}font-size:16px;line-height:20px;color:#0f172a;font-weight:bold;">${e(f.value)}</td></tr>`,
        )
        .join('')}</table>`
    : '';
  const button = input.action && url
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px 0;"><tr>` +
      `<td align="center" bgcolor="#2563eb" style="border-radius:8px;">` +
      `<a href="${e(url)}" style="display:inline-block;padding:13px 26px;${FONT}font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px;">${e(input.action.label)}</a>` +
      `</td></tr></table>` +
      `<p style="${SMALL}">If the button does not work, copy this link into your browser:<br>` +
      `<a href="${e(url)}" style="color:#2563eb;word-break:break-all;">${e(url)}</a></p>`
    : '';
  const closing = (input.closing || []).map((t) => `<p style="${SMALL}">${e(t)}</p>`).join('');

  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
    `<body style="margin:0;padding:0;background:#f1f5f9;">` +
    `<div style="display:none;max-height:0;overflow:hidden;color:#f1f5f9;">${e(input.preview)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;"><tr><td align="center" style="padding:24px 12px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;">` +
    `<tr><td style="padding:18px 28px;background:#0b1220;border-radius:12px 12px 0 0;${FONT}font-size:18px;line-height:24px;font-weight:bold;color:#ffffff;">Guardentra</td></tr>` +
    `<tr><td style="padding:28px 28px 12px 28px;">` +
    `<p style="${P}">${e(input.greeting)},</p>${paragraphs}${facts}${button}${closing}` +
    `</td></tr>` +
    `<tr><td style="padding:16px 28px;background:#f8fafc;border-radius:0 0 12px 12px;${FONT}font-size:12px;line-height:18px;color:#64748b;">` +
    `Sent by Guardentra for ${e(input.organizationName)}.<br>${BRAND_LINE}.</td></tr>` +
    `</table></td></tr></table></body></html>`;
  return html.length <= maxLength ? html : null;
}
