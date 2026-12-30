# Phone assistant call notes (#547)

Switched off. Nothing here is live until the owner has an account with the phone service, stores its key as a secret and switches it on.

## What it is

An AI phone assistant (hosted by Retell AI, English only) answers calls to the support number. It says in its first sentence that it is an AI and that the call is written down. It answers general questions from a fixed instruction and takes a message for everything else. It has no access to Guardentra: it cannot see or change any workspace or account.

After each call the service pushes one signed message to `POST /api/phone-notes/retell`. The server stores the summary, the transcript, the caller's number and the details the caller gave through `saveSupportNote` (channel `phone`), so the note shows in the team's support inbox (`docs/SUPPORT_CHAT.md`). No audio is stored or fetched here.

## What is checked

| Check | Behaviour |
|---|---|
| Switch | 404 unless `SUPPORT_PHONE_ENABLED=true` and `RETELL_WEBHOOK_KEY` is set |
| Signature | `X-Retell-Signature: v=<ms>,d=<hex>`, HMAC-SHA256 over raw body + timestamp with the key; wrong or missing: 401, nothing stored |
| Replay | A timestamp more than 5 minutes from the server clock: 401 |
| Body | 1 MB cap, read raw, parsed only after the signature fits |
| Events | Only `call_analyzed` is stored; other events get 204 |
| Agent | With `RETELL_AGENT_IDS` set, calls of other agents are dropped |
| Sizes | The caps of `saveSupportNote`: summary 2,000 characters, 200 turns of 2,000 characters, 400 KB |
| Repeats | The call id is the key: a repeated push overwrites and keeps a "handled" mark |
| Rate | 120 pushes a minute per address (per server process) |

## Settings

| Setting | Where | Meaning |
|---|---|---|
| `SUPPORT_PHONE_ENABLED=true` | server | Off: the route answers 404 |
| `RETELL_WEBHOOK_KEY` | server, secret | The service's API key that signs webhooks. Secret Manager only, never in the repo or a chat |
| `RETELL_AGENT_IDS` | server | Optional, comma-separated agent ids to accept |
| `SUPPORT_NOTES_KEEP_DAYS` | server | Shared with the chat, default 90 |

The assistant's wording and the agent's values are in `ops/phone-assistant/`. On the service's side: stored data set to basic attributes only, retention at the minimum, only the `call_analyzed` event, calls capped at 15 minutes, and a spending alert.

## Callers and privacy

The opening line tells every caller that this is an AI and that the call is written down, and offers email instead. Before the number is published the privacy policy must name the phone service as a processor (transcripts are processed in the US) and the keeping time.

## Switching on (owner steps)

1. Create the account, turn on two-step sign-in, rent one number, set a spending limit.
2. Store the webhook key as the secret `RETELL_WEBHOOK_KEY` for the target project (staging first) and reference it in the App Hosting config through the release lane.
3. Set `SUPPORT_PHONE_ENABLED=true` on staging, point the agent's webhook to staging, and make one test call. The note must show in the inbox; an unsigned push must get 401.
4. Repeat for production with its own owner approval.

## Switching off

Unset `SUPPORT_PHONE_ENABLED`: 404 at once. Stored notes stay in the inbox. Remove the webhook address in the phone service so it stops pushing.
