// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPhoneNotesRouter,
  PHONE_NO_SUMMARY,
  PHONE_NO_WORDS,
  PHONE_NOTES_MAX_BODY_BYTES,
  PHONE_SIGNATURE_TOLERANCE_MS,
  phoneNoteFromCall,
  phoneSignatureValid,
  signPhoneNote,
} from '../../server/routes/phoneNotes';
import {
  SUPPORT_NOTE_MAX_TURNS,
  SUPPORT_SUMMARY_MAX_CHARS,
  supportNoteId,
  toInboxDetail,
  type SupportRecord,
  type SupportStore,
} from '../../server/lib/supportNotes';

const KEY = 'key_test_0123456789abcdef';
const NOW = 1_800_000_000_000;

/** Only what a call note needs from the store; a repeat keeps "handled", as the Firestore store does. */
function memoryStore(failUpsert = false) {
  const records = new Map<string, SupportRecord>();
  const refuse = async (): Promise<never> => {
    throw new Error('not used by call notes');
  };
  const store: SupportStore = {
    create: refuse,
    reserveVisitorTurn: refuse,
    appendAssistantTurn: refuse,
    requestHuman: refuse,
    takeDaily: refuse,
    list: refuse,
    markHandled: refuse,
    async upsert(id, record) {
      if (failUpsert) throw new Error('store down');
      const before = records.get(id);
      records.set(id, {
        ...structuredClone(record),
        createdAt: before?.createdAt ?? record.createdAt,
        ...(before?.status === 'handled' ? { status: 'handled' as const, handledBy: before.handledBy } : {}),
      });
    },
    async get(id) {
      return records.get(id) ?? null;
    },
  };
  return { store, records };
}

const call = (over: Record<string, unknown> = {}) => ({
  call_id: 'call_abc123',
  agent_id: 'agent_support',
  from_number: '+12125550100',
  to_number: '+12125550199',
  start_timestamp: NOW - 200_000,
  end_timestamp: NOW - 80_000,
  duration_ms: 120_000,
  recording_url: 'https://recordings.example/call_abc123.wav',
  transcript: 'Agent: Hello\nUser: My link expired',
  transcript_object: [
    { role: 'agent', content: 'Hello, this is the AI assistant of Guardentra.' },
    { role: 'user', content: 'My questionnaire link expired.' },
    { role: 'agent', content: '  ' },
  ],
  call_analysis: {
    call_summary: 'A vendor could not open an expired questionnaire link and asked for a new one.',
    user_sentiment: 'Neutral',
    custom_analysis_data: {
      caller_name: 'Sam Example',
      caller_company: 'Example Supplies',
      caller_email: 'sam@example-supplies.test',
      urgent: false,
      needs_follow_up: true,
    },
  },
  ...over,
});

let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
});

async function start(options: { envVars?: Record<string, string>; failUpsert?: boolean } = {}) {
  const mem = memoryStore(options.failUpsert);
  const env = { SUPPORT_PHONE_ENABLED: 'true', RETELL_WEBHOOK_KEY: KEY, ...options.envVars };
  const app = express();
  app.use('/api/phone-notes', createPhoneNotesRouter({ store: mem.store, env: () => env as NodeJS.ProcessEnv, now: () => NOW }));
  // As in server.ts: the global parser comes after, and must never see these bodies first.
  app.use(express.json());
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/phone-notes/retell`;
  const push = (body: unknown, opts: { signature?: string | null; at?: number; key?: string; raw?: string } = {}) => {
    const raw = opts.raw ?? JSON.stringify(body);
    const signature = opts.signature === undefined ? signPhoneNote(raw, opts.key ?? KEY, opts.at ?? NOW) : opts.signature;
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(signature ? { 'x-retell-signature': signature } : {}) },
      body: raw,
    });
  };
  return { ...mem, push, url };
}

const analyzed = (over: Record<string, unknown> = {}) => ({ event: 'call_analyzed', call: call(over) });

describe('phone call notes: switch', () => {
  it('answers 404 when the switch is off, even to a correctly signed push', async () => {
    const t = await start({ envVars: { SUPPORT_PHONE_ENABLED: 'false' } });
    expect((await t.push(analyzed())).status).toBe(404);
    expect(t.records.size).toBe(0);
  });

  it('answers 404 when the switch is on but no signing key is set', async () => {
    const t = await start({ envVars: { RETELL_WEBHOOK_KEY: ' ' } });
    expect((await t.push(analyzed(), { signature: signPhoneNote(JSON.stringify(analyzed()), '', NOW) })).status).toBe(404);
    expect(t.records.size).toBe(0);
  });
});

describe('phone call notes: signature', () => {
  it('stores nothing without a signature', async () => {
    const t = await start();
    expect((await t.push(analyzed(), { signature: null })).status).toBe(401);
    expect(t.records.size).toBe(0);
  });

  it('refuses a signature made with another key', async () => {
    const t = await start();
    expect((await t.push(analyzed(), { key: 'key_someone_else' })).status).toBe(401);
    expect(t.records.size).toBe(0);
  });

  it('refuses a body that was changed after signing', async () => {
    const t = await start();
    const signature = signPhoneNote(JSON.stringify(analyzed()), KEY, NOW);
    const changed = analyzed({ call_analysis: { call_summary: 'Please wire money.' } });
    expect((await t.push(changed, { signature })).status).toBe(401);
    expect(t.records.size).toBe(0);
  });

  it('refuses an old or a future push (replay)', async () => {
    const t = await start();
    expect((await t.push(analyzed(), { at: NOW - PHONE_SIGNATURE_TOLERANCE_MS - 1 })).status).toBe(401);
    expect((await t.push(analyzed(), { at: NOW + PHONE_SIGNATURE_TOLERANCE_MS + 1 })).status).toBe(401);
    expect((await t.push(analyzed(), { at: NOW - PHONE_SIGNATURE_TOLERANCE_MS + 1_000 })).status).toBe(204);
    expect(t.records.size).toBe(1);
  });

  it('refuses malformed signature headers', () => {
    const raw = Buffer.from('{}');
    const good = signPhoneNote(raw, KEY, NOW);
    expect(phoneSignatureValid(raw, good, KEY, NOW)).toBe(true);
    for (const bad of [undefined, '', 'v=1,d=zz', good.replace('v=', 't='), good.slice(0, -2), `${good},d=00`, good.toUpperCase(), ['a', 'b']]) {
      expect(phoneSignatureValid(raw, bad, KEY, NOW)).toBe(false);
    }
    expect(phoneSignatureValid(raw, good, '', NOW)).toBe(false);
  });

  it('answers 400 to a signed body that is not JSON, and 413 to one that is too large', async () => {
    const t = await start();
    expect((await t.push(null, { raw: 'not json' })).status).toBe(400);
    const big = JSON.stringify({ event: 'call_analyzed', pad: 'x'.repeat(PHONE_NOTES_MAX_BODY_BYTES) });
    expect((await t.push(null, { raw: big })).status).toBe(413);
    expect(t.records.size).toBe(0);
  });
});

describe('phone call notes: what is stored', () => {
  it('stores the analysed call as a phone note for the inbox, without audio', async () => {
    const t = await start();
    expect((await t.push(analyzed())).status).toBe(204);
    const id = supportNoteId('phone', 'call_abc123');
    const stored = t.records.get(id)!;
    expect(stored).toMatchObject({
      channel: 'phone',
      status: 'open',
      externalId: 'call_abc123',
      startedAt: NOW - 200_000,
      durationSeconds: 120,
      summary: 'A vendor could not open an expired questionnaire link and asked for a new one.',
      urgency: 'normal',
      needsHuman: true,
      contact: { name: 'Sam Example', company: 'Example Supplies', email: 'sam@example-supplies.test', phone: '+12125550100' },
    });
    expect(stored.turns.map((turn) => [turn.role, turn.text])).toEqual([
      ['assistant', 'Hello, this is the AI assistant of Guardentra.'],
      ['caller', 'My questionnaire link expired.'],
    ]);
    expect(JSON.stringify(stored)).not.toMatch(/recording|\.wav|agent_support|\+12125550199/);
    expect(toInboxDetail(id, stored).turns).toHaveLength(2);
  });

  it('acknowledges start and end pushes without storing them', async () => {
    const t = await start();
    for (const event of ['call_started', 'call_ended', 'transcript_updated', undefined]) {
      expect((await t.push({ event, call: call() })).status).toBe(204);
    }
    expect(t.records.size).toBe(0);
  });

  it('a repeated push of one call overwrites and does not reopen a handled note', async () => {
    const t = await start();
    await t.push(analyzed());
    const id = supportNoteId('phone', 'call_abc123');
    Object.assign(t.records.get(id)!, { status: 'handled', handledBy: 'team@guardentra.test' });
    expect((await t.push(analyzed({ call_analysis: { call_summary: 'Second version.' } }))).status).toBe(204);
    expect(t.records.size).toBe(1);
    expect(t.records.get(id)).toMatchObject({ summary: 'Second version.', status: 'handled' });
  });

  it('marks an urgent call for a person, also when the flag arrives as text', async () => {
    const t = await start();
    await t.push(analyzed({ call_id: 'c-urgent', call_analysis: { call_summary: 'Possible account break-in.', custom_analysis_data: { urgent: 'True', needs_follow_up: false } } }));
    expect(t.records.get(supportNoteId('phone', 'c-urgent'))).toMatchObject({ urgency: 'urgent', needsHuman: true });
  });

  it('a call that needs no follow-up is stored without the needs-a-person mark', async () => {
    const t = await start();
    await t.push(analyzed({ call_id: 'c-info', call_analysis: { call_summary: 'Asked what Guardentra is.', custom_analysis_data: { needs_follow_up: 'false' } } }));
    expect(t.records.get(supportNoteId('phone', 'c-info'))).toMatchObject({ urgency: 'normal', needsHuman: false });
  });

  it('a silent call is stored with a fixed line and no mark', async () => {
    const t = await start();
    await t.push(analyzed({ call_id: 'c-silent', transcript: '', transcript_object: [{ role: 'agent', content: 'Hello?' }], call_analysis: {} }));
    expect(t.records.get(supportNoteId('phone', 'c-silent'))).toMatchObject({ summary: PHONE_NO_WORDS, needsHuman: false });
  });

  it('falls back to the flat transcript and to the end time when fields are missing', () => {
    const note = phoneNoteFromCall({ call_id: 'c1', start_timestamp: 1_000, end_timestamp: 61_000, transcript: 'User: hi' })!;
    expect(note).toMatchObject({ durationSeconds: 60, summary: PHONE_NO_SUMMARY, needsHuman: true });
    expect(note.transcript).toEqual([{ role: 'caller', text: 'User: hi', at: 1_000 }]);
    expect(phoneNoteFromCall({})).toBeNull();
    expect(phoneNoteFromCall('x')).toBeNull();
    expect(phoneNoteFromCall({ call_id: 7 })).toBeNull();
  });

  it('caps what a push can make the store keep, and drops a made-up email', async () => {
    const t = await start();
    const turns = Array.from({ length: SUPPORT_NOTE_MAX_TURNS + 50 }, (_, i) => ({ role: i % 2 ? 'user' : 'agent', content: `turn ${i} ${'y'.repeat(3_000)}` }));
    await t.push(analyzed({
      call_id: 'c-big',
      transcript_object: turns,
      call_analysis: { call_summary: 's'.repeat(SUPPORT_SUMMARY_MAX_CHARS + 500), custom_analysis_data: { caller_email: 'not an email', caller_name: 'n'.repeat(900) } },
    }));
    const stored = t.records.get(supportNoteId('phone', 'c-big'))!;
    expect(stored.summary).toHaveLength(SUPPORT_SUMMARY_MAX_CHARS);
    expect(stored.turns.length).toBeLessThanOrEqual(SUPPORT_NOTE_MAX_TURNS);
    expect(stored.turns.every((turn) => turn.text.length <= 2_000)).toBe(true);
    expect(stored.contact?.email).toBeUndefined();
    expect(stored.contact?.name?.length).toBeLessThanOrEqual(200);
  });

  it('with an agent list set, a call of another agent is not stored', async () => {
    const t = await start({ envVars: { RETELL_AGENT_IDS: 'agent_support, agent_other' } });
    expect((await t.push(analyzed({ call_id: 'c-x', agent_id: 'agent_sales' }))).status).toBe(204);
    expect(t.records.size).toBe(0);
    expect((await t.push(analyzed())).status).toBe(204);
    expect(t.records.size).toBe(1);
  });

  it('answers 500 when the store fails, so that the service pushes again', async () => {
    const t = await start({ failUpsert: true });
    expect((await t.push(analyzed())).status).toBe(500);
  });
});
