import type { DecodedIdToken } from 'firebase-admin/auth';
import { getAuth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Request, Response } from 'express';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from './adminDb.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import { buildCreateAssessmentFields } from '../../src/lib/vendor/assessmentLifecycle.ts';
import {
  applyTierQuestionCap,
  buildQuestionsForPackIds,
  resolvePackIdsForFrameworks,
} from '../../src/lib/vendor/frameworkPacks.ts';
import { FRAMEWORK_CATALOG } from '../../src/lib/vendor/constants.ts';
import { safeOrgLogoPath } from '../../src/lib/orgLogo.ts';
import { vendorAnswerReuseEnabled } from './portalPreviousAnswers.ts';
import type { FrameworkId } from '../../src/lib/vendor/types.ts';
import {
  MAX_CUSTOM_QUESTIONS_PER_ASSESSMENT,
  MAX_QUESTIONNAIRES,
  buildCustomPortalQuestions,
  pickQuestionnaires,
} from '../../src/lib/customQuestionnaires/questionnaires.ts';
import {
  customQuestionnairesEnabled,
  customQuestionnairesRef,
  storedCustomQuestionnairesOf,
} from './customQuestionnaires.ts';
import { PlanFeatureError, planFeatureForOrgSnapshot } from './planFeatures.ts';
import { PORTAL_LINK_COLLECTION, buildPortalLinkRecord, newPortalLinkKey } from './portalLink.ts';
import {
  actingAuditFields,
  assertWorkspaceStillAllowed,
  firestoreWorkspaceLoaders,
  requestedWorkspaceId,
  resolveCallerWorkspace,
  WorkspaceRefusedError,
} from './partner/callerWorkspace.ts';

export type AssessmentCreateDeps = {
  db?: Firestore;
  verifyIdToken?: (token: string) => Promise<DecodedIdToken>;
  now?: () => Date;
  /** Server switch for vendor answer reuse; defaults to VENDOR_ANSWER_REUSE_ENABLED. */
  answerReuseEnabled?: () => boolean;
  /** Server switch for partner workspaces; defaults to PARTNER_WORKSPACES_ENABLED. */
  partnerWorkspacesEnabled?: () => boolean;
  /** Server switch for custom questionnaires; defaults to CUSTOM_QUESTIONNAIRES_ENABLED. */
  customQuestionnairesEnabled?: () => boolean;
};

const DAY_MS = 86_400_000;
/** One year and a day, so "in 365 days" passes in every time zone. */
const MAX_DUE_DAYS_AHEAD = 366;

class AssessmentCreateError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AssessmentCreateError';
  }
}

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new AssessmentCreateError(400, `${label} must be a string array`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function requestAssessmentId(
  organizationId: string,
  vendorId: string,
  requestId: string,
): string {
  const digest = materialAuditEventId([
    organizationId,
    'assessment.create.request',
    vendorId,
    requestId,
  ]).slice(4, 36);
  return `asm_${digest}`;
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof AssessmentCreateError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof PlanFeatureError) {
    res.status(err.status).json(err.body());
    return;
  }
  if (err instanceof WorkspaceRefusedError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error('[assessment-create] failed', err);
  res.status(500).json({ error: 'Could not create assessment.' });
}

export async function handleAssessmentCreate(
  req: Request,
  res: Response,
  deps: AssessmentCreateDeps = {},
): Promise<void> {
  try {
    const token = bearer(req);
    if (!token) throw new AssessmentCreateError(401, 'Authentication required.');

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
      throw new AssessmentCreateError(401, 'Invalid or expired session.');
    }
    if (!decoded.uid || decoded.portalAssessmentId) {
      throw new AssessmentCreateError(403, 'Organization session required.');
    }

    const vendorId = String(req.body?.vendorId || '').trim();
    const requestId = String(req.body?.requestId || '').trim();
    if (!vendorId || vendorId.length > 128 || /[/\.\s]/.test(vendorId)) {
      throw new AssessmentCreateError(400, 'A valid vendorId is required.');
    }
    if (
      !requestId ||
      requestId.length < 8 ||
      requestId.length > 128 ||
      !/^[A-Za-z0-9._:-]+$/.test(requestId)
    ) {
      throw new AssessmentCreateError(400, 'A valid idempotency requestId is required.');
    }

    const rawFrameworks = stringArray(req.body?.frameworks, 'frameworks');
    const allowedFrameworkIds = new Set(FRAMEWORK_CATALOG.map((item) => item.id));
    if (
      !rawFrameworks.length ||
      rawFrameworks.length > 20 ||
      rawFrameworks.some((id) => !allowedFrameworkIds.has(id as FrameworkId))
    ) {
      throw new AssessmentCreateError(400, 'At least one valid framework is required.');
    }
    // The workspace's own questionnaires the sender added (#528). Only ids travel;
    // the questions themselves are read from the workspace's stored list below.
    const rawCustomIds = req.body?.customQuestionnaireIds;
    const customQuestionnaireIds =
      rawCustomIds === undefined || rawCustomIds === null
        ? []
        : [...new Set(stringArray(rawCustomIds, 'customQuestionnaireIds'))];
    if (
      customQuestionnaireIds.length > MAX_QUESTIONNAIRES ||
      customQuestionnaireIds.some((id) => id.length > 64 || !/^[A-Za-z0-9_-]+$/.test(id))
    ) {
      throw new AssessmentCreateError(400, 'The chosen questionnaires are not valid.');
    }
    // The version of the list the sender was shown. When an administrator saved a
    // change since, the sender is asked to look again instead of sending questions
    // they did not see.
    const rawCustomVersion = req.body?.customQuestionnairesVersion;
    if (
      rawCustomVersion !== undefined &&
      rawCustomVersion !== null &&
      (!Number.isInteger(rawCustomVersion) || rawCustomVersion < 1)
    ) {
      throw new AssessmentCreateError(400, 'The chosen questionnaires are not valid.');
    }
    const customQuestionnairesSeenVersion =
      customQuestionnaireIds.length && Number.isInteger(rawCustomVersion) ? (rawCustomVersion as number) : null;
    if (
      customQuestionnaireIds.length &&
      !(deps.customQuestionnairesEnabled || (() => customQuestionnairesEnabled()))()
    ) {
      throw new AssessmentCreateError(409, 'Custom questionnaires are not available yet.');
    }
    // "custom" names the workspace's own questionnaires: it is set exactly when some were chosen.
    const frameworks = [
      ...new Set([
        ...(rawFrameworks as FrameworkId[]).filter((id) => id !== 'custom'),
        ...(customQuestionnaireIds.length ? (['custom'] as FrameworkId[]) : []),
      ]),
    ];
    const dueAt = String(req.body?.dueAt || '').trim();
    const dueMs = Date.parse(dueAt);
    if (!dueAt || Number.isNaN(dueMs)) {
      throw new AssessmentCreateError(400, 'A valid dueAt is required.');
    }
    const reminderSchedule =
      req.body?.reminderSchedule &&
      typeof req.body.reminderSchedule === 'object' &&
      !Array.isArray(req.body.reminderSchedule)
        ? (req.body.reminderSchedule as Record<string, unknown>)
        : undefined;

    const db = deps.db || (() => {
      ensureAdmin();
      return getAdminDb();
    })();
    const now = deps.now || (() => new Date());
    const answerReuseEnabled = deps.answerReuseEnabled || (() => vendorAnswerReuseEnabled());

    const userRef = db.collection('users').doc(decoded.uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      throw new AssessmentCreateError(403, 'Organization membership required.');
    }
    const userData = userSnap.data() || {};
    const homeOrganizationId = String(userData.organizationId || '').trim();
    if (!homeOrganizationId) {
      throw new AssessmentCreateError(403, 'Organization membership required.');
    }
    // The request may name a client workspace (partner staff). With no name it
    // is the caller's own organization and nothing else is read.
    const partnerEnabled = deps.partnerWorkspacesEnabled
      ? deps.partnerWorkspacesEnabled()
      : undefined;
    const workspace = await resolveCallerWorkspace({
      uid: decoded.uid,
      user: userData,
      requestedOrganizationId: requestedWorkspaceId(req),
      enabled: partnerEnabled,
      ...firestoreWorkspaceLoaders(db),
    });
    const organizationId = workspace.organizationId;
    const role = workspace.role;
    if (!['admin', 'owner', 'member'].includes(role)) {
      throw new AssessmentCreateError(403, 'Organization membership required.');
    }
    if (inviteSeatUnclaimed(userData)) {
      throw new AssessmentCreateError(403, INVITE_SEAT_UNCLAIMED_MESSAGE);
    }

    const assessmentId = requestAssessmentId(organizationId, vendorId, requestId);
    const assessmentRef = db.collection('assessments').doc(assessmentId);

    const result = await db.runTransaction(async (tx) => {
      const vendorRef = db.collection('vendors').doc(vendorId);
      const orgRef = db.collection('organizations').doc(organizationId);

      const [assessmentSnap, currentUserSnap, vendorSnap, orgSnap, customSnap] = await Promise.all([
        tx.get(assessmentRef),
        tx.get(userRef),
        tx.get(vendorRef),
        tx.get(orgRef),
        // Read only when the sender chose some, and always from the workspace acted in.
        customQuestionnaireIds.length
          ? tx.get(customQuestionnairesRef(db, organizationId))
          : Promise.resolve(null),
      ]);

      const currentUser = currentUserSnap.data();
      if (
        !currentUserSnap.exists ||
        String(currentUser?.organizationId || '') !== homeOrganizationId
      ) {
        throw new AssessmentCreateError(403, 'Organization membership changed; retry.');
      }
      if (inviteSeatUnclaimed(currentUser)) {
        throw new AssessmentCreateError(403, INVITE_SEAT_UNCLAIMED_MESSAGE);
      }
      // Partner staff: access taken away since the first check stops the write.
      await assertWorkspaceStillAllowed(tx, db, decoded.uid, workspace, partnerEnabled);

      if (assessmentSnap.exists) {
        const existing = assessmentSnap.data() || {};
        if (
          String(existing.organizationId || '') !== organizationId ||
          String(existing.vendorId || '') !== vendorId
        ) {
          throw new AssessmentCreateError(409, 'Assessment idempotency key conflict.');
        }
        return {
          assessmentId,
          deduplicated: true,
          status: String(existing.status || 'Not Started'),
        };
      }

      if (!vendorSnap.exists) {
        throw new AssessmentCreateError(404, 'Vendor not found.');
      }
      const vendor = vendorSnap.data() || {};
      if (String(vendor.organizationId || '') !== organizationId) {
        throw new AssessmentCreateError(403, 'Cross-tenant vendor access denied.');
      }
      if (!orgSnap.exists) {
        throw new AssessmentCreateError(409, 'Organization not found.');
      }
      // Checked after the caller's access and the vendor's owner, so a stranger
      // learns nothing from it, and after the replay answer above, so a repeat of
      // an earlier request is never refused. The same window as "Change due date":
      // not already past, at most 12 months ahead. Anything else is a typing slip
      // (the form once sent 147 days for 7).
      const requestedAtMs = now().getTime();
      if (dueMs < requestedAtMs - DAY_MS) {
        throw new AssessmentCreateError(400, 'The due date cannot be in the past.');
      }
      if (dueMs > requestedAtMs + MAX_DUE_DAYS_AHEAD * DAY_MS) {
        throw new AssessmentCreateError(400, 'Choose a due date within the next 12 months.');
      }
      // The sender's own questionnaires are part of a paid plan. Decided from the
      // organization as it is in this transaction, after the access checks above.
      if (customQuestionnaireIds.length) {
        const decision = planFeatureForOrgSnapshot(orgSnap, 'customQuestionnaires');
        if (!decision.allowed) throw new PlanFeatureError(decision);
      }
      const org = orgSnap.data() || {};
      const at = now().toISOString();

      const orgPackDefaults =
        org.frameworkPackDefaults && typeof org.frameworkPackDefaults === 'object'
          ? (org.frameworkPackDefaults as Partial<Record<FrameworkId, string>>)
          : undefined;
      const frameworkPackIds = resolvePackIdsForFrameworks(frameworks, orgPackDefaults);
      const triageTier = optionalString(req.body?.triageTier) || null;
      const packQuestions = applyTierQuestionCap(
        buildQuestionsForPackIds(frameworkPackIds),
        triageTier,
      );
      // The sender's own questions come after the pack questions and are never
      // dropped by the size limit: they are sent because the sender picked them.
      const storedCustom = storedCustomQuestionnairesOf(customSnap?.exists ? customSnap.data() : null);
      const picked = pickQuestionnaires(storedCustom.questionnaires, customQuestionnaireIds);
      if (picked.missing.length) {
        throw new AssessmentCreateError(
          409,
          'One of the chosen questionnaires was changed or removed. Reload the page and choose again.',
        );
      }
      if (customQuestionnairesSeenVersion !== null && customQuestionnairesSeenVersion !== storedCustom.version) {
        throw new AssessmentCreateError(
          409,
          'One of the chosen questionnaires was changed or removed. Reload the page and choose again.',
        );
      }
      const customQuestions = buildCustomPortalQuestions(picked.chosen, packQuestions);
      // A question already asked in the same words is not asked twice. A questionnaire
      // left with nothing to ask would still be named to the vendor, so it is refused.
      const askedOf = (questionnaireId: string) =>
        customQuestions.filter((q) => String(q.controlKey).startsWith(`custom:${questionnaireId}:`)).length;
      const emptyChoice = picked.chosen.find((q) => askedOf(q.id) === 0);
      if (emptyChoice) {
        throw new AssessmentCreateError(
          409,
          `Every question of "${emptyChoice.name}" is already asked by the rest of your selection. Take it out and send again.`,
        );
      }
      if (customQuestions.length > MAX_CUSTOM_QUESTIONS_PER_ASSESSMENT) {
        throw new AssessmentCreateError(
          400,
          `One assessment can carry at most ${MAX_CUSTOM_QUESTIONS_PER_ASSESSMENT} of your own questions. Choose fewer questionnaires.`,
        );
      }
      const snapshotQuestions = [...packQuestions, ...customQuestions];
      if ((!frameworkPackIds.length && !customQuestions.length) || !snapshotQuestions.length) {
        throw new AssessmentCreateError(
          409,
          'No authoritative questionnaire pack is available for the selected frameworks.',
        );
      }
      // The vendor sees this line, so the workspace's own questionnaires go by the names it gave them.
      const frameworkName = [
        ...frameworks
          .filter((id) => id !== 'custom')
          .map((id) => FRAMEWORK_CATALOG.find((item) => item.id === id)?.name || id),
        ...picked.chosen.map((q) => q.name),
      ].join(', ');
      const sourceQuestionCount =
        frameworks.reduce(
          (sum, id) =>
            sum + (FRAMEWORK_CATALOG.find((item) => item.id === id)?.questionCount || 0),
          0,
        ) + customQuestions.length;
      const customQuestionnaires = picked.chosen.map((q) => ({
        id: q.id,
        name: q.name,
        // What this assessment really asks from it, after repeats were left out.
        questionCount: askedOf(q.id),
      }));

      const fields = buildCreateAssessmentFields({
        vendorId,
        vendorName: String(vendor.name || 'Vendor'),
        organizationId,
        frameworks,
        frameworkPackIds,
        frameworkName,
        questions: snapshotQuestions,
        sourceQuestionCount,
        dueAt,
        nowIso: at,
        triageTier,
        reviewCadence: optionalString(req.body?.reviewCadence) || null,
        reminderScheduleId: optionalString(req.body?.reminderScheduleId) || null,
        reminderSchedule: reminderSchedule || null,
        // The sender's own choice for this one assessment; only exactly true counts,
        // and only while the server switch is on, so nothing is marked ahead of time.
        allowAnswerReuse: req.body?.allowAnswerReuse === true && answerReuseEnabled(),
        ...(customQuestionnaires.length
          ? { customQuestionnaires, customQuestionnairesVersion: storedCustom.version }
          : {}),
        inviteEmail: optionalString(vendor.primaryContactEmail) || null,
        requesterOrgName: optionalString(org.name) || null,
        // Only a logo this server stored for this company; never an outside link (#359).
        requesterLogoUrl: safeOrgLogoPath(org.logoUrl, organizationId),
      });

      const eventId = materialAuditEventId([
        organizationId,
        'assessment.created',
        assessmentId,
      ]);
      const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
        eventId,
        tenantId: organizationId,
        eventType: 'assessment.created',
        actorId: decoded.uid,
        actorType: 'user',
        objectType: 'assessment',
        objectId: assessmentId,
        payload: {
          vendorId,
          frameworks,
          triageTier: fields.triageTier || null,
          questionCount: fields.questionCount,
          // Recorded only when the sender allowed answer reuse for this assessment.
          ...(fields.allowAnswerReuse === true ? { allowAnswerReuse: true } : {}),
          // Which of the workspace's own questionnaires were sent, and in which saved version.
          ...(customQuestionnaires.length
            ? {
                customQuestionnaireIds: customQuestionnaires.map((q) => q.id),
                customQuestionnairesVersion: storedCustom.version,
                customQuestionCount: customQuestions.length,
              }
            : {}),
          ...actingAuditFields(workspace),
        },
        createdAt: at,
      });

      // The vendor's link needs this private key from the first moment the
      // assessment exists. It is created in the same transaction, so there is
      // never an assessment whose id alone opens the portal.
      tx.create(assessmentRef, { ...fields, portalLinkProtected: true });
      // `set`, not `create`: the id is derived from the request, so a record
      // left behind by a deleted assessment is replaced with a fresh key
      // instead of failing the retry. The assessment itself was just proven
      // not to exist in this transaction.
      tx.set(
        db.collection(PORTAL_LINK_COLLECTION).doc(assessmentId),
        buildPortalLinkRecord({
          organizationId,
          key: newPortalLinkKey(),
          createdAt: at,
          createdBy: decoded.uid,
          recipientEmail: vendor.primaryContactEmail,
        }),
      );
      tx.update(vendorRef, {
        assessmentStatus: 'Not Started',
        lastAssessmentAt: at,
      });
      commitPreparedMaterialAuditIntent(tx, preparedAudit);

      return {
        assessmentId,
        deduplicated: preparedAudit.exists,
        status: fields.status,
      };
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    sendError(res, err);
  }
}
