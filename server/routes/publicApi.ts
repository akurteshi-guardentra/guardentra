import { Router, type NextFunction, type Request, type Response } from 'express';
import { getAuth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { createPersonRateLimiter } from '../middleware/personRateLimit.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from '../lib/adminDb.ts';
import { partnerWorkspacesEnabled } from '../lib/partner/workspaceAccess.ts';
import { requestedWorkspaceId, WorkspaceRefusedError } from '../lib/partner/callerWorkspace.ts';
import {
  apiPlanRefusalBody,
  cleanApiKeyName,
  isApiKeyId,
  liveApiKeyAdminStore,
  publicApiEnabled,
  API_KEY_MAX_ACTIVE,
  API_KEY_NAME_MAX,
  type ApiKeyAdminStore,
} from '../lib/publicApi/apiKeys.ts';
import {
  authenticateApiKey,
  firestoreApiAuthLoaders,
  liveApiUseRecorder,
  type ApiAuthDeps,
  type ApiCaller,
  type ApiUseRecorder,
} from '../lib/publicApi/apiAccess.ts';
import {
  apiAssessment,
  apiVendor,
  clampApiLimit,
  firestoreApiDataStore,
  isApiRecordId,
  toApiPage,
  type ApiDataStore,
} from '../lib/publicApi/resources.ts';

type Principal = { uid?: unknown; portalAssessmentId?: unknown; email_verified?: unknown; auth_time?: unknown };

/** A key may be created only this soon after the person signed in with their password or provider. */
export const API_KEY_CREATE_SIGN_IN_MAX_AGE_S = 15 * 60;

const liveDb = (): Firestore => {
  ensureAdmin();
  return getAdminDb();
};

function bearer(req: Request): string {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

/* ------------------------------------------------------------------ */
/* /api/org/api-keys: administrators manage their workspace's keys      */
/* ------------------------------------------------------------------ */

export interface ApiKeyAdminRouterOptions {
  enabled?: () => boolean;
  verifyIdToken?: (token: string) => Promise<Principal>;
  store?: ApiKeyAdminStore;
  now?: () => Date;
}

/**
 * Signed-in administrators only (the same session the Settings page uses).
 * Every route answers 404 while PUBLIC_API_ENABLED is not "true", before any
 * token or database work.
 */
export function createApiKeyAdminRouter(options: ApiKeyAdminRouterOptions = {}): Router {
  const router = Router();
  const enabled = options.enabled || (() => publicApiEnabled());
  const verify =
    options.verifyIdToken ||
    (async (token: string) => {
      ensureAdmin();
      // Also refused when the person's sign-ins were revoked or the account was disabled.
      return getAuth().verifyIdToken(token, true) as Promise<Principal>;
    });
  let liveStore: ApiKeyAdminStore | null = null;
  const store = () => options.store || (liveStore ??= liveApiKeyAdminStore());
  const now = options.now || (() => new Date());

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!enabled()) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    next();
  });
  router.use(createPersonRateLimiter({ windowMs: 60_000, max: 30, addressMax: 300 }));

  type Handler = (uid: string, principal: Principal, req: Request, res: Response) => Promise<void>;
  const handle = (run: Handler) => async (req: Request, res: Response) => {
    const token = bearer(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    let principal: Principal;
    try {
      principal = await verify(token);
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    // A vendor's portal session learns nothing about organization routes.
    if (principal.portalAssessmentId !== undefined || typeof principal.uid !== 'string' || !principal.uid) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    try {
      await run(principal.uid, principal, req, res);
    } catch (err) {
      console.error('[api-keys] request failed', err instanceof Error ? err.name : 'error');
      res.status(503).json({ error: 'API keys are temporarily unavailable.' });
    }
  };

  const refused = (res: Response, outcome: string): boolean => {
    if (outcome === 'not_admin') {
      res.status(403).json({ error: 'Administrator permission required', code: 'not_admin' });
      return true;
    }
    if (outcome === 'no_api_access') {
      res.status(403).json(apiPlanRefusalBody());
      return true;
    }
    if (outcome === 'collision') {
      res.status(409).json({ error: 'Another change was saved at the same moment. Try again.', code: 'try_again' });
      return true;
    }
    return false;
  };

  router.get('/', handle(async (uid, _principal, _req, res) => {
    const result = await store().list({ actorUid: uid, at: now().toISOString() });
    if (refused(res, result.outcome)) return;
    if (result.outcome === 'ok') res.json({ keys: result.keys, maxActive: result.maxActive, canCreate: result.canCreate });
  }));

  router.post('/', handle(async (uid, principal, req, res) => {
    // A new way into the workspace's data is opened only by a person whose email address is confirmed.
    if (principal.email_verified !== true) {
      res.status(403).json({ error: 'Confirm your email address before creating an API key.', code: 'email_unverified' });
      return;
    }
    // A key outlives the session that made it by a year, so a session that has been open
    // for a while (or was copied from one) is not enough: the person signs in again first.
    const signedInAt = typeof principal.auth_time === 'number' ? principal.auth_time : 0;
    const ageS = now().getTime() / 1000 - signedInAt;
    if (!signedInAt || ageS > API_KEY_CREATE_SIGN_IN_MAX_AGE_S || ageS < -300) {
      res.status(403).json({
        error: 'For your security, sign out, sign in again and then create the key.',
        code: 'recent_sign_in_required',
      });
      return;
    }
    const name = cleanApiKeyName((req.body as Record<string, unknown> | undefined)?.name);
    if (!name) {
      res.status(400).json({ error: `Give the key a name of at most ${API_KEY_NAME_MAX} characters.`, code: 'bad_name' });
      return;
    }
    const result = await store().create({ actorUid: uid, name, at: now().toISOString() });
    if (refused(res, result.outcome)) return;
    if (result.outcome === 'too_many') {
      res.status(409).json({
        error: `A workspace can have ${API_KEY_MAX_ACTIVE} working keys. Revoke one first.`,
        code: 'too_many',
      });
      return;
    }
    if (result.outcome === 'created') {
      console.info('[api-keys] key created', { by: uid, keyId: result.view.id });
      // The only time the key itself leaves the server.
      res.status(201).json({ key: result.key, record: result.view });
    }
  }));

  router.post('/revoke', handle(async (uid, _principal, req, res) => {
    const keyId = (req.body as Record<string, unknown> | undefined)?.keyId;
    if (!isApiKeyId(keyId)) {
      res.status(404).json({ error: 'Key not found.', code: 'not_found' });
      return;
    }
    const result = await store().revoke({ actorUid: uid, keyId, at: now().toISOString() });
    if (refused(res, result.outcome)) return;
    if (result.outcome === 'not_found') {
      res.status(404).json({ error: 'Key not found.', code: 'not_found' });
      return;
    }
    if (result.outcome === 'revoked') console.info('[api-keys] key revoked', { by: uid, keyId });
    res.json({ revoked: true });
  }));

  return router;
}

/* ------------------------------------------------------------------ */
/* /api/v1: read access with an API key                                 */
/* ------------------------------------------------------------------ */

export interface PublicApiRouterOptions {
  enabled?: () => boolean;
  auth?: () => ApiAuthDeps;
  data?: () => ApiDataStore;
  recordUse?: ApiUseRecorder;
  now?: () => Date;
  /** Where the one line per answered request goes; the server log unless a test passes its own. */
  log?: (entry: Record<string, unknown>) => void;
  /** Requests a minute for one key. */
  perKeyPerMinute?: number;
  /** Requests a minute for one network address, counted before any key is looked at. */
  perAddressPerMinute?: number;
}

const callers = new WeakMap<Request, ApiCaller>();

/**
 * Read-only API. The key goes in `Authorization: Bearer <key>`; a partner key
 * may name a client workspace in `X-Guardentra-Workspace`. Every route answers
 * 404 while PUBLIC_API_ENABLED is not "true", before any key or database work.
 */
export function createPublicApiRouter(options: PublicApiRouterOptions = {}): Router {
  const router = Router();
  const enabled = options.enabled || (() => publicApiEnabled());
  const now = options.now || (() => new Date());
  const auth =
    options.auth ||
    (() => ({ now, partnerEnabled: partnerWorkspacesEnabled(), ...firestoreApiAuthLoaders(liveDb()) }));
  let liveData: ApiDataStore | null = null;
  const data = options.data || (() => (liveData ??= firestoreApiDataStore(liveDb)));
  const recordUse = options.recordUse || liveApiUseRecorder(liveDb);

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!enabled()) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    next();
  });
  // Read only: nothing but GET exists here.
  router.use((req, res, next) => {
    if (req.method !== 'GET') {
      res.status(405).json({ error: 'This API is read only.', code: 'read_only' });
      return;
    }
    next();
  });
  // Before any key is looked at: bounds what one address can try or cost.
  router.use(
    createRateLimiter({
      windowMs: 60_000,
      max: options.perAddressPerMinute ?? 300,
      keyFn: (req) => `addr:${req.ip || 'unknown'}`,
    }),
  );

  router.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      let requested: string;
      try {
        requested = requestedWorkspaceId(req);
      } catch (err) {
        if (!(err instanceof WorkspaceRefusedError)) throw err;
        res.status(400).json({ error: 'The workspace header is not valid.', code: 'bad_workspace' });
        return;
      }
      const result = await authenticateApiKey(bearer(req), requested, auth());
      if (!result.ok) {
        if (result.refusal.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
        res.status(result.refusal.status).json({ error: result.refusal.error, code: result.refusal.code });
        return;
      }
      callers.set(req, result.caller);
      next();
    } catch (err) {
      console.error('[api] key check failed', err instanceof Error ? err.name : 'error');
      res.status(503).json({ error: 'The API is temporarily unavailable.', code: 'unavailable' });
    }
  });

  router.use(
    createRateLimiter({
      windowMs: 60_000,
      max: options.perKeyPerMinute ?? 120,
      keyFn: (req) => `key:${callers.get(req)?.keyId || 'none'}`,
      shared: 'public-api-key',
      errorMessage: 'Too many requests for this key, please slow down.',
    }),
  );

  // One line per answered request of a working key: which key read which workspace, from where.
  // Never the key, a header or a query value.
  const log = options.log || ((entry: Record<string, unknown>) => console.info('[api] request', entry));

  type Refusal = { status: number; error: string; code: string };
  const bad = (error: string, code: string): Refusal => ({ status: 400, error, code });
  const isRefusal = (value: unknown): value is Refusal =>
    Boolean(value) && typeof (value as Refusal).status === 'number' && typeof (value as Refusal).code === 'string';
  /**
   * `check` looks at the request only (no database); a refusal ends it with nothing
   * journalled. Then the journal entry, then `run`: no entry, no data.
   */
  const handle = <P>(
    route: string,
    check: (req: Request) => P | Refusal,
    run: (caller: ApiCaller, params: P, res: Response) => Promise<void>,
  ) => async (req: Request, res: Response) => {
    const caller = callers.get(req);
    if (!caller) {
      res.status(401).json({ error: 'Invalid API key.', code: 'invalid_api_key' });
      return;
    }
    res.on('finish', () => {
      log({
        keyId: caller.keyId,
        workspace: caller.workspace.organizationId,
        via: caller.workspace.via,
        route,
        status: res.statusCode,
        address: req.ip || 'unknown',
      });
    });
    try {
      const params = check(req);
      if (isRefusal(params)) {
        res.status(params.status).json({ error: params.error, code: params.code });
        return;
      }
      await recordUse(caller, now());
      await run(caller, params, res);
    } catch (err) {
      console.error('[api] request failed', err instanceof Error ? err.name : 'error');
      if (!res.headersSent) res.status(503).json({ error: 'The API is temporarily unavailable.', code: 'unavailable' });
    }
  };

  const NOT_FOUND: Refusal = { status: 404, error: 'Not found.', code: 'not_found' };
  const notFound = (res: Response) => res.status(404).json({ error: NOT_FOUND.error, code: NOT_FOUND.code });
  /** A cursor or filter that is present must be a plain id; '' when absent, null when malformed. */
  const idParam = (raw: unknown): string | null => {
    if (raw === undefined || raw === '') return '';
    return isApiRecordId(raw) ? raw : null;
  };
  const none = () => ({});
  const listParams = (withVendor: boolean) => (req: Request) => {
    const after = idParam(req.query.cursor);
    if (after === null) return bad('The cursor is not valid.', 'bad_cursor');
    const vendorId = withVendor ? idParam(req.query.vendorId) : '';
    if (vendorId === null) return bad('The vendor filter is not valid.', 'bad_query');
    return { after, vendorId, limit: clampApiLimit(req.query.limit) };
  };
  /** An id that cannot name a record is answered like a record that does not exist. */
  const recordParams = (req: Request) => {
    const id = req.params.id;
    return isApiRecordId(id) ? { id } : NOT_FOUND;
  };

  router.get('/workspace', handle('/workspace', none, async (caller, _params, res) => {
    const { workspace } = caller;
    res.json({
      id: workspace.organizationId,
      name: await data().getOrganizationName(workspace.organizationId),
      access: workspace.via === 'partner' ? 'partner' : 'own',
    });
  }));

  router.get('/vendors', handle('/vendors', listParams(false), async (caller, { after, limit }, res) => {
    const rows = await data().listVendors({ organizationId: caller.workspace.organizationId, limit: limit + 1, after });
    res.json(toApiPage(rows, limit, apiVendor));
  }));

  router.get('/vendors/:id', handle('/vendors/:id', recordParams, async (caller, { id }, res) => {
    const row = await data().getVendor(id);
    if (!row || row.organizationId !== caller.workspace.organizationId) {
      notFound(res);
      return;
    }
    res.json(apiVendor(id, row));
  }));

  router.get('/assessments', handle('/assessments', listParams(true), async (caller, { after, vendorId, limit }, res) => {
    const rows = await data().listAssessments({
      organizationId: caller.workspace.organizationId,
      limit: limit + 1,
      after,
      ...(vendorId ? { vendorId } : {}),
    });
    res.json(toApiPage(rows, limit, apiAssessment));
  }));

  router.get('/assessments/:id', handle('/assessments/:id', recordParams, async (caller, { id }, res) => {
    const row = await data().getAssessment(id);
    if (!row || row.organizationId !== caller.workspace.organizationId) {
      notFound(res);
      return;
    }
    res.json(apiAssessment(id, row));
  }));

  router.use((_req, res) => notFound(res));

  return router;
}
