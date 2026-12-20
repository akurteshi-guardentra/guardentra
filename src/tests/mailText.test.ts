import { describe, expect, it } from 'vitest';
import { DEFAULT_DAILY_MAIL_CAP, dailyMailCap, mailQuotaDocId, safeMailLabel } from '../../server/lib/mailText';

describe('names placed in outgoing email', () => {
  it('keeps an ordinary name as typed', () => {
    expect(safeMailLabel('Northwind Traders Ltd', 'x')).toBe('Northwind Traders Ltd');
    expect(safeMailLabel('  Müller & Söhne GmbH ', 'x')).toBe('Müller & Söhne GmbH');
  });

  it('removes links of every kind', () => {
    for (const hostile of [
      'Pay now https://evil.example/pay?id=1',
      'Pay now HTTP://EVIL.EXAMPLE',
      'Pay now ftp://evil.example/x',
      'Pay now www.evil.example/login',
      'Pay now evil.example/login',
      'Pay now sub.evil.co.uk',
      'Pay now <a href="https://evil.example">here</a>',
    ]) {
      const label = safeMailLabel(hostile, 'fallback');
      expect(label, hostile).not.toMatch(/:\/\//);
      expect(label, hostile).not.toMatch(/www\./i);
      expect(label, hostile).not.toMatch(/[a-z0-9]\.[a-z]{2,}/i);
      expect(label, hostile).not.toMatch(/[<>]/);
    }
  });

  it('removes line breaks and invisible or direction-changing characters', () => {
    const label = safeMailLabel('Acme\r\n\r\nYour account is locked\u202Egro.live\u200B', 'x');
    expect(label).not.toMatch(/[\r\n\u200b\u202e]/);
    expect(label.startsWith('Acme Your account is locked')).toBe(true);
  });

  it('is bounded and falls back when nothing usable is left', () => {
    expect(safeMailLabel('a'.repeat(500), 'x')).toHaveLength(120);
    expect(safeMailLabel('a'.repeat(500), 'x', 80)).toHaveLength(80);
    expect(safeMailLabel('https://evil.example', 'A Guardentra customer')).toBe('A Guardentra customer');
    expect(safeMailLabel('   ', 'fallback')).toBe('fallback');
    expect(safeMailLabel(42, 'fallback')).toBe('fallback');
  });
});

describe('daily email allowance', () => {
  it('uses the default unless a sane whole number is configured', () => {
    expect(dailyMailCap({})).toBe(DEFAULT_DAILY_MAIL_CAP);
    expect(dailyMailCap({ NOTIFY_DAILY_ORG_CAP: '50' })).toBe(50);
    for (const bad of ['0', '-1', '1.5', 'abc', '10001', '']) {
      expect(dailyMailCap({ NOTIFY_DAILY_ORG_CAP: bad }), bad).toBe(DEFAULT_DAILY_MAIL_CAP);
    }
  });

  it('counts per workspace and per UTC day', () => {
    expect(mailQuotaDocId('org-a', new Date('2026-12-20T23:59:59Z'))).toBe('org-a_20261220');
    expect(mailQuotaDocId('org-a', new Date('2026-12-21T00:00:00Z'))).toBe('org-a_20261221');
    expect(mailQuotaDocId('org-b', new Date('2026-12-20T10:00:00Z'))).toBe('org-b_20261220');
  });
});
