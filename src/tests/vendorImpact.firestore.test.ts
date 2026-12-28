// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { handleOrgVendorImpact, saveVendorImpactWithDurableAudit } from '../../server/lib/vendorImpact';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#436 B4: saving a vendor impact, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'vendor-impact-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function seed(vendorExtra: Record<string, unknown> = {}, userExtra: Record<string, unknown> = {}) {
    const org = `vi-${run}-${n++}`;
    const vendorId = `v-${run}-${n++}`;
    const uid = `u-${run}-${n++}`;
    await db.doc(`vendors/${vendorId}`).set({
      organizationId: org, name: 'Vendor Co', status: 'Active', criticality: 'Low', riskScore: 0, ...vendorExtra,
    });
    await db.doc(`users/${uid}`).set({ organizationId: org, role: 'member', ...userExtra });
    return { org, vendorId, uid };
  }
  const save = (s: { org: string; vendorId: string; uid: string }, impactLevel: any, impactNotes: string | null = null, nowIso?: string) =>
    saveVendorImpactWithDurableAudit({
      db, organizationId: s.org, actorId: s.uid, impact: { vendorId: s.vendorId, impactLevel, impactNotes },
      ...(nowIso ? { nowIso } : {}),
    });
  const vendor = async (vendorId: string) => (await db.doc(`vendors/${vendorId}`).get()).data()!;
  const journal = async (org: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.tenantId === org);

  function mockRes() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = (code: number) => { res.statusCode = code; return res; };
    res.json = (body: unknown) => { res.body = body; return res; };
    res.setHeader = () => undefined;
    return res as Response & { statusCode: number; body: any };
  }
  const call = async (uid: string | null, body: unknown, headers: Record<string, string> = {}, token: Record<string, unknown> = {}) => {
    const res = mockRes();
    await handleOrgVendorImpact(
      { headers: { ...(uid ? { authorization: 'Bearer t' } : {}), ...headers }, body } as unknown as Request,
      res,
      { db, verifyIdToken: async () => ({ uid, ...token }) as any, now: () => new Date('2026-12-23T12:00:00.000Z') },
    );
    return res;
  };

  it('saves level, criticality and the server-made rating with one audit entry', async () => {
    // The stored score says little risk; the reviewer recorded Critical. Only the review counts.
    const s = await seed({ riskScore: 1, residualRiskLevel: 'Critical' });
    const result = await save(s, 'Medium', 'Handles payroll data', '2026-12-23T12:00:00.000Z');
    expect(result.changed).toBe(true);
    const v = await vendor(s.vendorId);
    expect(v).toMatchObject({
      impactLevel: 'Medium', criticality: 'Medium', impactNotes: 'Handles payroll data',
      impactCompletedAt: '2026-12-23T12:00:00.000Z', impactCompletedBy: s.uid, name: 'Vendor Co',
    });
    // The rating is the higher of impact and the reviewer's recorded residual risk.
    expect(v.finalRating).toBe(result.finalRating);
    expect(v.finalRating).toBe('Critical');
    const entries = await journal(s.org);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope).toMatchObject({
      eventType: 'vendor.impact_assessed', actorId: s.uid, actorType: 'user', objectType: 'vendor', objectId: s.vendorId,
      payload: {
        previousImpactLevel: null, impactLevel: 'Medium', previousCriticality: 'Low',
        previousFinalRating: null, finalRating: v.finalRating, hasNotes: true, notesChanged: true,
      },
    });
    expect(JSON.stringify(entries[0])).not.toContain('payroll');
  });

  it('gives no final rating while no review is recorded, whatever score is stored', async () => {
    for (const extra of [{ riskScore: 0 }, { riskScore: 95 }, { riskScore: 95, residualRiskLevel: 'Extreme' }, { residualRiskLevel: null }]) {
      const s = await seed(extra);
      expect((await save(s, 'High')).finalRating, JSON.stringify(extra)).toBeNull();
      expect((await vendor(s.vendorId)).finalRating).toBeNull();
    }
  });

  it('a stored score neither raises nor lowers a recorded review', async () => {
    const high = await seed({ riskScore: 100, residualRiskLevel: 'Low' });
    expect((await save(high, 'Low')).finalRating).toBe('Low');
    const low = await seed({ riskScore: 1, residualRiskLevel: 'High' });
    expect((await save(low, 'Medium')).finalRating).toBe('High');
  });

  it('writes nothing and records nothing when nothing changed', async () => {
    const s = await seed();
    await save(s, 'High', 'note', '2026-12-23T12:00:00.000Z');
    const again = await save(s, 'High', 'note', '2026-12-23T12:05:00.000Z');
    expect(again.changed).toBe(false);
    expect((await vendor(s.vendorId)).impactCompletedAt).toBe('2026-12-23T12:00:00.000Z');
    expect(await journal(s.org)).toHaveLength(1);
  });

  it('records each change, including a change back', async () => {
    const s = await seed();
    await save(s, 'High', null, '2026-12-23T12:00:00.000Z');
    await save(s, 'Low', null, '2026-12-23T12:01:00.000Z');
    await save(s, 'High', null, '2026-12-23T12:02:00.000Z');
    const entries = await journal(s.org);
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.envelope.payload.previousImpactLevel).sort()).toEqual(['High', 'Low', null].sort());
  });

  it('refuses a second change in the same millisecond instead of saving it unrecorded', async () => {
    const s = await seed();
    await save(s, 'High', null, '2026-12-23T12:00:00.000Z');
    await expect(save(s, 'Low', null, '2026-12-23T12:00:00.000Z')).rejects.toMatchObject({ status: 409, code: 'try_again' });
    expect((await vendor(s.vendorId)).impactLevel).toBe('High');
    expect(await journal(s.org)).toHaveLength(1);
  });

  it('a vendor of another organization looks exactly like a missing one, and nothing is written', async () => {
    const mine = await seed();
    const other = await seed();
    await expect(save({ ...mine, vendorId: other.vendorId }, 'Critical')).rejects.toMatchObject({ status: 404, code: 'vendor_missing' });
    await expect(save({ ...mine, vendorId: 'does-not-exist' }, 'Critical')).rejects.toMatchObject({ status: 404, code: 'vendor_missing' });
    expect((await vendor(other.vendorId)).criticality).toBe('Low');
    expect(await journal(other.org)).toHaveLength(0);
    expect(await journal(mine.org)).toHaveLength(0);
  });

  it('a profile without a role saves as a member, as on the other server routes', async () => {
    const noRole = await seed();
    await db.doc(`users/${noRole.uid}`).update({ role: FieldValue.delete() });
    await expect(save(noRole, 'High')).resolves.toMatchObject({ changed: true });
  });

  it('refuses an archived vendor, a removed member, a viewer and an unseated member', async () => {
    const archived = await seed({ status: 'Archived' });
    await expect(save(archived, 'High')).rejects.toMatchObject({ status: 409, code: 'vendor_archived' });

    const removed = await seed();
    await db.doc(`users/${removed.uid}`).delete();
    await expect(save(removed, 'High')).rejects.toMatchObject({ status: 403 });

    const viewer = await seed({}, { role: 'viewer' });
    await expect(save(viewer, 'High')).rejects.toMatchObject({ status: 403 });

    const unseated = await seed({}, { seatCountApplied: false });
    await expect(save(unseated, 'High')).rejects.toMatchObject({ status: 403, code: 'seat_unclaimed' });

    for (const s of [archived, removed, viewer, unseated]) {
      expect((await vendor(s.vendorId)).impactLevel).toBeUndefined();
      expect(await journal(s.org)).toHaveLength(0);
    }
  });

  it('route: saves for a member and ignores a rating or organization sent by the browser', async () => {
    const s = await seed({ riskScore: 0 });
    const res = await call(s.uid, {
      vendorId: s.vendorId, impactLevel: 'Low', impactNotes: '  ', finalRating: 'Critical', criticality: 'Critical', organizationId: 'other',
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, changed: true, impactLevel: 'Low', finalRating: null });
    const v = await vendor(s.vendorId);
    expect(v).toMatchObject({ impactLevel: 'Low', criticality: 'Low', finalRating: null, impactNotes: null, organizationId: s.org });
  });

  it('route: refuses bad input, no sign-in, a portal session, a stranger and another workspace', async () => {
    const s = await seed();
    const good = { vendorId: s.vendorId, impactLevel: 'High' };
    for (const body of [
      { ...good, impactLevel: 'Extreme' },
      { ...good, impactLevel: 4 },
      { ...good, vendorId: 'a/b' },
      { ...good, vendorId: '' },
      { ...good, impactNotes: 'x'.repeat(4001) },
      { ...good, impactNotes: { text: 'x' } },
      null,
    ]) {
      expect((await call(s.uid, body)).statusCode, JSON.stringify(body)?.slice(0, 60)).toBe(400);
    }
    expect((await call(null, good)).statusCode).toBe(401);
    expect((await call(s.uid, good, {}, { portalAssessmentId: 'asm_1' })).statusCode).toBe(403);
    expect((await call(`stranger-${run}`, good)).statusCode).toBe(403);
    const other = await seed();
    expect((await call(other.uid, good)).statusCode).toBe(404);
    expect((await call(s.uid, good, { 'x-guardentra-workspace': other.org })).statusCode).toBe(403);
    expect((await vendor(s.vendorId)).impactLevel).toBeUndefined();
    expect(await journal(s.org)).toHaveLength(0);
  });
});
