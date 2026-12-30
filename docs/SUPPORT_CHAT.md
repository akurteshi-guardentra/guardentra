# Support chat and the team's support inbox (#531)

Switched off. Nothing here is live until the owner switches it on.

## What it is

- **Chat.** "Chat with support" on the public home and pricing pages (a round button and a footer link) and in the signed-in app's quick guide opens a chat window. An AI assistant answers questions about Guardentra in English.
- **Saved for the team.** Every conversation is stored in the server-only Firestore collection `support_conversations`. No client rule matches it (rules tests prove that an admin, a vendor portal session and a visitor can neither read nor write it).
- **Inbox.** `/support-inbox` in the signed-in app lists the saved chats and call notes and lets staff mark them handled. The server allows only verified sign-ins whose email is in `SUPPORT_STAFF_EMAILS`; everyone else gets 404.
- **Call notes.** The phone assistant stores its notes in the same place through `saveSupportNote` in `server/lib/supportNotes.ts`. No other module writes the collection.

## What the assistant knows

Only the fixed text in `server/lib/supportKnowledge.ts`: the quick-guide steps, common questions, the support address and the status page. It quotes no prices and sends price questions to the pricing page. It is never given a workspace, vendor, assessment, answer, file or account, for a signed-in customer either: `buildSupportModelRequest` takes the conversation's own messages and nothing else. For a signed-in customer the stored record notes the uid and email from the verified sign-in, so the team knows who wrote.

Change the text only for things the product does today. A change of the instruction or the text needs a live run on staging before it is switched on (bump `SUPPORT_PROMPT_VERSION`).

## What a visitor is told

Above the first message, every time: that this is an AI assistant and not a person, that it cannot see or change the account, that the chat is saved for the Guardentra team, and not to share passwords, private links or confidential files. "Talk to a person" is always there: it shows the support address and saves an email address and a note on the conversation, marked for the team. Nobody is notified by email; the team reads the inbox.

## Limits

| Limit | Value |
|---|---|
| Request body | 8 KB, checked before parsing |
| Message length | 1,000 characters |
| Messages per address | 8 a minute, 80 a day (per server process) |
| Visitor messages in one chat | 20, then the chat points to a person |
| New conversations a day, all visitors | 2,000 |
| Model calls a day, all visitors | `SUPPORT_CHAT_DAILY_MODEL_CALLS`, default 500 |
| Model answer | 2,000 characters stored, model deadline 30 s |

Beyond a ceiling, or when the model fails, the visitor gets a fixed answer with the support address, and the message is still saved. If the daily count cannot be written, no model call is made.

## Switches

| Setting | Where | Meaning |
|---|---|---|
| `SUPPORT_CHAT_ENABLED=true` | server | Off: every `/api/support` path answers 404 |
| `VITE_FEATURE_SUPPORT_CHAT=true` | build | Off: the build contains no chat button, window or inbox route |
| `SUPPORT_STAFF_EMAILS` | server | Comma-separated addresses that may read the inbox. Empty: nobody |
| `SUPPORT_CHAT_DAILY_MODEL_CALLS` | server | Daily ceiling of model calls (0 = the assistant never answers) |
| `SUPPORT_NOTES_KEEP_DAYS` | server | Sets `expireAt` on each record, default 90 |

Uses the existing `GEMINI_API_KEY` and model (`gemini-3.5-flash`). No new service, secret, index or rule.

## Before switching on (owner)

1. Staging: set the two switches and the staff list, then one live run: a few questions, a hidden-instruction attempt, a question outside the product, "Talk to a person", and reading it all in the inbox.
2. Decide how long chats and call notes are kept, and add a Firestore TTL policy on `support_conversations.expireAt` (without the policy nothing is deleted).
3. The privacy text must say that support chats are saved and processed by the AI provider.
4. Confirm the support address is read by someone.

## Rollback

Unset `SUPPORT_CHAT_ENABLED` (server 404 at once) and `VITE_FEATURE_SUPPORT_CHAT` (next build). Stored records stay and nothing reads them.
