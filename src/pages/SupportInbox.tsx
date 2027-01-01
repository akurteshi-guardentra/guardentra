import React from 'react';
import { MessageCircle, Phone } from 'lucide-react';
import { authHeaders } from '../lib/authHeaders';

/**
 * The Guardentra team's inbox of saved support chats and call notes (#531).
 * The server decides who may read it (SUPPORT_STAFF_EMAILS); everyone else gets
 * the same "not found" answer, and this page then shows nothing but that.
 */
type InboxItem = {
  id: string;
  channel: 'chat' | 'phone';
  status: 'open' | 'handled';
  startedAt: number;
  updatedAt: number;
  needsHuman: boolean;
  urgency: 'normal' | 'urgent';
  preview: string;
  turnCount: number;
  contact: { name?: string; company?: string; email?: string; phone?: string } | null;
  signedInEmail: string | null;
};
type InboxDetail = InboxItem & {
  summary: string | null;
  humanNote: string | null;
  durationSeconds: number | null;
  turns: Array<{ role: 'visitor' | 'caller' | 'assistant'; text: string; at: number }>;
  handledBy: string | null;
};

const when = (ms: number) =>
  new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
/** The verified sign-in address is the name; an address someone typed is marked as such. */
export const who = (item: Pick<InboxItem, 'contact' | 'signedInEmail'>) =>
  item.signedInEmail ||
  (item.contact?.email ? `${item.contact.email} (typed, not verified)` : '') ||
  item.contact?.phone ||
  item.contact?.name ||
  'Visitor';

/** The address of one list page: only open records or all, from the newest or older than `before`. */
export function inboxListPath(openOnly: boolean, after?: string): string {
  const params = [openOnly ? 'open=1' : '', after ? `after=${encodeURIComponent(after)}` : ''].filter(Boolean).join('&');
  return params ? `?${params}` : '';
}

async function api(path: string, method: 'GET' | 'POST' = 'GET') {
  const response = await fetch(`/api/support/inbox${path}`, { method, headers: await authHeaders() });
  return { ok: response.ok, status: response.status, data: response.ok ? await response.json() : null };
}

export function SupportInbox() {
  const [state, setState] = React.useState<'loading' | 'ready' | 'none' | 'failed'>('loading');
  const [items, setItems] = React.useState<InboxItem[]>([]);
  const [openOnly, setOpenOnly] = React.useState(true);
  const [detail, setDetail] = React.useState<InboxDetail | null>(null);
  const [error, setError] = React.useState('');

  const [older, setOlder] = React.useState<string | null>(null);

  const load = React.useCallback(async (onlyOpen: boolean, before?: string) => {
    try {
      const { ok, status, data } = await api(inboxListPath(onlyOpen, before));
      if (!ok) {
        // The first page decides whether this visitor may see the inbox at all:
        // "not found" is the server's answer to everyone who may not. Any other
        // failure is shown as a failure, so a broken inbox is not mistaken for a closed one.
        if (before) setError('Older conversations could not be loaded.');
        else setState(status === 404 ? 'none' : 'failed');
        return;
      }
      const rows = data.conversations as InboxItem[];
      setItems((list) => (before ? [...list, ...rows.filter((row) => !list.some((item) => item.id === row.id))] : rows));
      setOlder(typeof data.nextAfter === 'string' ? data.nextAfter : null);
      setState('ready');
    } catch {
      if (before) setError('Older conversations could not be loaded.');
      else setState('failed');
    }
  }, []);
  React.useEffect(() => {
    void load(openOnly);
  }, [load, openOnly]);

  const open = async (id: string) => {
    setError('');
    const { ok, data } = await api(`/${id}`).catch(() => ({ ok: false, data: null as any }));
    if (ok) setDetail(data.conversation as InboxDetail);
    else setError('That conversation could not be opened.');
  };
  const markHandled = async (id: string) => {
    setError('');
    const { ok } = await api(`/${id}/handled`, 'POST').catch(() => ({ ok: false }));
    if (!ok) {
      setError('That could not be saved.');
      return;
    }
    setDetail((d) => (d && d.id === id ? { ...d, status: 'handled' } : d));
    setItems((list) => list.map((item) => (item.id === id ? { ...item, status: 'handled' } : item)));
  };

  if (state === 'loading') return <p className="p-6 text-sm text-slate-400">Loading…</p>;
  if (state === 'failed') {
    return (
      <div className="mx-auto max-w-lg px-4 py-24 text-center">
        <h1 className="font-display text-2xl font-bold text-white">The support inbox could not be loaded</h1>
        <p className="mt-2 text-sm text-slate-400">Reload the page to try again.</p>
      </div>
    );
  }
  if (state === 'none') {
    return (
      <div className="mx-auto max-w-lg px-4 py-24 text-center">
        <h1 className="font-display text-2xl font-bold text-white">Page not found</h1>
        <p className="mt-2 text-sm text-slate-400">There is nothing at this address.</p>
      </div>
    );
  }

  // The server already filtered; this also hides a record marked handled a moment ago.
  const shown = openOnly ? items.filter((item) => item.status === 'open') : items;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">Support inbox</h1>
          <p className="text-sm text-slate-400">
            Saved support chats and call notes. Only the Guardentra team can open this page.
          </p>
        </div>
        <label className="inline-flex items-center gap-2 text-sm text-slate-300">
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
          Only open ones
        </label>
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
          {error}
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <ul className="space-y-2" aria-label="Conversations">
          {shown.length === 0 && (
            <li className="text-sm text-slate-400">
              {older !== null ? 'Nothing among the newest records. Load older ones to look further back.' : 'Nothing here.'}
            </li>
          )}
          {shown.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => void open(item.id)}
                className="w-full rounded-xl border border-white/10 bg-white/5 p-4 text-left hover:bg-white/10"
              >
                <span className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  {item.channel === 'phone' ? (
                    <Phone className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <MessageCircle className="h-4 w-4" aria-hidden="true" />
                  )}
                  {item.channel === 'phone' ? 'Call' : 'Chat'} · {when(item.updatedAt)}
                  {item.needsHuman && item.status === 'open' && (
                    <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-200">
                      {item.urgency === 'urgent' ? 'Urgent' : 'Wants a person'}
                    </span>
                  )}
                  {item.status === 'handled' && (
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-200">Handled</span>
                  )}
                </span>
                <span className="mt-1 block truncate text-sm font-semibold text-white">{who(item)}</span>
                <span className="mt-1 block text-sm text-slate-300 [overflow-wrap:anywhere]">{item.preview || 'No message yet'}</span>
              </button>
            </li>
          ))}
          {older !== null && (
            <li>
              <button
                type="button"
                onClick={() => void load(openOnly, older)}
                className="inline-flex h-11 w-full items-center justify-center rounded-lg border border-white/10 text-sm font-semibold text-slate-200 hover:bg-white/5"
              >
                Load older
              </button>
            </li>
          )}
        </ul>
        <section aria-label="Conversation" className="rounded-xl border border-white/10 bg-black/20 p-4">
          {!detail && <p className="text-sm text-slate-400">Choose a conversation to read it.</p>}
          {detail && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 text-sm text-slate-300">
                  <p className="font-semibold text-white [overflow-wrap:anywhere]">{who(detail)}</p>
                  <p>Started {when(detail.startedAt)}</p>
                  {detail.contact?.email && detail.signedInEmail && <p>Typed address (not verified): {detail.contact.email}</p>}
                  {detail.contact?.company && <p>Company: {detail.contact.company}</p>}
                  {detail.contact?.phone && <p>Phone: {detail.contact.phone}</p>}
                  {detail.signedInEmail && <p>Signed in as {detail.signedInEmail} (verified address)</p>}
                </div>
                {detail.status === 'open' ? (
                  <button
                    type="button"
                    onClick={() => void markHandled(detail.id)}
                    className="inline-flex h-11 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
                  >
                    Mark as handled
                  </button>
                ) : (
                  <span className="text-sm text-emerald-200">Handled{detail.handledBy ? ` by ${detail.handledBy}` : ''}</span>
                )}
              </div>
              {detail.summary && <p className="whitespace-pre-wrap text-sm text-slate-200">{detail.summary}</p>}
              {detail.humanNote && (
                <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100 [overflow-wrap:anywhere]">
                  Asked for a person: {detail.humanNote}
                </p>
              )}
              <ol className="space-y-2">
                {detail.turns.map((turn, index) => (
                  <li key={index} className="rounded-lg bg-white/5 p-3 text-sm text-slate-200">
                    <span className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                      {turn.role === 'assistant' ? 'AI assistant' : turn.role === 'caller' ? 'Caller' : 'Visitor'}
                    </span>
                    <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{turn.text}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
