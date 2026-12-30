// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  createFirestoreSupportStore,
  hashSecret,
  newConversationId,
  newConversationSecret,
  saveSupportNote,
  SUPPORT_COLLECTION,
  SUPPORT_USAGE_COLLECTION,
  type SupportRecord,
} from '../../server/lib/supportNotes';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('support notes store, real Firestore (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'support-notes');
    db = getFirestore(app);
  });
  afterAll(async () => {
    await db.terminate();
    await deleteApp(app);
  });

  const t0 = Date.UTC(2027, 0, 10, 12, 0, 0);
  const chat = (secret: string): SupportRecord => ({
    channel: 'chat', status: 'open', createdAt: t0, updatedAt: t0, startedAt: t0,
    turns: [{ role: 'visitor', text: 'first', at: t0 }], visitorTurns: 1,
    needsHuman: false, urgency: 'normal', secretHash: hashSecret(secret),
  });

  it('a chat is continued only with its secret, up to its length limit, and gets an expiry date', async () => {
    const store = createFirestoreSupportStore(() => db, () => 90);
    const id = newConversationId();
    const secret = newConversationSecret();
    await store.create(id, chat(secret));
    await expect(store.create(id, chat(secret))).rejects.toThrow();

    expect(await store.reserveVisitorTurn(id, newConversationSecret(), { role: 'visitor', text: 'x', at: t0 }, 3)).toEqual({ ok: false, reason: 'not_found' });
    expect(await store.reserveVisitorTurn(newConversationId(), secret, { role: 'visitor', text: 'x', at: t0 }, 3)).toEqual({ ok: false, reason: 'not_found' });
    expect(await store.requestHuman(id, newConversationSecret(), { email: 'a@b.test', at: t0 })).toBe(false);

    await store.appendAssistantTurn(id, { role: 'assistant', text: 'answer', at: t0 + 1 }, { model: 'm', promptVersion: 'v' });
    const second = await store.reserveVisitorTurn(id, secret, { role: 'visitor', text: 'second', at: t0 + 2 }, 3);
    expect(second.ok && second.turns.map((turn) => turn.text)).toEqual(['first', 'answer', 'second']);
    expect((await store.reserveVisitorTurn(id, secret, { role: 'visitor', text: 'third', at: t0 + 3 }, 3)).ok).toBe(true);
    expect(await store.reserveVisitorTurn(id, secret, { role: 'visitor', text: 'fourth', at: t0 + 4 }, 3)).toEqual({ ok: false, reason: 'full' });

    expect(await store.requestHuman(id, secret, { email: 'a@b.test', note: 'call me', at: t0 + 5 })).toBe(true);
    const stored = (await db.collection(SUPPORT_COLLECTION).doc(id).get()).data()!;
    expect(stored).toMatchObject({ visitorTurns: 3, needsHuman: true, contact: { email: 'a@b.test' }, humanNote: 'call me', model: 'm' });
    expect((stored.expireAt as Timestamp).toMillis()).toBe(t0 + 5 + 90 * 86_400_000);
  });

  it('simultaneous messages are all kept and never pass the length limit', async () => {
    const store = createFirestoreSupportStore(() => db);
    const id = newConversationId();
    const secret = newConversationSecret();
    await store.create(id, chat(secret));
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => store.reserveVisitorTurn(id, secret, { role: 'visitor', text: `m${i}`, at: t0 + i }, 5)),
    );
    expect(results.filter((r) => r.ok).length).toBe(4);
    const stored = (await store.get(id))!;
    expect(stored.visitorTurns).toBe(5);
    expect(stored.turns).toHaveLength(5);
  }, 30_000);

  it('the daily ceiling counts each kind on its own and holds under simultaneous calls', async () => {
    const store = createFirestoreSupportStore(() => db);
    const day = `2027-01-10-${Math.random().toString(36).slice(2, 8)}`;
    const taken = await Promise.all(Array.from({ length: 9 }, () => store.takeDaily(day, 'modelCalls', 5)));
    expect(taken.filter(Boolean).length).toBe(5);
    expect(await store.takeDaily(day, 'conversations', 1)).toBe(true);
    expect(await store.takeDaily(day, 'conversations', 1)).toBe(false);
    expect((await db.collection(SUPPORT_USAGE_COLLECTION).doc(day).get()).data()).toMatchObject({ modelCalls: 5, conversations: 1 });
  }, 30_000);

  it('a call note is stored once per call; a repeat keeps "handled" and the first stored time', async () => {
    const store = createFirestoreSupportStore(() => db);
    const callId = `call-${Math.random().toString(36).slice(2, 10)}`;
    const id = await saveSupportNote(store, { channel: 'phone', externalId: callId, startedAt: t0, summary: 'First summary' }, () => t0 + 10);
    expect(await store.markHandled(id, 'team@guardentra.test', t0 + 20)).toBe(true);
    const again = await saveSupportNote(store, { channel: 'phone', externalId: callId, startedAt: t0, summary: 'Longer summary', urgency: 'urgent' }, () => t0 + 30);
    expect(again).toBe(id);
    expect(await store.get(id)).toMatchObject({
      summary: 'Longer summary', status: 'handled', handledBy: 'team@guardentra.test', createdAt: t0 + 10, updatedAt: t0 + 30, needsHuman: true,
    });
    const listed = await store.list(500);
    expect(listed.filter((row) => row.id === id)).toHaveLength(1);
    expect(listed.map((row) => row.record.updatedAt)).toEqual([...listed.map((row) => row.record.updatedAt)].sort((a, b) => b - a));
    expect(await store.markHandled(newConversationId(), 'x', t0)).toBe(false);
  });

  it('lists page by page, and "only open" reads past handled records to fill a page', async () => {
    const store = createFirestoreSupportStore(() => db);
    // Far in the future, so these are the newest records whatever else the emulator holds.
    const base = Date.UTC(2090, 0, 1) + Math.floor(Math.random() * 1e9);
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const id = newConversationId();
      ids.push(id);
      await store.create(id, { ...chat(newConversationSecret()), updatedAt: base + i, status: i < 2 ? 'open' : 'handled' });
    }
    const first = await store.list(5);
    expect(first.map((row) => row.id)).toEqual(ids.slice(7).reverse());
    const second = await store.list(5, { before: first[4].record.updatedAt });
    expect(second.map((row) => row.id)).toEqual(ids.slice(2, 7).reverse());
    const open = await store.list(2, { openOnly: true });
    expect(open.map((row) => row.id)).toEqual([ids[1], ids[0]]);
  }, 30_000);
});
