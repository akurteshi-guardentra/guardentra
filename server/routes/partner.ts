import { Router, type Request, type Response } from 'express';
import { getAuth } from 'firebase-admin/auth';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from '../lib/adminDb.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
  type PreparedMaterialAuditIntent,
} from '../lib/audit/materialIntent.ts';
import { partnerWorkspacesEnabled } from '../lib/partner/workspaceAccess.ts';
import {
  acceptPartner,
  assignPartnerStaff,
  confirmPartnerLink,
  declinePartnerLink,
  partnerOverview,
  removePartner,
  unassignPartnerStaff,
  type PartnerDeps,
  type PartnerResult,
  type PartnerStore,
} from '../lib/partner/partnerAdmin.ts';
import {
  partnerRollup,
  ROLLUP_ASSESSMENT_FIELDS,
  ROLLUP_VENDOR_FIELDS,
  type RollupStore,
} from '../lib/partner/partnerRollup.ts';

import {
  ownReportBranding,
  PARTNER_BRANDING_COLLECTION,
  partnerReportBrandingEnabled,
  reportBrandingFor,
  setReportBranding,
  type BrandingStore,
} from '../lib/partner/reportBranding.ts';
import { PARTNER_PLAN_COLLECTION } from '../lib/partner/partnerPlan.ts';

type Data = Record<string, unknown>;

export class PartnerAuditCollisionError extends Error {
  constructor() {
    super('partner audit event id already used');
    this.name = 'PartnerAuditCollisionError';
  }
}

type Principal = { uid?: unknown; portalAssessmentId?: unknown };

/** Firestore-backed store. Admin SDK: these are the only writers of the two collections. */
export function firestorePartnerStore(database?: () => ReturnType<typeof getAdminDb>): PartnerStore {
  const db =
    database ||
    (() => {
      ensureAdmin();
      return getAdminDb();
    });
  const one = async (collection: string, id: string): Promise<Data | null> => {
    const snap = await db().collection(collection).doc(id).get();
    return snap.exists ? (snap.data() as Data) || {} : null;
  };
  const pairQuery = (partnerOrgId: string, clientOrgId: string, limit: number) =>
    db().collection('org_memberships')
      .where('partnerOrgId', '==', partnerOrgId)
      .where('organizationId', '==', clientOrgId)
      .where('status', '==', 'active')
      .limit(limit);
  return {
    getUser: (uid) => one('users', uid),
    getOrganization: (orgId) => one('organizations', orgId),
    getPartnerPlan: (partnerOrgId) => one(PARTNER_PLAN_COLLECTION, partnerOrgId),
    getLink: (id) => one('partner_links', id),
    getMembership: (id) => one('org_memberships', id),
    listLinksByClient: async (clientOrgId, limit, status = 'active') =>
      (await db().collection('partner_links').where('clientOrgId', '==', clientOrgId).where('status', '==', status).limit(limit).get())
        .docs.map((d) => (d.data() as Data) || {}),
    listLinksByPartner: async (partnerOrgId, limit, status = 'active') =>
      (await db().collection('partner_links').where('partnerOrgId', '==', partnerOrgId).where('status', '==', status).limit(limit).get())
        .docs.map((d) => (d.data() as Data) || {}),
    listActiveMembershipsByPair: async (partnerOrgId, clientOrgId, limit) =>
      (await pairQuery(partnerOrgId, clientOrgId, limit).get()).docs.map((d) => ({ id: d.id, data: (d.data() as Data) || {} })),
    listMembershipsByUid: async (uid, limit) =>
      (await db().collection('org_memberships').where('uid', '==', uid).limit(limit).get())
        .docs.map((d) => (d.data() as Data) || {}),
    transaction: (run) =>
      db().runTransaction(async (tx) => {
        const links = db().collection('partner_links');
        const memberships = db().collection('org_memberships');
        // Journal entries are read when asked for and written with the change,
        // after the caller's own writes are queued (all reads come first).
        const journal: PreparedMaterialAuditIntent[] = [];
        const result = await run({
          audit: async (event) => {
            const prepared = await prepareMaterialAuditIntent(tx, db(), {
              eventId: materialAuditEventId([event.tenantId, event.eventType, event.objectId, event.at]),
              tenantId: event.tenantId,
              eventType: event.eventType,
              actorId: event.actorId,
              actorType: 'user',
              objectType: event.objectType,
              objectId: event.objectId,
              payload: event.payload,
              createdAt: event.at,
            });
            // The id is made from the record and the time of the action. An entry
            // that already exists belongs to an earlier action in the same
            // millisecond; committing this change would leave it without an event.
            // Fail closed: nothing is written and the caller may try again.
            if (prepared.exists) throw new PartnerAuditCollisionError();
            journal.push(prepared);
          },
          getUser: async (uid) => {
            const snap = await tx.get(db().collection('users').doc(uid));
            return snap.exists ? (snap.data() as Data) || {} : null;
          },
          getLink: async (id) => {
            const snap = await tx.get(links.doc(id));
            return snap.exists ? (snap.data() as Data) || {} : null;
          },
          getMembership: async (id) => {
            const snap = await tx.get(memberships.doc(id));
            return snap.exists ? (snap.data() as Data) || {} : null;
          },
          listActiveMembershipsByPair: async (partnerOrgId, clientOrgId, limit) =>
            (await tx.get(pairQuery(partnerOrgId, clientOrgId, limit))).docs.map((d) => ({
              id: d.id,
              data: (d.data() as Data) || {},
            })),
          listLinksByPartner: async (partnerOrgId, limit) =>
            (await tx.get(links.where('partnerOrgId', '==', partnerOrgId).where('status', '==', 'active').limit(limit)))
              .docs.map((d) => (d.data() as Data) || {}),
          setLink: (id, data) => {
            tx.set(links.doc(id), data);
          },
          setMembership: (id, data) => {
            tx.set(memberships.doc(id), data);
          },
        });
        for (const prepared of journal) commitPreparedMaterialAuditIntent(tx, prepared);
        return result;
      }),
  };
}

/**
 * Reads for the roll-up: a few fields of one organization's vendors and
 * assessments (field mask), never whole records. Admin SDK; the caller has
 * already been checked against the organization by partnerRollup.
 */
export function firestoreRollupStore(database?: () => ReturnType<typeof getAdminDb>): RollupStore {
  const db =
    database ||
    (() => {
      ensureAdmin();
      return getAdminDb();
    });
  const fields = async (collection: string, organizationId: string, mask: readonly string[], limit: number) =>
    (await db().collection(collection).where('organizationId', '==', organizationId).select(...mask).limit(limit).get())
      .docs.map((d) => (d.data() as Data) || {});
  return {
    listVendorFields: (organizationId, limit) => fields('vendors', organizationId, ROLLUP_VENDOR_FIELDS, limit),
    listAssessmentFields: (organizationId, limit) => fields('assessments', organizationId, ROLLUP_ASSESSMENT_FIELDS, limit),
  };
}

/** Firestore-backed store of each partner's report branding choice. Admin SDK only; rules deny every client. */
export function firestoreBrandingStore(database?: () => ReturnType<typeof getAdminDb>): BrandingStore {
  const db =
    database ||
    (() => {
      ensureAdmin();
      return getAdminDb();
    });
  return {
    getBranding: async (partnerOrgId) => {
      const snap = await db().collection(PARTNER_BRANDING_COLLECTION).doc(partnerOrgId).get();
      return snap.exists ? (snap.data() as Data) || {} : null;
    },
    setBranding: async (partnerOrgId, data) => {
      await db().collection(PARTNER_BRANDING_COLLECTION).doc(partnerOrgId).set(data);
    },
  };
}

export interface PartnerRouterOptions {
  /** Report branding: its store and its own switch (on top of the partner switch). */
  branding?: () => { store: BrandingStore; enabled: boolean };
  verifyIdToken?: (token: string) => Promise<Principal>;
  deps?: () => PartnerDeps;
  /** Reads for the roll-up; the Firestore one unless a test passes its own. */
  rollupData?: () => RollupStore;
  perMinute?: number;
  /** Requests a minute per signed-in person for GET /report-branding alone (default 60). */
  reportBrandingPerMinute?: number;
}

type SignedInRequest = Request & { partnerPrincipal?: Principal; user?: { uid: string } };

/**
 * /api/partner: management of partner links and memberships (slice P2a) and
 * the read-only roll-up of counts per client (slice P5).
 * Every route verifies the ID token itself and answers 404 while
 * PARTNER_WORKSPACES_ENABLED is not "true".
 */
export function createPartnerRouter(options: PartnerRouterOptions = {}): Router {
  const router = Router();
  const verify =
    options.verifyIdToken ||
    (async (token: string) => {
      ensureAdmin();
      return getAuth().verifyIdToken(token) as Promise<Principal>;
    });
  const deps = options.deps || (() => ({ store: firestorePartnerStore(), enabled: partnerWorkspacesEnabled() }));
  const branding =
    options.branding || (() => ({ store: firestoreBrandingStore(), enabled: partnerReportBrandingEnabled() }));
  /** The verified caller, or null after the 401 has been sent. */
  const signIn = async (req: Request, res: Response): Promise<Principal | null> => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return null;
    }
    try {
      return await verify(token);
    } catch {
      res.status(401).json({ error: 'Invalid or expired session.' });
      return null;
    }
  };

  const handle = (run: (principal: Principal, body: Data, d: PartnerDeps, req: Request) => Promise<PartnerResult>) =>
    async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      const d = deps();
      // Off: the routes do not exist, before any token or database work.
      if (!d.enabled) return res.status(404).json({ error: 'Not found.' });
      const principal = (req as SignedInRequest).partnerPrincipal || (await signIn(req, res));
      if (!principal) return undefined;
      try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Data) : {};
        const result = await run(principal, body, d, req);
        return res.status(result.status).json(result.body);
      } catch (err) {
        console.error('[partner] request failed', err instanceof Error ? err.name : 'error');
        return res.status(503).json({ error: 'Partner settings are temporarily unavailable.' });
      }
    };

  const brandDeps = (d: PartnerDeps) => {
    const b = branding();
    return { store: d.store, branding: b.store, enabled: d.enabled && b.enabled, now: d.now };
  };
  // Every PDF report download asks this route. While report branding is off the
  // answer is a plain 404 before any limiter, token check or read. While it is on
  // the route has a request limit of its own, per signed-in person, so report
  // downloads neither use up nor depend on the budget of the partner settings routes below.
  router.get(
    '/report-branding',
    (_req: Request, res: Response, next) => {
      if (deps().enabled && branding().enabled) return next();
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).json({ error: 'Not found.' });
    },
    // Signed in first, so the limit below counts per person and not per address: behind a shared
    // front end or an office address, one busy caller must not stop everyone's report downloads.
    async (req: Request, res: Response, next) => {
      res.setHeader('Cache-Control', 'no-store');
      const principal = await signIn(req, res);
      if (!principal) return undefined;
      (req as SignedInRequest).partnerPrincipal = principal;
      (req as SignedInRequest).user = { uid: String(principal.uid || '') };
      return next();
    },
    createRateLimiter({ windowMs: 60_000, max: options.reportBrandingPerMinute ?? 60 }),
    handle((principal, _body, d, req) =>
      reportBrandingFor(principal, { organizationId: req.query.organizationId }, brandDeps(d))),
  );
  router.use(createRateLimiter({ windowMs: 60_000, max: options.perMinute ?? 30 }));

  const rollupData = options.rollupData || (() => firestoreRollupStore());
  router.get('/rollup', handle((principal, _body, d) => partnerRollup(principal, { ...d, data: rollupData() })));
  router.get('/branding', handle((principal, _body, d) => ownReportBranding(principal, brandDeps(d))));
  router.post('/branding', handle((principal, body, d) => setReportBranding(principal, body, brandDeps(d))));
  router.get('/overview', handle((principal, _body, d) => partnerOverview(principal, d)));
  router.post('/links/accept', handle((principal, body, d) => acceptPartner(principal, body, d)));
  router.post('/links/confirm', handle((principal, body, d) => confirmPartnerLink(principal, body, d)));
  router.post('/links/decline', handle((principal, body, d) => declinePartnerLink(principal, body, d)));
  router.post('/links/remove', handle((principal, body, d) => removePartner(principal, body, d)));
  router.post('/memberships/assign', handle((principal, body, d) => assignPartnerStaff(principal, body, d)));
  router.post('/memberships/remove', handle((principal, body, d) => unassignPartnerStaff(principal, body, d)));
  return router;
}
