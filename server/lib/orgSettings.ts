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
import { getPack } from '../../src/lib/vendor/frameworkPacks.ts';

/**
 * Workspace settings an administrator changes in Settings (#436 B4): the
 * company name and industry, and which version of each question set new
 * assessments use.
 *
 * The name is shown to vendors and the question-set versions decide what
 * vendors are asked, so a change is saved here and written to the audit
 * journal in the same transaction.
 */

export const ORG_NAME_MAX = 120;
export const ORG_INDUSTRY_MAX = 80;

export type OrgSettingsInput = {
  profile?: { name: string; industry: string };
  frameworkPackDefaults?: Record<string, string>;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const clean = (value: unknown): string => text(value).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();

function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Keeps only question sets this application ships, each under its own framework. */
export function cleanFrameworkPackDefaults(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [frameworkId, packId] of Object.entries(plainObject(raw) || {})) {
    if (typeof packId !== 'string') continue;
    const pack = getPack(packId);
    if (pack && pack.frameworkId === frameworkId) out[frameworkId] = packId;
  }
  return out;
}

export function parseOrgSettingsInput(raw: unknown): OrgSettingsInput {
  const body = plainObject(raw);
  if (!body) throw new HttpError(400, 'Nothing to save.');
  for (const key of Object.keys(body)) {
    if (key !== 'profile' && key !== 'frameworkPackDefaults') {
      // Plan, limits, counters and region are never set through this route.
      throw new HttpError(400, `This setting cannot be changed here: ${key.slice(0, 40)}`);
    }
  }
  const input: OrgSettingsInput = {};
  if (body.profile !== undefined) {
    const profile = plainObject(body.profile);
    if (!profile) throw new HttpError(400, 'The organization profile is not valid.');
    for (const key of Object.keys(profile)) {
      if (key !== 'name' && key !== 'industry') {
        throw new HttpError(400, `This setting cannot be changed here: ${key.slice(0, 40)}`);
      }
    }
    const name = clean(profile.name);
    const industry = clean(profile.industry);
    if (!name) throw new HttpError(400, 'Organization name is required.');
    if (Array.from(name).length > ORG_NAME_MAX) {
      throw new HttpError(400, `The organization name can have at most ${ORG_NAME_MAX} characters.`);
    }
    if (!industry) throw new HttpError(400, 'Select an industry.');
    if (industry.length > ORG_INDUSTRY_MAX) throw new HttpError(400, 'The industry is not valid.');
    input.profile = { name, industry };
  }
  if (body.frameworkPackDefaults !== undefined) {
    if (!plainObject(body.frameworkPackDefaults)) throw new HttpError(400, 'The question set versions are not valid.');
    input.frameworkPackDefaults = cleanFrameworkPackDefaults(body.frameworkPackDefaults);
  }
  if (!input.profile && !input.frameworkPackDefaults) throw new HttpError(400, 'Nothing to save.');
  return input;
}

export type OrgSettingsResult =
  | { outcome: 'changed'; changed: string[] }
  | { outcome: 'unchanged' }
  | { outcome: 'not_admin' }
  | { outcome: 'not_found' };

export type OrgSettingsStore = {
  apply(input: { actorUid: string; settings: OrgSettingsInput; at: string }): Promise<OrgSettingsResult>;
};

function samePackDefaults(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
}

export function liveOrgSettingsStore(
  getDb: () => Firestore = () => {
    ensureAdmin();
    return getAdminDb();
  },
): OrgSettingsStore {
  return {
    async apply({ actorUid, settings, at }) {
      const db = getDb();
      const actorRef = db.collection('users').doc(actorUid);
      return db.runTransaction(async (tx): Promise<OrgSettingsResult> => {
        // Read in the transaction: a role taken away a moment ago changes nothing.
        const actorSnap = await tx.get(actorRef);
        const actor = actorSnap.exists ? actorSnap.data() || {} : null;
        const organizationId = text(actor?.organizationId);
        if (!actor || !organizationId || text(actor.role) !== 'admin' || inviteSeatUnclaimed(actor)) {
          return { outcome: 'not_admin' };
        }
        const orgRef = db.collection('organizations').doc(organizationId);
        const orgSnap = await tx.get(orgRef);
        if (!orgSnap.exists) return { outcome: 'not_found' };
        const org = orgSnap.data() || {};

        const patch: Record<string, unknown> = {};
        const payload: Record<string, unknown> = {};
        const changed: string[] = [];

        if (settings.profile) {
          const previousName = text(org.name);
          const previousIndustry = text(org.industry);
          if (previousName !== settings.profile.name) {
            patch.name = settings.profile.name;
            payload.previousName = previousName || null;
            payload.name = settings.profile.name;
            changed.push('name');
          }
          if (previousIndustry !== settings.profile.industry) {
            patch.industry = settings.profile.industry;
            payload.previousIndustry = previousIndustry || null;
            payload.industry = settings.profile.industry;
            changed.push('industry');
          }
          // Saving the profile confirms a name the sign-up made up, as before.
          if (org.autoCreated !== false) patch.autoCreated = false;
        }
        if (settings.frameworkPackDefaults) {
          const previous = cleanFrameworkPackDefaults(org.frameworkPackDefaults);
          const raw = plainObject(org.frameworkPackDefaults) || {};
          // Also rewritten when the stored map holds entries this application no longer ships.
          if (
            !samePackDefaults(previous, settings.frameworkPackDefaults) ||
            Object.keys(raw).length !== Object.keys(previous).length
          ) {
            patch.frameworkPackDefaults = settings.frameworkPackDefaults;
            patch.frameworkPackDefaultsUpdatedAt = at;
            payload.previousQuestionSetVersions = previous;
            payload.questionSetVersions = settings.frameworkPackDefaults;
            changed.push('questionSetVersions');
          }
        }

        if (!changed.length) {
          if (Object.keys(patch).length) tx.update(orgRef, patch);
          return { outcome: 'unchanged' };
        }

        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          // Every change is its own entry, including a change back.
          eventId: materialAuditEventId([organizationId, 'organization.settings_changed', at, changed.join(',')]),
          tenantId: organizationId,
          eventType: 'organization.settings_changed',
          actorId: actorUid,
          actorType: 'user',
          objectType: 'organization',
          objectId: organizationId,
          createdAt: at,
          payload: { changed, ...payload },
        });
        // Two saves in the same millisecond: refuse the second instead of
        // committing a change that has no entry of its own.
        if (preparedAudit.exists) throw new HttpError(409, 'Another change was saved at the same moment. Try again.');
        tx.update(orgRef, { ...patch, settingsUpdatedAt: at });
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome: 'changed', changed };
      });
    },
  };
}

/** POST /api/org/settings { profile?: { name, industry }, frameworkPackDefaults?: { [frameworkId]: packId } } */
export async function handleOrgSettings(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  store: OrgSettingsStore = liveOrgSettingsStore(),
  now: () => Date = () => new Date(),
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) {
      // A vendor's portal session learns nothing about organization routes.
      throw new HttpError(404, 'Not found.');
    }
    const settings = parseOrgSettingsInput(req.body);
    const result = await store.apply({ actorUid: decoded.uid, settings, at: now().toISOString() });
    res.setHeader('Cache-Control', 'no-store');
    if (result.outcome === 'not_admin') {
      res.status(403).json({ error: 'Administrator permission required', code: 'not_admin' });
      return;
    }
    if (result.outcome === 'not_found') {
      res.status(404).json({ error: 'Organization not found.', code: 'not_found' });
      return;
    }
    if (result.outcome === 'changed') console.info('[org-settings] settings changed', { by: decoded.uid });
    res.json({
      changed: result.outcome === 'changed',
      ...(settings.profile ? { profile: settings.profile } : {}),
      ...(settings.frameworkPackDefaults ? { frameworkPackDefaults: settings.frameworkPackDefaults } : {}),
    });
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[org-settings] save failed', err instanceof Error ? err.name : 'error');
    res.status(500).json({ error: 'Could not save the settings.' });
  }
}
