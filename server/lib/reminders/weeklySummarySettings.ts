/**
 * The switches of the weekly summary email (#436 B9), apart from the worker so
 * the settings route can use them without loading the worker.
 */
import type { Firestore } from 'firebase-admin/firestore';

/** The deployment's switch: off unless set. */
export function weeklySummaryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.WEEKLY_SUMMARY_ENABLED || '').toLowerCase();
  return raw === 'true' || raw === '1';
}

/**
 * Optional limit for test environments: with WEEKLY_SUMMARY_ONLY_DOMAIN set, only
 * sign-in addresses at exactly that domain get the email. Unset means no limit. A
 * value that is set but is not a domain allows nobody, so a typing mistake never
 * widens who is mailed.
 */
export function weeklySummaryMayMail(email: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.WEEKLY_SUMMARY_ONLY_DOMAIN;
  if (raw === undefined) return true;
  const domain = raw.trim().toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return false;
  const address = (email || '').trim().toLowerCase();
  return address.slice(address.lastIndexOf('@') + 1) === domain && address.lastIndexOf('@') > 0;
}

/**
 * Where the workspace's choice and the "sent for this week" marker are kept:
 * organizations/{orgId}/serverSettings/notifications. No security rule matches
 * that path, so no browser reads or writes it. The choice is written only by
 * the settings route (orgSettings.ts), with its audit journal entry.
 */
export function weeklySummarySettingsRef(db: Firestore, organizationId: string) {
  return db.collection('organizations').doc(organizationId).collection('serverSettings').doc('notifications');
}

/** On unless an administrator turned it off: only an exact `false` is off. */
export function orgWantsWeeklySummary(settings: Record<string, unknown> | null | undefined): boolean {
  return settings?.weeklySummaryEmail !== false;
}

export async function readOrgWeeklySummary(db: Firestore, organizationId: string): Promise<boolean> {
  const snap = await weeklySummarySettingsRef(db, organizationId).get();
  return orgWantsWeeklySummary(snap.exists ? snap.data() : null);
}
