/**
 * /api/org/vendor-signals: outside checks for the signed-in workspace (#472).
 *
 *   GET  /vendor-signals                 list for the vendor list
 *   GET  /vendor-signals/vendor?vendorId one vendor's checks
 *   POST /vendor-signals/website         { vendorId, website }  administrators
 *   POST /vendor-signals/check           { vendorId }           run now
 *
 * Home workspace only: a partner acting inside a client's workspace gets no
 * outside checks in this first slice. With the switch off the list answers
 * `enabled: false` without reading anything, and the other routes answer 404.
 */
import type { Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { OutsideListResponse } from '../../../src/lib/vendor/outsideChecks.ts';
import { ensureAdmin } from '../../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from '../adminDb.ts';
import { inviteSeatUnclaimed, INVITE_SEAT_UNCLAIMED_MESSAGE } from '../inviteSeat.ts';
import { requestedWorkspaceId, WorkspaceRefusedError } from '../partner/callerWorkspace.ts';
import type { CheckDeps } from './checks.ts';
import {
  VendorSignalsError,
  checkVendor,
  detailForVendor,
  listForOrganization,
  liveCheckDeps,
  setVendorWebsite,
  vendorSignalsEnabled,
} from './service.ts';

export interface VendorSignalsRouteDeps {
  verifyIdToken: (token: string) => Promise<DecodedIdToken>;
  getUser: (uid: string) => Promise<Record<string, unknown> | null>;
  enabled?: () => boolean;
  db?: () => Firestore;
  checkDeps?: () => CheckDeps;
  now?: () => number;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function vendorIdOf(value: unknown): string {
  const vendorId = text(value);
  if (!vendorId || vendorId.length > 128 || /[/.\s]/.test(vendorId)) {
    throw new VendorSignalsError(400, 'invalid_vendor', 'vendorId is invalid.');
  }
  return vendorId;
}

type Caller = { uid: string; organizationId: string; isAdmin: boolean };

async function caller(req: Request, deps: VendorSignalsRouteDeps): Promise<Caller> {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new VendorSignalsError(401, 'unauthenticated', 'Authentication required');
  let decoded: DecodedIdToken;
  try {
    decoded = await deps.verifyIdToken(token);
  } catch {
    throw new VendorSignalsError(401, 'unauthenticated', 'Invalid or expired token');
  }
  // A vendor's portal session learns nothing about organization routes.
  if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new VendorSignalsError(404, 'not_found', 'Not found.');
  const user = await deps.getUser(decoded.uid);
  const organizationId = text(user?.organizationId);
  if (!user || !organizationId) throw new VendorSignalsError(403, 'no_workspace', 'Organization membership required');
  if (inviteSeatUnclaimed(user)) throw new VendorSignalsError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
  let requested: string;
  try {
    requested = requestedWorkspaceId(req);
  } catch (err) {
    if (!(err instanceof WorkspaceRefusedError)) throw err;
    throw new VendorSignalsError(err.status, err.code, err.message);
  }
  if (requested && requested !== organizationId) {
    throw new VendorSignalsError(403, 'home_workspace_only', 'Outside checks are available in your own workspace only.');
  }
  return { uid: decoded.uid, organizationId, isAdmin: ['admin', 'owner'].includes(text(user.role)) };
}

function fail(res: Response, err: unknown, what: string): void {
  if (err instanceof VendorSignalsError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error(`[outside-checks] ${what} failed`, err instanceof Error ? err.name : 'error');
  res.status(500).json({ error: 'Could not load the outside checks.' });
}

const isOn = (deps: VendorSignalsRouteDeps) => (deps.enabled ?? vendorSignalsEnabled)();
const dbOf = (deps: VendorSignalsRouteDeps) => (deps.db ?? (() => { ensureAdmin(); return getAdminDb(); }))();
const nowOf = (deps: VendorSignalsRouteDeps) => (deps.now ?? Date.now)();

export async function handleVendorSignalsList(req: Request, res: Response, deps: VendorSignalsRouteDeps): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const who = await caller(req, deps);
    if (!isOn(deps)) {
      res.json({ enabled: false, items: [] } satisfies OutsideListResponse);
      return;
    }
    const items = await listForOrganization(dbOf(deps), who.organizationId, nowOf(deps));
    res.json({ enabled: true, items } satisfies OutsideListResponse);
  } catch (err) {
    fail(res, err, 'list');
  }
}

export async function handleVendorSignalsDetail(req: Request, res: Response, deps: VendorSignalsRouteDeps): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const who = await caller(req, deps);
    if (!isOn(deps)) throw new VendorSignalsError(404, 'not_found', 'Not found.');
    const vendorId = vendorIdOf(req.query.vendorId);
    const detail = await detailForVendor(dbOf(deps), who.organizationId, vendorId);
    res.json({ ok: true, canEdit: who.isAdmin, detail });
  } catch (err) {
    fail(res, err, 'detail');
  }
}

export async function handleVendorSignalsWebsite(req: Request, res: Response, deps: VendorSignalsRouteDeps): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const who = await caller(req, deps);
    if (!isOn(deps)) throw new VendorSignalsError(404, 'not_found', 'Not found.');
    if (!who.isAdmin) {
      throw new VendorSignalsError(403, 'admin_required', 'Only an administrator can change the website that is checked.');
    }
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
    if (typeof body.website !== 'string') throw new VendorSignalsError(400, 'invalid_website', 'website is required.');
    const vendorId = vendorIdOf(body.vendorId);
    const detail = await setVendorWebsite({
      db: dbOf(deps),
      organizationId: who.organizationId,
      actorId: who.uid,
      vendorId,
      website: body.website,
      nowMs: nowOf(deps),
    });
    res.json({ ok: true, canEdit: true, detail });
  } catch (err) {
    fail(res, err, 'website');
  }
}

export async function handleVendorSignalsCheck(req: Request, res: Response, deps: VendorSignalsRouteDeps): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const who = await caller(req, deps);
    if (!isOn(deps)) throw new VendorSignalsError(404, 'not_found', 'Not found.');
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
    const vendorId = vendorIdOf(body.vendorId);
    const db = dbOf(deps);
    const outcome = await checkVendor({
      db,
      vendorId,
      deps: (deps.checkDeps ?? liveCheckDeps)(),
      nowMs: nowOf(deps),
      manual: { organizationId: who.organizationId },
    });
    if (outcome === 'too_soon') {
      throw new VendorSignalsError(409, 'checked_recently', 'This vendor was checked a few minutes ago. Try again later.');
    }
    if (outcome === 'busy') {
      throw new VendorSignalsError(409, 'check_running', 'A check for this vendor is already running.');
    }
    if (outcome === 'full') {
      throw new VendorSignalsError(429, 'many_checks', 'Several checks are running right now. Try again in a minute.');
    }
    const detail = await detailForVendor(db, who.organizationId, vendorId);
    res.json({ ok: true, canEdit: who.isAdmin, outcome, detail });
  } catch (err) {
    fail(res, err, 'check');
  }
}
