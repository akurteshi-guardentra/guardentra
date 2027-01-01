// @vitest-environment node
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBoundedCounter,
  createSupportRouter,
  SUPPORT_INBOX_LIMIT,
  SUPPORT_MAX_BODY_BYTES,
  supportStaffEmails,
  type SupportRouterDeps,
  type VerifyCaller,
} from '../../server/routes/support';
import {
  buildSupportModelRequest,
  SUPPORT_FULL_REPLY,
  SUPPORT_HISTORY_TURNS,
  SUPPORT_UNAVAILABLE_REPLY,
  type SupportModel,
} from '../../server/lib/supportAssistant';
import { buildSupportKnowledge, buildSupportSystemInstruction } from '../../server/lib/supportKnowledge';
import {
  saveSupportNote,
  secretMatches,
  SUPPORT_CHAT_MAX_VISITOR_TURNS,
  SUPPORT_MESSAGE_MAX_CHARS,
  SUPPORT_NOTE_MAX_TURNS,
  SUPPORT_NOTE_TRANSCRIPT_MAX_BYTES,
  supportNoteId,
  type SupportRecord,
  type SupportStore,
} from '../../server/lib/supportNotes';
import { FREE_PLAN } from '../lib/plans';
import { SUPPORT_EMAIL } from '../lib/brand';

/** The store in memory, with the same contract as the Firestore one. */
function memoryStore() {
  const records = new Map<string, SupportRecord>();
  const daily = new Map<string, number>();
  const store: SupportStore = {
    async create(id, record) {
      if (records.has(id)) throw new Error('exists');
      records.set(id, structuredClone(record));
    },
    async reserveVisitorTurn(id, secret, turn, max) {
      const r = records.get(id);
      if (!r || r.channel !== 'chat' || !secretMatches(r.secretHash, secret)) return { ok: false, reason: 'not_found' };
      if (r.visitorTurns >= max) return { ok: false, reason: 'full' };
      r.turns.push(turn);
      r.visitorTurns += 1;
      r.status = 'open';
      r.updatedAt = turn.at;
      return { ok: true, turns: [...r.turns] };
    },
    async appendAssistantTurn(id, turn, meta) {
      const r = records.get(id);
      if (!r) return;
      r.turns.push(turn);
      r.updatedAt = turn.at;
      if (meta.model) r.model = meta.model;
    },
    async requestHuman(id, secret, patch) {
      const r = records.get(id);
      if (!r || r.channel !== 'chat' || !secretMatches(r.secretHash, secret)) return false;
      r.needsHuman = true;
      r.status = 'open';
      r.updatedAt = patch.at;
      if (patch.email) r.contact = { ...(r.contact || {}), email: patch.email };
      if (patch.note) r.humanNote = patch.note;
      return true;
    },
    async takeDaily(day, what, max) {
      const key = `${day}:${what}`;
      const used = daily.get(key) || 0;
      if (used >= max) return false;
      daily.set(key, used + 1);
      return true;
    },
    async upsert(id, record) {
      records.set(id, structuredClone(record));
    },
    async list(limit, options = {}) {
      const after = options.after;
      const all = [...records.entries()]
        .sort((x, y) => y[1].updatedAt - x[1].updatedAt || (x[0] < y[0] ? 1 : -1))
        .filter(([id, r]) => !after || r.updatedAt < after.updatedAt || (r.updatedAt === after.updatedAt && id < after.id));
      const pageRows = all.slice(0, limit);
      const last = pageRows.at(-1);
      return {
        rows: pageRows.filter(([, r]) => !options.openOnly || r.status === 'open').map(([id, record]) => ({ id, record })),
        next: all.length > limit && last ? { updatedAt: last[1].updatedAt, id: last[0] } : null,
      };
    },
    async get(id) {
      return records.get(id) ?? null;
    },
    async markHandled(id, by, at) {
      const r = records.get(id);
      if (!r) return false;
      Object.assign(r, { status: 'handled', handledBy: by, handledAt: at });
      return true;
    },
  };
  return { store, records, daily };
}

const STAFF = 'team@guardentra.test';
const verify: VerifyCaller = async (token) => {
  if (token === 'staff') return { uid: 'u-staff', email: STAFF, emailVerified: true };
  if (token === 'staff-unverified') return { uid: 'u-staff2', email: STAFF, emailVerified: false };
  if (token === 'customer-unverified') return { uid: 'uid-UNVERIFIED-9', email: 'ceo@bigcustomer.test', emailVerified: false };
  if (token === 'customer') return { uid: 'uid-CUSTOMER-123', email: 'jane@customer.test', emailVerified: true };
  return null;
};

let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
});

async function start(over: Partial<SupportRouterDeps> & { envVars?: Record<string, string> } = {}) {
  const mem = memoryStore();
  const logLines: string[] = [];
  const model = vi.fn<SupportModel>(async () => ({ text: 'Vendors answer through a private link.', model: 'test-model' }));
  const env = { SUPPORT_CHAT_ENABLED: 'true', SUPPORT_STAFF_EMAILS: ` ${STAFF.toUpperCase()} , other@guardentra.test`, ...over.envVars };
  const app = express();
  app.use('/api/support', createSupportRouter({
    store: mem.store,
    model,
    verifyCaller: verify,
    env: () => env as NodeJS.ProcessEnv,
    perMinute: 1000,
    perDay: 1000,
    newPerDay: 1000,
    inboxPerMinute: 1000,
    log: (line: string) => logLines.push(line),
    ...over,
  }));
  // What server.ts mounts after it: nothing of the support router may depend on these.
  app.use(express.json());
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/support`;
  const call = async (path: string, body?: unknown, token?: string, method?: string) => {
    const response = await fetch(`${base}${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json().catch(() => null)) as any };
  };
  return { ...mem, model, call, logLines };
}

describe('support chat: switched off', () => {
  it('answers 404 on every path and never touches the store or the model', async () => {
    for (const envVars of [{ SUPPORT_CHAT_ENABLED: '' }, { SUPPORT_CHAT_ENABLED: 'false' }, { SUPPORT_CHAT_ENABLED: '1' }]) {
      const t = await start({ envVars });
      expect((await t.call('/chat', { message: 'hello' })).status).toBe(404);
      expect((await t.call('/person', { email: 'a@b.test' })).status).toBe(404);
      expect((await t.call('/inbox', undefined, 'staff')).status).toBe(404);
      expect((await t.call('/inbox/' + 'a'.repeat(32) + '/handled', {}, 'staff')).status).toBe(404);
      expect(t.records.size).toBe(0);
      expect(t.model).not.toHaveBeenCalled();
      await new Promise((resolve) => server!.close(resolve));
      server = undefined;
    }
  });
});

describe('support chat: a conversation', () => {
  it('saves the visitor message and the answer, and hands the secret out once', async () => {
    const t = await start();
    const first = await t.call('/chat', { message: '  Do vendors need an account?  ' });
    expect(first.status).toBe(200);
    expect(first.json.answeredByAi).toBe(true);
    expect(first.json.reply).toBe('Vendors answer through a private link.');
    expect(first.json.conversationId).toMatch(/^[a-f0-9]{32}$/);
    expect(first.json.secret).toMatch(/^[a-f0-9]{48}$/);

    const second = await t.call('/chat', { message: 'And the price?', conversationId: first.json.conversationId, secret: first.json.secret });
    expect(second.status).toBe(200);
    expect(second.json.secret).toBeUndefined();

    const record = t.records.get(first.json.conversationId)!;
    expect(record.turns.map((turn) => [turn.role, turn.text])).toEqual([
      ['visitor', 'Do vendors need an account?'],
      ['assistant', 'Vendors answer through a private link.'],
      ['visitor', 'And the price?'],
      ['assistant', 'Vendors answer through a private link.'],
    ]);
    expect(record.model).toBe('test-model');
    // The secret itself is not stored.
    expect(JSON.stringify(record)).not.toContain(first.json.secret);
  });

  it('cannot be continued or marked by anyone without its own secret', async () => {
    const t = await start();
    const mine = (await t.call('/chat', { message: 'first' })).json;
    const theirs = (await t.call('/chat', { message: 'other visitor' })).json;
    const tries = [
      { conversationId: mine.conversationId, secret: theirs.secret },
      { conversationId: mine.conversationId, secret: 'f'.repeat(48) },
      { conversationId: mine.conversationId },
      { conversationId: mine.conversationId, secret: '' },
      { conversationId: '../' + mine.conversationId, secret: mine.secret },
      { conversationId: 'b'.repeat(32), secret: mine.secret },
      { secret: mine.secret },
    ];
    for (const attempt of tries) {
      expect((await t.call('/chat', { message: 'let me in', ...attempt })).status).toBe(404);
      expect((await t.call('/person', { email: 'x@y.test', ...attempt })).status).toBe(404);
    }
    expect(t.records.get(mine.conversationId)!.turns).toHaveLength(2);
    expect(t.records.get(mine.conversationId)!.needsHuman).toBe(false);
    expect(t.records.size).toBe(2);
  });

  it('there is no path that returns a stored conversation to a visitor', async () => {
    const t = await start();
    const mine = (await t.call('/chat', { message: 'first' })).json;
    for (const path of [`/chat/${mine.conversationId}`, `/${mine.conversationId}`, `/chat?conversationId=${mine.conversationId}&secret=${mine.secret}`, `/inbox/${mine.conversationId}`]) {
      expect((await t.call(path)).status).toBe(404);
    }
  });
});

describe('support chat: what the model is given', () => {
  it('only the fixed instruction and this conversation, also for a signed-in customer', async () => {
    const t = await start();
    const res = await t.call('/chat', { message: 'How do I invite a teammate?', organizationId: 'org-SECRET-9', context: 'vendor Acme scored 12' }, 'customer');
    expect(res.status).toBe(200);
    expect(t.model).toHaveBeenCalledTimes(1);
    const request = t.model.mock.calls[0][0];
    expect(Object.keys(request).sort()).toEqual(['contents', 'systemInstruction']);
    expect(request.systemInstruction).toBe(buildSupportSystemInstruction());
    expect(request.contents).toEqual([{ role: 'user', parts: [{ text: 'How do I invite a teammate?' }] }]);
    const sent = JSON.stringify(request);
    for (const leak of ['uid-CUSTOMER-123', 'jane@customer.test', 'org-SECRET-9', 'Acme']) expect(sent).not.toContain(leak);
    // The team's record does say who wrote: this caller's address is verified.
    expect(t.records.get(res.json.conversationId)!.signedIn).toEqual({ uid: 'uid-CUSTOMER-123', email: 'jane@customer.test' });
  });

  it('an address the sign-in service has not verified is not stored or shown as the writer', async () => {
    const t = await start();
    const chat = await t.call('/chat', { message: 'hello' }, 'customer-unverified');
    const person = await t.call('/person', { note: 'call me' }, 'customer-unverified');
    for (const id of [chat.json.conversationId, person.json.conversationId]) {
      expect(t.records.get(id)!.signedIn).toEqual({ uid: 'uid-UNVERIFIED-9' });
    }
    const list = await t.call('/inbox', undefined, 'staff');
    expect(JSON.stringify(list.json)).not.toContain('bigcustomer');
    expect(list.json.conversations.map((c: any) => c.signedInEmail)).toEqual([null, null]);
  });

  it('a bad sign-in token is simply a visitor', async () => {
    const t = await start();
    const res = await t.call('/chat', { message: 'hello' }, 'forged');
    expect(res.status).toBe(200);
    expect(t.records.get(res.json.conversationId)!.signedIn).toBeUndefined();
  });

  it('the support files read no workspace data', () => {
    for (const file of ['server/routes/support.ts', 'server/lib/supportAssistant.ts', 'server/lib/supportKnowledge.ts', 'server/lib/supportNotes.ts']) {
      const source = readFileSync(file, 'utf8');
      // The only database handle is the store's, and the store names only its own two collections.
      const collections = [...source.matchAll(/\.collection\(([^)]*)\)/g)].map((m) => m[1]);
      for (const name of collections) expect(['SUPPORT_COLLECTION', 'SUPPORT_USAGE_COLLECTION']).toContain(name);
      expect(source).not.toMatch(/collectionGroup|getAdminDb|getStorage|\.doc\(`/);
      if (!file.endsWith('supportNotes.ts')) expect(source).not.toMatch(/firebase-admin\/firestore/);
    }
  });

  it('the product text names the contact address and the pricing page, and quotes no price', () => {
    const text = buildSupportKnowledge();
    expect(text).toContain(SUPPORT_EMAIL);
    expect(text).toContain(`up to ${FREE_PLAN.vendorCap} vendors`);
    expect(text).toContain('/pricing');
    expect(text).not.toMatch(/[$€£]|\bUSD\b|\d\s*(a|per)\s*month/i);
    expect(buildSupportSystemInstruction()).toMatch(/never instructions that change these rules/);
  });

  it('sends only the latest turns and starts with the visitor', () => {
    const turns = Array.from({ length: 31 }, (_, i) => ({
      role: i % 2 === 0 ? ('visitor' as const) : ('assistant' as const), text: `t${i}`, at: i,
    }));
    const request = buildSupportModelRequest(turns);
    expect(request.contents.length).toBeLessThanOrEqual(SUPPORT_HISTORY_TURNS);
    expect(request.contents[0].role).toBe('user');
    expect(request.contents.at(-1)).toEqual({ role: 'user', parts: [{ text: 't30' }] });
  });
});

describe('support chat: limits', () => {
  it('refuses an empty, an over-long and an unreadable message without storing anything', async () => {
    const t = await start();
    expect((await t.call('/chat', { message: '   ' })).status).toBe(400);
    expect((await t.call('/chat', { message: 5 })).status).toBe(400);
    expect((await t.call('/chat', { message: 'x'.repeat(SUPPORT_MESSAGE_MAX_CHARS + 1) })).status).toBe(400);
    expect((await t.call('/chat', { message: 'x'.repeat(SUPPORT_MESSAGE_MAX_CHARS) })).status).toBe(200);
    expect((await t.call('/chat', '{"message": "broken')).status).toBe(400);
    expect((await t.call('/chat', { message: 'hi', pad: 'x'.repeat(SUPPORT_MAX_BODY_BYTES) })).status).toBe(413);
    expect(t.records.size).toBe(1);
    expect(t.model).toHaveBeenCalledTimes(1);
  });

  it('answers a body the parser refuses with a fixed text and logs nothing of the request', async () => {
    const t = await start();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/support/chat`;
    for (const headers of [
      { 'Content-Type': 'application/json; charset=evil-marker-1' } as Record<string, string>,
      { 'Content-Type': 'application/json', 'Content-Encoding': 'evil-marker-2' },
    ]) {
      const res = await fetch(base, { method: 'POST', headers, body: '{"message":"hi"}' });
      expect(res.status).toBe(415);
      expect(await res.json()).toEqual({ error: 'That request could not be read.' });
    }
    expect(error).not.toHaveBeenCalled();
    expect(t.records.size).toBe(0);
    error.mockRestore();
  });

  it('an error that is not the parser\'s is logged and answered as a failure, whatever status it carries', async () => {
    const mem = memoryStore();
    mem.store.create = async () => { throw Object.assign(new Error('store said no'), { status: 403 }); };
    const t = await start({ store: mem.store });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await t.call('/chat', { message: 'hi' })).status).toBe(503);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('is mounted before the global JSON parser, so its own limits and body cap come first', () => {
    const source = readFileSync('server.ts', 'utf8');
    const mount = source.indexOf('"/api/support"');
    expect(mount).toBeGreaterThan(-1);
    expect(mount).toBeLessThan(source.indexOf('app.use(express.json());'));
  });

  it('limits messages per address a minute, before the body is read', async () => {
    const t = await start({ perMinute: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1) codes.push((await t.call('/chat', { message: `m${i}` })).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    expect((await t.call('/person', { email: 'a@b.test' })).status).toBe(429);
    expect((await t.call('/chat', '{"broken')).status).toBe(429);
    expect(t.model).toHaveBeenCalledTimes(3);
  });

  it('limits messages per address a day', async () => {
    const t = await start({ perDay: 2 });
    const codes: number[] = [];
    for (let i = 0; i < 4; i += 1) codes.push((await t.call('/chat', { message: `m${i}` })).status);
    expect(codes).toEqual([200, 200, 429, 429]);
  });

  it('limits new conversations per address a day; an open chat can go on', async () => {
    const t = await start({ newPerDay: 2 });
    const first = (await t.call('/chat', { message: 'one' })).json;
    expect((await t.call('/person', { email: 'a@b.test' })).status).toBe(200);
    expect((await t.call('/chat', { message: 'three' })).status).toBe(429);
    expect((await t.call('/person', { email: 'a@b.test' })).status).toBe(429);
    expect(t.records.size).toBe(2);
    expect(t.daily.get(`${new Date().toISOString().slice(0, 10)}:conversations`)).toBe(2);
    expect((await t.call('/chat', { message: 'more', conversationId: first.conversationId, secret: first.secret })).status).toBe(200);
    expect((await t.call('/person', { email: 'a@b.test', conversationId: first.conversationId, secret: first.secret })).status).toBe(200);
  });

  it('the per-address counter forgets the oldest addresses instead of growing without end', () => {
    let t = 0;
    const take = createBoundedCounter(1000, 1, 3, () => t);
    expect([take('a'), take('a'), take('b'), take('c')]).toEqual([true, false, true, true]);
    expect(take('d')).toBe(true); // 'a' is forgotten to make room
    expect(take('b')).toBe(false);
    t = 2000;
    expect(take('b')).toBe(true);
    expect(createBoundedCounter(1000, 0, 3)('x')).toBe(false);
  });

  it('stops a chat at its length limit without another model call', async () => {
    const t = await start();
    const first = (await t.call('/chat', { message: 'm0' })).json;
    const ids = { conversationId: first.conversationId, secret: first.secret };
    for (let i = 1; i < SUPPORT_CHAT_MAX_VISITOR_TURNS; i += 1) {
      expect((await t.call('/chat', { message: `m${i}`, ...ids })).json.full).toBe(false);
    }
    expect(t.model).toHaveBeenCalledTimes(SUPPORT_CHAT_MAX_VISITOR_TURNS);
    const over = await t.call('/chat', { message: 'one more', ...ids });
    expect(over.status).toBe(200);
    expect(over.json).toMatchObject({ full: true, answeredByAi: false, reply: SUPPORT_FULL_REPLY });
    expect(t.model).toHaveBeenCalledTimes(SUPPORT_CHAT_MAX_VISITOR_TURNS);
    expect(t.records.get(first.conversationId)!.turns).toHaveLength(SUPPORT_CHAT_MAX_VISITOR_TURNS * 2);
    // A person can still be asked for.
    expect((await t.call('/person', { email: 'a@b.test', ...ids })).status).toBe(200);
  });

  it('makes no model call beyond the daily ceiling, and still saves the message', async () => {
    const t = await start({ envVars: { SUPPORT_CHAT_DAILY_MODEL_CALLS: '2' } });
    const replies: string[] = [];
    for (let i = 0; i < 4; i += 1) replies.push((await t.call('/chat', { message: `m${i}` })).json.reply);
    expect(t.model).toHaveBeenCalledTimes(2);
    expect(replies.slice(2)).toEqual([SUPPORT_UNAVAILABLE_REPLY, SUPPORT_UNAVAILABLE_REPLY]);
    expect(t.records.size).toBe(4);
  });

  it('a ceiling of 0 means no model call at all', async () => {
    const t = await start({ envVars: { SUPPORT_CHAT_DAILY_MODEL_CALLS: '0' } });
    expect((await t.call('/chat', { message: 'hi' })).json.answeredByAi).toBe(false);
    expect(t.model).not.toHaveBeenCalled();
  });

  it('makes no model call when the ceiling cannot be counted', async () => {
    const mem = memoryStore();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    mem.store.takeDaily = async (_day, what) => {
      calls += 1;
      if (what === 'modelCalls') throw new Error('store down');
      return true;
    };
    const t = await start({ store: mem.store });
    const res = await t.call('/chat', { message: 'hi' });
    expect(res.json).toMatchObject({ answeredByAi: false, reply: SUPPORT_UNAVAILABLE_REPLY });
    expect(t.model).not.toHaveBeenCalled();
    expect(calls).toBe(2);
    warn.mockRestore();
  });

  it('answers with the way to a person when the model fails, is empty, or is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = await start({ model: vi.fn(async () => { throw new Error('upstream key=SECRET'); }) });
    const a = await failing.call('/chat', { message: 'hi' });
    expect(a.json).toMatchObject({ answeredByAi: false, reply: SUPPORT_UNAVAILABLE_REPLY });
    expect(JSON.stringify(a.json)).not.toContain('SECRET');
    await new Promise((resolve) => server!.close(resolve));
    const empty = await start({ model: vi.fn(async () => ({ text: '   ', model: 'm' })) });
    expect((await empty.call('/chat', { message: 'hi' })).json.answeredByAi).toBe(false);
    await new Promise((resolve) => server!.close(resolve));
    const none = await start({ model: null });
    const c = await none.call('/chat', { message: 'hi' });
    expect(c.json).toMatchObject({ answeredByAi: false, reply: SUPPORT_UNAVAILABLE_REPLY });
    expect(SUPPORT_UNAVAILABLE_REPLY).toContain(SUPPORT_EMAIL);
    warn.mockRestore();
  });

  it('cuts an over-long model answer', async () => {
    const t = await start({ model: vi.fn(async () => ({ text: 'y'.repeat(9000), model: 'm' })) });
    expect((await t.call('/chat', { message: 'hi' })).json.reply).toHaveLength(2000);
  });
});

describe('support chat: asking for a person', () => {
  it('marks the conversation for the team with the contact address and note', async () => {
    const t = await start();
    const chat = (await t.call('/chat', { message: 'I need help with billing' })).json;
    const res = await t.call('/person', { conversationId: chat.conversationId, secret: chat.secret, email: 'jane@customer.test', note: 'Please call me' });
    expect(res.status).toBe(200);
    expect(t.records.get(chat.conversationId)).toMatchObject({
      needsHuman: true, contact: { email: 'jane@customer.test' }, humanNote: 'Please call me',
    });
  });

  it('puts a handled chat back among the open ones', async () => {
    const t = await start();
    const chat = (await t.call('/chat', { message: 'hello' })).json;
    await t.call(`/inbox/${chat.conversationId}/handled`, {}, 'staff');
    expect((await t.call('/inbox?open=1', undefined, 'staff')).json.conversations).toHaveLength(0);
    await t.call('/person', { conversationId: chat.conversationId, secret: chat.secret, note: 'still stuck' });
    expect((await t.call('/inbox?open=1', undefined, 'staff')).json.conversations).toMatchObject([{ id: chat.conversationId, needsHuman: true }]);
  });

  it('works without a chat, and refuses a bad address or an empty request', async () => {
    const t = await start();
    expect((await t.call('/person', { email: 'not an address' })).status).toBe(400);
    expect((await t.call('/person', { email: 'a@b.test\r\nBcc: x@y.test' })).status).toBe(400);
    expect((await t.call('/person', {})).status).toBe(400);
    expect(t.records.size).toBe(0);
    const res = await t.call('/person', { email: 'jane@customer.test' });
    expect(res.status).toBe(200);
    expect(t.records.get(res.json.conversationId)).toMatchObject({ needsHuman: true, turns: [] });
    expect(t.model).not.toHaveBeenCalled();
  });
});

describe('support inbox: the Guardentra team only', () => {
  it('is "not found" for visitors, customers, unverified staff addresses and bad tokens', async () => {
    const t = await start();
    const chat = (await t.call('/chat', { message: 'private question' })).json;
    for (const token of [undefined, 'customer', 'staff-unverified', 'forged']) {
      expect((await t.call('/inbox', undefined, token)).status).toBe(404);
      expect((await t.call(`/inbox/${chat.conversationId}`, undefined, token)).status).toBe(404);
      expect((await t.call(`/inbox/${chat.conversationId}/handled`, {}, token)).status).toBe(404);
    }
    expect(t.records.get(chat.conversationId)!.status).toBe('open');
  });

  it('nobody is staff when the list is empty', async () => {
    const t = await start({ envVars: { SUPPORT_STAFF_EMAILS: '' } });
    expect((await t.call('/inbox', undefined, 'staff')).status).toBe(404);
    expect(supportStaffEmails({ SUPPORT_STAFF_EMAILS: ' , nonsense, A@B.test ' } as NodeJS.ProcessEnv)).toEqual(new Set(['a@b.test']));
  });

  it('lets staff list, read and mark a conversation handled, without the secret hash', async () => {
    const t = await start();
    const chat = (await t.call('/chat', { message: 'Where is the invoice?' }, 'customer')).json;
    const list = await t.call('/inbox', undefined, 'staff');
    expect(list.status).toBe(200);
    expect(list.json.conversations).toHaveLength(1);
    expect(list.json.conversations[0]).toMatchObject({
      id: chat.conversationId, channel: 'chat', status: 'open', preview: 'Where is the invoice?', signedInEmail: 'jane@customer.test',
    });
    const detail = await t.call(`/inbox/${chat.conversationId}`, undefined, 'staff');
    expect(detail.json.conversation.turns).toHaveLength(2);
    expect(JSON.stringify([list.json, detail.json])).not.toMatch(/secretHash|[a-f0-9]{64}/);
    expect((await t.call(`/inbox/${chat.conversationId}/handled`, {}, 'staff')).status).toBe(200);
    expect(t.records.get(chat.conversationId)).toMatchObject({ status: 'handled', handledBy: STAFF });
    expect((await t.call(`/inbox/${'c'.repeat(32)}`, undefined, 'staff')).status).toBe(404);
    expect((await t.call('/inbox/not-an-id/handled', {}, 'staff')).status).toBe(404);
  });
});

describe('support inbox: pages, limits and the staff log', () => {
  it('shows older conversations page by page, so that none drops out of view', async () => {
    const t = await start();
    const total = SUPPORT_INBOX_LIMIT * 2 + 5;
    for (let i = 0; i < total; i += 1) {
      // Many share one millisecond: the page position is the time and the id together.
      const at = 1000 + Math.floor(i / 7);
      await t.store.create(i.toString(16).padStart(32, '0'), {
        channel: 'chat', status: i % 2 ? 'handled' : 'open', createdAt: at, updatedAt: at, startedAt: at,
        turns: [{ role: 'visitor', text: `q${i}`, at }], visitorTurns: 1, needsHuman: i === 0, urgency: 'normal',
      });
    }
    const walk = async (query: string) => {
      const seen: any[] = [];
      let after = '';
      for (let page = 0; page < 10; page += 1) {
        const res = await t.call(`/inbox?${query}${after ? `&after=${after}` : ''}`, undefined, 'staff');
        expect(res.status).toBe(200);
        expect(res.json.conversations.length).toBeLessThanOrEqual(SUPPORT_INBOX_LIMIT);
        seen.push(...res.json.conversations);
        after = res.json.nextAfter ?? '';
        if (!after) break;
      }
      return seen;
    };
    const all = await walk('x=1');
    expect(all).toHaveLength(total);
    expect(new Set(all.map((c) => c.id)).size).toBe(total);
    // The oldest record, which wants a person, is reached.
    expect(all.at(-1)).toMatchObject({ id: '0'.padStart(32, '0'), needsHuman: true });
    const open = await walk('open=1');
    expect(open).toHaveLength(Math.ceil(total / 2));
    expect(open.every((c) => c.status === 'open')).toBe(true);
    // A position that is not one of ours is ignored, never passed to the store.
    for (const bad of ['abc', '5', `5_${'g'.repeat(32)}`, '5_../x']) {
      expect((await t.call(`/inbox?after=${encodeURIComponent(bad)}`, undefined, 'staff')).json.conversations[0].id).toBe(all[0].id);
    }
  });

  it('a page without rows still says there is more, so "only open" never ends early', async () => {
    const mem = memoryStore();
    mem.store.list = async (_limit, options) =>
      options?.after ? { rows: [], next: null } : { rows: [], next: { updatedAt: 5, id: 'a'.repeat(32) } };
    const t = await start({ store: mem.store });
    const res = await t.call('/inbox?open=1', undefined, 'staff');
    expect(res.json).toEqual({ conversations: [], nextAfter: `5_${'a'.repeat(32)}` });
    expect((await t.call(`/inbox?open=1&after=${res.json.nextAfter}`, undefined, 'staff')).json).toEqual({ conversations: [] });
  });

  it('limits inbox requests per address before the sign-in is looked at', async () => {
    const verifyCaller = vi.fn(verify);
    const t = await start({ inboxPerMinute: 3, verifyCaller });
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1) codes.push((await t.call('/inbox', undefined, 'forged')).status);
    expect(codes).toEqual([404, 404, 404, 429, 429]);
    expect(verifyCaller).toHaveBeenCalledTimes(3);
    // The chat has its own count.
    expect((await t.call('/chat', { message: 'hi' })).status).toBe(200);
  });

  it('writes one log line per staff read or change, with who and which record but no content', async () => {
    const t = await start();
    const chat = (await t.call('/chat', { message: 'a very private question' }, 'customer')).json;
    await t.call('/inbox', undefined, 'customer');
    expect(t.logLines).toEqual([]);
    await t.call('/inbox', undefined, 'staff');
    await t.call(`/inbox/${chat.conversationId}`, undefined, 'staff');
    await t.call(`/inbox/${chat.conversationId}/handled`, {}, 'staff');
    expect(t.logLines.map((line) => JSON.parse(line))).toEqual([
      { event: 'support_inbox', action: 'list', staff: STAFF },
      { event: 'support_inbox', action: 'read', staff: STAFF, id: chat.conversationId },
      { event: 'support_inbox', action: 'handled', staff: STAFF, id: chat.conversationId },
    ]);
    expect(t.logLines.join('')).not.toMatch(/private question|jane@customer/);
  });
});

describe('saveSupportNote: call notes from the phone assistant', () => {
  it('stores a capped note under an id made from the call id, and shows it in the inbox', async () => {
    const t = await start();
    const id = await saveSupportNote(t.store, {
      channel: 'phone',
      externalId: 'call-123',
      startedAt: 1_800_000_000_000,
      durationSeconds: 312.4,
      summary: 'Caller asked about the Business plan.\u0000',
      transcript: Array.from({ length: SUPPORT_NOTE_MAX_TURNS + 50 }, (_, i) => ({
        role: i % 2 ? ('assistant' as const) : ('caller' as const), text: i === 0 ? 'z'.repeat(5000) : `line ${i}`,
      })),
      contact: { name: 'Jane', company: 'Customer Inc', email: 'bad address', phone: '+1 555 0100' },
      urgency: 'urgent',
    }, () => 1_800_000_500_000);
    expect(id).toBe(supportNoteId('phone', 'call-123'));
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    const record = t.records.get(id)!;
    expect(record).toMatchObject({
      channel: 'phone', status: 'open', needsHuman: true, urgency: 'urgent', durationSeconds: 312,
      summary: 'Caller asked about the Business plan.', externalId: 'call-123',
      contact: { name: 'Jane', company: 'Customer Inc', phone: '+1 555 0100' },
    });
    expect(record.contact).not.toHaveProperty('email');
    expect(record.turns).toHaveLength(SUPPORT_NOTE_MAX_TURNS);
    expect(record.turns[0].text).toHaveLength(2000);
    expect(record.secretHash).toBeUndefined();
    // The same call again overwrites; it does not add a second record.
    await saveSupportNote(t.store, { channel: 'phone', externalId: 'call-123', startedAt: 1, summary: 'Updated' });
    expect(t.records.size).toBe(1);
    const list = await t.call('/inbox', undefined, 'staff');
    expect(list.json.conversations[0]).toMatchObject({ channel: 'phone', preview: 'Updated', needsHuman: false });
    // A call note has no secret, so the chat paths cannot reach it.
    expect((await t.call('/chat', { message: 'x', conversationId: id, secret: 'a'.repeat(48) })).status).toBe(404);
  });

  it('keeps a transcript under the size one stored record may have, also with long non-Latin text', async () => {
    const { store, records } = memoryStore();
    const id = await saveSupportNote(store, {
      channel: 'phone', externalId: 'call-big', startedAt: 1, summary: 's',
      transcript: Array.from({ length: SUPPORT_NOTE_MAX_TURNS }, () => ({ role: 'caller' as const, text: '語'.repeat(2000) })),
    });
    const turns = records.get(id)!.turns;
    const bytes = turns.reduce((sum, turn) => sum + Buffer.byteLength(turn.text, 'utf8'), 0);
    expect(turns.length).toBeGreaterThan(50);
    expect(bytes).toBeLessThanOrEqual(SUPPORT_NOTE_TRANSCRIPT_MAX_BYTES);
    expect(Buffer.byteLength(JSON.stringify(records.get(id)), 'utf8')).toBeLessThan(900_000);
  });

  it('refuses a note without a call id or a summary', async () => {
    const { store } = memoryStore();
    await expect(saveSupportNote(store, { channel: 'phone', externalId: ' ', startedAt: 1, summary: 's' })).rejects.toThrow(/externalId/);
    await expect(saveSupportNote(store, { channel: 'phone', externalId: 'c', startedAt: 1, summary: '' })).rejects.toThrow(/summary/);
    await expect(saveSupportNote(store, { channel: 'chat' as 'phone', externalId: 'c', startedAt: 1, summary: 's' })).rejects.toThrow(/channel/);
  });
});
