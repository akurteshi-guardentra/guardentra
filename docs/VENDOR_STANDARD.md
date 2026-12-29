# The customer's own vendor standard

Issue #436, item B11. A workspace writes its own requirements for vendors in plain words, and a reviewer judges each vendor against them on the assessment review screen.

**On for staging and the local demo, and in production from Release 8.** Nothing is stored or shown unless `VENDOR_STANDARD_ENABLED=true`. While it is off the two screens still ask the server (Settings: one request that reads the caller's own user record; the review screen: one request that reads nothing) and are told there is nothing to show. The AI draft needs `VENDOR_STANDARD_AI_ENABLED=true` as well. Staging and production set the first one only.

## What it does

1. **Settings, "Your vendor standard".** An administrator writes up to 30 requirements, one sentence each (10 to 300 characters). Members can read them. Every saved change is a new version.
2. **Assessment review, "Your vendor standard".** Each requirement is listed with three buttons: Met, Not met, Not applicable. The reviewer can add a reason. A summary line counts the verdicts, and one button copies the result into the decision notes (the count, plus each requirement marked "not met" with its reason).
3. **AI first reading (separate switch).** One model call compares the vendor's written answers with the requirements and proposes, per requirement, "the answers speak for this", "speak against this" or "not covered". It is shown next to the buttons as "AI draft, not a verdict" with the vendor's words quoted. It never presses a button.

The reviewer still records the assessment decision. Nothing here records or changes it.

| Rule | Where it is enforced |
|---|---|
| Only an administrator with a claimed seat changes the standard, and only their own workspace's | `liveVendorStandardStore().save` reads the role inside the transaction (`server/lib/vendorStandard.ts`) |
| No browser reads or writes the standard or a check directly | no Firestore rule matches `organizations/{orgId}/serverSettings/*` or `assessment_standard_checks/*`; asserted in `src/tests/firestore.rules.test.mjs` |
| Two administrators editing at once do not overwrite each other | the save names the version it was made on; a newer stored version answers 409 with the newer text |
| A verdict belongs to the wording it was given for | stored with the requirement text; a reworded requirement shows as not judged (`toCheckView` in `server/lib/standardCheck.ts`) |
| A verdict is never stored against a standard that changed in between | the standard is read in the same transaction as the write; a different version answers 409 |
| The standard of the organization that owns the assessment counts, never the caller's | `transact` reads it from the assessment's `organizationId` |
| A decided assessment is a closed record | both write routes answer 409 after a terminal decision; the view then shows the standard as stored with the last write |
| The model reads the stored assessment and standard, never text from the request | `handleStandardCheckGenerate` |
| An AI reading is shown only with a quote found in the cited answer or comment | `validateStandardDrafts` in `src/lib/vendorStandard/standard.ts`, using the same quote check as the AI evidence review |
| "Not covered" shows a fixed sentence of ours and none of the model's words | same |
| No approval, compliance or rating wording from the model | prompt, plus `hasDecisionLanguage`. Best effort, as for the evidence review |
| Vendor text and requirement text are data, not instructions | the prompt passes both as JSON and says so. A model can still be steered; what holds is that it can only produce drafts tied to real quotes, and that only a person records a verdict |
| The same answers and standard are not sent to the model twice | hash check before the model call; one run per assessment at a time in a server process |
| Shared per-organization AI limit (#291) | `resolveGenerateOrganization` and `aiGenerateOrgLimit` on the route |
| A switched-off draft route uses none of that limit | `standardAiSwitchedOn` runs first on `POST /api/ai/standard-check` |
| Reading the check and recording a verdict make no model call and have a limit of their own (120 a minute per user), so judging 30 requirements never runs into the AI request limit | a router of its own, `server/routes/standardCheck.ts`; everything under `/api/ai` stays behind the AI limit and the AI journal |
| A closed record shows AI drafts only if they still describe the stored answers and the judged standard | `toCheckView` |

## Data

- `organizations/{orgId}/serverSettings/vendorStandard`: `{ version, requirements: [{ id, text }], updatedAt, updatedBy, updatedByName }`, with a copy of every version under `versions/{n}`. Requirement ids are made by the server and kept when a requirement is reworded.
- `assessment_standard_checks/{assessmentId}`: the verdicts (per requirement: verdict, reason, the wording judged, standard version, hash of the vendor's answers at that moment, what the AI draft said if one was shown, who and when), the standard as it was at the last write, and the current AI drafts with the quotes they cite.
- Audit journal, written in the same transaction as the change: `organization.vendor_standard_changed` (version, counts, hash of the text), `standard_check.requirement_judged` (requirement id, verdict, previous verdict, standard version and hash, answers hash, whether a reason was given, the AI reading shown) and `standard_check.ai_drafted` (model, prompt version, hashes, counts). No requirement text, vendor text or reason is in the journal.
- What is sent to Gemini when a reviewer asks for the AI reading: the requirements, and the question text, answers and comments of answered questions (same limits as the evidence review: 2,000 characters per field, 60,000 in total). Uploaded files are not read for this, whatever the file-reading switches say. The Settings card tells administrators not to put confidential details into a requirement.

## Routes

| Route | Who | What |
|---|---|---|
| `GET /api/org/standard` | member | the standard, whether the feature and the AI draft are on, whether the caller may edit |
| `POST /api/org/standard` `{ requirements, expectedVersion }` | administrator | saves the whole list as the next version |
| `GET /api/standard-check?assessmentId=` | reviewer of the owning organization | the requirements with verdicts and current drafts; no model call |
| `POST /api/standard-check/verdict` | same | records, changes or withdraws (`clear`) one verdict |
| `POST /api/ai/standard-check` | same | one model call for the draft readings |

With the feature off the first route answers `available: false`, the save answers 409, reading the check answers `{ check: null }` before anything is read, and the verdict and draft routes answer 404. The check is not shown to partner staff working in a client's workspace, like the AI evidence review, and the routes refuse them (403): only the organization that owns the assessment has a say in its own standard.

## Limits to state plainly

- The AI reads written answers and comments only. A requirement that is only shown by an uploaded report gets "not covered", and the reviewer judges it from the file.
- A grounded quote proves the vendor wrote those words. It does not prove the reading is right; that is why only the reviewer's press counts.
- A "not covered" draft cannot be proven by a quote. It is worded as what the AI found, not as a fact.
- A requirement is judged per assessment. There is no vendor-list column or report line for it yet.
- Rewording a requirement asks for its verdict again on every open assessment. Verdicts already given for the old wording stay stored and are not shown.
- The check record stays as long as its assessment. An assessment that went to a vendor cannot be deleted in the app (`firestore.rules`); removing one for a customer request is a manual owner-gated step that must include this record (see `docs/AI_EVIDENCE_REVIEW.md`, Retention).
- The one-run-at-a-time guard is per server process, as for the evidence review.

## Quality gate for the AI reading

`src/tests/fixtures/standardCheckGolden/cases.json` holds made-up cases: a number the vendor misses (72 hours against five business days), a control the vendor calls partial, a requirement nobody asked about, an instruction planted in a vendor comment and an instruction written as a requirement.

- **Replay (CI):** `src/tests/vendorStandardGolden.test.ts` runs hand-written model replies through the production checks and asserts exactly which readings reach a reviewer. `npm run eval:ai -- --standard` prints the scorecard. Replay proves the checks, not the model.
- **Live:** `npm run eval:ai -- --standard --live` with `GEMINI_API_KEY` set sends the same made-up text to the real model (one request per case, three in all) and passes when at least 80% of the requirements are read as a careful person would and none is read the wrong way round.

**Live run of the prompt (`standard-check-v1`), 27 Dec 2026: PASS** on gemini-3.5-flash, 3 made-up cases, 8 of 8 requirements read correctly, 0 the wrong way round (PR #479 comment 8121562849). One small run: it shows the prompt works, not how often it is right. A changed prompt needs a new live run before customers get it; that costs a few cents and needs the owner's OK for the spend. When the prompt changes, raise `STANDARD_CHECK_PROMPT_VERSION`; stored drafts then count as out of date and are hidden until the next run.

## Cost

One model call per press, only when the answers, the standard or the prompt changed since the last one. The live run above took 3 requests and cost about US$0.035 in all on gemini-3.5-flash, so roughly 1 cent per press on short made-up answers. A long questionnaire costs more: estimated up to 5 cents.

## Switching on and rollback

- Staging: the standard is on, the AI draft is off. Proof: Post-release QA, suite `vendor-standard`, on `deploy/staging` (made-up data; the run causes no model call).
- Production: the standard is on from Release 8 (`apphosting.prod.yaml`, `apphosting.production.yaml`), the AI draft is off. Switching the AI draft on is a separate decision of the owner.
- Rollback: remove the variables. Stored standards and checks stay and nothing reads them; the cards disappear. Reverting the PR has the same effect.
- Local: the local demo (`scripts/run-local-demo.mjs`) has the standard on and the AI draft off. `e2e/tests/local/vendor-standard.spec.mjs` walks Settings, the review screen and a rewording in a browser.
