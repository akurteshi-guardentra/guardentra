import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  buildMaterialAuditIntentDocument,
  MATERIAL_AUDIT_COLLECTION,
  materialAuditEventId,
} from './audit/materialIntent.ts';
import type { AuditActorType, AuditEmitEnvelope } from './audit/types.ts';

/**
 * #17 (F6) — provenance for AI-assisted results.
 *
 * Every /api/ai route that hands a model result back to the caller writes one
 * entry to the durable audit journal first. The entry says who asked, for which
 * organization, which operation, which model answered, which prompt template
 * the server used, and how large the request and the result were. It never
 * holds the prompt, the result, file names or anything else the customer typed.
 *
 * How it knows a model was really used: every model call in routes/ai.ts goes
 * through one function, which reports each successful call here. A response
 * with no reported call (a refusal, a validation error, a canned local demo
 * answer, a rule-based fallback) writes nothing.
 *
 * "Recorded or not returned": if the entry cannot be written, a production-like
 * server answers 503 instead of returning a result nobody can account for.
 *
 * The AI evidence review (/assessment-review*) and the check against the vendor
 * standard (/standard-check*) are not wrapped: they already write their own, richer
 * entries in the same transaction as the stored record.
 */

export const AI_RESULT_EVENT = 'ai.result_generated';
export const AI_PROVENANCE_UNAVAILABLE_MESSAGE =
  'The AI result could not be recorded, so it was not returned. Please try again.';

/**
 * Prompt template per operation. Raise the version whenever the prompt text for
 * that operation changes in routes/ai.ts. `generate` forwards a prompt written
 * by the calling screen, so the server has no template of its own to name.
 */
export const AI_OPERATION_TEMPLATES: Readonly<Record<string, string>> = {
  analyze: 'analyze-v1',
  generate: 'caller-supplied',
  'framework-map': 'framework-map-v1',
  'gov-assessment': 'gov-assessment-v1',
  'grant-report': 'grant-report-v1',
  'trust-explain': 'trust-explain-v1',
  'evidence-review': 'evidence-review-v1',
  'remediation-plan': 'remediation-plan-v1',
  'analyze-emails': 'analyze-emails-v1',
  'propose-answers': 'propose-answers-v1',
};

/** Routes that write their own journal entries. */
const SELF_RECORDING = new Set([
  'assessment-review',
  'assessment-review-decision',
  // The check against the workspace's own vendor standard (#436 B11) writes
  // standard_check.ai_drafted in the same transaction as the stored drafts.
  'standard-check',
  'standard-check-verdict',
]);

interface ModelCall {
  model: string;
  promptChars: number;
  responseChars: number;
}

interface ProvenanceStore {
  calls: ModelCall[];
}

const storage = new AsyncLocalStorage<ProvenanceStore>();

/** Called by the single model-call function after each successful call. */
export function reportModelCall(call: { model: unknown; promptChars: number; responseChars: number }): void {
  const store = storage.getStore();
  if (!store) return;
  store.calls.push({
    model: String(call.model || 'unknown').slice(0, 80),
    promptChars: Math.max(0, Math.trunc(call.promptChars) || 0),
    responseChars: Math.max(0, Math.trunc(call.responseChars) || 0),
  });
}

/**
 * For a handler that asked the model but then answers from its own rule-based
 * result (the model output was empty or unusable): nothing from a model is
 * being returned, so no entry is written and a journal fault cannot hold the
 * answer back.
 */
export function discardModelCalls(): void {
  const store = storage.getStore();
  if (store) store.calls.length = 0;
}

export interface AiProvenanceActor {
  tenantId: string;
  actorId: string;
  actorType: AuditActorType;
  objectType: string | null;
  objectId: string | null;
}

export interface AiProvenanceDeps {
  /** The verified caller's organization, or null when there is none. */
  resolveActor: (req: Request) => Promise<AiProvenanceActor | null>;
  /** Creates the journal document. Must reject when it could not be stored. */
  record: (envelope: AuditEmitEnvelope & { eventId: string }) => Promise<void>;
  productionLike: () => boolean;
  now?: () => Date;
  newId?: () => string;
}

export function aiOperationFromPath(path: string): string {
  return String(path || '').replace(/^\/+/, '').split(/[/?]/)[0].toLowerCase();
}

export function buildAiProvenanceEnvelope(input: {
  actor: AiProvenanceActor;
  operation: string;
  calls: ModelCall[];
  nowIso: string;
  uniqueId: string;
}): AuditEmitEnvelope & { eventId: string } {
  const { actor, operation, calls } = input;
  const last = calls[calls.length - 1];
  return {
    eventId: materialAuditEventId([actor.tenantId, AI_RESULT_EVENT, input.uniqueId]),
    tenantId: actor.tenantId,
    eventType: AI_RESULT_EVENT,
    actorId: actor.actorId,
    actorType: actor.actorType,
    objectType: actor.objectType,
    objectId: actor.objectId,
    createdAt: input.nowIso,
    payload: {
      operation,
      model: last.model,
      modelCalls: calls.length,
      templateVersion: AI_OPERATION_TEMPLATES[operation] || 'unversioned',
      outcome: 'returned',
      promptChars: calls.reduce((sum, call) => sum + call.promptChars, 0),
      responseChars: calls.reduce((sum, call) => sum + call.responseChars, 0),
    },
  };
}

function isMockBody(body: unknown): boolean {
  return Boolean(body && typeof body === 'object' && (body as { isMock?: unknown }).isMock === true);
}

export function createAiProvenance(deps: AiProvenanceDeps) {
  const now = deps.now || (() => new Date());
  const newId = deps.newId || randomUUID;

  return function aiProvenance(req: Request, res: Response, next: NextFunction) {
    const operation = aiOperationFromPath(req.path);
    if (req.method !== 'POST' || !operation || SELF_RECORDING.has(operation)) {
      next();
      return;
    }

    const store: ProvenanceStore = { calls: [] };
    const send = res.json.bind(res);

    res.json = function recordThenSend(body?: unknown) {
      const accepted =
        store.calls.length > 0 && res.statusCode >= 200 && res.statusCode < 300 && !isMockBody(body);
      if (!accepted) return send(body);

      void (async () => {
        try {
          const actor = await deps.resolveActor(req);
          if (!actor) {
            if (deps.productionLike()) throw new Error('no organization for AI provenance');
            send(body);
            return;
          }
          await deps.record(
            buildAiProvenanceEnvelope({
              actor,
              operation,
              calls: store.calls,
              nowIso: now().toISOString(),
              uniqueId: newId(),
            }),
          );
          send(body);
        } catch (err) {
          console.error('[ai] provenance entry failed', operation, (err as Error)?.message || err);
          if (deps.productionLike()) {
            res.status(503);
            send({ error: AI_PROVENANCE_UNAVAILABLE_MESSAGE, code: 'AI_PROVENANCE_UNAVAILABLE' });
          } else {
            send(body);
          }
        }
      })();
      return res;
    } as Response['json'];

    storage.run(store, next);
  };
}

/** Live wiring: organization from the server-side profile or the vendor link's assessment. */
export function liveAiProvenanceDeps(
  getDb: () => FirebaseFirestore.Firestore,
  productionLike: () => boolean,
): AiProvenanceDeps {
  return {
    productionLike,
    resolveActor: async (req) => {
      const user = (req as Request & { user?: { uid?: unknown; portalAssessmentId?: unknown } }).user;
      const uid = typeof user?.uid === 'string' ? user.uid.trim() : '';
      if (!uid) return null;
      const db = getDb();
      if (user?.portalAssessmentId !== undefined) {
        const assessmentId =
          typeof user.portalAssessmentId === 'string' ? user.portalAssessmentId.trim() : '';
        if (!assessmentId) return null;
        const snap = await db.collection('assessments').doc(assessmentId).get();
        const tenantId = String((snap.data() as { organizationId?: unknown } | undefined)?.organizationId || '').trim();
        if (!tenantId) return null;
        return { tenantId, actorId: uid, actorType: 'portal', objectType: 'assessment', objectId: assessmentId };
      }
      const snap = await db.collection('users').doc(uid).get();
      const tenantId = String((snap.data() as { organizationId?: unknown } | undefined)?.organizationId || '').trim();
      if (!tenantId) return null;
      return { tenantId, actorId: uid, actorType: 'user', objectType: null, objectId: null };
    },
    record: async (envelope) => {
      await getDb()
        .collection(MATERIAL_AUDIT_COLLECTION)
        .doc(envelope.eventId)
        .create(buildMaterialAuditIntentDocument(envelope));
    },
  };
}
