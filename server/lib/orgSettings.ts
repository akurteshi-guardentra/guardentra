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
import { aiReviewFilesEnabled } from './aiFileReviewQuota.ts';
import {
  orgWantsWeeklySummary,
  readOrgWeeklySummary,
  weeklySummaryEnabled,
  weeklySummarySettingsRef,
} from './reminders/weeklySummarySettings.ts';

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
  /** Whether AI reviews in this workspace may read uploaded files (#437). Off unless an administrator turns it on. */
  aiFileReading?: boolean;
  /** Whether this workspace's admins get the weekly summary email (#436 B9). On unless an administrator turns it off. */
  weeklySummaryEmail?: boolean;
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
    if (key !== 'profile' && key !== 'frameworkPackDefaults' && key !== 'aiFileReading' && key !== 'weeklySummaryEmail') {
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
  if (body.aiFileReading !== undefined) {
    // Only a plain true or false: "yes", 1 or "true" must never switch file reading on.
    if (typeof body.aiFileReading !== 'boolean') throw new HttpError(400, 'The AI file reading setting is not valid.');
    input.aiFileReading = body.aiFileReading;
  }
  if (body.weeklySummaryEmail !== undefined) {
    if (typeof body.weeklySummaryEmail !== 'boolean') throw new HttpError(400, 'The weekly summary setting is not valid.');
    input.weeklySummaryEmail = body.weeklySummaryEmail;
  }
  if (
    !input.profile &&
    !input.frameworkPackDefaults &&
    input.aiFileReading === undefined &&
    input.weeklySummaryEmail === undefined
  ) {
    throw new HttpError(400, 'Nothing to save.');
  }
  return input;
}

/**
 * Where the workspace's choice is kept: organizations/{orgId}/serverSettings/aiReview.
 * No security rule matches that path, so no browser can read or write it, not even an
 * administrator's and not at sign-up. The only writer is the settings route below,
 * which writes the audit journal entry in the same transaction.
 */
export function aiReviewSettingsRef(db: Firestore, organizationId: string) {
  return db.collection('organizations').doc(organizationId).collection('serverSettings').doc('aiReview');
}

/** The stored choice: only an exact `true` counts as on. */
export function orgAllowsAiFileReading(settings: Record<string, unknown> | null | undefined): boolean {
  return settings?.aiFileReading === true;
}

/** Reads the choice of one organization. A missing document is off; a failed read throws. */
export async function readOrgAiFileReading(db: Firestore, organizationId: string): Promise<boolean> {
  const snap = await aiReviewSettingsRef(db, organizationId).get();
  return orgAllowsAiFileReading(snap.exists ? snap.data() : null);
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

        let aiReviewPatch: Record<string, unknown> | null = null;
        if (settings.aiFileReading !== undefined) {
          const aiSnap = await tx.get(aiReviewSettingsRef(db, organizationId));
          const previous = orgAllowsAiFileReading(aiSnap.exists ? aiSnap.data() : null);
          if (previous !== settings.aiFileReading) {
            aiReviewPatch = { aiFileReading: settings.aiFileReading, updatedAt: at, updatedBy: actorUid };
            payload.previousAiFileReading = previous;
            payload.aiFileReading = settings.aiFileReading;
            // Shown in the activity history, which passes only short text details.
            payload.change = settings.aiFileReading ? 'ai_file_reading_on' : 'ai_file_reading_off';
            changed.push('aiFileReading');
          }
        }

        let weeklySummaryPatch: Record<string, unknown> | null = null;
        if (settings.weeklySummaryEmail !== undefined) {
          const snap = await tx.get(weeklySummarySettingsRef(db, organizationId));
          const previous = orgWantsWeeklySummary(snap.exists ? snap.data() : null);
          if (previous !== settings.weeklySummaryEmail) {
            weeklySummaryPatch = {
              weeklySummaryEmail: settings.weeklySummaryEmail,
              weeklySummaryEmailUpdatedAt: at,
              weeklySummaryEmailUpdatedBy: actorUid,
            };
            payload.previousWeeklySummaryEmail = previous;
            payload.weeklySummaryEmail = settings.weeklySummaryEmail;
            // One short text for the activity history; a request changes one of these switches at a time.
            payload.change ??= settings.weeklySummaryEmail ? 'weekly_summary_on' : 'weekly_summary_off';
            changed.push('weeklySummaryEmail');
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
        if (aiReviewPatch) tx.set(aiReviewSettingsRef(db, organizationId), aiReviewPatch);
        // Merged: the same document carries the worker's "sent for this week" marker.
        if (weeklySummaryPatch) tx.set(weeklySummarySettingsRef(db, organizationId), weeklySummaryPatch, { merge: true });
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome: 'changed', changed };
      });
    },
  };
}

export type AiFileReadingView = { available: boolean; enabled: boolean };

/**
 * GET /api/org/settings/ai-file-reading: whether this deployment reads files in AI
 * reviews at all, and what the caller's workspace chose. Any member may read it.
 */
export async function handleAiFileReadingRead(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  readChoice: (organizationId: string) => Promise<boolean> = liveChoiceRead(),
  aiFileReadingAvailable: () => boolean = () => aiReviewFilesEnabled(),
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    const user = await deps.getUser(decoded.uid);
    const organizationId = text(user?.organizationId);
    if (!user || !organizationId || inviteSeatUnclaimed(user)) throw new HttpError(403, 'Not a member of a workspace.');
    const available = aiFileReadingAvailable();
    // Nothing is read where the deployment does not read files.
    const enabled = available ? (await readChoice(organizationId)) === true : false;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ available, enabled } satisfies AiFileReadingView);
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[org-settings] read failed', err instanceof Error ? err.name : 'error');
    res.status(500).json({ error: 'Could not load the setting.' });
  }
}

export type WeeklySummaryView = { available: boolean; enabled: boolean };

/**
 * GET /api/org/settings/weekly-summary: whether this deployment sends the weekly
 * summary at all, and what the caller's workspace chose. Any member may read it.
 */
export async function handleWeeklySummaryRead(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  readChoice: (organizationId: string) => Promise<boolean> = async (organizationId) => {
    ensureAdmin();
    return readOrgWeeklySummary(getAdminDb(), organizationId);
  },
  available: () => boolean = () => weeklySummaryEnabled(),
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    const user = await deps.getUser(decoded.uid);
    const organizationId = text(user?.organizationId);
    if (!user || !organizationId || inviteSeatUnclaimed(user)) throw new HttpError(403, 'Not a member of a workspace.');
    const isAvailable = available();
    const enabled = isAvailable ? (await readChoice(organizationId)) === true : false;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ available: isAvailable, enabled } satisfies WeeklySummaryView);
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[org-settings] read failed', err instanceof Error ? err.name : 'error');
    res.status(500).json({ error: 'Could not load the setting.' });
  }
}

function liveChoiceRead(): (organizationId: string) => Promise<boolean> {
  return async (organizationId) => {
    ensureAdmin();
    return readOrgAiFileReading(getAdminDb(), organizationId);
  };
}

/**
 * POST /api/org/settings
 * { profile?: { name, industry }, frameworkPackDefaults?: { [frameworkId]: packId }, aiFileReading?: boolean,
 *   weeklySummaryEmail?: boolean }
 */
export async function handleOrgSettings(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'>,
  store: OrgSettingsStore = liveOrgSettingsStore(),
  now: () => Date = () => new Date(),
  aiFileReadingAvailable: () => boolean = () => aiReviewFilesEnabled(),
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) {
      // A vendor's portal session learns nothing about organization routes.
      throw new HttpError(404, 'Not found.');
    }
    const settings = parseOrgSettingsInput(req.body);
    // Where the deployment does not read files at all, the choice cannot be switched on:
    // a stored "on" would take effect unseen on the day the deployment starts reading files.
    if (settings.aiFileReading === true && !aiFileReadingAvailable()) {
      throw new HttpError(409, 'AI reading of uploaded files is not available yet.');
    }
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
      ...(settings.aiFileReading !== undefined ? { aiFileReading: settings.aiFileReading } : {}),
      ...(settings.weeklySummaryEmail !== undefined ? { weeklySummaryEmail: settings.weeklySummaryEmail } : {}),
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
