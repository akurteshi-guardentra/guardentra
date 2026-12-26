import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from './adminDb.ts';
import { HttpError, requireVerifiedToken, type EvidenceDeps } from './evidenceAccess.ts';
import { inviteSeatUnclaimed } from './inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import {
  StandardInputError,
  canonicalStandardText,
  cleanRequirementText,
  parseStandardInput,
  sameStandard,
  standardChangeCounts,
  type StandardRequirement,
} from '../../src/lib/vendorStandard/standard.ts';

/**
 * The workspace's own vendor standard (#436 B11): requirements for vendors,
 * written by an administrator in plain words.
 *
 * - Kept in organizations/{orgId}/serverSettings/vendorStandard. No security rule
 *   matches that path, so no browser reads or writes it; these routes are the only
 *   way in and check membership (read) or the administrator role (write) themselves.
 * - Every saved change gets the next version number, a copy under versions/{n}, and
 *   an entry in the audit journal in the same transaction. The entry carries the
 *   version, counts and a hash of the text, not the text itself.
 * - Off unless VENDOR_STANDARD_ENABLED is set: nothing can be read or stored.
 */

function flag(value: string | undefined): boolean {
  const v = String(value || '').trim().toLowerCase();
  return v === 'true' || v === '1';
}

/** The feature's own switch. Absent means off. */
export function vendorStandardEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return flag(env.VENDOR_STANDARD_ENABLED);
}

/**
 * Whether the AI may prepare draft readings. Needs the feature switch as well. Kept
 * apart so the standard can be used with the reviewer's own verdicts alone.
 */
export function vendorStandardAiEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return vendorStandardEnabled(env) && flag(env.VENDOR_STANDARD_AI_ENABLED);
}

export type StoredVendorStandard = {
  version: number;
  requirements: StandardRequirement[];
  updatedAt: string;
  updatedBy: string;
  updatedByName: string;
};

export function vendorStandardRef(db: Firestore, organizationId: string) {
  return db.collection('organizations').doc(organizationId).collection('serverSettings').doc('vendorStandard');
}

/** Reads what is stored defensively: a document of another shape is an empty standard. */
export function storedStandardOf(data: unknown): StoredVendorStandard {
  const doc = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const requirements: StandardRequirement[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(doc.requirements) ? doc.requirements : []) {
    const item = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const text = cleanRequirementText(item.text);
    if (!id || !text || seen.has(id)) continue;
    seen.add(id);
    requirements.push({ id, text });
  }
  const version = Number.isInteger(doc.version) && (doc.version as number) > 0 ? (doc.version as number) : 0;
  return {
    version,
    requirements,
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : '',
    updatedBy: typeof doc.updatedBy === 'string' ? doc.updatedBy : '',
    updatedByName: typeof doc.updatedByName === 'string' ? doc.updatedByName : '',
  };
}

export function standardHash(requirements: readonly StandardRequirement[]): string {
  return createHash('sha256').update(canonicalStandardText(requirements), 'utf8').digest('hex');
}

export async function readVendorStandard(db: Firestore, organizationId: string): Promise<StoredVendorStandard> {
  const snap = await vendorStandardRef(db, organizationId).get();
  return storedStandardOf(snap.exists ? snap.data() : null);
}

export type StandardSaveResult =
  | { outcome: 'changed'; standard: StoredVendorStandard }
  | { outcome: 'unchanged'; standard: StoredVendorStandard }
  | { outcome: 'conflict'; standard: StoredVendorStandard }
  | { outcome: 'not_admin' }
  | { outcome: 'not_found' };

export type VendorStandardStore = {
  read(organizationId: string): Promise<StoredVendorStandard>;
  save(input: {
    actorUid: string;
    actorName: string;
    /** The raw list from the request; parsed against the stored standard inside the transaction. */
    requirements: unknown;
    /** The version the administrator was looking at. */
    expectedVersion: number;
    at: string;
  }): Promise<StandardSaveResult>;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function newRequirementId(): string {
  return `req_${randomBytes(6).toString('hex')}`;
}

export function liveVendorStandardStore(
  getDb: () => Firestore = () => {
    ensureAdmin();
    return getAdminDb();
  },
): VendorStandardStore {
  return {
    read: (organizationId) => readVendorStandard(getDb(), organizationId),
    async save({ actorUid, actorName, requirements, expectedVersion, at }) {
      const db = getDb();
      const actorRef = db.collection('users').doc(actorUid);
      return db.runTransaction(async (tx): Promise<StandardSaveResult> => {
        // Read in the transaction: a role taken away a moment ago changes nothing.
        const actorSnap = await tx.get(actorRef);
        const actor = actorSnap.exists ? actorSnap.data() || {} : null;
        const organizationId = text(actor?.organizationId);
        if (!actor || !organizationId || text(actor.role) !== 'admin' || inviteSeatUnclaimed(actor)) {
          return { outcome: 'not_admin' };
        }
        const orgSnap = await tx.get(db.collection('organizations').doc(organizationId));
        if (!orgSnap.exists) return { outcome: 'not_found' };
        const ref = vendorStandardRef(db, organizationId);
        const storedSnap = await tx.get(ref);
        const stored = storedStandardOf(storedSnap.exists ? storedSnap.data() : null);
        // Two administrators editing at once: the second one is shown the newer text
        // instead of silently replacing it.
        if (stored.version !== expectedVersion) return { outcome: 'conflict', standard: stored };
        const next = parseStandardInput(requirements, stored.requirements, newRequirementId);
        if (sameStandard(stored.requirements, next)) return { outcome: 'unchanged', standard: stored };

        const version = stored.version + 1;
        const standard: StoredVendorStandard = {
          version,
          requirements: next,
          updatedAt: at,
          updatedBy: actorUid,
          updatedByName: actorName,
        };
        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, 'organization.vendor_standard_changed', version]),
          tenantId: organizationId,
          eventType: 'organization.vendor_standard_changed',
          actorId: actorUid,
          actorType: 'user',
          objectType: 'organization',
          objectId: organizationId,
          createdAt: at,
          payload: {
            version,
            previousVersion: stored.version,
            requirements: next.length,
            ...standardChangeCounts(stored.requirements, next),
            // Names exactly which text this version is, without putting the text in the journal.
            standardHash: standardHash(next),
            previousStandardHash: stored.version > 0 ? standardHash(stored.requirements) : null,
          },
        });
        if (preparedAudit.exists) throw new HttpError(409, 'Another change was saved at the same moment. Try again.');
        tx.set(ref, standard);
        tx.set(ref.collection('versions').doc(String(version)), standard);
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome: 'changed', standard };
      });
    },
  };
}

export type VendorStandardView = {
  /** False where this deployment does not offer the standard at all. */
  available: boolean;
  /** Whether the AI may prepare draft readings here. */
  aiAvailable: boolean;
  canEdit: boolean;
  version: number;
  updatedAt: string;
  updatedByName: string;
  requirements: StandardRequirement[];
};

function standardView(
  standard: StoredVendorStandard,
  flags: { available: boolean; aiAvailable: boolean; canEdit: boolean },
): VendorStandardView {
  return {
    ...flags,
    version: standard.version,
    updatedAt: standard.updatedAt,
    updatedByName: standard.updatedByName,
    requirements: standard.requirements,
  };
}

const EMPTY: StoredVendorStandard = { version: 0, requirements: [], updatedAt: '', updatedBy: '', updatedByName: '' };

export type VendorStandardRouteDeps = Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'> & {
  store?: VendorStandardStore;
  enabled?: () => boolean;
  aiEnabled?: () => boolean;
  now?: () => Date;
};

function sendError(res: Response, err: unknown, what: string) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof StandardInputError) {
    res.status(400).json({ error: err.message });
    return;
  }
  console.error(`[vendor-standard] ${what} failed`, err instanceof Error ? err.name : 'error');
  res.status(500).json({ error: 'The request could not be completed. Nothing was changed.' });
}

/** GET /api/org/standard: the caller's workspace standard. Any member with a claimed seat may read it. */
export async function handleVendorStandardRead(req: Request, res: Response, deps: VendorStandardRouteDeps): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    // A vendor's portal session learns nothing about organization routes.
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    const user = await deps.getUser(decoded.uid);
    const organizationId = text(user?.organizationId);
    if (!user || !organizationId || inviteSeatUnclaimed(user)) throw new HttpError(403, 'Not a member of a workspace.');
    const available = (deps.enabled || vendorStandardEnabled)();
    const aiAvailable = available && (deps.aiEnabled || vendorStandardAiEnabled)();
    res.setHeader('Cache-Control', 'no-store');
    if (!available) {
      // Nothing is read where the feature is off.
      res.json(standardView(EMPTY, { available: false, aiAvailable: false, canEdit: false }));
      return;
    }
    const standard = await (deps.store || liveVendorStandardStore()).read(organizationId);
    res.json(standardView(standard, { available, aiAvailable, canEdit: text(user.role) === 'admin' }));
  } catch (err) {
    sendError(res, err, 'read');
  }
}

/**
 * POST /api/org/standard { requirements: [{ id?, text }], expectedVersion }
 * Administrators only; always the administrator's own workspace.
 */
export async function handleVendorStandardSave(req: Request, res: Response, deps: VendorStandardRouteDeps): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    if (!(deps.enabled || vendorStandardEnabled)()) {
      throw new HttpError(409, 'The vendor standard is not available yet.');
    }
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const expectedVersion = body.expectedVersion;
    if (!Number.isInteger(expectedVersion) || (expectedVersion as number) < 0) {
      throw new HttpError(400, 'Reload the page and try again.');
    }
    // Checked here for a clear message; checked again against the stored list in the transaction.
    parseStandardInput(body.requirements, [], newRequirementId);
    const name = text(decoded.name) || text(decoded.email) || 'Administrator';
    const result = await (deps.store || liveVendorStandardStore()).save({
      actorUid: decoded.uid,
      actorName: name.slice(0, 120),
      requirements: body.requirements,
      expectedVersion: expectedVersion as number,
      at: (deps.now?.() || new Date()).toISOString(),
    });
    res.setHeader('Cache-Control', 'no-store');
    if (result.outcome === 'not_admin') {
      res.status(403).json({ error: 'Administrator permission required', code: 'not_admin' });
      return;
    }
    if (result.outcome === 'not_found') {
      res.status(404).json({ error: 'Organization not found.', code: 'not_found' });
      return;
    }
    const flags = {
      available: true,
      aiAvailable: (deps.aiEnabled || vendorStandardAiEnabled)(),
      canEdit: true,
    };
    if (result.outcome === 'conflict') {
      res.status(409).json({
        error: 'Someone else changed the standard while you were editing. Their version is shown now; make your change again.',
        code: 'conflict',
        standard: standardView(result.standard, flags),
      });
      return;
    }
    if (result.outcome === 'changed') console.info('[vendor-standard] changed', { version: result.standard.version });
    res.json({ changed: result.outcome === 'changed', standard: standardView(result.standard, flags) });
  } catch (err) {
    sendError(res, err, 'save');
  }
}
