/**
 * Plain wording for the activity history (Settings, "Audit trail").
 *
 * The server sends the recorded event type plus names it could confirm for
 * this organization. This module turns one record into one sentence a person
 * can read without knowing the event names. It never guesses: a record with
 * no confirmed name says "a vendor" or "A team member", and an event type
 * this version does not know is shown as recorded, not hidden.
 */

export interface ActivityItem {
  eventId: string;
  eventType: string;
  at: string;
  actorType: string;
  actorName: string | null;
  objectType: string | null;
  objectName: string | null;
  detail: Partial<
    Record<'outcome' | 'decision' | 'tier' | 'triageTier' | 'fileName' | 'memberEmail' | 'toRole' | 'contactEmail' | 'contactChange' | 'impactLevel' | 'validation' | 'verdict' | 'change', string>
  >;
  sealed: boolean;
}

export interface ActivityPage {
  items: ActivityItem[];
  nextCursor: string | null;
}

export const ACTIVITY_FILTER_OPTIONS = [
  { value: 'main', label: 'Main events' },
  { value: 'everything', label: 'Everything, including each saved answer' },
  { value: 'vendors', label: 'Vendors and triage' },
  { value: 'assessments', label: 'Assessments, answers and files' },
  { value: 'decisions', label: 'Decisions and exceptions' },
  { value: 'ai', label: 'AI evidence review' },
  { value: 'reports', label: 'Reports and audit trail checks' },
] as const;

export type ActivityFilterValue = (typeof ACTIVITY_FILTER_OPTIONS)[number]['value'];

export function activityActor(item: Pick<ActivityItem, 'actorType' | 'actorName'>): string {
  if (item.actorType === 'portal') return 'The vendor';
  if (item.actorType === 'system' || item.actorType === 'worker') return 'Guardentra';
  return item.actorName || 'A team member';
}

/** "ACME_CORP" / "approved_with_conditions" -> "approved with conditions". */
function words(value: string | undefined): string {
  return (value || '').replace(/[_-]+/g, ' ').trim().toLowerCase();
}

function vendor(item: ActivityItem, fallback = 'a vendor'): string {
  return item.objectName || fallback;
}

function forVendor(item: ActivityItem): string {
  return item.objectName ? ` for ${item.objectName}` : '';
}

/** What happened, written to follow the actor: "<actor> <this>." */
export function activityAction(item: ActivityItem): string {
  const d = item.detail || {};
  switch (item.eventType) {
    case 'vendor.created':
      return `added ${vendor(item)}`;
    case 'vendor.imported':
      return `imported ${vendor(item)} from a file`;
    case 'vendor.invite_queued':
      return `queued the invite email for ${vendor(item, 'a vendor contact')}`;
    case 'vendor.archived':
      return `archived ${vendor(item)}`;
    case 'vendor.contact_changed':
      if (d.contactChange === 'name') return `changed the contact name for ${vendor(item)}`;
      return `changed the contact for ${vendor(item)}${d.contactEmail ? ` to ${d.contactEmail}` : ''}`;
    case 'vendor.impact_assessed': {
      const impact = words(d.impactLevel);
      return `set the business impact of ${vendor(item)}${impact ? ` to ${impact}` : ''}`;
    }
    case 'vendor.restored':
      return `restored ${vendor(item)} from the archive`;
    case 'triage.completed': {
      const tier = words(d.tier || d.triageTier);
      return `completed triage${forVendor(item)}${tier ? ` (tier: ${tier})` : ''}`;
    }
    case 'assessment.created':
      return `created an assessment${forVendor(item)}`;
    case 'assessment.sent':
      return `sent the assessment${item.objectName ? ` to ${item.objectName}` : ''}`;
    case 'assessment.due_date_changed':
      return `changed the due date${forVendor(item)}`;
    case 'assessment.link_recipient_changed':
      return `confirmed a new contact address for the vendor link${forVendor(item)}`;
    case 'assessment.link_issued':
      return `took a copy of the vendor link${forVendor(item)}`;
    case 'assessment.reminder_queued':
      return `queued a reminder email${forVendor(item)}`;
    case 'assessment.archived':
      return `archived an empty assessment${forVendor(item)}`;
    case 'organization.logo_changed':
      return d.change === 'removed' ? 'removed the company logo' : 'changed the company logo';
    case 'organization.settings_changed':
      if (d.change === 'ai_file_reading_on') return 'turned on AI reading of uploaded files';
      if (d.change === 'ai_file_reading_off') return 'turned off AI reading of uploaded files';
      if (d.change === 'weekly_summary_on') return 'turned on the weekly summary email';
      if (d.change === 'weekly_summary_off') return 'turned off the weekly summary email';
      if (d.change === 'company_sign_in_domain_confirmed') return 'confirmed the email domain for company sign-in';
      if (d.change === 'company_sign_in_provider_saved') return 'saved the sign-in provider for company sign-in';
      if (d.change === 'company_sign_in_on') return 'turned on company sign-in';
      if (d.change === 'company_sign_in_off') return 'turned off company sign-in';
      return 'changed the workspace settings';
    case 'member.invited':
      return `invited ${d.memberEmail || 'a teammate'} as ${d.toRole === 'admin' ? 'administrator' : 'member'}`;
    case 'member.invite_revoked':
      return `withdrew the invitation for ${d.memberEmail || 'a teammate'}`;
    case 'member.joined':
      return `joined the workspace through company sign-in as ${d.toRole === 'admin' ? 'administrator' : 'member'}`;
    case 'member.role_changed':
      return `changed ${d.memberEmail || 'a member'} to ${d.toRole === 'admin' ? 'administrator' : 'member'}`;
    case 'member.removed':
      return `removed ${d.memberEmail || 'a member'} from the workspace`;
    case 'answer.saved':
      return `saved an answer${forVendor(item)}`;
    case 'answer.proposed':
      return `proposed an answer from an uploaded document${forVendor(item)}`;
    case 'answer.confirmed':
      return `confirmed a proposed answer${forVendor(item)}`;
    case 'evidence.uploaded':
      return `uploaded ${d.fileName ? `the file "${d.fileName}"` : 'a file'}${forVendor(item)}`;
    case 'evidence.registered':
      return d.validation === 'rejected'
        ? `uploaded a file that was refused for its type or size${forVendor(item)}`
        : `uploaded a file${forVendor(item)}`;
    case 'evidence.scan_recorded':
      if (d.verdict === 'clean') return `scanned an uploaded file and found it clean${forVendor(item)}`;
      if (d.verdict === 'infected') return `blocked an uploaded file after the malware scan${forVendor(item)}`;
      return `could not scan an uploaded file${forVendor(item)}`;
    case 'assessment.submitted':
      return `submitted the assessment${forVendor(item)}`;
    case 'exception.reviewed':
      return `reviewed the flagged answers${forVendor(item)}`;
    case 'decision.finalized': {
      const outcome = words(d.outcome || d.decision);
      return `recorded the decision${forVendor(item)}${outcome ? `: ${outcome}` : ''}`;
    }
    case 'ai_review.generated':
      return `ran an AI evidence review${forVendor(item)}`;
    case 'ai_review.finding_decided': {
      const decision = words(d.decision);
      return `${decision === 'accepted' || decision === 'rejected' ? decision : 'decided on'} an AI finding${forVendor(item)}`;
    }
    case 'organization.vendor_standard_changed':
      return 'changed the vendor standard';
    case 'organization.custom_questionnaires_changed':
      return 'changed the workspace’s own questionnaires';
    case 'standard_check.requirement_judged': {
      const verdict = words(d.verdict);
      const said =
        verdict === 'met'
          ? 'marked a requirement of the vendor standard as met'
          : verdict === 'not met'
            ? 'marked a requirement of the vendor standard as not met'
            : verdict === 'not applicable'
              ? 'marked a requirement of the vendor standard as not applicable'
              : 'withdrew a verdict on a requirement of the vendor standard';
      return `${said}${forVendor(item)}`;
    }
    case 'standard_check.ai_drafted':
      return `ran an AI check against the vendor standard${forVendor(item)}`;
    case 'ai.result_generated':
      return item.actorType === 'portal' ? 'received AI answer suggestions' : 'received an AI-assisted result';
    case 'report.exported':
      return `exported a report${forVendor(item)}`;
    case 'partner.accepted':
      return 'asked a partner organization to work in this workspace';
    case 'partner.confirmed':
      return 'confirmed the connection to this workspace';
    case 'partner.declined':
      return 'declined or ended the connection to this workspace';
    case 'partner.removed':
      // Only an active partner had access to end; a request that was never confirmed did not.
      if (d.change === 'request_withdrawn') return 'withdrew a request to a partner organization';
      if (d.change === 'declined_cleared') return 'cleared a request that the partner organization had declined';
      return 'removed a partner organization and ended its access';
    case 'partner.staff_assigned':
      return 'gave a partner team member access to this workspace';
    case 'partner.staff_removed':
      return 'ended a partner team member\'s access to this workspace';
    case 'evidence.partner_download':
      return `opened an evidence file as partner staff${forVendor(item)}`;
    case 'audit.chain_verified':
      return 'checked the audit trail';
    case 'audit.chain_verification_failed':
      return 'checked the audit trail and the check failed';
    default:
      return `did something recorded as "${item.eventType}"`;
  }
}

export function activitySentence(item: ActivityItem): string {
  // Staff are assigned and taken off, and a connection is confirmed or declined, by the
  // partner's own admin, who is not a member here and so has no name in this trail:
  // never call them "a team member".
  const partnerSide =
    item.eventType.startsWith('partner.staff_') || item.eventType === 'partner.confirmed' || item.eventType === 'partner.declined';
  const partnerAdmin = partnerSide && item.actorType === 'user' && !item.actorName;
  return `${partnerAdmin ? 'A partner administrator' : activityActor(item)} ${activityAction(item)}.`;
}

/** Local date and time; the raw value is kept in the element's dateTime. */
export function activityTime(at: string, locale?: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return 'Time not available';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export type ActivityLoad =
  | { state: 'ok'; page: ActivityPage }
  | { state: 'off' }
  | { state: 'error'; message: string };

/** Reads one page. `off` = the server said the audit trail is not switched on for this deployment. */
export async function fetchActivityPage(
  opts: { tenantId: string; filter: ActivityFilterValue; cursor?: string | null },
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<ActivityLoad> {
  const params = new URLSearchParams({ tenantId: opts.tenantId, filter: opts.filter });
  if (opts.cursor) params.set('cursor', opts.cursor);
  let res: Response;
  try {
    res = await fetchImpl(`/api/audit/activity?${params.toString()}`, { headers });
  } catch {
    return { state: 'error', message: 'Could not reach Guardentra. Check your connection and try again.' };
  }
  if (res.status === 403) {
    return { state: 'error', message: 'Your account cannot view the activity history of this organization.' };
  }
  if (res.status === 429) {
    return { state: 'error', message: 'Too many requests just now. Wait a minute and try again.' };
  }
  const body = (await res.json().catch(() => null)) as
    | (Partial<ActivityPage> & { code?: unknown; error?: unknown })
    | null;
  // Only the server's own "disabled" answer means the audit trail is off. Any other
  // 503 (an outage, a restart) must not tell a customer that nothing is recorded.
  if (
    res.status === 503 &&
    (body?.code === 'audit_spine_disabled' || body?.error === 'Audit spine disabled')
  ) {
    return { state: 'off' };
  }
  if (!res.ok || !body || !Array.isArray(body.items)) {
    return { state: 'error', message: 'The activity history could not be loaded. Try again.' };
  }
  return {
    state: 'ok',
    page: { items: body.items as ActivityItem[], nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null },
  };
}
