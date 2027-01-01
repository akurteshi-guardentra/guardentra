import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { FieldPath, Timestamp, type Firestore } from 'firebase-admin/firestore';

/**
 * The Guardentra team's internal notes of support conversations (#531): AI
 * support chats and, through saveSupportNote, phone call notes.
 *
 * Server-only. No client rule matches these collections, so a browser can
 * neither read nor write them with the Firebase SDK; the only readers are the
 * staff routes in server/routes/support.ts. Records are never tied to a
 * workspace and hold nothing read from one.
 */
export const SUPPORT_COLLECTION = 'support_conversations';
/** One small counter record a day: model calls and new conversations of the support chat. */
export const SUPPORT_USAGE_COLLECTION = 'support_usage';

export const SUPPORT_MESSAGE_MAX_CHARS = 1_000;
export const SUPPORT_REPLY_MAX_CHARS = 2_000;
/** Visitor messages in one chat. After this the chat points to a person. */
export const SUPPORT_CHAT_MAX_VISITOR_TURNS = 20;
export const SUPPORT_SUMMARY_MAX_CHARS = 2_000;
export const SUPPORT_NOTE_MAX_TURNS = 200;
export const SUPPORT_NOTE_TURN_MAX_CHARS = 2_000;
export const SUPPORT_CONTACT_MAX_CHARS = 200;
export const DEFAULT_SUPPORT_KEEP_DAYS = 90;
/** A stored call transcript in bytes, well under the size one Firestore record may have. */
export const SUPPORT_NOTE_TRANSCRIPT_MAX_BYTES = 400_000;
/** Records one "only open" inbox page may look through. */
export const SUPPORT_LIST_SCAN_MAX = 1_000;

export type SupportChannel = 'chat' | 'phone';
export type SupportRole = 'visitor' | 'caller' | 'assistant';
export interface SupportTurn {
  role: SupportRole;
  text: string;
  /** Epoch ms. */
  at: number;
}
export interface SupportContact {
  name?: string;
  company?: string;
  email?: string;
  phone?: string;
}
export interface SupportRecord {
  channel: SupportChannel;
  status: 'open' | 'handled';
  createdAt: number;
  updatedAt: number;
  startedAt: number;
  durationSeconds?: number;
  summary?: string;
  turns: SupportTurn[];
  /** Chat only: how many of the turns the visitor wrote. */
  visitorTurns: number;
  needsHuman: boolean;
  urgency: 'normal' | 'urgent';
  contact?: SupportContact;
  /** Chat only: the visitor's note with a request for a person. */
  humanNote?: string;
  /** Chat by a signed-in customer: who, from the verified sign-in. Never a workspace. */
  signedIn?: { uid: string; email?: string };
  /** Chat only. sha256 of the secret the visitor's browser holds. */
  secretHash?: string;
  model?: string;
  promptVersion?: string;
  externalId?: string;
  handledBy?: string;
  handledAt?: number;
  /** For a Firestore TTL policy on this field (adding the policy is an owner step). */
  expireAt?: unknown;
}

export function supportKeepDays(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.SUPPORT_NOTES_KEEP_DAYS);
  return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : DEFAULT_SUPPORT_KEEP_DAYS;
}

export function newConversationId(): string {
  return randomBytes(16).toString('hex');
}
export function newConversationSecret(): string {
  return randomBytes(24).toString('hex');
}
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}
export function secretMatches(stored: unknown, secret: string): boolean {
  if (typeof stored !== 'string' || stored.length !== 64) return false;
  const a = Buffer.from(stored, 'hex');
  const b = Buffer.from(hashSecret(secret), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Control characters out (new lines and tabs stay), trimmed, cut to `max`. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
}

const EMAIL_RE = /^[^\s@<>"',;]{1,64}@[^\s@<>"',;]{1,180}\.[^\s@<>"',;]{2,}$/;
export function cleanEmail(value: unknown): string {
  const text = cleanText(value, SUPPORT_CONTACT_MAX_CHARS);
  return EMAIL_RE.test(text) ? text : '';
}

function cleanContact(value: unknown): SupportContact | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const contact: SupportContact = {};
  const name = cleanText(raw.name, SUPPORT_CONTACT_MAX_CHARS);
  const company = cleanText(raw.company, SUPPORT_CONTACT_MAX_CHARS);
  const email = cleanEmail(raw.email);
  const phone = cleanText(raw.phone, 40);
  if (name) contact.name = name;
  if (company) contact.company = company;
  if (email) contact.email = email;
  if (phone) contact.phone = phone;
  return Object.keys(contact).length ? contact : undefined;
}

export interface SupportCursor {
  updatedAt: number;
  id: string;
}
export interface SupportPage {
  rows: Array<{ id: string; record: SupportRecord }>;
  next: SupportCursor | null;
}

const CURSOR_RE = /^(\d{1,16})_([a-f0-9]{32})$/;
export function encodeSupportCursor(cursor: SupportCursor): string {
  return `${cursor.updatedAt}_${cursor.id}`;
}
export function decodeSupportCursor(value: unknown): SupportCursor | undefined {
  const match = typeof value === 'string' ? CURSOR_RE.exec(value) : null;
  return match ? { updatedAt: Number(match[1]), id: match[2] } : undefined;
}

export type SupportDailyCount = 'modelCalls' | 'conversations';

export type ReserveResult =
  | { ok: true; turns: SupportTurn[] }
  | { ok: false; reason: 'not_found' | 'full' };

/** What the routes need from the store. The live one is Firestore; tests use memory. */
export interface SupportStore {
  create(id: string, record: SupportRecord): Promise<void>;
  /** Adds the visitor's message when the secret fits and the chat is not full. */
  reserveVisitorTurn(id: string, secret: string, turn: SupportTurn, maxVisitorTurns: number): Promise<ReserveResult>;
  appendAssistantTurn(id: string, turn: SupportTurn, meta: { model?: string; promptVersion?: string }): Promise<void>;
  requestHuman(id: string, secret: string, patch: { email?: string; note?: string; at: number }): Promise<boolean>;
  /** Counts one model call or one new conversation for `day`; false when that day's ceiling is reached. */
  takeDaily(day: string, what: SupportDailyCount, max: number): Promise<boolean>;
  upsert(id: string, record: SupportRecord): Promise<void>;
  /**
   * Newest first (by last change, then by id, so that two records changed in the
   * same millisecond both have a place). `after` continues behind that position.
   * `next` is the position to continue from, or null when the end was reached;
   * a page can hold fewer rows than `limit`, even none, and still have a `next`.
   */
  list(limit: number, options?: { after?: SupportCursor; openOnly?: boolean }): Promise<SupportPage>;
  get(id: string): Promise<SupportRecord | null>;
  markHandled(id: string, by: string, at: number): Promise<boolean>;
}

function withExpiry(record: SupportRecord, keepDays: number): SupportRecord {
  return { ...record, expireAt: Timestamp.fromMillis(record.updatedAt + keepDays * 86_400_000) };
}

export function createFirestoreSupportStore(
  db: () => Firestore,
  keepDays: () => number = () => supportKeepDays(),
): SupportStore {
  const col = () => db().collection(SUPPORT_COLLECTION);
  const expiry = (at: number) => Timestamp.fromMillis(at + keepDays() * 86_400_000);
  return {
    async create(id, record) {
      await col().doc(id).create(withExpiry(record, keepDays()));
    },
    async reserveVisitorTurn(id, secret, turn, maxVisitorTurns) {
      const ref = col().doc(id);
      return db().runTransaction(async (tx): Promise<ReserveResult> => {
        const snap = await tx.get(ref);
        const data = snap.exists ? (snap.data() as SupportRecord) : null;
        if (!data || data.channel !== 'chat' || !secretMatches(data.secretHash, secret)) {
          return { ok: false, reason: 'not_found' };
        }
        if ((data.visitorTurns || 0) >= maxVisitorTurns) return { ok: false, reason: 'full' };
        const turns = [...(Array.isArray(data.turns) ? data.turns : []), turn];
        tx.update(ref, {
          turns,
          visitorTurns: (data.visitorTurns || 0) + 1,
          // A handled chat that the visitor continues is open again for the team.
          status: 'open',
          updatedAt: turn.at,
          expireAt: expiry(turn.at),
        });
        return { ok: true, turns };
      });
    },
    async appendAssistantTurn(id, turn, meta) {
      const ref = col().doc(id);
      await db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        const data = snap.data() as SupportRecord;
        tx.update(ref, {
          turns: [...(Array.isArray(data.turns) ? data.turns : []), turn],
          updatedAt: turn.at,
          ...(meta.model ? { model: meta.model } : {}),
          ...(meta.promptVersion ? { promptVersion: meta.promptVersion } : {}),
        });
      });
    },
    async requestHuman(id, secret, patch) {
      const ref = col().doc(id);
      return db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists ? (snap.data() as SupportRecord) : null;
        if (!data || data.channel !== 'chat' || !secretMatches(data.secretHash, secret)) return false;
        tx.update(ref, {
          needsHuman: true,
          status: 'open',
          updatedAt: patch.at,
          expireAt: expiry(patch.at),
          ...(patch.email ? { contact: { ...(data.contact || {}), email: patch.email } } : {}),
          ...(patch.note ? { humanNote: patch.note } : {}),
        });
        return true;
      });
    },
    async takeDaily(day, what, max) {
      const ref = db().collection(SUPPORT_USAGE_COLLECTION).doc(day);
      return db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const stored = snap.exists ? snap.data()?.[what] : 0;
        const used = typeof stored === 'number' ? stored : 0;
        if (used >= max) return false;
        tx.set(ref, { day, [what]: used + 1 }, { merge: true });
        return true;
      });
    },
    async upsert(id, record) {
      const ref = col().doc(id);
      await db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const before = snap.exists ? (snap.data() as SupportRecord) : null;
        // A repeated push of the same call keeps when it was first stored and
        // does not reopen a note the team already handled.
        tx.set(ref, withExpiry({
          ...record,
          createdAt: before?.createdAt ?? record.createdAt,
          ...(before?.status === 'handled'
            ? {
                status: 'handled' as const,
                ...(before.handledBy ? { handledBy: before.handledBy } : {}),
                ...(before.handledAt ? { handledAt: before.handledAt } : {}),
              }
            : {}),
        }, keepDays()));
      });
    },
    async list(limit, options = {}) {
      // Ordered by the last change and then the record id, both newest first:
      // served by the automatic single-field index. "Only open" is filtered
      // here, reading on until `limit` rows are found or a bounded number of
      // records has been looked at; `next` then says where to go on.
      const rows: Array<{ id: string; record: SupportRecord }> = [];
      let cursor = options.after;
      let looked = 0;
      for (;;) {
        // The same batch size every round, so a page costs at most
        // SUPPORT_LIST_SCAN_MAX / limit queries however the open records lie.
        let query = col().orderBy('updatedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
        if (cursor) query = query.startAfter(cursor.updatedAt, cursor.id);
        const snap = await query.limit(limit).get();
        for (const doc of snap.docs) {
          const record = doc.data() as SupportRecord;
          cursor = { updatedAt: record.updatedAt, id: doc.id };
          if (!options.openOnly || record.status === 'open') rows.push({ id: doc.id, record });
          // Full: the position stays at the last record taken; the rest of this batch is read again next time.
          if (rows.length >= limit) return { rows, next: cursor };
        }
        looked += snap.size;
        if (snap.size < limit) return { rows, next: null };
        if (looked >= SUPPORT_LIST_SCAN_MAX) return { rows, next: cursor ?? null };
      }
    },
    async get(id) {
      const snap = await col().doc(id).get();
      return snap.exists ? (snap.data() as SupportRecord) : null;
    },
    async markHandled(id, by, at) {
      const ref = col().doc(id);
      return db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        tx.update(ref, { status: 'handled', handledBy: by, handledAt: at });
        return true;
      });
    },
  };
}

/** Keeps turns from the start until their text together would pass `maxBytes`; drops the rest. */
function withinBytes(maxBytes: number) {
  let used = 0;
  let full = false;
  return (turn: SupportTurn) => {
    if (full) return false;
    used += Buffer.byteLength(turn.text, 'utf8');
    if (used > maxBytes) full = true;
    return !full;
  };
}

/** A note from outside the chat: today, one phone call. */
export interface SupportNoteInput {
  channel: 'phone';
  /** The caller's id of this conversation (the call id). A repeat overwrites, it does not duplicate. */
  externalId: string;
  startedAt: number;
  durationSeconds?: number;
  summary: string;
  transcript?: Array<{ role: 'caller' | 'assistant'; text: string; at?: number }>;
  contact?: SupportContact;
  urgency?: 'normal' | 'urgent';
  needsHuman?: boolean;
}

export function supportNoteId(channel: SupportChannel, externalId: string): string {
  return createHash('sha256').update(`${channel}\n${externalId}`).digest('hex').slice(0, 32);
}

/**
 * The one way another server module stores a support note. Sizes are capped
 * here so that no caller can store an unbounded record. Returns the record id.
 */
export async function saveSupportNote(
  store: SupportStore,
  input: SupportNoteInput,
  now: () => number = Date.now,
): Promise<string> {
  const externalId = cleanText(input.externalId, 200);
  if (input.channel !== 'phone') throw new Error('saveSupportNote: unknown channel');
  if (!externalId) throw new Error('saveSupportNote: externalId is required');
  const summary = cleanText(input.summary, SUPPORT_SUMMARY_MAX_CHARS);
  if (!summary) throw new Error('saveSupportNote: summary is required');
  const at = now();
  const startedAt = Number.isFinite(input.startedAt) && input.startedAt > 0 ? input.startedAt : at;
  const turns: SupportTurn[] = (Array.isArray(input.transcript) ? input.transcript : [])
    .slice(0, SUPPORT_NOTE_MAX_TURNS)
    .map((turn) => ({
      role: turn?.role === 'assistant' ? ('assistant' as const) : ('caller' as const),
      text: cleanText(turn?.text, SUPPORT_NOTE_TURN_MAX_CHARS),
      at: Number.isFinite(turn?.at) ? Number(turn.at) : startedAt,
    }))
    .filter((turn) => turn.text)
    .filter(withinBytes(SUPPORT_NOTE_TRANSCRIPT_MAX_BYTES));
  const urgency = input.urgency === 'urgent' ? 'urgent' : 'normal';
  const contact = cleanContact(input.contact);
  const duration = Number(input.durationSeconds);
  const record: SupportRecord = {
    channel: 'phone',
    status: 'open',
    createdAt: at,
    updatedAt: at,
    startedAt,
    summary,
    turns,
    visitorTurns: 0,
    needsHuman: Boolean(input.needsHuman) || urgency === 'urgent',
    urgency,
    externalId,
    ...(Number.isFinite(duration) && duration >= 0 ? { durationSeconds: Math.round(duration) } : {}),
    ...(contact ? { contact } : {}),
  };
  const id = supportNoteId('phone', externalId);
  await store.upsert(id, record);
  return id;
}

/** What the team's list shows for one record. No secret hash, no full transcript. */
export function toInboxItem(id: string, record: SupportRecord) {
  const firstVisitor = record.turns?.find((turn) => turn.role !== 'assistant')?.text || '';
  return {
    id,
    channel: record.channel,
    status: record.status,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    needsHuman: Boolean(record.needsHuman),
    urgency: record.urgency || 'normal',
    preview: (record.summary || firstVisitor).slice(0, 200),
    turnCount: record.turns?.length || 0,
    contact: record.contact || null,
    signedInEmail: record.signedIn?.email || null,
  };
}

export function toInboxDetail(id: string, record: SupportRecord) {
  return {
    ...toInboxItem(id, record),
    summary: record.summary || null,
    humanNote: record.humanNote || null,
    durationSeconds: record.durationSeconds ?? null,
    turns: (record.turns || []).map((turn) => ({ role: turn.role, text: turn.text, at: turn.at })),
    handledBy: record.handledBy || null,
    handledAt: record.handledAt ?? null,
    model: record.model || null,
  };
}
