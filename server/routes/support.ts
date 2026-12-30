import express, { Router, type ErrorRequestHandler, type NextFunction, type Request, type Response } from 'express';
import { getAuth } from 'firebase-admin/auth';
import { createRateLimiter } from '../middleware/rateLimit';
import { ensureAdmin } from '../middleware/requireFirebaseAuth';
import { clientErrorRateKey } from './clientErrors';
import {
  buildSupportModelRequest,
  cleanReply,
  SUPPORT_FULL_REPLY,
  SUPPORT_PROMPT_VERSION,
  SUPPORT_UNAVAILABLE_REPLY,
  type SupportModel,
} from '../lib/supportAssistant';
import {
  cleanEmail,
  cleanText,
  hashSecret,
  newConversationId,
  newConversationSecret,
  SUPPORT_CHAT_MAX_VISITOR_TURNS,
  SUPPORT_MESSAGE_MAX_CHARS,
  toInboxDetail,
  toInboxItem,
  type SupportRecord,
  type SupportStore,
  type SupportTurn,
} from '../lib/supportNotes';

/**
 * /api/support (#531): the AI support chat for visitors and customers, and the
 * Guardentra team's inbox of saved conversations.
 *
 * The chat paths are open on purpose (a visitor has no account), so, like
 * /api/client-errors, this router is mounted BEFORE the global JSON parser:
 * the per-address limits run before any body is read and the body is capped.
 * A model call is made only from the fixed product text and the conversation's
 * own messages; this file reads no workspace collection at all.
 *
 * Everything answers 404 while SUPPORT_CHAT_ENABLED is not "true".
 */
export const SUPPORT_MAX_BODY_BYTES = 8 * 1024;
export const SUPPORT_PER_MINUTE = 8;
export const SUPPORT_PER_DAY = 80;
export const DEFAULT_SUPPORT_DAILY_MODEL_CALLS = 500;
/** New conversations a day, all visitors together: bounds what strangers can make the store keep. */
export const SUPPORT_DAILY_NEW_CONVERSATIONS = 2_000;
export const SUPPORT_INBOX_LIMIT = 100;
export const SUPPORT_BUSY_MESSAGE = 'Support chat is busy right now. Please write to us by email instead.';

export function supportChatEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SUPPORT_CHAT_ENABLED || '').trim().toLowerCase() === 'true';
}

export function supportDailyModelCalls(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.SUPPORT_CHAT_DAILY_MODEL_CALLS);
  return Number.isInteger(n) && n >= 0 && n <= 100_000 ? n : DEFAULT_SUPPORT_DAILY_MODEL_CALLS;
}

/** Lower-cased addresses from SUPPORT_STAFF_EMAILS. Empty means nobody can read the inbox. */
export function supportStaffEmails(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    String(env.SUPPORT_STAFF_EMAILS || '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.includes('@')),
  );
}

export interface VerifiedCaller {
  uid: string;
  email?: string;
  emailVerified: boolean;
}
export type VerifyCaller = (bearerToken: string) => Promise<VerifiedCaller | null>;

export const liveVerifyCaller: VerifyCaller = async (token) => {
  try {
    ensureAdmin();
    const decoded = await getAuth().verifyIdToken(token);
    return {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : undefined,
      emailVerified: decoded.email_verified === true,
    };
  } catch {
    return null;
  }
};

export interface SupportRouterDeps {
  store: SupportStore;
  /** null: no model in this environment; the chat still saves and offers a person. */
  model: SupportModel | null;
  verifyCaller: VerifyCaller;
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
  perMinute?: number;
  perDay?: number;
}

const ID_RE = /^[a-f0-9]{32}$/;
const SECRET_RE = /^[a-f0-9]{48}$/;

function bearer(req: Request): string {
  const header = req.headers.authorization;
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

export function createSupportRouter(deps: SupportRouterDeps) {
  const router = Router();
  const env = deps.env ?? (() => process.env);
  const now = deps.now ?? Date.now;
  const notFound = (res: Response) => res.status(404).json({ error: 'Not found' });

  router.use((_req, res, next) => {
    if (!supportChatEnabled(env())) {
      notFound(res);
      return;
    }
    next();
  });

  const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
  /** False when the day's ceiling is reached, and also when it cannot be counted. */
  async function takeDaily(at: number, what: 'modelCalls' | 'conversations', max: number): Promise<boolean> {
    try {
      return await deps.store.takeDaily(dayOf(at), what, max);
    } catch (err) {
      console.warn(`[support] daily ceiling "${what}" could not be counted`, err instanceof Error ? err.message : err);
      return false;
    }
  }

  /** A signed-in caller, or null. A bad or missing token is simply a visitor. */
  async function callerOf(req: Request): Promise<VerifiedCaller | null> {
    const token = bearer(req);
    return token ? deps.verifyCaller(token) : null;
  }

  // ---- The chat: open, limited per address before the body is read. ----
  const chat = Router();
  const addressKey = (req: Request) => clientErrorRateKey(req.ip).replace('client-error:', 'support:');
  const tooMany = `Too many messages. Please wait a little, or use "Talk to a person".`;
  chat.use(createRateLimiter({ windowMs: 60_000, max: deps.perMinute ?? SUPPORT_PER_MINUTE, keyFn: addressKey, errorMessage: tooMany }));
  chat.use(createRateLimiter({ windowMs: 86_400_000, max: deps.perDay ?? SUPPORT_PER_DAY, keyFn: addressKey, errorMessage: tooMany }));
  chat.use(express.json({ limit: SUPPORT_MAX_BODY_BYTES, type: 'application/json' }));

  chat.post('/chat', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const raw = typeof body.message === 'string' ? body.message : '';
      const message = cleanText(raw, SUPPORT_MESSAGE_MAX_CHARS);
      if (!message || raw.trim().length > SUPPORT_MESSAGE_MAX_CHARS) {
        res.status(400).json({ error: `Write a message of at most ${SUPPORT_MESSAGE_MAX_CHARS} characters.` });
        return;
      }
      const at = now();
      const visitorTurn: SupportTurn = { role: 'visitor', text: message, at };
      let id = typeof body.conversationId === 'string' ? body.conversationId : '';
      let secret = typeof body.secret === 'string' ? body.secret : '';
      let created = false;
      let turns: SupportTurn[];

      if (id || secret) {
        if (!ID_RE.test(id) || !SECRET_RE.test(secret)) {
          notFound(res);
          return;
        }
        const reserved = await deps.store.reserveVisitorTurn(id, secret, visitorTurn, SUPPORT_CHAT_MAX_VISITOR_TURNS);
        if (reserved.ok === false) {
          if (reserved.reason === 'full') {
            res.json({ conversationId: id, reply: SUPPORT_FULL_REPLY, answeredByAi: false, full: true });
            return;
          }
          notFound(res);
          return;
        }
        turns = reserved.turns;
      } else {
        if (!(await takeDaily(at, 'conversations', SUPPORT_DAILY_NEW_CONVERSATIONS))) {
          res.status(503).json({ error: SUPPORT_BUSY_MESSAGE });
          return;
        }
        const caller = await callerOf(req);
        id = newConversationId();
        secret = newConversationSecret();
        created = true;
        turns = [visitorTurn];
        const record: SupportRecord = {
          channel: 'chat',
          status: 'open',
          createdAt: at,
          updatedAt: at,
          startedAt: at,
          turns,
          visitorTurns: 1,
          needsHuman: false,
          urgency: 'normal',
          secretHash: hashSecret(secret),
          ...(caller ? { signedIn: { uid: caller.uid, ...(caller.email ? { email: caller.email } : {}) } } : {}),
        };
        await deps.store.create(id, record);
      }

      let reply = SUPPORT_UNAVAILABLE_REPLY;
      let answeredByAi = false;
      let modelName: string | undefined;
      if (deps.model) {
        // Without a count there is no ceiling, so no model call.
        if (await takeDaily(at, 'modelCalls', supportDailyModelCalls(env()))) {
          try {
            const result = await deps.model(buildSupportModelRequest(turns));
            const text = cleanReply(result.text);
            if (text) {
              reply = text;
              answeredByAi = true;
              modelName = result.model;
            }
          } catch (err) {
            console.warn('[support] model call failed', err instanceof Error ? err.message : err);
          }
        }
      }
      await deps.store.appendAssistantTurn(
        id,
        { role: 'assistant', text: reply, at: now() },
        answeredByAi ? { model: modelName, promptVersion: SUPPORT_PROMPT_VERSION } : {},
      );
      res.json({
        conversationId: id,
        ...(created ? { secret } : {}),
        reply,
        answeredByAi,
        full: false,
      });
    } catch (err) {
      next(err);
    }
  });

  chat.post('/person', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const id = typeof body.conversationId === 'string' ? body.conversationId : '';
      const secret = typeof body.secret === 'string' ? body.secret : '';
      const email = cleanEmail(body.email);
      const note = cleanText(body.note, SUPPORT_MESSAGE_MAX_CHARS);
      if (typeof body.email === 'string' && body.email.trim() && !email) {
        res.status(400).json({ error: 'That email address does not look right.' });
        return;
      }
      const at = now();
      if (id || secret) {
        if (!ID_RE.test(id) || !SECRET_RE.test(secret)) {
          notFound(res);
          return;
        }
        const ok = await deps.store.requestHuman(id, secret, { email: email || undefined, note: note || undefined, at });
        if (!ok) {
          notFound(res);
          return;
        }
        res.json({ conversationId: id, saved: true });
        return;
      }
      // No chat yet: the request for a person is itself the conversation.
      if (!email && !note) {
        res.status(400).json({ error: 'Leave an email address or a note.' });
        return;
      }
      if (!(await takeDaily(at, 'conversations', SUPPORT_DAILY_NEW_CONVERSATIONS))) {
        res.status(503).json({ error: SUPPORT_BUSY_MESSAGE });
        return;
      }
      const caller = await callerOf(req);
      const newId = newConversationId();
      const newSecret = newConversationSecret();
      await deps.store.create(newId, {
        channel: 'chat',
        status: 'open',
        createdAt: at,
        updatedAt: at,
        startedAt: at,
        turns: [],
        visitorTurns: 0,
        needsHuman: true,
        urgency: 'normal',
        secretHash: hashSecret(newSecret),
        ...(email ? { contact: { email } } : {}),
        ...(note ? { humanNote: note } : {}),
        ...(caller ? { signedIn: { uid: caller.uid, ...(caller.email ? { email: caller.email } : {}) } } : {}),
      });
      res.json({ conversationId: newId, secret: newSecret, saved: true });
    } catch (err) {
      next(err);
    }
  });

  // ---- The team's inbox: verified staff only, 404 for everyone else. ----
  const inbox = Router();
  inbox.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      const caller = await callerOf(req);
      const email = caller?.email?.trim().toLowerCase() || '';
      if (!caller || !caller.emailVerified || !email || !supportStaffEmails(env()).has(email)) {
        notFound(res);
        return;
      }
      (req as Request & { supportStaff?: string }).supportStaff = email;
      next();
    } catch (err) {
      next(err);
    }
  });
  inbox.use(createRateLimiter({
    windowMs: 60_000,
    max: 120,
    keyFn: (req) => `support-staff:${(req as Request & { supportStaff?: string }).supportStaff || ''}`,
  }));
  inbox.get('/', async (_req, res, next) => {
    try {
      const rows = await deps.store.list(SUPPORT_INBOX_LIMIT);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ conversations: rows.map((row) => toInboxItem(row.id, row.record)) });
    } catch (err) {
      next(err);
    }
  });
  inbox.get('/:id', async (req, res, next) => {
    try {
      const id = String(req.params.id || '');
      const record = ID_RE.test(id) ? await deps.store.get(id) : null;
      if (!record) {
        notFound(res);
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ conversation: toInboxDetail(id, record) });
    } catch (err) {
      next(err);
    }
  });
  inbox.post('/:id/handled', async (req, res, next) => {
    try {
      const id = String(req.params.id || '');
      const staff = (req as Request & { supportStaff?: string }).supportStaff || '';
      const ok = ID_RE.test(id) ? await deps.store.markHandled(id, staff, now()) : false;
      if (!ok) {
        notFound(res);
        return;
      }
      res.json({ id, status: 'handled' });
    } catch (err) {
      next(err);
    }
  });

  router.use('/inbox', inbox);
  router.use('/', chat);
  router.use((_req, res) => notFound(res));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = (err as { status?: number; statusCode?: number })?.status
      ?? (err as { statusCode?: number })?.statusCode;
    if (status === 413 || status === 400) {
      res.status(status).json({ error: status === 413 ? 'That message is too long.' : 'That request could not be read.' });
      return;
    }
    console.error('[support] request failed', err instanceof Error ? err.message : err);
    res.status(503).json({ error: 'Support chat is not available right now.' });
  };
  router.use(onError);
  return router;
}
