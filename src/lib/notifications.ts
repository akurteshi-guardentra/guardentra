import { authHeaders } from './authHeaders';

export type NotificationIntentType =
  | 'vendor_welcome'
  | 'assessment_invite'
  | 'assessment_reminder'
  | 'assessment_due_changed'
  | 'team_invite';

export interface NotificationIntentInput {
  intentType: NotificationIntentType;
  objectId: string;
}

/**
 * Which email "Remind" sends. An assessment that is still Not Started never
 * had its invitation queued (no contact at the time, or the send failed), so
 * the vendor needs the invitation: it is what marks the assessment as sent
 * and lets the portal save answers. A reminder would carry the link without that.
 */
export function assessmentMailIntent(status: string | undefined): 'assessment_invite' | 'assessment_reminder' {
  return status === 'Not Started' ? 'assessment_invite' : 'assessment_reminder';
}

export type NotificationRecipientChange = { from: string | null; to: string };

/** A refused notification, with the server's reason code when it gave one. */
export class NotificationRequestError extends Error {
  readonly code: string;
  readonly recipientChange?: NotificationRecipientChange;

  constructor(message: string, code: string, recipientChange?: NotificationRecipientChange) {
    super(message);
    this.name = 'NotificationRequestError';
    this.code = code;
    this.recipientChange = recipientChange;
  }
}

/**
 * An administrator confirms that the vendor's private link goes to the
 * vendor's new contact address. The link is replaced and the change recorded.
 */
export async function confirmVendorLinkRecipient(assessmentId: string, recipientEmail: string): Promise<void> {
  const response = await fetch('/api/org/portal-link-recipient', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ assessmentId, recipientEmail }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body?.error || 'The vendor link could not be changed.');
  }
}

/**
 * Requests a server-authorized Guardentra notification.
 * The client never supplies recipient or message content; /api/notify/mail derives
 * those from tenant-bound Firestore objects after verifying the authenticated user.
 * A successful response proves only that the mail queue accepted/deduplicated the
 * intent — not provider acceptance or inbox receipt.
 */
export async function sendNotificationIntent(input: NotificationIntentInput): Promise<void> {
  const response = await fetch('/api/notify/mail', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      intentType: input.intentType,
      objectId: input.objectId,
    }),
  });
  if (!response.ok) {
    let detail = 'Failed to queue notification';
    let code = '';
    let recipientChange: NotificationRecipientChange | undefined;
    try {
      const body = (await response.json()) as {
        error?: string;
        code?: string;
        recipientChange?: { from?: unknown; to?: unknown };
      };
      if (body?.error) detail = body.error;
      if (typeof body?.code === 'string') code = body.code;
      if (body?.recipientChange && typeof body.recipientChange.to === 'string') {
        recipientChange = {
          from: typeof body.recipientChange.from === 'string' ? body.recipientChange.from : null,
          to: body.recipientChange.to,
        };
      }
    } catch {
      /* non-JSON body */
    }
    throw new NotificationRequestError(detail, code, recipientChange);
  }
}
