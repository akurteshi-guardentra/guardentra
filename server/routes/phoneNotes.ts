import { createHmac, timingSafeEqual } from 'crypto';
import express, { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import { createRateLimiter } from '../middleware/rateLimit';
import { clientErrorRateKey } from './clientErrors';
import { saveSupportNote, type SupportContact, type SupportNoteInput, type SupportStore } from '../lib/supportNotes';

/**
 * /api/phone-notes (#547): the AI phone assistant's notes of a support call.
 *
 * The phone service (Retell AI) answers the call. When its analysis of a
 * finished call is ready it pushes one signed message here, and the summary and
 * the transcript are stored through saveSupportNote, so they show in the team's
 * support inbox next to the chats (#531). No audio comes here and none is
 * fetched: recording links in a push are ignored.
 *
 * The sender has no account, so, like the payment webhook, this router is
 * mounted BEFORE the global JSON parser: the signature is checked over the raw
 * body, and nothing is parsed or stored before it fits. This file reads no
 * workspace collection and writes only through saveSupportNote.
 *
 * Everything answers 404 unless SUPPORT_PHONE_ENABLED is "true" AND a signing
 * key is set.
 */
export const PHONE_NOTES_MAX_BODY_BYTES = 1024 * 1024;
/** Older or newer than this against our clock: refused (replay protection, as the service documents). */
export const PHONE_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;
export const PHONE_NOTES_PER_MINUTE = 120;
export const PHONE_NO_SUMMARY = 'Phone call without a summary. See the transcript.';
export const PHONE_NO_WORDS = 'Phone call with no words from the caller.';

export function supportPhoneEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SUPPORT_PHONE_ENABLED || '').trim().toLowerCase() === 'true';
}

function signingKey(env: NodeJS.ProcessEnv): string {
  return String(env.RETELL_WEBHOOK_KEY || '').trim();
}

/** Agents whose calls are accepted. Empty: any agent of the account that holds the key. */
function allowedAgents(env: NodeJS.ProcessEnv): string[] {
  return String(env.RETELL_AGENT_IDS || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

const SIGNATURE_RE = /^v=(\d{10,16}),d=([a-f0-9]{64})$/;

/** The header value the phone service sends for `rawBody` at `timestamp` (epoch ms). */
export function signPhoneNote(rawBody: Buffer | string, key: string, timestamp: number): string {
  const digest = createHmac('sha256', key)
    .update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8'))
    .update(String(timestamp))
    .digest('hex');
  return `v=${timestamp},d=${digest}`;
}

/**
 * X-Retell-Signature is "v=<epoch ms>,d=<hex>", where the digest is
 * HMAC-SHA256 over the raw body followed by the timestamp, keyed with the
 * account's webhook key.
 */
export function phoneSignatureValid(rawBody: Buffer, header: unknown, key: string, now: number): boolean {
  if (!key || typeof header !== 'string') return false;
  const match = SIGNATURE_RE.exec(header.trim());
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > PHONE_SIGNATURE_TOLERANCE_MS) return false;
  const expected = Buffer.from(signPhoneNote(rawBody, key, timestamp).split(',d=')[1], 'hex');
  const given = Buffer.from(match[2], 'hex');
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
const yes = (value: unknown): boolean => value === true || (typeof value === 'string' && value.trim().toLowerCase() === 'true');
const no = (value: unknown): boolean => value === false || (typeof value === 'string' && value.trim().toLowerCase() === 'false');

/**
 * One analysed call as the note the inbox stores, or null when the push is not
 * a usable call. Only what the team needs is taken; everything else in the push
 * (recording links, costs, the service's own ids) is left behind.
 */
export function phoneNoteFromCall(call: unknown): SupportNoteInput | null {
  const data = record(call);
  const callId = text(data.call_id).trim();
  if (!callId) return null;
  const analysis = record(data.call_analysis);
  const custom = record(analysis.custom_analysis_data);

  const startedAt = positive(data.start_timestamp);
  const endedAt = positive(data.end_timestamp);
  const durationMs = positive(data.duration_ms) ?? (startedAt && endedAt && endedAt > startedAt ? endedAt - startedAt : undefined);

  const spoken = Array.isArray(data.transcript_object) ? data.transcript_object : [];
  const transcript: NonNullable<SupportNoteInput['transcript']> = [];
  for (const entry of spoken) {
    const turn = record(entry);
    const words = text(turn.content).trim();
    if (!words) continue;
    transcript.push({ role: turn.role === 'agent' ? 'assistant' : 'caller', text: words, ...(startedAt ? { at: startedAt } : {}) });
  }
  // A push without the spoken turns still has the transcript as one text.
  const flat = text(data.transcript).trim();
  if (!transcript.length && flat) transcript.push({ role: 'caller', text: flat, ...(startedAt ? { at: startedAt } : {}) });

  const callerSpoke = transcript.some((turn) => turn.role === 'caller');
  const summary = text(analysis.call_summary).trim() || (callerSpoke ? PHONE_NO_SUMMARY : PHONE_NO_WORDS);

  const contact: SupportContact = {};
  const name = text(custom.caller_name).trim();
  const company = text(custom.caller_company).trim();
  const email = text(custom.caller_email).trim();
  const phone = text(data.from_number).trim();
  if (name) contact.name = name;
  if (company) contact.company = company;
  if (email) contact.email = email;
  if (phone) contact.phone = phone;

  const urgent = yes(custom.urgent);
  return {
    channel: 'phone',
    externalId: callId,
    startedAt: startedAt ?? 0,
    ...(durationMs !== undefined ? { durationSeconds: durationMs / 1000 } : {}),
    summary,
    transcript,
    ...(Object.keys(contact).length ? { contact } : {}),
    urgency: urgent ? 'urgent' : 'normal',
    // A call the caller actually spoke in is for a person unless the analysis says it is not.
    needsHuman: urgent || (callerSpoke && !no(custom.needs_follow_up)),
  };
}

export interface PhoneNotesDeps {
  store: SupportStore;
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
}

export function createPhoneNotesRouter(deps: PhoneNotesDeps) {
  const router = Router();
  const env = deps.env ?? (() => process.env);
  const now = deps.now ?? Date.now;
  const notFound = (res: Response) => res.status(404).json({ error: 'Not found' });

  router.use((_req, res, next) => {
    if (!supportPhoneEnabled(env()) || !signingKey(env())) {
      notFound(res);
      return;
    }
    next();
  });

  router.use(
    createRateLimiter({
      windowMs: 60_000,
      max: PHONE_NOTES_PER_MINUTE,
      keyFn: (req: Request) => `phone-notes:${clientErrorRateKey(req.ip)}`,
    }),
  );

  router.post(
    '/retell',
    express.raw({ type: () => true, limit: PHONE_NOTES_MAX_BODY_BYTES }),
    async (req: Request, res: Response) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!phoneSignatureValid(raw, req.get('x-retell-signature'), signingKey(env()), now())) {
        res.status(401).json({ error: 'Signature check failed' });
        return;
      }
      let message: Record<string, unknown>;
      try {
        message = record(JSON.parse(raw.toString('utf8')));
      } catch {
        res.status(400).json({ error: 'Not JSON' });
        return;
      }
      // Only the analysed call carries the summary. Start and end pushes are acknowledged and dropped.
      if (message.event !== 'call_analyzed') {
        res.status(204).end();
        return;
      }
      const agents = allowedAgents(env());
      if (agents.length && !agents.includes(text(record(message.call).agent_id))) {
        res.status(204).end();
        return;
      }
      const note = phoneNoteFromCall(message.call);
      if (!note) {
        res.status(204).end();
        return;
      }
      try {
        await saveSupportNote(deps.store, note, now);
      } catch (err) {
        // 500 makes the service push again (it retries a few times); the call id keeps repeats from duplicating.
        console.error('[phone-notes] a call note could not be stored', err instanceof Error ? err.message : err);
        res.status(500).json({ error: 'Not stored' });
        return;
      }
      console.log(`[phone-notes] stored a call note (${note.urgency})`);
      res.status(204).end();
    },
  );

  const onError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const tooLarge = (err as { type?: string })?.type === 'entity.too.large';
    res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'Too large' : 'Bad request' });
  };
  router.use(onError);

  return router;
}
