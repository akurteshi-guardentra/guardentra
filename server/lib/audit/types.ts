import { createHash, randomUUID } from 'node:crypto';

export type AuditActorType = 'user' | 'portal' | 'system' | 'worker';

export type AuditEventType =
  | 'vendor.created'
  | 'vendor.archived'
  | 'vendor.restored'
  | 'vendor.contact_changed'
  | 'vendor.impact_assessed'
  | 'vendor.imported'
  | 'vendor.invite_queued'
  | 'triage.completed'
  | 'assessment.created'
  | 'assessment.sent'
  | 'assessment.link_recipient_changed'
  | 'assessment.link_issued'
  | 'assessment.reminder_queued'
  | 'assessment.archived'
  | 'assessment.due_date_changed'
  | 'organization.logo_changed'
  | 'organization.settings_changed'
  | 'member.invited'
  | 'member.invite_revoked'
  | 'member.role_changed'
  | 'member.removed'
  | 'answer.saved'
  | 'evidence.uploaded'
  | 'evidence.registered'
  | 'evidence.scan_recorded'
  | 'answer.proposed'
  | 'answer.confirmed'
  | 'assessment.submitted'
  | 'exception.reviewed'
  | 'decision.finalized'
  | 'ai_review.generated'
  | 'ai_review.finding_decided'
  | 'ai.result_generated'
  | 'report.exported'
  | 'partner.accepted'
  | 'partner.confirmed'
  | 'partner.declined'
  | 'partner.removed'
  | 'partner.staff_assigned'
  | 'partner.staff_removed'
  | 'evidence.partner_download'
  | 'api_key.created'
  | 'api_key.revoked'
  | 'api_key.used'
  | 'audit.chain_verified'
  | 'audit.chain_verification_failed';

export interface AuditEmitEnvelope {
  eventId?: string;
  tenantId: string;
  eventType: AuditEventType | string;
  actorId?: string | null;
  actorType?: AuditActorType;
  objectType?: string | null;
  objectId?: string | null;
  payload?: Record<string, unknown>;
  schemaVersion?: number;
  createdAt?: string;
}

export const GENESIS_HASH = 'GENESIS';

export function newEventId(): string {
  return randomUUID();
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}
