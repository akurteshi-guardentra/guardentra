import { Resolver } from 'node:dns/promises';
import { getAuth } from 'firebase-admin/auth';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { getAdminDb } from '../adminDb.ts';
import { HttpError } from '../evidenceAccess.ts';
import { inviteSeatUnclaimed } from '../inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from '../audit/materialIntent.ts';
import { ensureAdmin } from '../../middleware/requireFirebaseAuth.ts';
import { PlanFeatureError, planFeatureForOrgSnapshot } from '../planFeatures.ts';
import type { PlanFeatureDecision } from '../plans.ts';
import {
  decideSsoComplete,
  emailDomain,
  ssoDisplayName,
  type SsoCertificateSummary,
  type SsoCompleteDecision,
  type SsoDomainRecord,
  type SsoSettings,
} from './ssoPolicy.ts';

/**
 * Single sign-on (issue 532): everything that touches stored data.
 *
 * Two places, both written by this file only and matched by no security rule,
 * so no browser can read or write them:
 *   organizations/{orgId}/serverSettings/sso   what the administrator set up
 *   sso_domains/{domain}                        which workspace proved a domain
 *
 * Every change is made in one transaction together with its journal entry.
 */

export const SSO_DOMAINS_COLLECTION = 'sso_domains';

/** Same limit as the seat check for a new invitation (server/lib/orgInvites.ts). */
const OPEN_INVITATION_SCAN = 200;

/** The row of PLAN_FEATURES (server/lib/plans.ts) that decides which plan includes this. */
export const SSO_PLAN_FEATURE = 'singleSignOn' as const;
export const SSO_NOT_ADMIN_MESSAGE = 'Administrator permission required';

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function ssoSettingsRef(db: Firestore, organizationId: string) {
  return db.collection('organizations').doc(organizationId).collection('serverSettings').doc('sso');
}

export function ssoDomainRef(db: Firestore, domain: string) {
  return db.collection(SSO_DOMAINS_COLLECTION).doc(domain);
}

function asDomainRecord(data: Record<string, unknown> | undefined | null): SsoDomainRecord | null {
  if (!data) return null;
  const organizationId = text(data.organizationId);
  if (!organizationId) return null;
  return {
    organizationId,
    providerId: text(data.providerId) || null,
    open: data.open === true,
    verifiedAt: text(data.verifiedAt),
  };
}

export type SsoMemberView = {
  role: string;
  organizationId: string;
  organization: Record<string, unknown>;
  /** Whether the workspace's plan includes single sign-on, by the shared plan table. */
  plan: PlanFeatureDecision;
  settings: SsoSettings;
};

export type SsoCompleteResult = {
  outcome: Exclude<SsoCompleteDecision['outcome'], 'join'> | 'joined';
  organizationId?: string;
};

export type SsoStore = {
  /** The caller's workspace and its sign-on settings; null when the caller is not a settled member. */
  readForMember(uid: string): Promise<SsoMemberView | null>;
  getDomainRecord(domain: string): Promise<SsoDomainRecord | null>;
  setDomain(input: { actorUid: string; domain: string; token: string; at: string }): Promise<SsoSettings>;
  /** Called only after the DNS record was seen. `domain` and `token` are what was checked. */
  confirmDomain(input: {
    actorUid: string;
    domain: string;
    token: string;
    /** Fixed now, so the administrator can give our two values to their provider before saving its details. */
    newProviderId: string;
    spEntityIdFor: (providerId: string) => string;
    at: string;
  }): Promise<SsoSettings>;
  /** Fixes the provider id and our entity id before the identity service is called. */
  reserveProvider(input: {
    actorUid: string;
    newProviderId: string;
    spEntityIdFor: (providerId: string) => string;
    at: string;
  }): Promise<{
    providerId: string;
    spEntityId: string;
    domain: string;
    organizationId: string;
    /** True when the administrator switched company sign-in off; saving details must not undo that. */
    switchedOff: boolean;
  }>;
  saveProvider(input: {
    actorUid: string;
    providerId: string;
    idpEntityId: string;
    ssoUrl: string;
    certificates: SsoCertificateSummary[];
    at: string;
  }): Promise<SsoSettings>;
  setState(input: { actorUid: string; on: boolean; at: string }): Promise<SsoSettings>;
  complete(input: {
    uid: string;
    email: string;
    displayName: string;
    signInProvider: string;
    /** The company's provider is the account's only sign-in method. */
    onlySignInMethod: boolean;
    at: string;
  }): Promise<SsoCompleteResult>;
};

type AdminContext = {
  organizationId: string;
  organization: Record<string, unknown>;
  settings: SsoSettings;
};

/**
 * Read in the transaction: a role or a plan taken away a moment ago changes
 * nothing. Throws 403 for anyone but an administrator of a paying Enterprise workspace.
 * Switching off is the one change that needs no plan: a workspace that left
 * Enterprise must still be able to close this door.
 */
async function requireSsoAdmin(
  tx: Transaction,
  db: Firestore,
  actorUid: string,
  options: { planRequired?: boolean } = {},
): Promise<AdminContext> {
  const actorSnap = await tx.get(db.collection('users').doc(actorUid));
  const actor = actorSnap.exists ? actorSnap.data() || {} : null;
  const organizationId = text(actor?.organizationId);
  if (!actor || !organizationId || text(actor.role) !== 'admin' || inviteSeatUnclaimed(actor)) {
    throw new HttpError(403, SSO_NOT_ADMIN_MESSAGE);
  }
  const orgSnap = await tx.get(db.collection('organizations').doc(organizationId));
  if (!orgSnap.exists) throw new HttpError(404, 'Organization not found.');
  const organization = orgSnap.data() || {};
  if (options.planRequired !== false) {
    const plan = planFeatureForOrgSnapshot(orgSnap, SSO_PLAN_FEATURE);
    if (!plan.allowed) throw new PlanFeatureError(plan);
  }
  const settingsSnap = await tx.get(ssoSettingsRef(db, organizationId));
  return { organizationId, organization, settings: (settingsSnap.exists ? settingsSnap.data() : {}) as SsoSettings };
}

async function prepareSsoJournal(
  tx: Transaction,
  db: Firestore,
  input: { organizationId: string; actorUid: string; at: string; change: string; domain?: string },
) {
  const prepared = await prepareMaterialAuditIntent(tx, db, {
    eventId: materialAuditEventId([input.organizationId, 'organization.settings_changed', input.at, input.change]),
    tenantId: input.organizationId,
    eventType: 'organization.settings_changed',
    actorId: input.actorUid,
    actorType: 'user',
    objectType: 'organization',
    objectId: input.organizationId,
    createdAt: input.at,
    payload: { changed: ['companySignIn'], change: input.change, ...(input.domain ? { domain: input.domain } : {}) },
  });
  // Two changes in the same millisecond: refuse the second instead of
  // committing a change that has no entry of its own.
  if (prepared.exists) throw new HttpError(409, 'Another change was saved at the same moment. Try again.');
  return prepared;
}

export function liveSsoStore(
  getDb: () => Firestore = () => {
    ensureAdmin();
    return getAdminDb();
  },
): SsoStore {
  return {
    async readForMember(uid) {
      const db = getDb();
      const userSnap = await db.collection('users').doc(uid).get();
      const user = userSnap.exists ? userSnap.data() || {} : null;
      const organizationId = text(user?.organizationId);
      if (!user || !organizationId || inviteSeatUnclaimed(user)) return null;
      const [orgSnap, settingsSnap] = await Promise.all([
        db.collection('organizations').doc(organizationId).get(),
        ssoSettingsRef(db, organizationId).get(),
      ]);
      if (!orgSnap.exists) return null;
      return {
        role: text(user.role),
        organizationId,
        organization: orgSnap.data() || {},
        plan: planFeatureForOrgSnapshot(orgSnap, SSO_PLAN_FEATURE),
        settings: (settingsSnap.exists ? settingsSnap.data() : {}) as SsoSettings,
      };
    },

    async getDomainRecord(domain) {
      const snap = await ssoDomainRef(getDb(), domain).get();
      return asDomainRecord(snap.exists ? snap.data() : null);
    },

    async setDomain({ actorUid, domain, token, at }) {
      const db = getDb();
      return db.runTransaction(async (tx) => {
        const { organizationId, settings } = await requireSsoAdmin(tx, db, actorUid);
        if (settings.domainStatus === 'verified') {
          if (settings.domain === domain) return settings;
          // Changing a proven domain would strand the people who signed in with it.
          throw new HttpError(409, 'Your domain is already confirmed. Contact support to change it.');
        }
        // The same domain keeps its token, so a record already added to DNS stays valid.
        const next: SsoSettings =
          settings.domain === domain && settings.domainToken
            ? settings
            : { ...settings, domain, domainToken: token, domainStatus: 'pending', updatedAt: at, updatedBy: actorUid };
        if (next !== settings) tx.set(ssoSettingsRef(db, organizationId), next, { merge: true });
        return next;
      });
    },

    async confirmDomain({ actorUid, domain, token, newProviderId, spEntityIdFor, at }) {
      const db = getDb();
      return db.runTransaction(async (tx) => {
        const { organizationId, settings } = await requireSsoAdmin(tx, db, actorUid);
        if (settings.domainStatus === 'verified' && settings.domain === domain) return settings;
        // The record that was looked up must still be the one this workspace is waiting for.
        if (settings.domain !== domain || settings.domainToken !== token || settings.domainStatus !== 'pending') {
          throw new HttpError(409, 'The domain was changed in the meantime. Check again.');
        }
        const domainRef = ssoDomainRef(db, domain);
        const existing = asDomainRecord((await tx.get(domainRef)).data());
        if (existing && existing.organizationId !== organizationId) {
          throw new HttpError(409, 'This domain is already used by another workspace. Contact support.');
        }
        const prepared = await prepareSsoJournal(tx, db, {
          organizationId, actorUid, at, change: 'company_sign_in_domain_confirmed', domain,
        });
        const providerId = settings.providerId || newProviderId;
        const next: SsoSettings = {
          ...settings,
          domainStatus: 'verified',
          domainVerifiedAt: at,
          providerId,
          spEntityId: settings.spEntityId || spEntityIdFor(providerId),
          updatedAt: at,
          updatedBy: actorUid,
        };
        tx.set(ssoSettingsRef(db, organizationId), next, { merge: true });
        if (!existing) {
          const record: SsoDomainRecord = { organizationId, providerId: null, open: false, verifiedAt: at };
          tx.create(domainRef, record);
        }
        commitPreparedMaterialAuditIntent(tx, prepared);
        return next;
      });
    },

    async reserveProvider({ actorUid, newProviderId, spEntityIdFor, at }) {
      const db = getDb();
      return db.runTransaction(async (tx) => {
        const { organizationId, settings } = await requireSsoAdmin(tx, db, actorUid);
        const domain = text(settings.domain);
        if (settings.domainStatus !== 'verified' || !domain) {
          throw new HttpError(409, 'Confirm your email domain first.');
        }
        const switchedOff = settings.state === 'off';
        if (settings.providerId && settings.spEntityId) {
          return { providerId: settings.providerId, spEntityId: settings.spEntityId, domain, organizationId, switchedOff };
        }
        const providerId = newProviderId;
        const spEntityId = spEntityIdFor(providerId);
        tx.set(
          ssoSettingsRef(db, organizationId),
          { providerId, spEntityId, updatedAt: at, updatedBy: actorUid },
          { merge: true },
        );
        return { providerId, spEntityId, domain, organizationId, switchedOff };
      });
    },

    async saveProvider({ actorUid, providerId, idpEntityId, ssoUrl, certificates, at }) {
      const db = getDb();
      return db.runTransaction(async (tx) => {
        const { organizationId, settings } = await requireSsoAdmin(tx, db, actorUid);
        const domain = text(settings.domain);
        if (settings.domainStatus !== 'verified' || !domain || settings.providerId !== providerId) {
          throw new HttpError(409, 'The setup was changed in the meantime. Open Settings again.');
        }
        const domainRef = ssoDomainRef(db, domain);
        const record = asDomainRecord((await tx.get(domainRef)).data());
        if (!record || record.organizationId !== organizationId) {
          throw new HttpError(409, 'Confirm your email domain first.');
        }
        const prepared = await prepareSsoJournal(tx, db, {
          organizationId, actorUid, at, change: 'company_sign_in_provider_saved', domain,
        });
        // Saving details never opens sign-in by itself: a provider that was on stays on,
        // one that was switched off stays off, anything else waits to be switched on.
        const state = settings.state === 'on' ? 'on' : settings.state === 'off' ? 'off' : 'ready';
        const next: SsoSettings = {
          ...settings, idpEntityId, ssoUrl, certificates, state, updatedAt: at, updatedBy: actorUid,
        };
        tx.set(ssoSettingsRef(db, organizationId), next, { merge: true });
        tx.update(domainRef, { providerId, open: state === 'on' });
        commitPreparedMaterialAuditIntent(tx, prepared);
        return next;
      });
    },

    async setState({ actorUid, on, at }) {
      const db = getDb();
      return db.runTransaction(async (tx) => {
        const { organizationId, settings } = await requireSsoAdmin(tx, db, actorUid, { planRequired: on });
        const domain = text(settings.domain);
        if (settings.domainStatus !== 'verified' || !domain || !settings.providerId || !settings.idpEntityId) {
          throw new HttpError(409, 'Connect your sign-in provider first.');
        }
        const state = on ? 'on' : 'off';
        if (settings.state === state) return settings;
        const domainRef = ssoDomainRef(db, domain);
        const record = asDomainRecord((await tx.get(domainRef)).data());
        if (!record || record.organizationId !== organizationId || record.providerId !== settings.providerId) {
          throw new HttpError(409, 'Connect your sign-in provider first.');
        }
        const prepared = await prepareSsoJournal(tx, db, {
          organizationId, actorUid, at, change: on ? 'company_sign_in_on' : 'company_sign_in_off', domain,
        });
        const next: SsoSettings = { ...settings, state, updatedAt: at, updatedBy: actorUid };
        tx.set(ssoSettingsRef(db, organizationId), next, { merge: true });
        tx.update(domainRef, { open: on });
        commitPreparedMaterialAuditIntent(tx, prepared);
        return next;
      });
    },

    async complete({ uid, email, displayName, signInProvider, onlySignInMethod, at }) {
      const db = getDb();
      const domain = emailDomain(email);
      if (!domain) return { outcome: 'not_set_up' };
      return db.runTransaction(async (tx): Promise<SsoCompleteResult> => {
        const userRef = db.collection('users').doc(uid);
        const [userSnap, domainSnap] = await Promise.all([tx.get(userRef), tx.get(ssoDomainRef(db, domain))]);
        const domainRecord = asDomainRecord(domainSnap.exists ? domainSnap.data() : null);
        const orgRef = domainRecord ? db.collection('organizations').doc(domainRecord.organizationId) : null;
        const orgSnap = orgRef ? await tx.get(orgRef) : null;
        const organization = orgSnap?.exists ? orgSnap.data() || {} : null;
        // Every open invitation of the workspace: the person's own is used up below and
        // keeps its role, the others each hold a seat, as they do for a new invitation.
        const openInvites = domainRecord && !userSnap.exists
          ? (await tx.get(
              db.collection('org_invites')
                .where('organizationId', '==', domainRecord.organizationId)
                .where('status', '==', 'pending')
                .limit(OPEN_INVITATION_SCAN),
            )).docs
          : [];
        const ownInvites = openInvites.filter((d) => text(d.get('email')).toLowerCase() === email.toLowerCase());
        const decision = decideSsoComplete({
          signInProvider,
          email,
          domain,
          domainRecord,
          profile: userSnap.exists ? userSnap.data() || {} : null,
          organization,
          onlySignInMethod,
          openInvitationsForOthers: openInvites.length - ownInvites.length,
        });
        if (decision.outcome !== 'join' || !orgRef || !organization) {
          return decision.outcome === 'join'
            ? { outcome: 'not_set_up' }
            : { outcome: decision.outcome, ...(decision.outcome === 'member' ? { organizationId: domainRecord?.organizationId } : {}) };
        }
        const organizationId = decision.organizationId;
        // An open invitation for the same person in the same workspace is used up, and its role kept.
        const role = ownInvites.some((d) => d.get('role') === 'admin') ? 'admin' : 'member';
        const prepared = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, 'member.joined', uid, at]),
          tenantId: organizationId,
          eventType: 'member.joined',
          actorId: uid,
          actorType: 'user',
          objectType: 'organization',
          objectId: organizationId,
          createdAt: at,
          payload: { memberUid: uid, memberEmail: email.toLowerCase(), toRole: role, change: 'company_sign_in' },
        });
        const seatCount = typeof organization.seatCount === 'number' ? organization.seatCount : 1;
        tx.create(userRef, {
          email,
          displayName: ssoDisplayName(displayName, email),
          role,
          organizationId,
          onboarded: true,
          createdAt: at,
          joinedVia: 'sso',
          ssoProviderId: signInProvider,
        });
        tx.update(orgRef, { seatCount: seatCount + 1 });
        for (const invite of ownInvites) {
          tx.update(invite.ref, { status: 'accepted', acceptedByUid: uid, acceptedAt: at });
        }
        commitPreparedMaterialAuditIntent(tx, prepared);
        return { outcome: 'joined', organizationId };
      });
    },
  };
}

/** The part of Google Identity Platform this feature uses. */
export type SsoIdentityPlatform = {
  /** Creates the provider entry, or replaces its details. */
  upsertSamlProvider(config: {
    providerId: string;
    displayName: string;
    idpEntityId: string;
    ssoUrl: string;
    certificates: string[];
    spEntityId: string;
    acsUrl: string;
    enabled: boolean;
  }): Promise<void>;
  setProviderEnabled(providerId: string, enabled: boolean): Promise<void>;
  /** The address came from the workspace's own provider and lies in its proven domain. */
  markEmailVerified(uid: string): Promise<void>;
  /**
   * Every way the account can sign in, with the address each one gave. The
   * address in a session's token is the account's own; only this list says
   * which address a provider itself stated.
   */
  signInMethods(uid: string): Promise<{ providerId: string; email: string | null }[]>;
};

const codeOf = (err: unknown): string => String((err as { code?: unknown } | null)?.code || '');

export function liveSsoIdentityPlatform(): SsoIdentityPlatform {
  return {
    async upsertSamlProvider(config) {
      ensureAdmin();
      const auth = getAuth();
      const details = {
        displayName: config.displayName,
        enabled: config.enabled,
        idpEntityId: config.idpEntityId,
        ssoURL: config.ssoUrl,
        x509Certificates: config.certificates,
        rpEntityId: config.spEntityId,
        callbackURL: config.acsUrl,
      };
      try {
        await auth.updateProviderConfig(config.providerId, details);
      } catch (err) {
        if (codeOf(err) !== 'auth/configuration-not-found') throw err;
        await auth.createProviderConfig({ providerId: config.providerId, ...details });
      }
    },
    async setProviderEnabled(providerId, enabled) {
      ensureAdmin();
      await getAuth().updateProviderConfig(providerId, { enabled });
    },
    async markEmailVerified(uid) {
      ensureAdmin();
      await getAuth().updateUser(uid, { emailVerified: true });
    },
    async signInMethods(uid) {
      ensureAdmin();
      const user = await getAuth().getUser(uid);
      return (user.providerData || []).map((entry) => ({
        providerId: String(entry.providerId || ''),
        email: typeof entry.email === 'string' && entry.email ? entry.email : null,
      }));
    },
  };
}

export type TxtLookup = (domain: string) => Promise<string[][]>;

/** The domain's TXT records. A domain with none, or that does not exist, gives an empty list. */
export const liveTxtLookup: TxtLookup = async (domain) => {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  try {
    return await resolver.resolveTxt(domain);
  } catch (err) {
    const code = codeOf(err);
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'NXDOMAIN') return [];
    throw err;
  }
};
