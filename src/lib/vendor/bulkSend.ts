/**
 * Send one questionnaire to many vendors (#436 B1).
 *
 * Nothing new happens on the server: each vendor gets its own assessment
 * through the existing create route and its own invitation through the
 * existing notification route, so every one is validated, recorded and
 * limited exactly like a single send. This file decides who is included and
 * runs the sends one after another, reporting each result.
 */
import type { FrameworkId } from './types';
import { hasAssessmentUnderWay } from './reviewDue';
import { reminderScheduleById, type ReminderScheduleId } from './reminderSchedule';

/** Most vendors in one bulk send. Keeps a run short and well inside the daily email limit. */
export const BULK_SEND_MAX = 25;

/** Longest pause the run takes when the server asks it to slow down. */
const MAX_WAIT_SECONDS = 65;

export type BulkVendor = {
  id: string;
  name: string;
  status?: string;
  primaryContactEmail?: string;
};

export type BulkExclusion = 'no_email' | 'open_assessment' | 'archived' | 'local' | 'over_limit';

export type BulkPlanRow = {
  vendor: BulkVendor;
  /** Null when the vendor will receive the questionnaire. */
  excluded: BulkExclusion | null;
};

export const EXCLUSION_TEXT: Record<BulkExclusion, string> = {
  no_email: 'No contact email',
  open_assessment: 'Already has an open assessment',
  archived: 'Archived',
  local: 'Not saved to the cloud yet',
  over_limit: `Over the limit of ${BULK_SEND_MAX} per send`,
};

/**
 * Who gets the questionnaire. A vendor without a contact email cannot be
 * invited, and a vendor with an assessment under way would get a second one
 * beside it, so both are left out and shown with the reason.
 */
export function planBulkSend(
  vendors: readonly BulkVendor[],
  assessmentsByVendor: ReadonlyMap<string, readonly { status?: unknown }[]>,
): BulkPlanRow[] {
  let included = 0;
  return vendors.map((vendor) => {
    let excluded: BulkExclusion | null = null;
    if (vendor.id.startsWith('local_')) excluded = 'local';
    else if (vendor.status === 'Archived' || vendor.status === 'Terminated') excluded = 'archived';
    else if (!(vendor.primaryContactEmail || '').trim()) excluded = 'no_email';
    else if (hasAssessmentUnderWay(assessmentsByVendor.get(vendor.id))) excluded = 'open_assessment';
    else if (included >= BULK_SEND_MAX) excluded = 'over_limit';
    if (!excluded) included += 1;
    return { vendor, excluded };
  });
}

export type BulkOutcome =
  /** Assessment created and the invitation queued. */
  | 'sent'
  /** Assessment exists but the invitation was not queued; "Remind" or a retry sends it. */
  | 'created_not_sent'
  /** No assessment was created. */
  | 'failed'
  /** The run stopped before this vendor. */
  | 'not_attempted';

export type BulkResult = {
  vendorId: string;
  outcome: BulkOutcome;
  assessmentId?: string;
  /** Plain reason for anything other than 'sent'. */
  reason?: string;
};

export type ApiReply = {
  ok: boolean;
  status: number;
  /** Seconds from a Retry-After header, when the server sent one. */
  retryAfterSeconds?: number;
  body: { error?: string; code?: string; assessmentId?: string };
};

export type BulkSendDeps = {
  createAssessment: (body: Record<string, unknown>) => Promise<ApiReply>;
  sendInvite: (assessmentId: string) => Promise<ApiReply>;
  /** Stored triage of a vendor (question limit and review cadence), or null. */
  loadTriage: (vendorId: string) => Promise<{ tier?: string | null; reviewCadence?: string | null } | null>;
  wait: (seconds: number) => Promise<void>;
  now: () => Date;
  onProgress?: (event: { vendorId: string; phase: 'working' | 'waiting' | 'done'; result?: BulkResult }) => void;
};

export type BulkSendInput = {
  vendors: readonly BulkVendor[];
  frameworks: readonly FrameworkId[];
  dueInDays: number;
  reminderScheduleId: ReminderScheduleId;
  /**
   * One id per vendor, kept for the life of the dialog. A retry sends the same
   * id, so the server returns the assessment it already made instead of a second one.
   */
  requestIds: Readonly<Record<string, string>>;
};

function reasonOf(reply: ApiReply, fallback: string): string {
  return reply.body.error || fallback;
}

/** A session problem will fail for every vendor; stop instead of repeating it. */
function stopsTheRun(reply: ApiReply): boolean {
  return reply.status === 401 || reply.body.code === 'sender_unverified' || reply.body.code === 'daily_limit';
}

/** Calls once more after the pause the server asked for, when it said "slow down". */
async function withOneSlowDownRetry(
  call: () => Promise<ApiReply>,
  deps: BulkSendDeps,
  vendorId: string,
): Promise<ApiReply> {
  const first = await call();
  if (first.status !== 429 || first.body.code === 'daily_limit') return first;
  deps.onProgress?.({ vendorId, phase: 'waiting' });
  await deps.wait(Math.min(MAX_WAIT_SECONDS, Math.max(1, first.retryAfterSeconds ?? 60)));
  deps.onProgress?.({ vendorId, phase: 'working' });
  return call();
}

/**
 * Creates and sends one vendor after another. One vendor's failure does not
 * stop the others; a problem that would repeat for everyone does.
 */
export async function runBulkSend(input: BulkSendInput, deps: BulkSendDeps): Promise<BulkResult[]> {
  const schedule = reminderScheduleById(input.reminderScheduleId);
  const due = deps.now();
  due.setDate(due.getDate() + Math.min(180, Math.max(1, Math.floor(input.dueInDays) || 14)));
  const dueAt = due.toISOString();
  const results: BulkResult[] = [];
  let stopReason = '';

  for (const vendor of input.vendors) {
    const finish = (result: BulkResult) => {
      results.push(result);
      deps.onProgress?.({ vendorId: vendor.id, phase: 'done', result });
    };
    if (stopReason) {
      finish({ vendorId: vendor.id, outcome: 'not_attempted', reason: stopReason });
      continue;
    }
    deps.onProgress?.({ vendorId: vendor.id, phase: 'working' });
    try {
      const triage = await deps.loadTriage(vendor.id).catch(() => null);
      const created = await withOneSlowDownRetry(
        () =>
          deps.createAssessment({
            requestId: input.requestIds[vendor.id],
            vendorId: vendor.id,
            frameworks: [...input.frameworks],
            dueAt,
            triageTier: triage?.tier || null,
            reviewCadence: triage?.reviewCadence || null,
            reminderScheduleId: schedule.id,
            reminderSchedule: {
              daysBeforeDue: schedule.daysBeforeDue,
              onDue: schedule.onDue,
              daysAfterDue: schedule.daysAfterDue,
              label: schedule.label,
            },
          }),
        deps,
        vendor.id,
      );
      const assessmentId = String(created.body.assessmentId || '').trim();
      if (!created.ok || !assessmentId) {
        const reason = reasonOf(created, 'The assessment could not be created.');
        if (stopsTheRun(created) || created.status === 429) stopReason = reason;
        finish({ vendorId: vendor.id, outcome: 'failed', reason });
        continue;
      }
      const invited = await withOneSlowDownRetry(() => deps.sendInvite(assessmentId), deps, vendor.id);
      if (!invited.ok) {
        const reason = reasonOf(invited, 'The invitation could not be queued.');
        if (stopsTheRun(invited) || invited.status === 429) stopReason = reason;
        finish({ vendorId: vendor.id, outcome: 'created_not_sent', assessmentId, reason });
        continue;
      }
      finish({ vendorId: vendor.id, outcome: 'sent', assessmentId });
    } catch (err) {
      // No answer from the server (offline, timeout). The next vendor would fail the same way.
      const reason = err instanceof Error && err.message ? err.message : 'No answer from the server.';
      stopReason = 'The connection was lost before this vendor.';
      finish({ vendorId: vendor.id, outcome: 'failed', reason });
    }
  }
  return results;
}

export function summarizeBulk(results: readonly BulkResult[]): { sent: number; notSent: number } {
  const sent = results.filter((r) => r.outcome === 'sent').length;
  return { sent, notSent: results.length - sent };
}

/** Reads a fetch Response into the shape the runner uses. */
export async function toApiReply(response: Response): Promise<ApiReply> {
  const body = (await response.json().catch(() => ({}))) as ApiReply['body'];
  const retry = Number(response.headers?.get?.('Retry-After'));
  return {
    ok: response.ok,
    status: response.status,
    retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : undefined,
    body: body && typeof body === 'object' ? body : {},
  };
}
