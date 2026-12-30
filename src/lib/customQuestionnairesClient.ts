import { authHeaders } from './authHeaders';
import type { CustomQuestionnaire } from './customQuestionnaires/questionnaires';
import type { PlanFeatureDecision } from './plans';

/** The workspace's own questionnaires (#528), as the server returns them. */
export type CustomQuestionnairesView = {
  available: boolean;
  /** The server's decision on the workspace's plan; `allowed: false` comes with an empty list. */
  plan?: PlanFeatureDecision | null;
  canEdit: boolean;
  version: number;
  updatedAt: string;
  updatedByName: string;
  questionnaires: CustomQuestionnaire[];
};

export type QuestionnaireDraft = {
  id?: string;
  name: string;
  questions: Array<{ id?: string; text: string; type: string; options: string[]; category: string }>;
};

type Failure = Error & { status: number; code?: string; questionnaires?: CustomQuestionnairesView };

async function failure(response: Response, fallback: string): Promise<Failure> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: unknown;
    code?: unknown;
    questionnaires?: CustomQuestionnairesView;
  };
  return Object.assign(new Error(typeof body.error === 'string' && body.error ? body.error : fallback), {
    status: response.status,
    code: typeof body.code === 'string' ? body.code : undefined,
    questionnaires: body.questionnaires,
  });
}

export async function loadCustomQuestionnaires(): Promise<CustomQuestionnairesView> {
  const response = await fetch('/api/org/questionnaires', { headers: await authHeaders() });
  if (!response.ok) throw await failure(response, 'Your questionnaires could not be loaded.');
  return (await response.json()) as CustomQuestionnairesView;
}

/** Saves the whole list. Refused with status 409 and the newer list when someone else saved first. */
export async function saveCustomQuestionnaires(
  questionnaires: QuestionnaireDraft[],
  expectedVersion: number,
): Promise<CustomQuestionnairesView & { changed: boolean }> {
  const response = await fetch('/api/org/questionnaires', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ questionnaires, expectedVersion }),
  });
  if (!response.ok) throw await failure(response, 'Your questionnaires could not be saved.');
  const body = (await response.json()) as { questionnaires: CustomQuestionnairesView; changed?: boolean };
  return { ...body.questionnaires, changed: body.changed === true };
}
