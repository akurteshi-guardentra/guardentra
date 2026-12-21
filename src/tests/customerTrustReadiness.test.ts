import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const trustDir = path.join(root, 'docs', 'trust');
const readiness = JSON.parse(
  fs.readFileSync(path.join(trustDir, 'CUSTOMER_TRUST_READINESS.json'), 'utf8'),
);

describe('#119 customer trust readiness contract', () => {
  it('fails closed until counsel/public evidence exists', () => {
    expect(readiness.schema).toBe('guardentra.customer_trust_readiness.v1');
    expect(readiness.production_ready).toBe(false);
    for (const key of [
      'privacy_notice',
      'terms_of_service',
      'data_processing_agreement',
      'subprocessor_disclosure',
      'international_transfers',
      'retention_and_deletion_terms',
      'incident_notification_terms',
    ]) {
      expect(readiness.legal_gates[key].status).toBe('PENDING_COUNSEL');
    }
  });

  it('does not represent planned email infrastructure as active', () => {
    const byService = new Map<string, any>(readiness.service_register.map((row: any) => [row.service, row]));
    expect(byService.get('SendGrid / SMTP provider')?.runtime_status).toBe('PLANNED_STAGING');
    expect(byService.get('Firebase Trigger Email managed extension')?.runtime_status).toBe('UNVERIFIED_STAGING');
  });

  it('keeps legal service classification pending instead of inventing subprocessor conclusions', () => {
    for (const row of readiness.service_register) {
      expect(row.legal_classification).toBe('PENDING_COUNSEL');
      expect(Array.isArray(row.evidence)).toBe(true);
      expect(row.evidence.length).toBeGreaterThan(0);
    }
  });

  it('lists the hosted status page provider, with nothing sent to it by the application (#367)', () => {
    const row = readiness.service_register.find((r: any) => /UptimeRobot/.test(r.service));
    expect(row).toBeTruthy();
    expect(row.customer_data_exposure).toBe('NONE_SENT_BY_APPLICATION');
    expect(row.legal_classification).toBe('PENDING_COUNSEL');
    for (const file of row.evidence) {
      expect(fs.existsSync(path.join(root, file))).toBe(true);
    }
    expect(row.runtime_status).toBe('ACTIVE_VERIFIED');
    expect(typeof row.exposure_notes).toBe('string');
    expect(row.exposure_notes.length).toBeGreaterThan(0);
  });

  it('names the status page host in one application file only: the footer link address (#367)', () => {
    // "Sends nothing, loads nothing" holds only while no page, script, style or
    // server file mentions the provider's host. Tests are not part of the app.
    const allowed = new Set([path.join('src', 'lib', 'brand.ts')]);
    const skipDirs = new Set(['node_modules', 'tests', '__tests__', 'dist']);
    const found: string[] = [];
    const scan = (rel: string) => {
      const abs = path.join(root, rel);
      if (!fs.existsSync(abs)) return;
      if (fs.statSync(abs).isDirectory()) {
        for (const name of fs.readdirSync(abs)) {
          if (!skipDirs.has(name)) scan(path.join(rel, name));
        }
        return;
      }
      if (!/\.(tsx?|jsx?|mjs|cjs|html|css|json)$/.test(rel) || /\.test\.[a-z]+$/.test(rel)) return;
      if (/uptimerobot/i.test(fs.readFileSync(abs, 'utf8')) && !allowed.has(rel)) found.push(rel);
    };
    for (const entry of ['index.html', 'public', 'src', 'server', 'server.ts']) scan(entry);
    expect(found).toEqual([]);
    const brand = fs.readFileSync(path.join(root, 'src', 'lib', 'brand.ts'), 'utf8');
    expect(brand).toMatch(/uptimerobot/i);
  });

  it('keeps current technical release limitations explicit', () => {
    const security = fs.readFileSync(path.join(trustDir, 'SECURITY_OVERVIEW.md'), 'utf8');
    expect(security).toMatch(/Invitation email delivery \(#72\)/);
    expect(security).toMatch(/Production malware scanning \(#73\)/);
    expect(security).toMatch(/Audit spine \(#74\)/);
    expect(security).toMatch(/not a certification/i);
  });

  it('requires legal/public evidence before production readiness points', () => {
    const legal = fs.readFileSync(path.join(trustDir, 'LEGAL_RELEASE_CHECKLIST.md'), 'utf8');
    expect(legal).toMatch(/not legal advice/i);
    expect(legal).toMatch(/production_verified/);
    expect(legal).toMatch(/Draft docs or this checklist alone.*not.*production-live readiness/is);
  });

  it('does not contain unsupported certification assertions', () => {
    const security = fs.readFileSync(path.join(trustDir, 'SECURITY_OVERVIEW.md'), 'utf8');
    expect(security).not.toMatch(/Guardentra (is|is currently) (SOC 2|ISO 27001|FedRAMP)/i);
    expect(security).toMatch(/must not state or imply.*SOC 2 certified/is);
  });
});
