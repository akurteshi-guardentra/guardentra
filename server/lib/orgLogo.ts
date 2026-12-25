import { createHash } from 'node:crypto';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Request, Response } from 'express';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from './adminDb.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import { OrgLogoImageError, isPng, reencodeLogo } from './orgLogoImage.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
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
function logoInUseQuery(db: Firestore, organizationId: string, version: string) {
  return db
    .collection('assessments')
    .where('organizationId', '==', organizationId)
    .where('requesterLogoUrl', '==', orgLogoPath(organizationId, version))
    .limit(1);
}

async function logoInUse(db: Firestore, organizationId: string, version: string): Promise<boolean> {
  return !(await logoInUseQuery(db, organizationId, version).get()).empty;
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
  /** Per-company upload allowance; defaults to ORG_LOGO_UPLOADS_PER_MINUTE. */
  allowUpload?: (organizationId: string) => boolean;
};

export type OrgLogoAdmin = { db: Firestore; uid: string; organizationId: string };

/** Images one company may have re-encoded per minute, whatever address they come from. */
export const ORG_LOGO_UPLOADS_PER_MINUTE = 10;
const recentUploads = new Map<string, number[]>();

function allowUploadNow(organizationId: string): boolean {
  const now = Date.now();
  const recent = (recentUploads.get(organizationId) || []).filter((t) => now - t < 60_000);
  if (recent.length >= ORG_LOGO_UPLOADS_PER_MINUTE) {
    recentUploads.set(organizationId, recent);
    return false;
  }
  recent.push(now);
  recentUploads.set(organizationId, recent);
  // Keep the map from growing with companies that uploaded once.
  if (recentUploads.size > 5000) {
    for (const [key, times] of recentUploads) {
      if (!times.some((t) => now - t < 60_000)) recentUploads.delete(key);
    }
  }
  return true;
}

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
export async function requireOrgAdmin(req: Request, deps: OrgLogoDeps = {}): Promise<OrgLogoAdmin> {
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

/**
 * Route middleware: checks the caller before the request body is read, so only
 * a company admin can make the server buffer an upload. The result is kept for
 * the handler, which otherwise checks for itself.
 */
export function orgLogoAuth(deps: OrgLogoDeps = {}) {
  return async (req: Request, res: Response, next: (err?: unknown) => void): Promise<void> => {
    try {
      res.locals.orgLogoAdmin = await requireOrgAdmin(req, deps);
      next();
    } catch (err) {
      sendError(res, err, 'auth', 'Could not check your sign-in. Please try again.');
    }
  };
}

async function callerAdmin(req: Request, res: Response, deps: OrgLogoDeps): Promise<OrgLogoAdmin> {
  const known = res.locals?.orgLogoAdmin as OrgLogoAdmin | undefined;
  return known || requireOrgAdmin(req, deps);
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
    const { db, uid, organizationId } = await callerAdmin(req, res, deps);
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
    if (!(deps.allowUpload || allowUploadNow)(organizationId)) {
      throw new OrgLogoError(429, 'too_many_uploads', 'Too many logo uploads. Try again in a minute.');
    }
    let logo;
    try {
      logo = await reencodeLogo(body);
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
      // The logo is shown to vendors, so a change is recorded with it (#436).
      const previousLogo = parseOrgLogoPath(orgSnap.data()?.logoUrl);
      const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
        eventId: materialAuditEventId([organizationId, 'organization.logo_changed', 'uploaded', version, at]),
        tenantId: organizationId,
        eventType: 'organization.logo_changed',
        actorId: uid,
        actorType: 'user',
        objectType: 'organization',
        objectId: organizationId,
        createdAt: at,
        payload: { change: 'uploaded', logoVersion: version, previousLogoVersion: previousLogo?.version ?? null },
      });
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
      commitPreparedMaterialAuditIntent(tx, preparedAudit);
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
 * A browser that already loaded the image may keep its copy for up to a day.
 */
export async function handleOrgLogoRemove(
  req: Request,
  res: Response,
  deps: OrgLogoDeps = {},
): Promise<void> {
  try {
    const { db, uid, organizationId } = await callerAdmin(req, res, deps);
    const orgRef = db.collection('organizations').doc(organizationId);
    const at = (deps.now?.() || new Date()).toISOString();
    // One transaction, so an upload of the same picture at the same moment cannot
    // end with the company pointing at an image this just deleted.
    const clear = (takeDown: boolean) =>
      db.runTransaction(async (tx) => {
        const orgSnap = await tx.get(orgRef);
        if (!orgSnap.exists) {
          throw new OrgLogoError(404, 'organization_missing', 'Organization not found.');
        }
        const previous = parseOrgLogoPath(orgSnap.data()?.logoUrl);
        // Recorded only when there was a logo to remove. The id is the same for
        // the retry below, so one removal is one entry.
        const preparedAudit = previous
          ? await prepareMaterialAuditIntent(tx, db, {
              eventId: materialAuditEventId([organizationId, 'organization.logo_changed', 'removed', previous.version, at]),
              tenantId: organizationId,
              eventType: 'organization.logo_changed',
              actorId: uid,
              actorType: 'user',
              objectType: 'organization',
              objectId: organizationId,
              createdAt: at,
              payload: { change: 'removed', logoVersion: null, previousLogoVersion: previous.version },
            })
          : null;
        // Take the image itself down unless a questionnaire already sent carries it.
        if (takeDown && previous && previous.organizationId === organizationId) {
          const inUse = await tx.get(logoInUseQuery(db, organizationId, previous.version));
          if (inUse.empty) tx.delete(versionsRef(db, organizationId).doc(previous.version));
        }
        tx.update(orgRef, { logoUrl: null, logoUpdatedAt: at, logoUpdatedBy: uid });
        if (preparedAudit) commitPreparedMaterialAuditIntent(tx, preparedAudit);
      });
    try {
      await clear(true);
    } catch (err) {
      if (err instanceof OrgLogoError) throw err;
      // When the in-use check cannot run, clear the logo and keep the image.
      console.warn('[org-logo] could not check whether the removed logo is in use', err);
      await clear(false);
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
