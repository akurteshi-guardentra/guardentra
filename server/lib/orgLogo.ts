import { createHash } from 'node:crypto';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Request, Response } from 'express';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from './adminDb.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import { OrgLogoImageError, isPng, reencodeLogo } from './orgLogoImage.ts';
import {
  ORG_LOGO_MAX_UPLOAD_BYTES,
  orgLogoPath,
  parseOrgLogoPath,
} from '../../src/lib/orgLogo.ts';

/**
 * Company logo upload, removal and serving (#359).
 *
 * Each re-encoded PNG lives in `org_logos/{organizationId}/versions/{version}`,
 * a collection no security rule opens, so only this server reads or writes it.
 * It is kept well under the Firestore document limit and served from this
 * application's origin. Earlier versions stay, because an assessment keeps the
 * logo it was created with (#303); beyond a small cap, the oldest that no sent
 * assessment uses are pruned.
 */

export const ORG_LOGOS_COLLECTION = 'org_logos';
/** Stored PNG ceiling, well under the Firestore document limit. The browser retries smaller. */
export const ORG_LOGO_MAX_STORED_BYTES = 400 * 1024;
/** Versions kept per company. */
export const ORG_LOGO_MAX_VERSIONS = 20;

function versionsRef(db: Firestore, organizationId: string) {
  return db.collection(ORG_LOGOS_COLLECTION).doc(organizationId).collection('versions');
}

/** Whether an assessment of this company was created with this logo version. */
async function logoInUse(db: Firestore, organizationId: string, version: string): Promise<boolean> {
  const hit = await db
    .collection('assessments')
    .where('organizationId', '==', organizationId)
    .where('requesterLogoUrl', '==', orgLogoPath(organizationId, version))
    .limit(1)
    .get();
  return !hit.empty;
}

export class OrgLogoError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'OrgLogoError';
  }
}

export type OrgLogoDeps = {
  db?: Firestore;
  verifyIdToken?: (token: string) => Promise<DecodedIdToken>;
  now?: () => Date;
};

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function resolveDb(deps: OrgLogoDeps): Firestore {
  if (deps.db) return deps.db;
  ensureAdmin();
  return getAdminDb();
}

/** The caller must be a signed-in admin of a company; returns that company. */
async function requireOrgAdmin(
  req: Request,
  deps: OrgLogoDeps,
): Promise<{ db: Firestore; uid: string; organizationId: string }> {
  const token = bearer(req);
  if (!token) throw new OrgLogoError(401, 'authentication_required', 'Authentication required.');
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
    throw new OrgLogoError(401, 'invalid_token', 'Invalid or expired token.');
  }
  if (!decoded.uid || decoded.portalAssessmentId) {
    throw new OrgLogoError(403, 'org_session_required', 'Organization session required.');
  }
  const db = resolveDb(deps);
  const userSnap = await db.collection('users').doc(decoded.uid).get();
  const user = userSnap.exists ? userSnap.data() || {} : {};
  const organizationId = String(user.organizationId || '').trim();
  if (!organizationId) {
    throw new OrgLogoError(403, 'membership_required', 'Organization membership required.');
  }
  if (inviteSeatUnclaimed(user)) {
    throw new OrgLogoError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
  }
  const role = String(user.role || '').trim().toLowerCase();
  if (!['admin', 'owner'].includes(role)) {
    throw new OrgLogoError(403, 'admin_required', 'Only an admin can change the company logo.');
  }
  return { db, uid: decoded.uid, organizationId };
}

function sendError(res: Response, err: unknown, label: string, fallback: string): void {
  if (err instanceof OrgLogoError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error(`[org-logo] ${label} failed`, err);
  res.status(500).json({ error: fallback });
}

/**
 * POST /api/org/logo with a PNG as the raw body: the canvas copy the browser made
 * of the chosen image. See orgLogoImage.ts for the one shape that is accepted.
 */
export async function handleOrgLogoUpload(
  req: Request,
  res: Response,
  deps: OrgLogoDeps = {},
): Promise<void> {
  try {
    const { db, uid, organizationId } = await requireOrgAdmin(req, deps);
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || !body.length) {
      throw new OrgLogoError(415, 'unsupported_type', 'Upload a PNG or JPG image.');
    }
    if (body.length > ORG_LOGO_MAX_UPLOAD_BYTES) {
      throw new OrgLogoError(413, 'file_too_large', 'The logo image is too large.');
    }
    // The declared Content-Type is not trusted; the bytes decide.
    if (!isPng(body)) {
      throw new OrgLogoError(415, 'unsupported_type', 'Upload a PNG or JPG image.');
    }
    let logo;
    try {
      logo = reencodeLogo(body);
    } catch (err) {
      if (err instanceof OrgLogoImageError) {
        throw new OrgLogoError(err.code === 'image_too_large' ? 413 : 415, err.code, err.message);
      }
      throw err;
    }
    if (logo.png.length > ORG_LOGO_MAX_STORED_BYTES) {
      throw new OrgLogoError(413, 'image_too_detailed', 'The image is too detailed. Use a simpler logo.');
    }

    const version = createHash('sha256').update(logo.png).digest('hex').slice(0, 16);
    const logoUrl = orgLogoPath(organizationId, version);
    const orgRef = db.collection('organizations').doc(organizationId);
    const at = (deps.now?.() || new Date()).toISOString();
    await db.runTransaction(async (tx) => {
      const orgSnap = await tx.get(orgRef);
      if (!orgSnap.exists) {
        throw new OrgLogoError(404, 'organization_missing', 'Organization not found.');
      }
      tx.set(versionsRef(db, organizationId).doc(version), {
        organizationId,
        version,
        png: logo.png,
        width: logo.width,
        height: logo.height,
        bytes: logo.png.length,
        uploadedBy: uid,
        uploadedAt: at,
      });
      tx.update(orgRef, { logoUrl, logoUpdatedAt: at, logoUpdatedBy: uid });
    });
    // Best effort: a failed prune must not fail an upload that already saved.
    // Only the upload times are read, and a version a sent assessment was created
    // with is never pruned (#303), so the cap can be exceeded by versions in use.
    try {
      const all = await versionsRef(db, organizationId)
        .orderBy('uploadedAt', 'desc')
        .select('uploadedAt')
        .get();
      const stale = all.docs.filter((doc) => doc.id !== version).slice(ORG_LOGO_MAX_VERSIONS - 1);
      for (const doc of stale) {
        if (!(await logoInUse(db, organizationId, doc.id))) await doc.ref.delete();
      }
    } catch (err) {
      console.warn('[org-logo] prune failed', err);
    }
    res.json({ ok: true, logoUrl, width: logo.width, height: logo.height });
  } catch (err) {
    sendError(res, err, 'upload', 'Could not save the logo. Please try again.');
  }
}

/**
 * DELETE /api/org/logo. Clears the company's current logo and deletes the image
 * unless an assessment already sent was created with it (#303 keeps that one).
 */
export async function handleOrgLogoRemove(
  req: Request,
  res: Response,
  deps: OrgLogoDeps = {},
): Promise<void> {
  try {
    const { db, uid, organizationId } = await requireOrgAdmin(req, deps);
    const orgRef = db.collection('organizations').doc(organizationId);
    const at = (deps.now?.() || new Date()).toISOString();
    const previous = await db.runTransaction(async (tx) => {
      const orgSnap = await tx.get(orgRef);
      if (!orgSnap.exists) {
        throw new OrgLogoError(404, 'organization_missing', 'Organization not found.');
      }
      tx.update(orgRef, { logoUrl: null, logoUpdatedAt: at, logoUpdatedBy: uid });
      return parseOrgLogoPath(orgSnap.data()?.logoUrl);
    });
    // Take the image itself down unless a questionnaire already sent carries it.
    // Best effort: when the check cannot run, the image is kept.
    if (previous && previous.organizationId === organizationId) {
      try {
        if (!(await logoInUse(db, organizationId, previous.version))) {
          await versionsRef(db, organizationId).doc(previous.version).delete();
        }
      } catch (err) {
        console.warn('[org-logo] could not check whether the removed logo is in use', err);
      }
    }
    res.json({ ok: true, logoUrl: null });
  } catch (err) {
    sendError(res, err, 'remove', 'Could not remove the logo. Please try again.');
  }
}

/**
 * GET /api/branding/logo/:organizationId/:version.png — public, because a vendor
 * opening a questionnaire link has no company session. It returns only the PNG
 * this server encoded; an unknown company, an unknown version and a malformed
 * path all answer the same 404.
 */
export async function handleOrgLogoServe(
  req: Request,
  res: Response,
  deps: Pick<OrgLogoDeps, 'db'> = {},
): Promise<void> {
  try {
    const parsed = parseOrgLogoPath(
      `/api/branding/logo/${String(req.params.organizationId)}/${String(req.params.file)}`,
    );
    if (!parsed) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const snap = await versionsRef(resolveDb(deps), parsed.organizationId)
      .doc(parsed.version)
      .get();
    const data = snap.exists ? snap.data() || {} : {};
    const png: unknown = data.png;
    if (data.version !== parsed.version || !ArrayBuffer.isView(png) || !png.byteLength) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline; filename="logo.png"');
    // A day, not forever: a logo an admin removes should stop showing soon.
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.end(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  } catch (err) {
    console.error('[org-logo] serve failed', err);
    res.status(500).json({ error: 'Could not load the logo.' });
  }
}
