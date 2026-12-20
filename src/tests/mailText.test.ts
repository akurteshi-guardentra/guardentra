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

  it('removes the link forms an independent review got past the first version', () => {
    for (const hostile of [
      'Verify now at x_bit.ly/abc',
      'a_evil.com',
      'evil.рф',
      'evil。com',
      'evil．com',
      'evil｡com/path',
      'go to 1.2.3.4/x',
      'router 192.168.1.1',
      'mailto:x@evil.example',
      'javascript:alert(1)',
      'e\u00advil.example',
      'ｗｗｗ.evil.example',
    ]) {
      const label = safeMailLabel(hostile, 'fallback');
      expect(label, hostile).not.toMatch(/[\p{L}\p{N}]\.[\p{L}\p{N}]/u);
      expect(label, hostile).not.toMatch(/[。．｡]/);
      expect(label, hostile).not.toMatch(/(mailto|javascript)\s*:/i);
    }
  });

  it('hidden characters cannot keep a domain together', () => {
    for (const hidden of ['\u034f', '\ufe0f', '\u180b', '\u{E0100}', '\u{E0041}', '\u061c', '\u200d', '\u2060', '\u3164', '\u00ad']) {
      for (const hostile of [`evil${hidden}.com`, `evil.${hidden}com`, `evil.c${hidden}om`, `e${hidden}vil.com/pay`]) {
        const label = safeMailLabel(hostile, 'fallback');
        expect(label, JSON.stringify(hostile)).toBe(hostile.includes('/pay') ? 'evil com pay' : 'evil com');
      }
    }
    // A combining mark is visible, so it stays, but the domain is still split.
    expect(safeMailLabel('evi\u0301l.com', 'x')).not.toContain('.');
  });

  it('leaves ordinary company names readable', () => {
    for (const name of ['J.P. Morgan', 'Acme GmbH & Co. KG', 'AT&T', "O'Brien & Sons", 'ISO/IEC 27001:2022', 'Dr. Oetker', 'Version 2.5 Ltd.']) {
      expect(safeMailLabel(name, 'x'), name).toBe(name);
    }
    expect(safeMailLabel('Booking.com B.V.', 'x')).toBe('Booking com B.V.');
  });

  it('stays fast on hostile input', () => {
    const started = Date.now();
    for (const hostile of ['a.'.repeat(50_000), 'a-'.repeat(50_000), 'http://'.repeat(20_000), '1.'.repeat(50_000)]) {
      safeMailLabel(hostile, 'x');
    }
    expect(Date.now() - started).toBeLessThan(1000);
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
