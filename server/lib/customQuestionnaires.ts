import { createHash, randomBytes } from 'node:crypto';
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
import { PlanFeatureError, planFeatureForOrgSnapshot } from './planFeatures.ts';
import type { PlanFeatureDecision } from './plans.ts';
import {
  QuestionnaireInputError,
  canonicalQuestionnairesText,
  parseQuestionnairesInput,
  questionnaireChangeCounts,
  sameQuestionnaires,
  storedQuestionnairesOf,
  type CustomQuestionnaire,
} from '../../src/lib/customQuestionnaires/questionnaires.ts';

/**
 * Custom questionnaires (#528): the workspace's own questions for vendors,
 * written by an administrator.
 *
 * - Kept in organizations/{orgId}/serverSettings/customQuestionnaires. No security
 *   rule matches that path, so no browser reads or writes it; these routes are the
 *   only way in and check membership (read) or the administrator role (write).
 * - Every saved change gets the next version number, a copy under versions/{n}, and
 *   an entry in the audit journal in the same transaction. The entry carries the
 *   version, counts and a hash of the text, not the text itself.
 * - An assessment gets a copy of the questions when it is created
 *   (assessmentCreate.ts), so a later edit never changes what a vendor was asked.
 * - Off unless CUSTOM_QUESTIONNAIRES_ENABLED is set: nothing can be read, stored
 *   or sent.
 * - Part of the Professional plan (PLAN_FEATURES.customQuestionnaires, see
 *   docs/PLAN_FEATURES.md). A workspace on a lower plan is told so and nothing of
 *   its list is read, stored or sent. What it stored while it had the plan stays
 *   where it is, and assessments already sent keep their copy of the questions.
 */

export const CUSTOM_QUESTIONNAIRES_FEATURE = 'customQuestionnaires' as const;

function flag(value: string | undefined): boolean {
  const v = String(value || '').trim().toLowerCase();
  return v === 'true' || v === '1';
}

/** The feature's own switch. Absent means off. */
export function customQuestionnairesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return flag(env.CUSTOM_QUESTIONNAIRES_ENABLED);
}

export const CUSTOM_QUESTIONNAIRES_EVENT = 'organization.custom_questionnaires_changed';

export type StoredCustomQuestionnaires = {
  version: number;
  questionnaires: CustomQuestionnaire[];
  updatedAt: string;
  updatedBy: string;
  updatedByName: string;
};

export function customQuestionnairesRef(db: Firestore, organizationId: string) {
  return db
    .collection('organizations')
    .doc(organizationId)
    .collection('serverSettings')
    .doc('customQuestionnaires');
}

/** Reads what is stored defensively: a document of another shape is an empty list. */
export function storedCustomQuestionnairesOf(data: unknown): StoredCustomQuestionnaires {
  const doc = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const version = Number.isInteger(doc.version) && (doc.version as number) > 0 ? (doc.version as number) : 0;
  return {
    version,
    questionnaires: storedQuestionnairesOf(doc.questionnaires),
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : '',
    updatedBy: typeof doc.updatedBy === 'string' ? doc.updatedBy : '',
    updatedByName: typeof doc.updatedByName === 'string' ? doc.updatedByName : '',
  };
}

export function questionnairesHash(list: readonly CustomQuestionnaire[]): string {
  return createHash('sha256').update(canonicalQuestionnairesText(list), 'utf8').digest('hex');
}

export async function readCustomQuestionnaires(
  db: Firestore,
  organizationId: string,
): Promise<StoredCustomQuestionnaires> {
  const snap = await customQuestionnairesRef(db, organizationId).get();
  return storedCustomQuestionnairesOf(snap.exists ? snap.data() : null);
}

export type QuestionnairesSaveResult =
  | { outcome: 'changed'; stored: StoredCustomQuestionnaires; plan: PlanFeatureDecision }
  | { outcome: 'unchanged'; stored: StoredCustomQuestionnaires; plan: PlanFeatureDecision }
  | { outcome: 'conflict'; stored: StoredCustomQuestionnaires; plan: PlanFeatureDecision }
  | { outcome: 'not_admin' }
  | { outcome: 'not_found' }
  | { outcome: 'plan_required'; decision: PlanFeatureDecision };

export type CustomQuestionnairesStore = {
  /** Does the workspace's plan include custom questionnaires? */
  plan(organizationId: string): Promise<PlanFeatureDecision>;
  read(organizationId: string): Promise<StoredCustomQuestionnaires>;
  save(input: {
    actorUid: string;
    actorName: string;
    /** The raw list from the request; parsed against the stored list inside the transaction. */
    questionnaires: unknown;
    /** The version the administrator was looking at. */
    expectedVersion: number;
    at: string;
  }): Promise<QuestionnairesSaveResult>;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function newId(kind: 'questionnaire' | 'question'): string {
  return `${kind === 'questionnaire' ? 'cq' : 'cqq'}_${randomBytes(6).toString('hex')}`;
}

export function liveCustomQuestionnairesStore(
  getDb: () => Firestore = () => {
    ensureAdmin();
    return getAdminDb();
  },
): CustomQuestionnairesStore {
  return {
    plan: async (organizationId) =>
      planFeatureForOrgSnapshot(
        await getDb().collection('organizations').doc(organizationId).get(),
        CUSTOM_QUESTIONNAIRES_FEATURE,
      ),
    read: (organizationId) => readCustomQuestionnaires(getDb(), organizationId),
    async save({ actorUid, actorName, questionnaires, expectedVersion, at }) {
      const db = getDb();
      const actorRef = db.collection('users').doc(actorUid);
      return db.runTransaction(async (tx): Promise<QuestionnairesSaveResult> => {
        // Read in the transaction: a role taken away a moment ago changes nothing.
        const actorSnap = await tx.get(actorRef);
        const actor = actorSnap.exists ? actorSnap.data() || {} : null;
        const organizationId = text(actor?.organizationId);
        if (!actor || !organizationId || text(actor.role) !== 'admin' || inviteSeatUnclaimed(actor)) {
          return { outcome: 'not_admin' };
        }
        const orgSnap = await tx.get(db.collection('organizations').doc(organizationId));
        if (!orgSnap.exists) return { outcome: 'not_found' };
        // The plan as it is at the moment of saving, not as it was when the page loaded.
        const decision = planFeatureForOrgSnapshot(orgSnap, CUSTOM_QUESTIONNAIRES_FEATURE);
        if (!decision.allowed) return { outcome: 'plan_required', decision };
        const ref = customQuestionnairesRef(db, organizationId);
        const storedSnap = await tx.get(ref);
        const stored = storedCustomQuestionnairesOf(storedSnap.exists ? storedSnap.data() : null);
        // Two administrators editing at once: the second one is shown the newer list
        // instead of silently replacing it.
        if (stored.version !== expectedVersion) return { outcome: 'conflict', stored, plan: decision };
        const next = parseQuestionnairesInput(questionnaires, stored.questionnaires, newId);
        if (sameQuestionnaires(stored.questionnaires, next)) return { outcome: 'unchanged', stored, plan: decision };

        const version = stored.version + 1;
        const saved: StoredCustomQuestionnaires = {
          version,
          questionnaires: next,
          updatedAt: at,
          updatedBy: actorUid,
          updatedByName: actorName,
        };
        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, CUSTOM_QUESTIONNAIRES_EVENT, version]),
          tenantId: organizationId,
          eventType: CUSTOM_QUESTIONNAIRES_EVENT,
          actorId: actorUid,
          actorType: 'user',
          objectType: 'organization',
          objectId: organizationId,
          createdAt: at,
          payload: {
            version,
            previousVersion: stored.version,
            questionnaires: next.length,
            questions: next.reduce((sum, q) => sum + q.questions.length, 0),
            ...questionnaireChangeCounts(stored.questionnaires, next),
            // Names exactly which text this version is, without putting the text in the journal.
            questionnairesHash: questionnairesHash(next),
            previousQuestionnairesHash: stored.version > 0 ? questionnairesHash(stored.questionnaires) : null,
          },
        });
        if (preparedAudit.exists) throw new HttpError(409, 'Another change was saved at the same moment. Try again.');
        tx.set(ref, saved);
        tx.set(ref.collection('versions').doc(String(version)), saved);
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome: 'changed', stored: saved, plan: decision };
      });
    },
  };
}

export type CustomQuestionnairesView = {
  /** False where this deployment does not offer custom questionnaires at all. */
  available: boolean;
  /**
   * Whether the workspace's plan includes the feature. With `allowed: false` the
   * list is empty and nothing was read; the browser shows which plan has it.
   */
  plan: PlanFeatureDecision | null;
  canEdit: boolean;
  version: number;
  updatedAt: string;
  updatedByName: string;
  questionnaires: CustomQuestionnaire[];
};

function view(
  stored: StoredCustomQuestionnaires,
  flags: { available: boolean; canEdit: boolean; plan: PlanFeatureDecision | null },
): CustomQuestionnairesView {
  return {
    ...flags,
    version: stored.version,
    updatedAt: stored.updatedAt,
    updatedByName: stored.updatedByName,
    questionnaires: stored.questionnaires,
  };
}

const EMPTY: StoredCustomQuestionnaires = {
  version: 0,
  questionnaires: [],
  updatedAt: '',
  updatedBy: '',
  updatedByName: '',
};

export type CustomQuestionnairesRouteDeps = Pick<EvidenceDeps, 'verifyIdToken' | 'getUser'> & {
  store?: CustomQuestionnairesStore;
  enabled?: () => boolean;
  now?: () => Date;
};

function sendError(res: Response, err: unknown, what: string) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof QuestionnaireInputError) {
    res.status(400).json({ error: err.message });
    return;
  }
  console.error(`[custom-questionnaires] ${what} failed`, err instanceof Error ? err.name : 'error');
  res.status(500).json({ error: 'The request could not be completed. Nothing was changed.' });
}

/**
 * GET /api/org/questionnaires: the questionnaires of the caller's own workspace.
 * Any member with a claimed seat may read them (the sender needs them in "New assessment").
 */
export async function handleCustomQuestionnairesRead(
  req: Request,
  res: Response,
  deps: CustomQuestionnairesRouteDeps,
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    // A vendor's portal session learns nothing about organization routes.
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    const user = await deps.getUser(decoded.uid);
    const organizationId = text(user?.organizationId);
    if (!user || !organizationId || inviteSeatUnclaimed(user)) throw new HttpError(403, 'Not a member of a workspace.');
    const available = (deps.enabled || customQuestionnairesEnabled)();
    res.setHeader('Cache-Control', 'no-store');
    if (!available) {
      // Nothing is read where the feature is off.
      res.json(view(EMPTY, { available: false, canEdit: false, plan: null }));
      return;
    }
    const store = deps.store || liveCustomQuestionnairesStore();
    const plan = await store.plan(organizationId);
    if (!plan.allowed) {
      // Answered as a normal page state, not an error: every "New assessment" asks.
      // The list itself is not read for a plan that does not include it.
      res.json(view(EMPTY, { available, canEdit: false, plan }));
      return;
    }
    const stored = await store.read(organizationId);
    res.json(view(stored, { available, canEdit: text(user.role) === 'admin', plan }));
  } catch (err) {
    sendError(res, err, 'read');
  }
}

/**
 * POST /api/org/questionnaires { questionnaires: [{ id?, name, questions: [...] }], expectedVersion }
 * Administrators only; always the administrator's own workspace.
 */
export async function handleCustomQuestionnairesSave(
  req: Request,
  res: Response,
  deps: CustomQuestionnairesRouteDeps,
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
    if (!(deps.enabled || customQuestionnairesEnabled)()) {
      throw new HttpError(409, 'Custom questionnaires are not available yet.');
    }
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const expectedVersion = body.expectedVersion;
    if (!Number.isInteger(expectedVersion) || (expectedVersion as number) < 0) {
      throw new HttpError(400, 'Reload the page and try again.');
    }
    // Checked here for a clear message; checked again against the stored list in the transaction.
    parseQuestionnairesInput(body.questionnaires, [], newId);
    const name = text(decoded.name) || text(decoded.email) || 'Administrator';
    const result = await (deps.store || liveCustomQuestionnairesStore()).save({
      actorUid: decoded.uid,
      actorName: name.slice(0, 120),
      questionnaires: body.questionnaires,
      expectedVersion: expectedVersion as number,
      at: (deps.now?.() || new Date()).toISOString(),
    });
    res.setHeader('Cache-Control', 'no-store');
    if (result.outcome === 'not_admin') {
      res.status(403).json({ error: 'Administrator permission required', code: 'not_admin' });
      return;
    }
    if (result.outcome === 'not_found') {
      res.status(404).json({ error: 'Organization not found.', code: 'not_found' });
      return;
    }
    if (result.outcome === 'plan_required') {
      res.status(403).json(new PlanFeatureError(result.decision).body());
      return;
    }
    const flags = { available: true, canEdit: true, plan: result.plan };
    if (result.outcome === 'conflict') {
      res.status(409).json({
        error:
          'Someone else changed the questionnaires while you were editing. Their version is shown now; make your change again.',
        code: 'conflict',
        questionnaires: view(result.stored, flags),
      });
      return;
    }
    if (result.outcome === 'changed') {
      console.info('[custom-questionnaires] changed', { version: result.stored.version });
    }
    res.json({ changed: result.outcome === 'changed', questionnaires: view(result.stored, flags) });
  } catch (err) {
    sendError(res, err, 'save');
  }
}
