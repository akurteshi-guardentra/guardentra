import { describe, expect, it, vi } from 'vitest';
import {
  IMPORT_MAX_WAIT_SECONDS,
  IMPORT_SLOW_DOWN_RETRIES,
  VendorSaveRefused,
  isPlanLimit,
  isSlowDown,
  retryAfterSeconds,
  saveRowWithPatience,
} from '../lib/vendor/bulkImport';
import { decodeVendorFile, detectCsvDelimiter, parseVendorCsv } from '../lib/vendor/csvBulk';

const slowDown = (retry?: number) =>
  new VendorSaveRefused('Too many requests, please slow down.', { status: 429, retryAfterSeconds: retry });
const planFull = () =>
  new VendorSaveRefused('Vendor limit reached (25 on Starter).', { status: 409, code: 'vendor_cap_reached' });

describe('bulk import: a row the server asks to wait for', () => {
  it('waits as long as the server asked and then saves the row', async () => {
    const wait = vi.fn(async () => {});
    const onWaiting = vi.fn();
    const save = vi.fn().mockRejectedValueOnce(slowDown(12)).mockResolvedValueOnce('vendor-1');
    expect(await saveRowWithPatience(save, { wait, onWaiting })).toBe('vendor-1');
    expect(wait).toHaveBeenCalledWith(12);
    expect(onWaiting).toHaveBeenCalledWith(12);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('waits a minute when the server names no time, and never longer than the cap', async () => {
    const wait = vi.fn(async () => {});
    await saveRowWithPatience(vi.fn().mockRejectedValueOnce(slowDown()).mockResolvedValueOnce('ok'), { wait });
    expect(wait).toHaveBeenLastCalledWith(60);
    await saveRowWithPatience(vi.fn().mockRejectedValueOnce(slowDown(3600)).mockResolvedValueOnce('ok'), { wait });
    expect(wait).toHaveBeenLastCalledWith(IMPORT_MAX_WAIT_SECONDS);
    await saveRowWithPatience(vi.fn().mockRejectedValueOnce(slowDown(0.2)).mockResolvedValueOnce('ok'), { wait });
    expect(wait).toHaveBeenLastCalledWith(1);
  });

  it('gives up on a row after the retries and throws the refusal', async () => {
    const wait = vi.fn(async () => {});
    const save = vi.fn().mockRejectedValue(slowDown(5));
    await expect(saveRowWithPatience(save, { wait })).rejects.toBeInstanceOf(VendorSaveRefused);
    expect(save).toHaveBeenCalledTimes(IMPORT_SLOW_DOWN_RETRIES + 1);
    expect(wait).toHaveBeenCalledTimes(IMPORT_SLOW_DOWN_RETRIES);
  });

  it('does not wait for any other failure', async () => {
    const wait = vi.fn(async () => {});
    await expect(saveRowWithPatience(vi.fn().mockRejectedValue(planFull()), { wait })).rejects.toThrow('Vendor limit reached');
    await expect(saveRowWithPatience(vi.fn().mockRejectedValue(new Error('offline')), { wait })).rejects.toThrow('offline');
    expect(wait).not.toHaveBeenCalled();
  });

  it('tells a full plan and a slow-down apart from other errors', () => {
    expect(isPlanLimit(planFull())).toBe(true);
    expect(isPlanLimit(slowDown())).toBe(false);
    expect(isPlanLimit(new Error('Vendor limit reached'))).toBe(false);
    expect(isSlowDown(slowDown())).toBe(true);
    expect(isSlowDown(planFull())).toBe(false);
    expect(retryAfterSeconds('17')).toBe(17);
    expect(retryAfterSeconds(null)).toBeUndefined();
    expect(retryAfterSeconds('soon')).toBeUndefined();
    expect(retryAfterSeconds('0')).toBeUndefined();
  });
});

describe('bulk import: files as Excel saves them', () => {
  const latin1 = (text: string) => Uint8Array.from([...text].map((ch) => ch.charCodeAt(0)));
  const utf16le = (text: string) => {
    const bytes = [0xff, 0xfe];
    for (const ch of text) bytes.push(ch.charCodeAt(0) & 0xff, ch.charCodeAt(0) >> 8);
    return Uint8Array.from(bytes);
  };

  it('reads umlauts from a Windows-1252 file (Excel "CSV" on German Windows)', () => {
    const text = decodeVendorFile(latin1('name;category\r\nM\u00fcller & S\u00f6hne GmbH;IT-Dienstleister\r\n'));
    expect(text).toContain('Müller & Söhne GmbH');
    expect(parseVendorCsv(text).rows[0]).toMatchObject({ name: 'Müller & Söhne GmbH', category: 'IT-Dienstleister' });
  });

  it('still reads UTF-8, with and without the mark Excel adds', () => {
    const utf8 = new TextEncoder().encode('name,category\nMüller GmbH,SaaS\n日本語株式会社,SaaS\n');
    expect(parseVendorCsv(decodeVendorFile(utf8)).rows.map((r) => r.name)).toEqual(['Müller GmbH', '日本語株式会社']);
    const withMark = Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]);
    expect(parseVendorCsv(decodeVendorFile(withMark)).rows).toHaveLength(2);
  });

  it('reads Excel "Unicode Text": UTF-16 with tabs', () => {
    const text = decodeVendorFile(utf16le('name\tcategory\r\nÜber Text GmbH\tSaaS\r\n'));
    expect(detectCsvDelimiter('name\tcategory')).toBe('\t');
    expect(parseVendorCsv(text).rows[0]).toMatchObject({ name: 'Über Text GmbH', category: 'SaaS' });
  });

  it('keeps choosing commas and semicolons as before', () => {
    expect(detectCsvDelimiter('name,category,email')).toBe(',');
    expect(detectCsvDelimiter('name;category;email')).toBe(';');
    expect(detectCsvDelimiter('name')).toBe(',');
  });

  it('a file that is not text gives the header error, not rows', () => {
    const junk = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x10, 0x0a, 0x99, 0x0a, 0x01]);
    const parsed = parseVendorCsv(decodeVendorFile(junk));
    expect(parsed.rows).toHaveLength(0);
    expect(parsed.errors.length).toBeGreaterThan(0);
  });
});
