/**
 * Journal entries for an uploaded evidence file (#436 B4).
 *
 * The vendor portal's own "evidence.uploaded" note is sent by the browser and
 * is best-effort: it is lost wherever the audit database is off. These two
 * entries are written by the server, in the same transaction as the trust
 * record they describe:
 *
 * - `evidence.registered`: the server checked the stored object and recorded
 *   it for the assessment (metadata accepted and waiting for the scan, or
 *   refused).
 * - `evidence.scan_recorded`: the malware scanner's verdict was recorded.
 *
 * The payload names the file only by a hash of its storage path and its
 * Storage object version. No file name, no path, no content.
 */
import { createHash } from 'node:crypto';
import type { EvidenceTrustRecord } from '../../../src/lib/vendor/evidenceTrust.ts';
import { materialAuditEventId } from './materialIntent.ts';
import type { AuditEmitEnvelope } from './types.ts';

const SCANNER_STATES = new Set(['clean', 'quarantined', 'scan_failed']);

/** Stable name for a file in the journal: SHA-256 of its storage path, hex. */
export function evidencePathHash(storagePath: string): string {
  return createHash('sha256').update(storagePath, 'utf8').digest('hex');
}

/**
 * The scanner's short name only. An engine can call itself
 * `clamav:<host>:<port>`; the address of an internal machine does not belong
 * in an entry that is kept for good and can be exported.
 */
function shortEngineName(engine: unknown): string | null {
  const match = typeof engine === 'string' ? /^[A-Za-z0-9_-]{1,40}/.exec(engine) : null;
  return match ? match[0] : null;
}

export function evidenceTrustAuditIntent(input: {
  tenantId: string;
  assessmentId: string;
  storagePath: string;
  record: EvidenceTrustRecord;
  source: 'validation' | 'scanner';
  actorId?: string | null;
}): AuditEmitEnvelope & { eventId: string } {
  const { tenantId, assessmentId, record } = input;
  const eventType = input.source === 'scanner' ? 'evidence.scan_recorded' : 'evidence.registered';
  if (input.source === 'scanner' && !SCANNER_STATES.has(record.state)) {
    throw new Error('A scanner entry needs a scanner state');
  }
  const pathHash = evidencePathHash(input.storagePath);
  const generation = record.generation ? String(record.generation) : null;
  return {
    // One entry per file version and recorded state: a retry of the same write
    // adds nothing, a new version or a new state is its own entry.
    eventId: materialAuditEventId([tenantId, eventType, assessmentId, pathHash, generation, record.state]),
    tenantId,
    eventType,
    actorId: input.source === 'scanner' ? null : input.actorId ?? null,
    actorType: input.source === 'scanner' ? 'system' : 'portal',
    objectType: 'assessment',
    objectId: assessmentId,
    createdAt: record.updatedAt,
    payload: {
      pathHash,
      generation,
      state: record.state,
      sizeBytes: typeof record.sizeBytes === 'number' ? record.sizeBytes : null,
      contentType: record.contentType || null,
      ...(input.source === 'scanner'
        ? { verdict: record.scanner?.verdict ?? null, engine: shortEngineName(record.scanner?.engine) }
        : { validation: record.validation ?? null }),
    },
  };
}
