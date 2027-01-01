# Support chat and the team's support inbox (#531)

Switched off. Nothing here is live until the owner switches it on.

## What it is

- **Chat.** "Chat with support" on the public home and pricing pages (a round button and a footer link) and in the signed-in app's quick guide opens a chat window. An AI assistant answers questions about Guardentra in English.
- **Saved for the team.** Every conversation is stored in the server-only Firestore collection `support_conversations`. No client rule matches it (rules tests prove that an admin, a vendor portal session and a visitor can neither read nor write it).
- **Inbox.** `/support-inbox` in the signed-in app lists the saved chats and call notes and lets staff mark them handled. The server allows only verified sign-ins whose email is in `SUPPORT_STAFF_EMAILS`; everyone else gets 404.
- **Call notes.** The phone assistant stores its notes in the same place through `saveSupportNote` in `server/lib/supportNotes.ts`. No other module writes the collection.

## What the assistant knows

Only the fixed text in `server/lib/supportKnowledge.ts`: the quick-guide steps, common questions, the support address and the status page. It quotes no prices and sends price questions to the pricing page. It is never given a workspace, vendor, assessment, answer, file or account, for a signed-in customer either: `buildSupportModelRequest` takes the conversation's own messages and nothing else. For a signed-in customer the stored record notes the uid, and the email address only when the sign-in service has verified it, so the team knows who wrote and nobody can appear under an address that is not theirs.

Change the text only for things the product does today. A change of the instruction or the text needs a live run on staging before it is switched on (bump `SUPPORT_PROMPT_VERSION`).

## What a visitor is told

Above the first message, every time: that this is an AI assistant and not a person, that it cannot see or change the account, that the chat is saved for the Guardentra team, and not to share passwords, private links or confidential files. "Talk to a person" is always there: it shows the support address and saves an email address and a note on the conversation, marked for the team. Nobody is notified by email; the team reads the inbox.

## Limits

| Limit | Value |
|---|---|
| Request body | 8 KB, checked before parsing |
| Message length | 1,000 characters |
| Messages per address | 8 a minute, 80 a day (per server process; at most 20,000 addresses remembered) |
| New conversations per address | 10 a day (per server process) |
| Inbox requests per address | 60 a minute, counted before the sign-in is checked |
| Stored call transcript | 200 turns, 2,000 characters a turn, 400 KB together |
| Visitor messages in one chat | 20, then the chat points to a person |
| New conversations a day, all visitors | 2,000 |
| Model calls a day, all visitors | `SUPPORT_CHAT_DAILY_MODEL_CALLS`, default 500 |
| Model answer | 2,000 characters stored, model deadline 30 s |

Beyond the daily model ceiling, or when the model fails, the visitor gets a fixed answer with the support address, and the message is still saved. A message sent to a chat that is already full is not saved; the visitor is pointed to "Talk to a person", which still works. Beyond the ceiling of new conversations no new chat or request for a person is stored (the visitor is sent to email). If the daily count cannot be written, no model call is made.

The per-address limits rely on the server seeing the visitor's real address (`TRUST_PROXY_HOPS`) and are counted per server process. A handful of addresses working together can still use up the day's model answers for everyone; the chat then only offers a person, and the cost stays bounded.

Each staff request to the inbox writes one log line (`"event":"support_inbox"`) with the staff address, the action and the record id, never the content. The inbox shows 50 records a page, newest first by last change and then by id, with "Load older". "Only open ones" is filtered on the server; a page looks through at most 1,000 records and then offers "Load older", so an open record behind many handled ones is still reached. A writer is named by the verified sign-in address; an address typed under "Talk to a person" is marked as typed and not verified.

In the browser a chat is kept for the tab (session storage) and belongs to the identity it was started under: signing in, signing out or changing the account drops it and closes the window.

## Switches

| Setting | Where | Meaning |
|---|---|---|
| `SUPPORT_CHAT_ENABLED=true` | server | Off: every `/api/support` path answers 404 |
| `VITE_FEATURE_SUPPORT_CHAT=true` | build | Off: no entry point is shown, and the build does not contain the chat button, the chat window or the inbox page (a few lines of the chat's helper file remain, unreachable) |
| `SUPPORT_STAFF_EMAILS` | server | Comma-separated addresses that may read the inbox. Empty: nobody |
| `SUPPORT_CHAT_DAILY_MODEL_CALLS` | server | Daily ceiling of model calls (0 = the assistant never answers) |
| `SUPPORT_NOTES_KEEP_DAYS` | server | Sets `expireAt` on each record, default 90 |

Uses the existing `GEMINI_API_KEY` and model (`gemini-3.5-flash`). No new service, secret, index or rule.

## Before switching on (owner)

1. Staging: set the two switches and the staff list, confirm in the server log that two visitors from different networks are counted as different addresses, open `/support-inbox` once (its list orders by last change and id; if Firestore asks for an index there, the page shows an error and the index goes through the backend lane), then one live run: a few questions, a hidden-instruction attempt, a question outside the product, "Talk to a person", and reading it all in the inbox.
2. Decide how long chats and call notes are kept, and add a Firestore TTL policy on `support_conversations.expireAt` (without the policy nothing is deleted).
3. The privacy text must say that support chats are saved and processed by the AI provider.
4. Confirm the support address is read by someone.

## Rollback

Unset `SUPPORT_CHAT_ENABLED` (server 404 at once) and `VITE_FEATURE_SUPPORT_CHAT` (next build). Stored records stay and nothing reads them.
