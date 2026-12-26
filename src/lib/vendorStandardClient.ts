import { authHeaders } from './authHeaders';
import type { AiReading, StandardRequirement, StandardVerdict, VerdictSummary } from './vendorStandard/standard';

/** The workspace's own vendor standard (#436 B11), as the server returns it. */
export type VendorStandardView = {
  available: boolean;
  aiAvailable: boolean;
  canEdit: boolean;
  version: number;
  updatedAt: string;
  updatedByName: string;
  requirements: StandardRequirement[];
};

export type StandardCheckCitation = {
  questionId: string;
  questionNumber: number;
  field: 'answer' | 'comment';
  quote: string;
  context: string;
  contextStart: number;
};

export type StandardCheckItem = {
  id: string;
  text: string;
  verdict: StandardVerdict | null;
  note: string;
  decidedByName: string;
  decidedAt: string;
  answersChangedSince: boolean;
  rewordedSinceJudged: boolean;
  draft: { reading: AiReading; detail: string; citations: StandardCheckCitation[] } | null;
};

export type StandardCheckView = {
  locked: boolean;
  standardVersion: number;
  hasAnswers: boolean;
  aiAvailable: boolean;
  ai: { createdAt: string; createdByName: string; model: string; stale: boolean; sourcesReviewed: number; sourcesOmitted: number } | null;
  summary: VerdictSummary;
  items: StandardCheckItem[];
};

type Failure = Error & { status: number; code?: string; standard?: VendorStandardView };

async function failure(response: Response, fallback: string): Promise<Failure> {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown; code?: unknown; standard?: VendorStandardView };
  return Object.assign(new Error(typeof body.error === 'string' && body.error ? body.error : fallback), {
    status: response.status,
    code: typeof body.code === 'string' ? body.code : undefined,
    standard: body.standard,
  });
}

export async function loadVendorStandard(): Promise<VendorStandardView> {
  const response = await fetch('/api/org/standard', { headers: await authHeaders() });
  if (!response.ok) throw await failure(response, 'The vendor standard could not be loaded.');
  return (await response.json()) as VendorStandardView;
}

/** Saves the whole list. Refused with status 409 and the newer standard when someone else saved first. */
export async function saveVendorStandard(
  requirements: Array<{ id?: string; text: string }>,
  expectedVersion: number,
): Promise<VendorStandardView & { changed: boolean }> {
  const response = await fetch('/api/org/standard', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ requirements, expectedVersion }),
  });
  if (!response.ok) throw await failure(response, 'The vendor standard could not be saved.');
  const body = (await response.json()) as { standard: VendorStandardView; changed?: boolean };
  return { ...body.standard, changed: body.changed === true };
}

/**
 * Null where there is nothing to show: the feature is off (`check: null`) or the assessment
 * is gone (404). Any other failure throws, so a
 * screen never mistakes "could not be loaded" for "this workspace has no standard".
 */
export async function loadStandardCheck(assessmentId: string): Promise<StandardCheckView | null> {
  const response = await fetch(`/api/ai/standard-check?assessmentId=${encodeURIComponent(assessmentId)}`, {
    headers: await authHeaders(),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response, 'The check against your vendor standard could not be loaded.');
  return ((await response.json()) as { check?: StandardCheckView }).check || null;
}

export async function saveStandardVerdict(input: {
  assessmentId: string;
  requirementId: string;
  standardVersion: number;
  verdict: StandardVerdict | 'clear';
  note?: string;
}): Promise<StandardCheckView> {
  const response = await fetch('/api/ai/standard-check-verdict', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await failure(response, 'Your verdict was not saved. Try again.');
  return ((await response.json()) as { check: StandardCheckView }).check;
}

export async function runStandardAiCheck(assessmentId: string): Promise<StandardCheckView> {
  const response = await fetch('/api/ai/standard-check', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ assessmentId }),
  });
  if (!response.ok) throw await failure(response, 'The AI check did not finish. Nothing was saved.');
  return ((await response.json()) as { check: StandardCheckView }).check;
}
