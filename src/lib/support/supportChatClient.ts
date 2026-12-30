/**
 * Browser side of the AI support chat (#531). No Firebase import here: the
 * public home page loads this file, and its entry graph stays free of Firebase.
 * The signed-in app hands in its own header provider (see UserGuide.tsx).
 */
export const SUPPORT_MESSAGE_MAX_CHARS = 1_000;
export const SUPPORT_OPEN_EVENT = 'guardentra:open-support-chat';
const STORAGE_KEY = 'guardentra.supportChat.v1';

export type ChatMessage = { role: 'visitor' | 'assistant'; text: string };
export type ChatSession = { conversationId: string; secret: string; messages: ChatMessage[] };
export const SUPPORT_IDENTITY_EVENT = 'guardentra:support-identity';

type HeaderProvider = () => Promise<Record<string, string>>;
let headerProvider: HeaderProvider | null = null;

/** Called by the signed-in app so the team can see which customer wrote. */
export function setSupportHeaderProvider(provider: HeaderProvider | null) {
  headerProvider = provider;
}

/**
 * Who is using this tab: a signed-in user's uid, or null. A saved chat belongs
 * to the identity it was started under and is dropped when that changes (sign
 * out, another account), so the next person at the same tab cannot read or
 * continue it. The signed-in app reports every change (AuthContext.tsx).
 */
let identity: string | null = null;
export function setSupportIdentity(uid: string | null) {
  if (uid === identity) return;
  identity = uid;
  if (!uid) headerProvider = null;
  // Drops a saved chat that was started under another identity; one started under this one stays.
  loadChatSession();
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SUPPORT_IDENTITY_EVENT));
}

export function openSupportChat() {
  window.dispatchEvent(new CustomEvent(SUPPORT_OPEN_EVENT));
}

export function loadChatSession(): ChatSession | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<ChatSession> & { owner?: unknown }) : null;
    // Started under another identity: not this visitor's chat.
    if (parsed && (parsed.owner ?? null) !== identity) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return null;
    }
    if (!parsed || typeof parsed.conversationId !== 'string' || typeof parsed.secret !== 'string') return null;
    const messages = Array.isArray(parsed.messages)
      ? parsed.messages.filter(
          (m): m is ChatMessage =>
            Boolean(m) && (m.role === 'visitor' || m.role === 'assistant') && typeof m.text === 'string',
        )
      : [];
    return { conversationId: parsed.conversationId, secret: parsed.secret, messages };
  } catch {
    return null;
  }
}

export function saveChatSession(session: ChatSession | null) {
  try {
    if (session) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...session, owner: identity }));
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* private mode: the chat still works for this page */
  }
}

async function post(path: string, body: Record<string, unknown>) {
  let extra: Record<string, string> = {};
  try {
    extra = headerProvider ? await headerProvider() : {};
  } catch {
    extra = {};
  }
  const response = await fetch(`/api/support/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(body),
  });
  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }
  return { ok: response.ok, status: response.status, data };
}

export type SendResult =
  | { ok: true; conversationId: string; secret?: string; reply: string; full: boolean }
  | { ok: false; error: string; lost: boolean };

export async function sendSupportMessage(
  message: string,
  session: Pick<ChatSession, 'conversationId' | 'secret'> | null,
): Promise<SendResult> {
  try {
    const { ok, status, data } = await post('chat', {
      message,
      ...(session ? { conversationId: session.conversationId, secret: session.secret } : {}),
    });
    if (ok && typeof data.reply === 'string' && typeof data.conversationId === 'string') {
      return {
        ok: true,
        conversationId: data.conversationId,
        secret: typeof data.secret === 'string' ? data.secret : undefined,
        reply: data.reply,
        full: data.full === true,
      };
    }
    return {
      ok: false,
      // 404 with a session: the stored chat is gone (or the chat was switched off).
      lost: status === 404 && Boolean(session),
      error: typeof data.error === 'string' && status !== 404 ? data.error : 'The message could not be sent.',
    };
  } catch {
    return { ok: false, lost: false, error: 'The message could not be sent. Check your connection and try again.' };
  }
}

export async function requestPerson(
  input: { email: string; note: string },
  session: Pick<ChatSession, 'conversationId' | 'secret'> | null,
): Promise<{ ok: true; conversationId: string; secret?: string } | { ok: false; error: string }> {
  try {
    const { ok, data } = await post('person', {
      email: input.email,
      note: input.note,
      ...(session ? { conversationId: session.conversationId, secret: session.secret } : {}),
    });
    if (ok && typeof data.conversationId === 'string') {
      return { ok: true, conversationId: data.conversationId, secret: typeof data.secret === 'string' ? data.secret : undefined };
    }
    return { ok: false, error: typeof data.error === 'string' && data.error !== 'Not found' ? data.error : 'Your request could not be saved.' };
  } catch {
    return { ok: false, error: 'Your request could not be saved. Check your connection and try again.' };
  }
}
