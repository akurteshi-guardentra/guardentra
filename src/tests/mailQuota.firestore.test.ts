// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { releaseDailyMail, reserveDailyMail } from '../../server/lib/mailQuota';
import { MAIL_QUOTA_COLLECTION, mailQuotaDocId } from '../../server/lib/mailText';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('daily email allowance, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'mail-quota-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  const org = () => `quota-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const day = new Date('2026-12-20T12:00:00.000Z');
  const count = async (o: string, d: Date) =>
    (await db.doc(`${MAIL_QUOTA_COLLECTION}/${mailQuotaDocId(o, d)}`).get()).data()?.count;

  it('allows emails up to the cap, then refuses without counting', async () => {
    const o = org();
    expect(await reserveDailyMail(db, o, day, 3)).toBe(true);
    expect(await reserveDailyMail(db, o, day, 3)).toBe(true);
    expect(await reserveDailyMail(db, o, day, 3)).toBe(true);
    expect(await reserveDailyMail(db, o, day, 3)).toBe(false);
    expect(await reserveDailyMail(db, o, day, 3)).toBe(false);
    expect(await count(o, day)).toBe(3);
  });

  it('does not let simultaneous requests exceed the cap', async () => {
    const o = org();
    const results = await Promise.all(Array.from({ length: 12 }, () => reserveDailyMail(db, o, day, 5)));
    expect(results.filter(Boolean)).toHaveLength(5);
    expect(await count(o, day)).toBe(5);
  });

  it('keeps workspaces and days apart', async () => {
    const a = org();
    const b = org();
    expect(await reserveDailyMail(db, a, day, 1)).toBe(true);
    expect(await reserveDailyMail(db, a, day, 1)).toBe(false);
    expect(await reserveDailyMail(db, b, day, 1)).toBe(true);
    expect(await reserveDailyMail(db, a, new Date('2026-12-21T00:00:01.000Z'), 1)).toBe(true);
  });

  it('a returned email can be used again, and the count never goes below zero', async () => {
    const o = org();
    expect(await reserveDailyMail(db, o, day, 1)).toBe(true);
    expect(await reserveDailyMail(db, o, day, 1)).toBe(false);
    await releaseDailyMail(db, o, day);
    expect(await count(o, day)).toBe(0);
    await releaseDailyMail(db, o, day);
    expect(await count(o, day)).toBe(0);
    expect(await reserveDailyMail(db, o, day, 1)).toBe(true);
  });
});
