// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../server/lib/adminDb.ts', () => ({ getAdminDb: () => h.db }));

import { assessmentReminderQueueId, processAssessmentReminders, resetReminderScanForTests } from '../../server/lib/reminders/worker';
import { MATERIAL_AUDIT_COLLECTION, materialAuditEventId } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#436 B4: reminder email and audit entry, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  // Each test gets its own day far from the others, so the worker's date scan
  // only ever sees that test's assessment.
  const base = Date.parse('2031-01-01T12:00:00.000Z');
  let nowMs = base;

  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'reminder-audit-tests');
    db = getFirestore(app);
    h.db = db;
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });
  beforeEach(() => {
    resetReminderScanForTests();
    process.env.ASSESSMENT_REMINDER_WORKER_ENABLED = 'true';
    process.env.APP_ENV = 'staging';
    process.env.PUBLIC_APP_URL = 'https://app.example.test';
  });

  async function seed() {
    n += 1;
    nowMs = base + n * 400 * 86_400_000;
    const id = `rem-${Date.now().toString(36)}-${n}`;
    const org = `org-${id}`;
    await db.doc(`organizations/${org}`).set({ name: 'Northwind Health' });
    await db.doc(`vendors/v-${id}`).set({ organizationId: org, name: 'Example Vendor', primaryContactEmail: 'security@example.test' });
    await db.doc(`assessments/${id}`).set({
      organizationId: org,
      vendorId: `v-${id}`,
      status: 'Sent',
      portalOpen: true,
      dueAt: new Date(nowMs - 1000).toISOString(),
      frameworkName: 'SOC 2 readiness',
      requesterOrgName: 'Northwind Health',
      reminderScheduleId: 'before_due_after',
      reminderSchedule: { daysBeforeDue: 3, onDue: true, daysAfterDue: 3 },
    });
    const mailId = assessmentReminderQueueId(id, 'on_due');
    const auditId = materialAuditEventId([org, 'assessment.reminder_queued', mailId]);
    return { id, org, mailId, auditId };
  }
  const mail = (mailId: string) => db.doc(`mail/${mailId}`).get();
  const audit = (auditId: string) => db.doc(`${MATERIAL_AUDIT_COLLECTION}/${auditId}`).get();

  it('creates the email and the entry together and marks the reminder', async () => {
    const s = await seed();
    await expect(processAssessmentReminders(nowMs)).resolves.toBe(1);
    expect((await mail(s.mailId)).exists).toBe(true);
    const entry = (await audit(s.auditId)).data()!;
    expect(entry.state).toBe('pending');
    expect(entry.envelope).toMatchObject({
      tenantId: s.org,
      eventType: 'assessment.reminder_queued',
      actorType: 'worker',
      objectId: s.id,
      payload: { reminderKind: 'on_due', mailId: s.mailId, toDomain: 'example.test', automatic: true },
    });
    expect(JSON.stringify(entry)).not.toContain('security@example.test');
    expect((await db.doc(`assessments/${s.id}`).get()).data()!.lastReminderKind).toBe('on_due');
  });

  it('adds only the entry when the email already exists, and leaves the email untouched', async () => {
    const s = await seed();
    await db.doc(`mail/${s.mailId}`).set({ marker: 'queued before reminders were recorded' });
    await expect(processAssessmentReminders(nowMs)).resolves.toBe(0);
    expect((await mail(s.mailId)).data()).toEqual({ marker: 'queued before reminders were recorded' });
    expect((await audit(s.auditId)).exists).toBe(true);
    expect((await db.doc(`assessments/${s.id}`).get()).data()!.lastReminderKind).toBe('on_due');
  });

  it('changes neither when both already exist', async () => {
    const s = await seed();
    await db.doc(`mail/${s.mailId}`).set({ marker: 'mail' });
    await db.doc(`${MATERIAL_AUDIT_COLLECTION}/${s.auditId}`).set({ marker: 'entry' });
    await expect(processAssessmentReminders(nowMs)).resolves.toBe(0);
    expect((await mail(s.mailId)).data()).toEqual({ marker: 'mail' });
    expect((await audit(s.auditId)).data()).toEqual({ marker: 'entry' });
  });

  it('still queues the email when only the entry exists', async () => {
    const s = await seed();
    await db.doc(`${MATERIAL_AUDIT_COLLECTION}/${s.auditId}`).set({ marker: 'entry' });
    await expect(processAssessmentReminders(nowMs)).resolves.toBe(1);
    expect((await mail(s.mailId)).exists).toBe(true);
    expect((await audit(s.auditId)).data()).toEqual({ marker: 'entry' });
  });

  it('two server instances at once queue one email and one entry', async () => {
    const s = await seed();
    const results = await Promise.all([processAssessmentReminders(nowMs), processAssessmentReminders(nowMs)]);
    expect(results[0] + results[1]).toBe(1);
    expect((await mail(s.mailId)).exists).toBe(true);
    expect((await audit(s.auditId)).exists).toBe(true);
  });

  it('reaches a questionnaire behind 2,200 others with earlier due dates, and sends one email', async () => {
    const s = await seed();
    for (let start = 0; start < 2_200; start += 400) {
      const batch = db.batch();
      for (let i = start; i < Math.min(start + 400, 2_200); i += 1) {
        // Finished ones, all due before it: they fill the scan but owe nothing.
        batch.set(db.doc(`assessments/${s.id}-done-${i}`), {
          organizationId: s.org, status: 'Completed', portalOpen: false,
          dueAt: new Date(nowMs - 86_400_000 + i).toISOString(),
        });
      }
      await batch.commit();
    }
    await expect(processAssessmentReminders(nowMs)).resolves.toBe(0);
    expect((await mail(s.mailId)).exists).toBe(false);
    await expect(processAssessmentReminders(nowMs)).resolves.toBe(1);
    expect((await mail(s.mailId)).exists).toBe(true);
    await expect(processAssessmentReminders(nowMs)).resolves.toBe(0);
    await expect(processAssessmentReminders(nowMs)).resolves.toBe(0);
  }, 60_000);
});
