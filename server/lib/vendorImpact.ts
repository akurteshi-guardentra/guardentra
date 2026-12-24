import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Request, Response } from 'express';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from './adminDb.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import { combineImpactAndSecurity, securityLevelFromScore } from '../../src/lib/vendor/vendorRating.ts';
import type { RiskLevel } from '../../src/lib/vendor/types.ts';
import { requestedWorkspaceId, WorkspaceRefusedError } from './partner/callerWorkspace.ts';

/**
 * Saving a vendor's business impact (#436 B4).
 *
 * The impact level becomes the vendor's criticality and, with the security
 * result, its final rating. That decides how deep a vendor is reviewed, so the
 * save happens here: the server works out the rating itself and writes the
 * change and its audit entry in one transaction.
 */

export const IMPACT_LEVELS: readonly RiskLevel[] = ['Low', 'Medium', 'High', 'Critical'];
export const IMPACT_NOTES_MAX = 4000;
const MEMBER_ROLES = ['admin', 'owner', 'member'];

export class VendorImpactError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'VendorImpactError';
  }
}

export interface VendorImpactInput {
  vendorId: string;
  impactLevel: RiskLevel;
  /** Null when the person left the notes empty. */
  impactNotes: string | null;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function parseVendorImpactInput(raw: unknown): VendorImpactInput {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const vendorId = text(body.vendorId);
  if (!vendorId || vendorId.length > 128 || /[/.\s]/.test(vendorId)) {
    throw new VendorImpactError(400, 'invalid_vendor', 'vendorId is invalid.');
  }
  const impactLevel = body.impactLevel as RiskLevel;
  if (typeof body.impactLevel !== 'string' || !IMPACT_LEVELS.includes(impactLevel)) {
    throw new VendorImpactError(400, 'invalid_impact', 'The impact level must be Low, Medium, High or Critical.');
  }
  if (body.impactNotes != null && typeof body.impactNotes !== 'string') {
    throw new VendorImpactError(400, 'invalid_notes', 'The notes must be text.');
  }
  const notes = text(body.impactNotes);
  if (notes.length > IMPACT_NOTES_MAX) {
    throw new VendorImpactError(400, 'invalid_notes', `The notes can have at most ${IMPACT_NOTES_MAX} characters.`);
  }
  return { vendorId, impactLevel, impactNotes: notes || null };
}

export interface VendorImpactResult {
  vendorId: string;
  changed: boolean;
  impactLevel: RiskLevel;
  finalRating: RiskLevel | null;
}

const level = (value: unknown): RiskLevel | null =>
  typeof value === 'string' && IMPACT_LEVELS.includes(value as RiskLevel) ? (value as RiskLevel) : null;

export async function saveVendorImpactWithDurableAudit(input: {
  db: Firestore;
  organizationId: string;
  actorId: string;
  impact: VendorImpactInput;
  nowIso?: string;
}): Promise<VendorImpactResult> {
  const { db, organizationId, actorId, impact } = input;
  const nowIso = input.nowIso || new Date().toISOString();
  const userRef = db.collection('users').doc(actorId);
  const vendorRef = db.collection('vendors').doc(impact.vendorId);

  return db.runTransaction(async (tx) => {
    const [userSnap, vendorSnap] = await Promise.all([tx.get(userRef), tx.get(vendorRef)]);
    const currentUser = userSnap.data();
    // Read again inside the transaction: a member removed a moment ago saves nothing.
    // A profile without a role is a member, as elsewhere on the server.
    const role = text(currentUser?.role) || 'member';
    if (
      !userSnap.exists ||
      String(currentUser?.organizationId || '') !== organizationId ||
      !MEMBER_ROLES.includes(role)
    ) {
      throw new VendorImpactError(403, 'membership_changed', 'Organization membership changed; retry.');
    }
    if (inviteSeatUnclaimed(currentUser)) {
      throw new VendorImpactError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
    }
    // One answer for "does not exist" and "belongs to someone else".
    const vendor = vendorSnap.exists ? vendorSnap.data() || {} : null;
    if (!vendor || String(vendor.organizationId || '') !== organizationId) {
      throw new VendorImpactError(404, 'vendor_missing', 'Vendor not found.');
    }
    if (String(vendor.status || '') === 'Archived') {
      throw new VendorImpactError(409, 'vendor_archived', 'This vendor is archived. Restore it before changing its impact.');
    }

    // The rating is worked out here from the stored security score; a rating
    // sent by a browser is never used.
    const riskScore = typeof vendor.riskScore === 'number' ? vendor.riskScore : undefined;
    const finalRating = combineImpactAndSecurity(impact.impactLevel, securityLevelFromScore(riskScore));
    const result: VendorImpactResult = {
      vendorId: impact.vendorId,
      changed: true,
      impactLevel: impact.impactLevel,
      finalRating,
    };

    const previousImpactLevel = level(vendor.impactLevel);
    const previousCriticality = level(vendor.criticality);
    const previousFinalRating = level(vendor.finalRating);
    const previousNotes = text(vendor.impactNotes) || null;
    const notesChanged = previousNotes !== impact.impactNotes;
    if (
      previousImpactLevel === impact.impactLevel &&
      previousCriticality === impact.impactLevel &&
      previousFinalRating === finalRating &&
      !notesChanged
    ) {
      return { ...result, changed: false };
    }

    const prepared = await prepareMaterialAuditIntent(tx, db, {
      // Every change is its own entry, including a change back to an earlier level.
      eventId: materialAuditEventId([organizationId, 'vendor.impact_assessed', impact.vendorId, nowIso]),
      tenantId: organizationId,
      eventType: 'vendor.impact_assessed',
      actorId,
      actorType: 'user',
      objectType: 'vendor',
      objectId: impact.vendorId,
      createdAt: nowIso,
      payload: {
        previousImpactLevel,
        impactLevel: impact.impactLevel,
        previousCriticality,
        previousFinalRating,
        finalRating,
        // The typed notes stay on the vendor; the record notes that they exist or changed.
        hasNotes: Boolean(impact.impactNotes),
        notesChanged,
      },
    });
    // Two saves in the same millisecond: refuse the second instead of
    // committing a change that has no entry of its own.
    if (prepared.exists) {
      throw new VendorImpactError(409, 'try_again', 'Another change was saved at the same moment. Try again.');
    }

    tx.set(
      vendorRef,
      {
        impactLevel: impact.impactLevel,
        impactNotes: impact.impactNotes,
        impactCompletedAt: nowIso,
        impactCompletedBy: actorId,
        finalRating,
        criticality: impact.impactLevel,
        updatedAt: nowIso,
      },
      { merge: true },
    );
    commitPreparedMaterialAuditIntent(tx, prepared);
    return result;
  });
}

export type VendorImpactDeps = {
  db?: Firestore;
  verifyIdToken?: (token: string) => Promise<DecodedIdToken>;
  now?: () => Date;
};

/** POST /api/org/vendor-impact { vendorId, impactLevel, impactNotes } */
export async function handleOrgVendorImpact(req: Request, res: Response, deps: VendorImpactDeps = {}): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) throw new VendorImpactError(401, 'authentication_required', 'Authentication required.');
    const verify =
      deps.verifyIdToken ||
      (async (raw: string) => {
        ensureAdmin();
        return getAuth().verifyIdToken(raw);
      });
    let decoded: DecodedIdToken;
    try {
      decoded = await verify(token);
    } catch {
      throw new VendorImpactError(401, 'invalid_token', 'Invalid or expired token.');
    }
    if (!decoded.uid || decoded.portalAssessmentId !== undefined) {
      throw new VendorImpactError(403, 'org_session_required', 'Organization session required.');
    }

    const impact = parseVendorImpactInput(req.body);

    const db =
      deps.db ||
      (() => {
        ensureAdmin();
        return getAdminDb();
      })();
    const userSnap = await db.collection('users').doc(decoded.uid).get();
    const user = userSnap.exists ? userSnap.data() || {} : null;
    if (!user || !text(user.organizationId)) {
      throw new VendorImpactError(403, 'membership_required', 'Organization membership required.');
    }
    const organizationId = text(user.organizationId);
    // Home organization only. The impact screen is not offered to partner
    // staff, so a request that names another workspace is refused.
    const requested = requestedWorkspaceId(req);
    if (requested && requested !== organizationId) {
      throw new VendorImpactError(403, 'home_workspace_only', 'The impact assessment is saved by the organization itself.');
    }
    if (!MEMBER_ROLES.includes(text(user.role) || 'member')) {
      throw new VendorImpactError(403, 'membership_required', 'Organization membership required.');
    }
    if (inviteSeatUnclaimed(user)) {
      throw new VendorImpactError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
    }

    const result = await saveVendorImpactWithDurableAudit({
      db,
      organizationId,
      actorId: decoded.uid,
      impact,
      nowIso: deps.now?.().toISOString(),
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof VendorImpactError || err instanceof WorkspaceRefusedError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    console.error('[vendor-impact] failed', err instanceof Error ? err.name : 'error');
    res.status(500).json({ error: 'Could not save the impact assessment. Please try again.' });
  }
}
