// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { MAIL_QUOTA_COLLECTION, mailQuotaDocId } from '../../server/lib/mailText';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../server/lib/adminDb', () => ({ getAdminDb: () => state.db }));
vi.mock('../../server/middleware/requireFirebaseAuth', () => ({ ensureAdmin: () => undefined }));

describe.skipIf(!host)('POST /api/notify/mail against real Firestore (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let server: Server;
  let base = '';
  let user: Record<string, unknown> = {};
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  let n = 0;

  beforeAll(async () => {
    vi.stubEnv('NOTIFY_DAILY_ORG_CAP', '2');
    vi.stubEnv('APP_ENV', 'test');
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'notify-route-tests');
    db = getFirestore(app);
    state.db = db;
    const { default: router } = await import('../../server/routes/notify');
    const web = express();
    web.use(express.json());
    web.use((req, _res, next) => {
      (req as unknown as { user: unknown }).user = user;
      next();
    });
    web.use('/api/notify', router);
    server = web.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
    await db.terminate();
    await deleteApp(app);
  });

  async function workspace() {
    const org = `nr-${run}-${n++}`;
    const uid = `admin-${org}`;
    await db.doc(`organizations/${org}`).set({ name: 'Customer Co' });
    await db.doc(`users/${uid}`).set({ organizationId: org, role: 'admin' });
    return { org, uid };
  }
  async function invite(org: string, email: string) {
    const id = `inv-${run}-${n++}`;
    await db.doc(`org_invites/${id}`).set({ organizationId: org, email, status: 'pending' });
    return id;
  }
  const post = async (uid: string, body: unknown, claims: Record<string, unknown> = { email_verified: true }) => {
    user = { uid, ...claims };
    const res = await fetch(`${base}/api/notify/mail`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const used = async (org: string) =>
    (await db.doc(`${MAIL_QUOTA_COLLECTION}/${mailQuotaDocId(org, new Date())}`).get()).data()?.count ?? 0;

  it('refuses a sender whose token does not say the email is verified, and queues nothing', async () => {
    const { org, uid } = await workspace();
    const id = await invite(org, 'a@example.test');
    for (const claims of [{}, { email_verified: false }, { email_verified: 'true' }]) {
      const res = await post(uid, { intentType: 'team_invite', objectId: id }, claims);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('sender_unverified');
    }
    expect((await db.doc(`mail/notify_team_invite_${id}`).get()).exists).toBe(false);
    expect(await used(org)).toBe(0);
  });

  it('queues the teammate invitation once; a repeat is not counted again', async () => {
    const { org, uid } = await workspace();
    const id = await invite(org, 'teammate@example.test');
    const first = await post(uid, { intentType: 'team_invite', objectId: id });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ queued: true, deduplicated: false });
    const mail = (await db.doc(`mail/notify_team_invite_${id}`).get()).data()!;
    expect(mail.to).toEqual(expect.anything());
    expect(JSON.stringify(mail)).toContain('teammate@example.test');
    const again = await post(uid, { intentType: 'team_invite', objectId: id });
    expect(again.body).toMatchObject({ queued: true, deduplicated: true });
    expect(await used(org)).toBe(1);
  });

  it('the same invitation sent several times at once is counted once', async () => {
    const { org, uid } = await workspace();
    const id = await invite(org, 'teammate@example.test');
    user = { uid, email_verified: true };
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${base}/api/notify/mail`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ intentType: 'team_invite', objectId: id }),
        }).then(async (r) => ({ status: r.status, body: (await r.json()) as Record<string, unknown> })),
      ),
    );
    // With an allowance of 2, a request may be told to wait, but exactly one email is queued and counted.
    expect(results.filter((r) => r.status === 200 && r.body.deduplicated === false)).toHaveLength(1);
    expect(await used(org)).toBe(1);
  });

  it('stops at the daily allowance, for that workspace only', async () => {
    const a = await workspace();
    const b = await workspace();
    const ids = [await invite(a.org, 'one@example.test'), await invite(a.org, 'two@example.test'), await invite(a.org, 'three@example.test')];
    expect((await post(a.uid, { intentType: 'team_invite', objectId: ids[0] })).status).toBe(200);
    expect((await post(a.uid, { intentType: 'team_invite', objectId: ids[1] })).status).toBe(200);
    const third = await post(a.uid, { intentType: 'team_invite', objectId: ids[2] });
    expect(third.status).toBe(429);
    expect(third.body.code).toBe('daily_limit');
    expect((await db.doc(`mail/notify_team_invite_${ids[2]}`).get()).exists).toBe(false);
    expect(await used(a.org)).toBe(2);
    const other = await invite(b.org, 'four@example.test');
    expect((await post(b.uid, { intentType: 'team_invite', objectId: other })).status).toBe(200);
  });

  it('a send that is refused after the count gives the count back', async () => {
    const { org, uid } = await workspace();
    const vendorId = `v-${run}-${n++}`;
    const assessmentId = `a-${run}-${n++}`;
    await db.doc(`vendors/${vendorId}`).set({ organizationId: org, name: 'Vendor One', primaryContactEmail: 'vendor@example.test' });
    await db.doc(`assessments/${assessmentId}`).set({ organizationId: org, vendorId, status: 'In Progress' });
    for (let i = 0; i < 4; i++) {
      const res = await post(uid, { intentType: 'assessment_invite', objectId: assessmentId });
      expect(res.status).toBe(409);
    }
    expect(await used(org)).toBe(0);
    // The allowance (2) is still whole.
    const id = await invite(org, 'teammate@example.test');
    expect((await post(uid, { intentType: 'team_invite', objectId: id })).status).toBe(200);
  });

  it('refuses an invitation of another workspace', async () => {
    const a = await workspace();
    const b = await workspace();
    const id = await invite(b.org, 'victim@example.test');
    const res = await post(a.uid, { intentType: 'team_invite', objectId: id });
    expect(res.status).toBe(404);
    expect((await db.doc(`mail/notify_team_invite_${id}`).get()).exists).toBe(false);
    expect(await used(a.org)).toBe(0);
  });
});
