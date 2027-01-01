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
  SUPPORT_LIST_SCAN_MAX,
  type SupportCursor,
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
  /**
   * A time later than every record already in the emulator, also those of an
   * earlier test or an earlier run against the same emulator: the paging tests
   * need their own records to be the newest.
   */
  const newestBase = () => Date.UTC(2100, 0, 1) + Date.now() * 10;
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
    expect(await store.markHandled(newConversationId(), 'x', t0)).toBe(false);
  });

  it('lists page by page; records changed in the same millisecond each appear exactly once', async () => {
    const store = createFirestoreSupportStore(() => db);
    const base = newestBase();
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const id = newConversationId();
      ids.push(id);
      // Four records per millisecond.
      await store.create(id, { ...chat(newConversationSecret()), updatedAt: base + Math.floor(i / 4) });
    }
    const seen: string[] = [];
    let after: SupportCursor | undefined;
    for (let page = 0; page < 3; page += 1) {
      const result = await store.list(5, { after });
      seen.push(...result.rows.map((row) => row.id));
      after = result.next ?? undefined;
    }
    expect(seen.slice(0, 12).sort()).toEqual([...ids].sort());
    expect(new Set(seen.slice(0, 12)).size).toBe(12);
  }, 30_000);

  it('"only open" reads past handled records, and says where to go on when it stops looking', async () => {
    const store = createFirestoreSupportStore(() => db);
    const base = newestBase();
    const open = newConversationId();
    await store.create(open, { ...chat(newConversationSecret()), updatedAt: base });
    let batch = db.batch();
    for (let i = 1; i <= SUPPORT_LIST_SCAN_MAX + 20; i += 1) {
      batch.set(db.collection(SUPPORT_COLLECTION).doc(newConversationId()), { ...chat('s'), status: 'handled', updatedAt: base + i });
      if (i % 400 === 0 || i === SUPPORT_LIST_SCAN_MAX + 20) {
        await batch.commit();
        batch = db.batch();
      }
    }
    const first = await store.list(5, { openOnly: true });
    // More than the scan bound of handled records are newer: nothing found yet, but not the end.
    expect(first.rows).toEqual([]);
    expect(first.next).not.toBeNull();
    const second = await store.list(5, { openOnly: true, after: first.next! });
    expect(second.rows.map((row) => row.id)).toContain(open);
  }, 60_000);

  it('an "only open" page asks the database a bounded number of times, wherever the open records lie', async () => {
    const base = newestBase();
    let batch = db.batch();
    // 9 open records on top, then far more handled ones than a page looks through.
    for (let i = 0; i < 400; i += 1) {
      batch.set(db.collection(SUPPORT_COLLECTION).doc(newConversationId()), { ...chat('s'), status: i >= 391 ? 'open' : 'handled', updatedAt: base + i });
    }
    await batch.commit();
    let queries = 0;
    const counting = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'collection') return Reflect.get(target, prop, receiver);
        return (name: string) => {
          const col = target.collection(name);
          return new Proxy(col, {
            get(c, p) {
              if (p === 'orderBy') queries += 1;
              const value = Reflect.get(c, p);
              return typeof value === 'function' ? value.bind(c) : value;
            },
          });
        };
      },
    });
    const store = createFirestoreSupportStore(() => counting as Firestore);
    const page = await store.list(10, { openOnly: true });
    expect(page.rows).toHaveLength(9);
    expect(page.rows.every((row) => row.record.status === 'open')).toBe(true);
    expect(page.next).not.toBeNull();
    // 10 records a query, at most SUPPORT_LIST_SCAN_MAX looked at.
    expect(queries).toBeLessThanOrEqual(SUPPORT_LIST_SCAN_MAX / 10);
    // A full page stops at once, with the position at the last record taken.
    queries = 0;
    const full = await store.list(4, { openOnly: true });
    expect(full.rows).toHaveLength(4);
    expect(queries).toBe(1);
    const rest = await store.list(10, { openOnly: true, after: full.next! });
    expect(rest.rows.slice(0, 5).map((row) => row.id)).toEqual(page.rows.slice(4).map((row) => row.id));
  }, 60_000);

  it('a request for a person puts a handled chat back among the open ones', async () => {
    const store = createFirestoreSupportStore(() => db);
    const id = newConversationId();
    const secret = newConversationSecret();
    await store.create(id, chat(secret));
    await store.markHandled(id, 'team@guardentra.test', t0 + 1);
    expect(await store.requestHuman(id, secret, { note: 'still stuck', at: t0 + 2 })).toBe(true);
    expect(await store.get(id)).toMatchObject({ status: 'open', needsHuman: true, updatedAt: t0 + 2 });
    // A call note has no secret and cannot be marked through the chat's path.
    const noteId = await saveSupportNote(store, { channel: 'phone', externalId: `c-${id}`, startedAt: t0, summary: 's' });
    expect(await store.requestHuman(noteId, secret, { at: t0 })).toBe(false);
  });
});
