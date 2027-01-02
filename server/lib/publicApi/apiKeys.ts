/**
 * API for customers and partners (#529), part 1: workspace API keys.
 *
 * An administrator creates, lists and revokes keys for their own workspace. A
 * key is a long random secret that is shown once, when it is created. Only a
 * hash of it is stored, so nobody (no administrator, no database reader) can
 * get a working key back out of the record.
 *
 * Records live in `api_keys/{keyId}` and are read and written by the server
 * only: no security rule matches the collection, so every browser read and
 * write is refused. Each change is written to the audit journal in the same
 * transaction as the change.
 *
 * Three things must all be true before any of this answers:
 *   1. the deployment switch PUBLIC_API_ENABLED is exactly "true";
 *   2. the workspace's plan includes the API: Enterprise ("API integrations")
 *      or the Elite partner plan (docs/PLAN_FEATURES.md);
 *   3. the caller is an administrator of that workspace right now.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { PLAN_FEATURES, partnerPlanAllowsFeature } from '../plans.ts';
import { planFeatureForOrgSnapshot } from '../planFeatures.ts';
import { activePartnerPlan, PARTNER_PLAN_COLLECTION } from '../partner/partnerPlan.ts';
import { isSafeWorkspaceId } from '../partner/workspaceAccess.ts';
import { getAdminDb } from '../adminDb.ts';
import { inviteSeatUnclaimed } from '../inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from '../audit/materialIntent.ts';
import { ensureAdmin } from '../../middleware/requireFirebaseAuth.ts';

type Data = Record<string, unknown>;

export const API_KEYS_COLLECTION = 'api_keys';
/** Keys that work at the same time in one workspace. */
export const API_KEY_MAX_ACTIVE = 5;
/** Records read per workspace for the list (revoked and expired ones included). */
export const API_KEY_LIST_LIMIT = 50;
/** Closed (revoked or ended) key records kept per workspace; older ones are removed when a key is created. */
export const API_KEY_CLOSED_KEPT = 20;
export const API_KEY_NAME_MAX = 60;
/** A key stops working this long after it was created. */
export const API_KEY_LIFETIME_DAYS = 365;

/** Deployment switch. Off unless exactly "true" (case and surrounding spaces ignored). */
export function publicApiEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.PUBLIC_API_ENABLED || '').trim().toLowerCase() === 'true';
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** The name an administrator gives a key, or '' when it is not usable. */
export function cleanApiKeyName(raw: unknown): string {
  const value = text(raw).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (!value || Array.from(value).length > API_KEY_NAME_MAX) return '';
  return value;
}

/* ------------------------------------------------------------------ */
/* The key itself                                                      */
/* ------------------------------------------------------------------ */

const KEY_PREFIX = 'gek';
const KEY_RE = /^gek_([a-f0-9]{32})_([A-Za-z0-9_-]{43})$/;
const KEY_ID_RE = /^[a-f0-9]{32}$/;

export function isApiKeyId(value: unknown): value is string {
  return typeof value === 'string' && KEY_ID_RE.test(value);
}

export type ParsedApiKey = { keyId: string; secret: string };

/** Splits a presented key into its record id and its secret; null for anything else. */
export function parseApiKey(presented: unknown): ParsedApiKey | null {
  if (typeof presented !== 'string' || presented.length > 100) return null;
  const match = KEY_RE.exec(presented);
  return match ? { keyId: match[1], secret: match[2] } : null;
}

/** What is stored instead of the secret. The secret is 32 random bytes, so a plain hash is enough. */
export function hashApiKeySecret(keyId: string, secret: string): string {
  return createHash('sha256').update(`${keyId}:${secret}`, 'utf8').digest('hex');
}

/** Compares in constant time; false for a stored value that is not a hash. */
export function apiKeySecretMatches(keyId: string, secret: string, storedHash: unknown): boolean {
  if (typeof storedHash !== 'string' || !/^[a-f0-9]{64}$/.test(storedHash)) return false;
  const expected = Buffer.from(storedHash, 'hex');
  const actual = Buffer.from(hashApiKeySecret(keyId, secret), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export type NewApiKey = { keyId: string; key: string; secretHash: string; hint: string };

export function generateApiKey(random: (bytes: number) => Buffer = randomBytes): NewApiKey {
  const keyId = random(16).toString('hex');
  const secret = random(32).toString('base64url');
  return {
    keyId,
    key: `${KEY_PREFIX}_${keyId}_${secret}`,
    secretHash: hashApiKeySecret(keyId, secret),
    // The last four characters, so a person can tell their keys apart.
    hint: secret.slice(-4),
  };
}

/** Whether a stored record is a key that works at `nowMs` (the secret is checked elsewhere). */
export function apiKeyRecordActive(record: Data | null | undefined, nowMs: number): boolean {
  if (!record) return false;
  if (record.revokedAt !== null && record.revokedAt !== undefined) return false;
  const expires = Date.parse(text(record.expiresAt));
  return Number.isFinite(expires) && nowMs < expires;
}

/* ------------------------------------------------------------------ */
/* Per-workspace access                                                */
/* ------------------------------------------------------------------ */

/**
 * Does this workspace's plan include the API? Two plans do (price sheet,
 * December 2026): the direct Enterprise plan ("API integrations") and the Elite
 * partner plan ("API"). Both are decided by the plan tables of
 * server/lib/plans.ts, from records only the server writes: the plan on the
 * organization document, counted only while it is paid, and the partner's own
 * `partner_plans/{orgId}` record, counted only while it is active.
 *
 * Pass the transaction to read both inside it. Anything unreadable throws, and
 * every caller treats that as a refusal.
 */
export async function workspacePlanIncludesApi(
  db: Firestore,
  organizationId: string,
  tx?: Transaction,
): Promise<boolean> {
  if (!isSafeWorkspaceId(organizationId)) return false;
  const orgRef = db.collection('organizations').doc(organizationId);
  const orgSnap = tx ? await tx.get(orgRef) : await orgRef.get();
  if (!orgSnap.exists) return false;
  if (planFeatureForOrgSnapshot(orgSnap, 'apiIntegrations').allowed) return true;
  const planRef = db.collection(PARTNER_PLAN_COLLECTION).doc(organizationId);
  const planSnap = tx ? await tx.get(planRef) : await planRef.get();
  const held = activePartnerPlan(planSnap.exists ? (planSnap.data() as Data) : null);
  return partnerPlanAllowsFeature(held?.id ?? null, 'partnerApi').allowed;
}

/** The refusal a route answers with; the same shape as PlanFeatureError's body. */
export function apiPlanRefusalBody() {
  const rule = PLAN_FEATURES.apiIntegrations;
  return {
    error: 'API access is part of the Enterprise plan and the Elite partner plan.',
    code: 'plan_feature_required',
    feature: 'apiIntegrations' as const,
    requiredPlan: rule.minPlan,
  };
}

/**
 * Written in every transaction that creates a key, after being read in it, so
 * two administrators creating at the same moment cannot both pass the count.
 */
export function apiKeyLedgerRef(db: Firestore, organizationId: string) {
  return db.collection('organizations').doc(organizationId).collection('serverSettings').doc('apiKeys');
}

/* ------------------------------------------------------------------ */
/* Administration                                                      */
/* ------------------------------------------------------------------ */

export type ApiKeyView = {
  id: string;
  name: string;
  hint: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedOn: string | null;
  /** Created by the person asking. */
  mine: boolean;
  /** Not revoked and not past its end date. */
  active: boolean;
  /**
   * False when the person who created the key is no longer an administrator of
   * the workspace: the key is refused, although it is neither revoked nor expired.
   */
  creatorActive: boolean;
};

export function apiKeyView(id: string, record: Data, callerUid: string, nowMs: number, creatorActive = true): ApiKeyView {
  return {
    id,
    name: text(record.name),
    hint: text(record.hint),
    createdAt: text(record.createdAt),
    expiresAt: text(record.expiresAt),
    revokedAt: text(record.revokedAt) || null,
    lastUsedOn: text(record.lastUsedOn) || null,
    mine: record.createdBy === callerUid,
    active: apiKeyRecordActive(record, nowMs),
    creatorActive,
  };
}

export type ApiKeyAdminRefusal = 'not_admin' | 'no_api_access';

export type ApiKeyListResult =
  /** `canCreate` is false while the workspace has no API access: its keys are listed so they can be revoked. */
  | { outcome: 'ok'; keys: ApiKeyView[]; maxActive: number; canCreate: boolean }
  | { outcome: 'not_admin' };

export type ApiKeyCreateResult =
  | { outcome: 'created'; key: string; view: ApiKeyView }
  | { outcome: ApiKeyAdminRefusal | 'too_many' | 'collision' };

export type ApiKeyRevokeResult =
  | { outcome: 'revoked' | 'already_revoked' }
  | { outcome: 'not_admin' | 'not_found' | 'collision' };

export type ApiKeyAdminStore = {
  list(input: { actorUid: string; at: string }): Promise<ApiKeyListResult>;
  create(input: { actorUid: string; name: string; at: string }): Promise<ApiKeyCreateResult>;
  revoke(input: { actorUid: string; keyId: string; at: string }): Promise<ApiKeyRevokeResult>;
};

/** The caller's workspace when they are a settled administrator of it, else ''. */
export function adminOrganization(actor: Data | null | undefined): string {
  const organizationId = text(actor?.organizationId).trim();
  const role = text(actor?.role);
  if (!actor || !organizationId || (role !== 'admin' && role !== 'owner') || inviteSeatUnclaimed(actor)) return '';
  return organizationId;
}

export function liveApiKeyAdminStore(
  getDb: () => Firestore = () => {
    ensureAdmin();
    return getAdminDb();
  },
  generate: () => NewApiKey = () => generateApiKey(),
): ApiKeyAdminStore {
  const keysOf = (db: Firestore, organizationId: string) =>
    db.collection(API_KEYS_COLLECTION).where('organizationId', '==', organizationId).limit(API_KEY_LIST_LIMIT);

  return {
    async list({ actorUid, at }) {
      const db = getDb();
      const actorSnap = await db.collection('users').doc(actorUid).get();
      const organizationId = adminOrganization(actorSnap.exists ? actorSnap.data() : null);
      if (!organizationId) return { outcome: 'not_admin' };
      const canCreate = await workspacePlanIncludesApi(db, organizationId);
      const nowMs = Date.parse(at);
      const docs = (await keysOf(db, organizationId).get()).docs;
      // Whether each creator is still an administrator here, one read per person.
      const creators = new Map<string, boolean>();
      for (const uid of new Set(docs.map((doc) => text((doc.data() as Data)?.createdBy)))) {
        if (!uid) continue;
        const snap = uid === actorUid ? actorSnap : await db.collection('users').doc(uid).get();
        creators.set(uid, adminOrganization(snap.exists ? snap.data() : null) === organizationId);
      }
      const keys = docs
        .map((doc) => {
          const record = (doc.data() as Data) || {};
          return apiKeyView(doc.id, record, actorUid, nowMs, creators.get(text(record.createdBy)) === true);
        })
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
      return { outcome: 'ok', keys, maxActive: API_KEY_MAX_ACTIVE, canCreate };
    },

    async create({ actorUid, name, at }) {
      const db = getDb();
      const fresh = generate();
      const nowMs = Date.parse(at);
      const expiresAt = new Date(nowMs + API_KEY_LIFETIME_DAYS * 86_400_000).toISOString();
      return db.runTransaction(async (tx): Promise<ApiKeyCreateResult> => {
        // Read in the transaction: a role taken away a moment ago creates nothing.
        const actorSnap = await tx.get(db.collection('users').doc(actorUid));
        const organizationId = adminOrganization(actorSnap.exists ? actorSnap.data() : null);
        if (!organizationId) return { outcome: 'not_admin' };
        // Read in the transaction too: a plan that ended a moment ago creates nothing.
        if (!(await workspacePlanIncludesApi(db, organizationId, tx))) return { outcome: 'no_api_access' };

        const ledgerRef = apiKeyLedgerRef(db, organizationId);
        await tx.get(ledgerRef);
        const existing = await tx.get(keysOf(db, organizationId));
        const active = existing.docs.filter((doc) => apiKeyRecordActive(doc.data() as Data, nowMs)).length;
        // A full list is refused too: beyond it the count of working keys would not be known.
        // It cannot fill up in normal use: closed records are trimmed below.
        if (active >= API_KEY_MAX_ACTIVE || existing.size >= API_KEY_LIST_LIMIT) return { outcome: 'too_many' };
        // Only the newest closed (revoked or ended) records are kept for the list; the
        // audit journal keeps every creation and revocation for good.
        const closedOldestFirst = existing.docs
          .filter((doc) => !apiKeyRecordActive(doc.data() as Data, nowMs))
          .sort((a, b) => (text(a.data()?.createdAt) < text(b.data()?.createdAt) ? -1 : 1));
        const trim = closedOldestFirst.slice(0, Math.max(0, closedOldestFirst.length - API_KEY_CLOSED_KEPT));

        const keyRef = db.collection(API_KEYS_COLLECTION).doc(fresh.keyId);
        if ((await tx.get(keyRef)).exists) return { outcome: 'collision' };

        const record = {
          organizationId,
          name,
          secretHash: fresh.secretHash,
          hint: fresh.hint,
          createdBy: actorUid,
          createdAt: at,
          expiresAt,
          revokedAt: null,
          revokedBy: null,
          lastUsedOn: null,
        };
        const audit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, 'api_key.created', fresh.keyId]),
          tenantId: organizationId,
          eventType: 'api_key.created',
          actorId: actorUid,
          actorType: 'user',
          objectType: 'api_key',
          objectId: fresh.keyId,
          createdAt: at,
          // Never the key or its hash: the entry says which key, not how to use it.
          payload: { keyName: name, keyHint: fresh.hint, expiresAt, change: 'api_key_created' },
        });
        if (audit.exists) return { outcome: 'collision' };
        tx.create(keyRef, record);
        for (const doc of trim) tx.delete(doc.ref);
        tx.set(ledgerRef, { lastCreatedAt: at, lastCreatedKeyId: fresh.keyId });
        commitPreparedMaterialAuditIntent(tx, audit);
        return { outcome: 'created', key: fresh.key, view: apiKeyView(fresh.keyId, record, actorUid, nowMs) };
      });
    },

    async revoke({ actorUid, keyId, at }) {
      const db = getDb();
      return db.runTransaction(async (tx): Promise<ApiKeyRevokeResult> => {
        const actorSnap = await tx.get(db.collection('users').doc(actorUid));
        // Revoking needs no API access: a workspace that lost it can still close its keys.
        const organizationId = adminOrganization(actorSnap.exists ? actorSnap.data() : null);
        if (!organizationId) return { outcome: 'not_admin' };
        const keyRef = db.collection(API_KEYS_COLLECTION).doc(keyId);
        const keySnap = await tx.get(keyRef);
        const record = keySnap.exists ? (keySnap.data() as Data) || {} : null;
        // Another workspace's key is answered exactly like one that does not exist.
        if (!record || record.organizationId !== organizationId) return { outcome: 'not_found' };
        if (record.revokedAt !== null && record.revokedAt !== undefined) return { outcome: 'already_revoked' };

        const audit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, 'api_key.revoked', keyId]),
          tenantId: organizationId,
          eventType: 'api_key.revoked',
          actorId: actorUid,
          actorType: 'user',
          objectType: 'api_key',
          objectId: keyId,
          createdAt: at,
          payload: { keyName: text(record.name), keyHint: text(record.hint), change: 'api_key_revoked' },
        });
        if (audit.exists) return { outcome: 'collision' };
        tx.update(keyRef, { revokedAt: at, revokedBy: actorUid });
        commitPreparedMaterialAuditIntent(tx, audit);
        return { outcome: 'revoked' };
      });
    },
  };
}
