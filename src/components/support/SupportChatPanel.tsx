import React from 'react';
import { Bot, Send, UserRound, X } from 'lucide-react';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../../lib/brand';
import {
  getSupportIdentity,
  loadChatSession,
  requestPerson,
  saveChatSession,
  sendSupportMessage,
  SUPPORT_MESSAGE_MAX_CHARS,
  type ChatMessage,
  type ChatSession,
} from '../../lib/support/supportChatClient';

/** Shown above the first message, every time the window opens. */
export const SUPPORT_AI_NOTICE =
  'You are chatting with an AI assistant, not a person. It can explain how Guardentra works; it cannot see or change your account.';
export const SUPPORT_SAVED_NOTICE =
  'This chat is saved so the Guardentra team can read it. Please do not share passwords, private links or confidential files here.';

const inputClass =
  'w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary';

export function SupportChatPanel({ onClose }: { onClose: () => void }) {
  const [session, setSession] = React.useState<ChatSession | null>(() => loadChatSession());
  const [messages, setMessages] = React.useState<ChatMessage[]>(() => loadChatSession()?.messages ?? []);
  const [draft, setDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [full, setFull] = React.useState(false);
  const [view, setView] = React.useState<'chat' | 'person' | 'personSaved'>('chat');
  const [email, setEmail] = React.useState('');
  const [note, setNote] = React.useState('');
  const listRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);

  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);
  React.useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy, view]);

  const remember = (next: ChatSession | null, nextMessages: ChatMessage[]) => {
    setSession(next);
    setMessages(nextMessages);
    saveChatSession(next ? { ...next, messages: nextMessages } : null);
  };

  const send = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || busy || full) return;
    setBusy(true);
    setError('');
    const withMine: ChatMessage[] = [...messages, { role: 'visitor', text }];
    setMessages(withMine);
    setDraft('');
    const startedAs = getSupportIdentity();
    const result = await sendSupportMessage(text, session);
    // Signed out or changed account while the answer was on its way: this chat is not the new person's.
    if (getSupportIdentity() !== startedAs) return;
    setBusy(false);
    if (result.ok === true) {
      const next: ChatSession = {
        conversationId: result.conversationId,
        secret: result.secret ?? session?.secret ?? '',
        messages: [],
      };
      remember(next, [...withMine, { role: 'assistant', text: result.reply }]);
      setFull(result.full);
    } else {
      // The message was not stored: give it back to the visitor to send again.
      setMessages(messages);
      setDraft(text);
      setError(result.error);
      if (result.lost) remember(null, messages);
    }
    inputRef.current?.focus();
  };

  const askForPerson = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!email.trim() && !note.trim() && !session) {
      setError('Leave an email address or a note.');
      return;
    }
    setBusy(true);
    setError('');
    const startedAs = getSupportIdentity();
    const result = await requestPerson({ email: email.trim(), note: note.trim() }, session);
    if (getSupportIdentity() !== startedAs) return;
    setBusy(false);
    if (result.ok === true) {
      if (!session && result.secret) {
        remember({ conversationId: result.conversationId, secret: result.secret, messages: [] }, messages);
      }
      setView('personSaved');
    } else {
      setError(result.error);
    }
  };

  return (
    <section
      role="dialog"
      aria-label="Support chat"
      className="fixed inset-x-2 bottom-2 z-[70] flex max-h-[min(36rem,calc(100dvh-1rem))] flex-col overflow-hidden rounded-2xl border border-white/10 bg-slate-900 text-left shadow-2xl sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-96"
    >
      <header className="flex items-center gap-3 border-b border-white/10 bg-black/20 px-4 py-3">
        <span className="rounded-lg border border-primary/30 bg-primary/20 p-2">
          <Bot className="h-5 w-5 text-primary-text" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold text-white">Guardentra support</h2>
          <p className="text-xs text-slate-400">AI assistant</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close support chat"
          className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-white"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </header>

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        <div className="space-y-1 rounded-lg border border-white/10 bg-white/5 p-3 text-xs leading-relaxed text-slate-300">
          <p>{SUPPORT_AI_NOTICE}</p>
          <p>{SUPPORT_SAVED_NOTICE}</p>
        </div>

        {view === 'chat' && (
          <div aria-live="polite" className="space-y-3">
            {messages.map((message, index) => (
              <div key={index} className={message.role === 'visitor' ? 'flex justify-end' : 'flex justify-start'}>
                <p
                  className={
                    message.role === 'visitor'
                      ? 'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground'
                      : 'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-bl-sm bg-white/10 px-3 py-2 text-sm text-slate-100'
                  }
                >
                  <span className="sr-only">{message.role === 'visitor' ? 'You: ' : 'AI assistant: '}</span>
                  {message.text}
                </p>
              </div>
            ))}
            {busy && <p className="text-xs text-slate-400">The assistant is writing…</p>}
          </div>
        )}

        {view === 'person' && (
          <form onSubmit={askForPerson} className="space-y-3" aria-label="Talk to a person">
            <p className="text-sm text-slate-200">
              Leave your email address and a short note. The Guardentra team reads it together with this chat. You can
              also write to{' '}
              <a href={SUPPORT_MAILTO} className="text-primary-text underline-offset-2 hover:underline">
                {SUPPORT_EMAIL}
              </a>
              .
            </p>
            <label className="block space-y-1 text-xs font-medium text-slate-300">
              Your email address
              <input
                type="email"
                autoComplete="email"
                maxLength={200}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={inputClass}
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-300">
              What do you need? (optional)
              <textarea
                rows={3}
                maxLength={SUPPORT_MESSAGE_MAX_CHARS}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className={inputClass}
              />
            </label>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
              >
                {busy ? 'Saving…' : 'Send to the team'}
              </button>
              <button
                type="button"
                onClick={() => { setView('chat'); setError(''); }}
                className="inline-flex h-11 items-center justify-center rounded-lg border border-white/10 px-4 text-sm font-semibold text-slate-200 hover:bg-white/5"
              >
                Back
              </button>
            </div>
          </form>
        )}

        {view === 'personSaved' && (
          <div className="space-y-3" role="status">
            <p className="text-sm text-slate-200">
              Your request is saved for the Guardentra team. For anything urgent, write to{' '}
              <a href={SUPPORT_MAILTO} className="text-primary-text underline-offset-2 hover:underline">
                {SUPPORT_EMAIL}
              </a>
              .
            </p>
            <button
              type="button"
              onClick={() => setView('chat')}
              className="inline-flex h-11 items-center justify-center rounded-lg border border-white/10 px-4 text-sm font-semibold text-slate-200 hover:bg-white/5"
            >
              Back to the chat
            </button>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
            {error}
          </p>
        )}
      </div>

      {view === 'chat' && (
        <footer className="space-y-2 border-t border-white/10 bg-black/20 px-4 py-3">
          <form onSubmit={send} className="flex items-end gap-2">
            <label className="sr-only" htmlFor="support-chat-message">
              Your question
            </label>
            <textarea
              id="support-chat-message"
              ref={inputRef}
              rows={2}
              maxLength={SUPPORT_MESSAGE_MAX_CHARS}
              value={draft}
              disabled={full}
              placeholder={full ? 'This chat is full.' : 'Ask about Guardentra'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              className={`${inputClass} resize-none`}
            />
            <button
              type="submit"
              disabled={busy || full || !draft.trim()}
              aria-label="Send message"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
          <button
            type="button"
            onClick={() => { setView('person'); setError(''); }}
            className="inline-flex h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-primary-text hover:bg-white/5"
          >
            <UserRound className="h-4 w-4" aria-hidden="true" />
            Talk to a person
          </button>
        </footer>
      )}
    </section>
  );
}
