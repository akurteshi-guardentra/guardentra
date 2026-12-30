import { longDate, renderMailHtml, type MailHtmlInput } from './mailHtml.ts';
import { INVITE_SEAT_UNCLAIMED_MESSAGE, inviteSeatUnclaimed } from './inviteSeat.ts';
import { buildPortalUrl, portalLinkMailDecision } from './portalLink.ts';
import { safeMailLabel } from './mailText.ts';

export type NotificationIntentType =
  | 'vendor_welcome'
  | 'assessment_invite'
  | 'assessment_reminder'
  | 'assessment_due_changed'
  | 'team_invite';

export type NotificationAuthorityInvite = {
  organizationId?: unknown;
  email?: unknown;
  status?: unknown;
};

export type NotificationIntentRequest = {
  intentType: NotificationIntentType;
  objectId: string;
};

export type NotificationAuthorityUser = {
  organizationId?: unknown;
  role?: unknown;
  seatCountApplied?: unknown;
};

export type NotificationAuthorityVendor = {
  organizationId?: unknown;
  name?: unknown;
  primaryContactEmail?: unknown;
  primaryContactName?: unknown;
};

export type NotificationAuthorityAssessment = {
  organizationId?: unknown;
  vendorId?: unknown;
  vendorName?: unknown;
  frameworkName?: unknown;
  dueAt?: unknown;
  dueDate?: unknown;
  status?: unknown;
  inviteEmail?: unknown;
  portalLinkProtected?: unknown;
  /** Raised each time the due date is moved (assessmentDueDate.ts). */
  dueRevision?: unknown;
  submittedAt?: unknown;
  completedAt?: unknown;
  sentAt?: unknown;
  archivedAt?: unknown;
};

export type NotificationAuthorityOrganization = {
  name?: unknown;
};

export interface NotificationAuthorityStore {
  getUser(uid: string): Promise<NotificationAuthorityUser | null>;
  getVendor(id: string): Promise<NotificationAuthorityVendor | null>;
  getAssessment(id: string): Promise<NotificationAuthorityAssessment | null>;
  getOrganization(id: string): Promise<NotificationAuthorityOrganization | null>;
  /** A teammate invitation (org_invites). */
  getInvite(id: string): Promise<NotificationAuthorityInvite | null>;
  /**
   * Private key and fixed recipient of the vendor's portal link, or null for
   * an assessment created before private links. Read from the server-only
   * store, never from the assessment document a member can read.
   */
  getPortalLink(
    assessmentId: string,
  ): Promise<{ key: string; recipientEmail: string | null; version: number } | null>;
}

export type ResolvedNotificationIntent = {
  intentType: NotificationIntentType;
  objectId: string;
  organizationId: string;
  recipient: string;
  subject: string;
  text: string;
  /** The same message in a readable layout; absent when it could not be built. */
  html?: string;
  queueId: string;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OBJECT_ID_RE = /^[A-Za-z0-9_-]{1,160}$/;
const ALLOWED_ROLES = new Set(['admin', 'member']);

export class NotificationIntentError extends Error {
  readonly status: number;
  readonly code: string;
  /** Extra response fields. Only ever set for an administrator. */
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'NotificationIntentError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const cleanLabel = safeMailLabel;

function validEmail(value: unknown): string {
  if (typeof value !== 'string') {
    throw new NotificationIntentError(409, 'recipient_missing', 'There is no email address for this contact');
  }
  const email = value.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    throw new NotificationIntentError(409, 'recipient_invalid', 'The email address of this contact is not valid');
  }
  return email;
}

function assertSameTenant(actual: unknown, expected: string): void {
  if (typeof actual !== 'string' || actual !== expected) {
    throw new NotificationIntentError(404, 'object_unavailable', 'Notification object is unavailable');
  }
}

function dateLabel(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString().slice(0, 10);
}

/** `html` only when it could be built; the plain text is always the full message. */
function withHtml(input: MailHtmlInput): { html?: string } {
  const html = renderMailHtml(input);
  return html ? { html } : {};
}

function reminderDay(now: Date): string {
  return now.toISOString().slice(0, 10).replace(/-/g, '');
}

export function parseNotificationIntentRequest(body: unknown): NotificationIntentRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new NotificationIntentError(400, 'invalid_intent', 'Notification intent is required');
  }

  const input = body as Record<string, unknown>;
  const keys = Object.keys(input).sort();
  if (keys.length !== 2 || keys[0] !== 'intentType' || keys[1] !== 'objectId') {
    throw new NotificationIntentError(
      400,
      'invalid_intent_shape',
      'Only intentType and objectId are accepted'
    );
  }

  const intentType = input.intentType;
  if (
    intentType !== 'vendor_welcome' &&
    intentType !== 'assessment_invite' &&
    intentType !== 'assessment_reminder' &&
    intentType !== 'assessment_due_changed' &&
    intentType !== 'team_invite'
  ) {
    throw new NotificationIntentError(400, 'invalid_intent_type', 'Unsupported notification intent');
  }

  const objectId = typeof input.objectId === 'string' ? input.objectId.trim() : '';
  if (!OBJECT_ID_RE.test(objectId)) {
    throw new NotificationIntentError(400, 'invalid_object_id', 'A valid record id is required');
  }

  return { intentType, objectId };
}

export function resolvePublicAppUrl(raw: string | undefined, productionLike: boolean): string {
  const value = (raw || '').trim();
  if (!value) {
    if (productionLike) {
      throw new NotificationIntentError(503, 'public_app_url_missing', 'Notification delivery is not configured');
    }
    return 'http://localhost:8080';
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new NotificationIntentError(503, 'public_app_url_invalid', 'Notification delivery is not configured');
  }

  if (url.username || url.password || url.search || url.hash) {
    throw new NotificationIntentError(503, 'public_app_url_invalid', 'Notification delivery is not configured');
  }

  if (productionLike) {
    if (url.protocol !== 'https:') {
      throw new NotificationIntentError(503, 'public_app_url_insecure', 'Notification delivery is not configured');
    }
  } else if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))
  ) {
    throw new NotificationIntentError(503, 'public_app_url_insecure', 'Notification delivery is not configured');
  }

  return url.origin;
}

export async function resolveNotificationIntent(input: {
  uid: string;
  intent: NotificationIntentRequest;
  store: NotificationAuthorityStore;
  publicAppUrl?: string;
  productionLike?: boolean;
  now?: Date;
  /**
   * The sender's sign-in email is verified (the `email_verified` claim of the
   * verified ID token). Anyone can create an account with any address, so an
   * unverified account must not be able to make Guardentra email other people.
   */
  senderEmailVerified: boolean;
}): Promise<ResolvedNotificationIntent> {
  const { uid, intent, store } = input;
  if (!uid) {
    throw new NotificationIntentError(401, 'auth_required', 'Authentication required');
  }
  if (input.senderEmailVerified !== true) {
    throw new NotificationIntentError(
      403,
      'sender_unverified',
      'Verify your email address first. Guardentra only sends email for accounts with a verified address. If you have just verified it, sign out and sign in again.',
    );
  }

  const actor = await store.getUser(uid);
  if (!actor) {
    throw new NotificationIntentError(403, 'profile_missing', 'Authenticated profile is not authorized');
  }

  const organizationId =
    typeof actor.organizationId === 'string' ? actor.organizationId.trim() : '';
  const role = typeof actor.role === 'string' ? actor.role : '';
  if (!organizationId || !ALLOWED_ROLES.has(role)) {
    throw new NotificationIntentError(403, 'role_not_authorized', 'Authenticated profile is not authorized');
  }
  if (inviteSeatUnclaimed(actor)) {
    throw new NotificationIntentError(403, 'seat_unclaimed', INVITE_SEAT_UNCLAIMED_MESSAGE);
  }

  const organization = await store.getOrganization(organizationId);
  if (!organization) {
    throw new NotificationIntentError(404, 'organization_missing', 'This organization no longer exists');
  }
  const organizationName = cleanLabel(organization.name, 'A Guardentra customer');

  if (intent.intentType === 'team_invite') {
    // Fixed text: the organization's name and the sign-in address, nothing the
    // sender can write. Administrators only, one email per invitation.
    if (role !== 'admin') {
      throw new NotificationIntentError(403, 'role_not_authorized', 'Only an administrator can invite teammates');
    }
    const invite = await store.getInvite(intent.objectId);
    if (!invite) {
      throw new NotificationIntentError(404, 'object_unavailable', 'Notification object is unavailable');
    }
    assertSameTenant(invite.organizationId, organizationId);
    if (invite.status !== 'pending') {
      throw new NotificationIntentError(409, 'invite_not_pending', 'This invitation is no longer pending');
    }
    const recipient = validEmail(invite.email);
    if (!/^[\x21-\x7e]+$/.test(recipient)) {
      throw new NotificationIntentError(409, 'recipient_invalid', 'The email address of this contact is not valid');
    }
    const baseUrl = resolvePublicAppUrl(input.publicAppUrl, input.productionLike ?? true);
    return {
      intentType: intent.intentType,
      objectId: intent.objectId,
      organizationId,
      recipient,
      subject: `You're invited to join ${organizationName} on Guardentra`,
      text:
        `Hello,\n\n${organizationName} has invited you to join its workspace on Guardentra.\n\n` +
        `Create your account with this email address (${recipient}) here: ${baseUrl}/login\n\n` +
        'If you were not expecting this invitation, you can ignore this email.',
      ...withHtml({
        preview: `${organizationName} has invited you to its workspace on Guardentra.`,
        greeting: 'Hello',
        paragraphs: [
          `${organizationName} has invited you to join its workspace on Guardentra.`,
          `Create your account with this email address: ${recipient}`,
        ],
        action: { label: 'Create your account', url: `${baseUrl}/login` },
        closing: ['If you were not expecting this invitation, you can ignore this email.'],
        organizationName,
      }),
      queueId: `notify_team_invite_${intent.objectId}`,
    };
  }

  if (intent.intentType === 'vendor_welcome') {
    const vendor = await store.getVendor(intent.objectId);
    if (!vendor) {
      throw new NotificationIntentError(404, 'vendor_missing', 'This vendor no longer exists');
    }
    assertSameTenant(vendor.organizationId, organizationId);
    const recipient = validEmail(vendor.primaryContactEmail);
    const vendorName = cleanLabel(vendor.name, 'your organization');
    const contactName = cleanLabel(vendor.primaryContactName, '', 80);
    const greeting = contactName ? `Hi ${contactName}` : 'Hello';

    return {
      intentType: intent.intentType,
      objectId: intent.objectId,
      organizationId,
      recipient,
      subject: `You've been added as a vendor in Guardentra`,
      text:
        `${greeting},\n\n${organizationName} has added ${vendorName} to its Guardentra vendor register. ` +
        'A security assessment questionnaire may follow separately.\n\nNo action is needed from you yet.',
      ...withHtml({
        preview: `${organizationName} has added ${vendorName} to its vendor register.`,
        greeting,
        paragraphs: [
          `${organizationName} has added ${vendorName} to its Guardentra vendor register. A security assessment questionnaire may follow separately.`,
          'No action is needed from you yet.',
        ],
        organizationName,
      }),
      queueId: `notify_vendor_welcome_${intent.objectId}`,
    };
  }

  const assessment = await store.getAssessment(intent.objectId);
  if (!assessment) {
    throw new NotificationIntentError(404, 'assessment_missing', 'This assessment no longer exists');
  }
  assertSameTenant(assessment.organizationId, organizationId);

  const vendorId = typeof assessment.vendorId === 'string' ? assessment.vendorId.trim() : '';
  if (!OBJECT_ID_RE.test(vendorId)) {
    throw new NotificationIntentError(409, 'assessment_vendor_invalid', 'Assessment vendor binding is invalid');
  }

  const vendor = await store.getVendor(vendorId);
  if (!vendor) {
    throw new NotificationIntentError(404, 'vendor_missing', 'This vendor no longer exists');
  }
  assertSameTenant(vendor.organizationId, organizationId);

  const recipient = validEmail(vendor.primaryContactEmail);
  const vendorName = cleanLabel(vendor.name ?? assessment.vendorName, 'your organization');
  const contactName = cleanLabel(vendor.primaryContactName, '', 80);
  const greeting = contactName ? `Hi ${contactName}` : 'Hello';
  const frameworkName = cleanLabel(assessment.frameworkName, 'Guardentra security assessment', 160);
  // Written out ("12 January 2027"), so nobody has to work out which number is the month.
  const due = longDate(dateLabel(assessment.dueAt ?? assessment.dueDate));
  const baseUrl = resolvePublicAppUrl(input.publicAppUrl, input.productionLike ?? true);
  const portalLink = await store.getPortalLink(intent.objectId);
  if (!portalLink && assessment.portalLinkProtected === true) {
    // The id-only link would not open; do not email a dead link.
    throw new NotificationIntentError(409, 'portal_link_unavailable', 'The vendor link for this assessment is unavailable');
  }
  const portalUrl = buildPortalUrl(baseUrl, intent.objectId, portalLink ? portalLink.key : null);

  // The email carries the private link. The vendor's contact can change after
  // the link was issued (an administrator's recorded change; before 2026-12 a
  // browser could edit it too), so the link is only mailed to the address it
  // was issued to unless an administrator confirms the new recipient.
  if (portalLink) {
    const decision = portalLinkMailDecision({
      storedRecipient: portalLink.recipientEmail,
      currentRecipient: recipient,
      senderIsAdmin: role === 'admin',
    });
    if (decision === 'refuse') {
      throw new NotificationIntentError(
        403,
        'recipient_changed',
        "The vendor's contact email changed after this assessment was created. Ask an administrator to send it.",
      );
    }
    if (decision === 'confirm') {
      // Nothing is sent and nothing changes. The administrator sees both
      // addresses and decides in a separate, recorded step.
      throw new NotificationIntentError(
        409,
        'recipient_confirmation_required',
        "The vendor's contact email changed after this assessment was created. Confirm the new address before the link is sent to it.",
        { recipientChange: { from: portalLink.recipientEmail, to: recipient } },
      );
    }
  }
  // After a re-address the link is new: a message carrying it must not be
  // dropped as a duplicate of one queued with the old link.
  const retargetSuffix = portalLink && portalLink.version > 0 ? `_v${portalLink.version}` : '';

  if (intent.intentType === 'assessment_reminder') {
    if (typeof assessment.status === 'string' && assessment.status.toLowerCase() === 'completed') {
      throw new NotificationIntentError(409, 'assessment_complete', 'Completed assessments cannot be reminded');
    }

    const dueLine = due ? `\nDue: ${due}\n` : '\n';
    return {
      intentType: intent.intentType,
      objectId: intent.objectId,
      organizationId,
      recipient,
      subject: `Reminder: security assessment pending — ${vendorName}`,
      text:
        `${greeting},\n\nThis is a reminder from ${organizationName} that ${frameworkName} is still awaiting your response.\n\n` +
        `Complete it here: ${portalUrl}\n${dueLine}\nYour progress saves automatically.`,
      ...withHtml({
        preview: `${organizationName} is still waiting for your answers.`,
        greeting,
        paragraphs: [`This is a reminder from ${organizationName} that ${frameworkName} is still awaiting your response.`],
        facts: due ? [{ label: 'Due', value: due }] : [],
        action: { label: 'Open the questionnaire', url: portalUrl },
        closing: ['Your progress saves automatically.'],
        organizationName,
      }),
      queueId: `notify_assessment_reminder_${intent.objectId}_${reminderDay(input.now || new Date())}${retargetSuffix}`,
    };
  }

  if (intent.intentType === 'assessment_due_changed') {
    // Tells the vendor the new date and carries the link again. Only after a
    // recorded change (dueRevision), only while the vendor still owes the
    // answer, and once per change: the revision is part of the queue id.
    const revision = typeof assessment.dueRevision === 'number' ? assessment.dueRevision : 0;
    if (!Number.isInteger(revision) || revision < 1 || !due) {
      throw new NotificationIntentError(409, 'due_date_unchanged', 'The due date of this assessment has not been changed');
    }
    const status = typeof assessment.status === 'string' ? assessment.status.toLowerCase() : '';
    if (status === 'completed' || status === 'under review' || assessment.submittedAt || assessment.completedAt) {
      throw new NotificationIntentError(409, 'assessment_complete', 'The vendor has already answered this assessment');
    }
    // The due-date route refuses an archived assessment; so does its email.
    if (status === 'archived' || assessment.archivedAt) {
      throw new NotificationIntentError(409, 'assessment_archived', 'This assessment is archived');
    }
    // Never the first email a vendor gets: the invitation is what marks the
    // assessment as sent and opens the portal for answers.
    if (status === 'not started' || typeof assessment.sentAt !== 'string' || !assessment.sentAt) {
      throw new NotificationIntentError(409, 'assessment_not_sent', 'This assessment has not been sent to the vendor yet');
    }
    return {
      intentType: intent.intentType,
      objectId: intent.objectId,
      organizationId,
      recipient,
      subject: `New due date for your security assessment — ${vendorName}`,
      text:
        `${greeting},\n\n${organizationName} has changed the due date of ${frameworkName}.\n\n` +
        `New due date: ${due}\n\nComplete it here: ${portalUrl}\n\nYour progress saves automatically.`,
      ...withHtml({
        preview: `New due date: ${due}`,
        greeting,
        paragraphs: [`${organizationName} has changed the due date of ${frameworkName}.`],
        facts: [{ label: 'New due date', value: due }],
        action: { label: 'Open the questionnaire', url: portalUrl },
        closing: ['Your progress saves automatically.'],
        organizationName,
      }),
      queueId: `notify_assessment_due_changed_${intent.objectId}_d${revision}${retargetSuffix}`,
    };
  }

  const dueLine = due ? `\nDue: ${due}\n` : '\n';
  return {
    intentType: intent.intentType,
    objectId: intent.objectId,
    organizationId,
    recipient,
    subject: `Security assessment request — ${vendorName}`,
    text:
      `${greeting},\n\n${organizationName} has asked ${vendorName} to complete ${frameworkName}.\n\n` +
      `Complete it here: ${portalUrl}\n${dueLine}\nYour progress saves automatically and this link remains tied to this assessment.`,
    ...withHtml({
      preview: `${organizationName} has asked ${vendorName} to answer a security questionnaire.`,
      greeting,
      paragraphs: [`${organizationName} has asked ${vendorName} to complete ${frameworkName}.`],
      facts: due ? [{ label: 'Due', value: due }] : [],
      action: { label: 'Open the questionnaire', url: portalUrl },
      closing: ['Your progress saves automatically and this link remains tied to this assessment.'],
      organizationName,
    }),
    queueId: `notify_assessment_invite_${intent.objectId}${retargetSuffix}`,
  };
}
