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
