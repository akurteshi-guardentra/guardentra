/**
 * API for customers and partners (#529), part 2: who a presented key is, and
 * which workspace the request reads.
 *
 * A key acts as the administrator who created it, in that person's workspace:
 *
 * - The key must exist, match, not be revoked and not be past its end date.
 * - The workspace must still have API access turned on.
 * - The person who created the key must still be a settled administrator of
 *   that workspace. Removing or demoting them ends every key they made.
 * - A request may name a client workspace in `X-Guardentra-Workspace`. The
 *   decision is the one every partner screen uses (`resolveCallerWorkspace`),
 *   made for the key's creator: an active assignment for that person and an
 *   active link the client accepted. Ending either ends the key's access.
 *
 * The first use of a key in a workspace on a UTC day is written to that
 * workspace's audit journal before any data is returned. When the entry
 * cannot be written the request is refused.
 *
 * Fail closed: a missing, malformed or unreadable record refuses.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { inviteSeatUnclaimed } from '../inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from '../audit/materialIntent.ts';
import {
  actingAuditFields,
  resolveCallerWorkspace,
  WorkspaceRefusedError,
  type CallerWorkspace,
} from '../partner/callerWorkspace.ts';
import type { OrgMembershipRecord, PartnerLinkRecord } from '../partner/workspaceAccess.ts';
import { partnerPlanFeature } from '../partner/partnerPlan.ts';
import {
  API_KEYS_COLLECTION,
  apiKeyRecordActive,
  apiKeySecretMatches,
  workspacePlanIncludesApi,
  parseApiKey,
} from './apiKeys.ts';

type Data = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export type ApiCaller = {
  keyId: string;
  /** The administrator who created the key; the key acts as this person. */
  uid: string;
  workspace: CallerWorkspace;
};

export type ApiRefusal = { status: 401 | 403; code: string; error: string };

export type ApiAuthResult = { ok: true; caller: ApiCaller } | { ok: false; refusal: ApiRefusal };

export interface ApiAuthDeps {
  now: () => Date;
  partnerEnabled: boolean;
  loadKey: (keyId: string) => Promise<Data | null | undefined>;
  loadUser: (uid: string) => Promise<Data | null | undefined>;
  /** Does the plan of the key's own workspace include the API? (workspacePlanIncludesApi) */
  loadApiAccess: (organizationId: string) => Promise<boolean>;
  /** Does this partner hold the partner plan with the API (Elite)? Asked only when a key reads a client. */
  loadPartnerApi: (partnerOrgId: string) => Promise<boolean>;
  loadMembership: (docId: string) => Promise<OrgMembershipRecord | null | undefined>;
  loadPartnerLink: (docId: string) => Promise<PartnerLinkRecord | null | undefined>;
}

/** One answer for every key that does not work, so it does not reveal which check failed. */
const INVALID: ApiRefusal = { status: 401, code: 'invalid_api_key', error: 'Invalid API key.' };
const refuse = (status: 401 | 403, code: string, error: string): ApiAuthResult => ({
  ok: false,
  refusal: { status, code, error },
});

/**
 * Decides whether the presented key may read the workspace the request names.
 * `requestedOrganizationId` comes from `requestedWorkspaceId(req)`; '' means the
 * key's own workspace. A loader that throws makes this reject; callers treat a
 * rejection as a refusal.
 */
export async function authenticateApiKey(
  presented: unknown,
  requestedOrganizationId: string,
  deps: ApiAuthDeps,
): Promise<ApiAuthResult> {
  const parsed = parseApiKey(presented);
  if (!parsed) return { ok: false, refusal: INVALID };
  const record = await deps.loadKey(parsed.keyId);
  // The hash is compared even when the record is missing or closed, so the time
  // the answer takes says nothing about which keys exist.
  const matches = apiKeySecretMatches(parsed.keyId, parsed.secret, record?.secretHash ?? '0'.repeat(64));
  if (!record || !matches || !apiKeyRecordActive(record, deps.now().getTime())) {
    return { ok: false, refusal: INVALID };
  }
  const organizationId = text(record.organizationId);
  const uid = text(record.createdBy);
  if (!organizationId || !uid) return { ok: false, refusal: INVALID };

  // From here on the caller holds a working key, so the answers may say more.
  if ((await deps.loadApiAccess(organizationId)) !== true) {
    return refuse(403, 'plan_feature_required', 'API access is part of the Enterprise plan and the Elite partner plan.');
  }
  const user = await deps.loadUser(uid);
  const role = text(user?.role);
  if (
    !user ||
    text(user.organizationId).trim() !== organizationId ||
    (role !== 'admin' && role !== 'owner') ||
    inviteSeatUnclaimed(user)
  ) {
    return refuse(
      403,
      'key_owner_inactive',
      'This key no longer works: the person who created it is no longer an administrator of the workspace.',
    );
  }

  try {
    const workspace = await resolveCallerWorkspace({
      uid,
      user,
      requestedOrganizationId,
      enabled: deps.partnerEnabled,
      loadMembership: deps.loadMembership,
      loadPartnerLink: deps.loadPartnerLink,
    });
    // Reading a client is the partner program's API: the partner's own direct plan is not enough.
    if (workspace.via === 'partner' && (await deps.loadPartnerApi(organizationId)) !== true) {
      return refuse(403, 'plan_feature_required', 'Reading a client workspace through the API is part of the Elite partner plan.');
    }
    return { ok: true, caller: { keyId: parsed.keyId, uid, workspace } };
  } catch (err) {
    if (err instanceof WorkspaceRefusedError) {
      return refuse(403, err.code, 'This key does not have access to that workspace.');
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Journal entry for use                                               */
/* ------------------------------------------------------------------ */

export type ApiUseRecorder = (caller: ApiCaller, now: Date) => Promise<void>;

/** Entries remembered by one server process, so one key does not open a transaction on every request. */
export const API_USE_MEMORY_MAX = 5_000;

/**
 * Writes "this key was used here today" into the journal of the workspace that
 * is read: once per key, workspace and UTC day. Also stamps the day on the key
 * record for the Settings list. Throws when the entry cannot be written.
 */
export function liveApiUseRecorder(getDb: () => Firestore): ApiUseRecorder {
  const written = new Set<string>();
  return async (caller, now) => {
    const day = now.toISOString().slice(0, 10);
    const tenantId = caller.workspace.organizationId;
    const memo = `${caller.keyId}|${tenantId}|${day}`;
    if (written.has(memo)) return;
    const db = getDb();
    await db.runTransaction(async (tx) => {
      const keyRef = db.collection(API_KEYS_COLLECTION).doc(caller.keyId);
      const keySnap = await tx.get(keyRef);
      const record = keySnap.exists ? (keySnap.data() as Data) || {} : null;
      // Revoked between the check and now: nothing is recorded and nothing is returned.
      if (!apiKeyRecordActive(record, now.getTime())) throw new Error('api key closed during the request');
      const audit = await prepareMaterialAuditIntent(tx, db, {
        eventId: materialAuditEventId([tenantId, 'api_key.used', caller.keyId, day]),
        tenantId,
        eventType: 'api_key.used',
        actorId: caller.uid,
        actorType: 'user',
        objectType: 'api_key',
        objectId: caller.keyId,
        createdAt: now.toISOString(),
        payload: {
          keyName: text(record?.name),
          keyHint: text(record?.hint),
          day,
          change: 'api_key_used',
          // The actor is the key's creator; the call itself was made by a system holding the key.
          via: 'api_key',
          ...actingAuditFields(caller.workspace),
        },
      });
      if (text(record?.lastUsedOn) !== day) tx.update(keyRef, { lastUsedOn: day });
      // Another server process may have written today's entry already: that is the same entry.
      commitPreparedMaterialAuditIntent(tx, audit);
    });
    if (written.size >= API_USE_MEMORY_MAX) written.clear();
    written.add(memo);
  };
}

/** Loaders that read the records with the Admin SDK. */
export function firestoreApiAuthLoaders(db: Firestore) {
  const one = async (collection: string, id: string): Promise<Data | null> => {
    const snap = await db.collection(collection).doc(id).get();
    return snap.exists ? (snap.data() as Data) || {} : null;
  };
  return {
    loadKey: (keyId: string) => one(API_KEYS_COLLECTION, keyId),
    loadUser: (uid: string) => one('users', uid),
    loadApiAccess: (organizationId: string) => workspacePlanIncludesApi(db, organizationId),
    loadPartnerApi: async (partnerOrgId: string) => (await partnerPlanFeature(db, partnerOrgId, 'partnerApi')).allowed,
    loadMembership: (id: string) => one('org_memberships', id),
    loadPartnerLink: (id: string) => one('partner_links', id),
  };
}
