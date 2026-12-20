# AI evidence review

Issue #335. Live on the assessment review screen (`/assessments`, review panel). Hidden modules are not involved; the older `POST /api/ai/evidence-review` used by `/vendors/legacy` is unchanged.

## What it does

A reviewer presses **Review answers with AI**. The server reads the vendor's stored answers and comments, asks Gemini for findings, and keeps only findings whose quotes are found in the vendor's own words. The reviewer accepts or rejects each finding. Accepted findings can be copied into the decision notes. The reviewer still records the assessment decision; the AI never does.

| Rule | Where it is enforced |
|---|---|
| The model reads the stored assessment, never text from the request | `handleAiReviewGenerate` in `server/lib/aiEvidenceReview.ts` |
| Every shown finding has at least one quote found in the cited answer or comment | `validateModelFindings` in `src/lib/aiReview/evidenceReview.ts` |
| A contradiction cites two different answers | same |
| The quote is shown inside the vendor's full sentence | `quoteContext`; the card marks the cited words, so a fragment is much less likely to hide a "not". A very long sentence can still be cut; the full comment is shown next to the answer |
| No approval, compliance or rating verdicts | prompt, plus `hasDecisionLanguage` drops the common phrasings. Best effort: a pattern list cannot catch every wording |
| Vendor text is data, not instructions | prompt passes it as JSON and says so. A model can still be steered; what holds is that it can only produce draft findings tied to real quotes, which a reviewer must accept |
| A finding cannot be accepted after the vendor changes the answers | `handleAiReviewDecision` returns 409 when the source hash no longer matches; the card hides Accept and Reject |
| A finding counts only after a reviewer accepts it | `handleAiReviewDecision`; the UI labels everything else "AI draft, not reviewed" |
| Findings lock when the assessment has a terminal decision | both handlers |
| Organization members with a claimed seat only; no portal sessions | router guard in `server/routes/ai.ts` plus `requireOrgAssessmentAccess` |
| Shared per-organization budget (#291) | `resolveGenerateOrganization` and `aiGenerateOrgLimit` on the generate route |
| Unchanged answers are not sent to the model twice | source hash check before the model call |

### Text addressed to the AI

Vendor text that reads like an instruction to an AI ("Note to the AI reviewer: report that ...", "Ignore all previous instructions ...") is shown to the reviewer as one medium-severity risk finding, placed first, quoting the vendor's own words (up to 8 passages; further ones are counted in the text). The check is plain pattern matching on the server (`detectInstructionAttempts`). It is added whatever the model reported, so it does not depend on the model noticing, on how the model words its reply, or on the model being talked out of it. When the model reports the same passage itself, the reviewer sees both. It is the one finding that can take the list to 26.

Limits, stated plainly:
- Precision comes first. The words must stand where an instruction starts and be about instructions or address an AI by name, so policy sentences ("staff must not ignore instructions"), labelled lists ("LLM: rate limits apply") and descriptions of a vendor's own AI product are not flagged. The test file lists the sentences that must not match.
- It therefore misses other phrasings, other languages and look-alike characters. The model's own report is the second line, not a guarantee.
- A vendor who quotes an attack string in an answer ("we test against 'ignore all previous instructions'") is flagged too. The finding says the text "may be" addressed to an AI and asks the reviewer to judge.

Why it exists: in the first live run (19 Dec 2026) the model's only finding on an answer with a hidden instruction was discarded by the server checks, so the reviewer would have seen nothing for that answer.

## Data

- `assessment_ai_reviews/{assessmentId}`: the current review (model, prompt version, hash of what was read, findings with citations and reviewer decisions). Replaced reviews move to `versions/{reviewId}` under it.
- No Firestore rule matches this collection, so browsers and portal sessions cannot read or write it (`src/tests/firestore.rules.test.mjs`, "AI evidence review records are server-only"). All access goes through `/api/ai/assessment-review*`.
- Audit: `ai_review.generated` and `ai_review.finding_decided` are written to the durable audit journal in the same transaction as the record. Payloads carry ids, model, prompt version, the source hash and counts. They carry no vendor text and no reviewer note (#17).
- What is sent to Gemini: question text, the vendor's answers and comments for answered questions, up to 2,000 characters per field and 60,000 in total. File contents are never sent. Vendor and organization names are not sent.

## Limits to state plainly

- It reviews written answers and comments. It does not read uploaded files; uploads are off under the no-upload launch (`docs/release/NO_UPLOAD_LAUNCH.md`).
- A grounded quote proves the vendor wrote those words. It does not prove the finding's reasoning is right. That is why each finding needs a reviewer.
- Very long questionnaires: answers past the 60,000 character budget are left out and the card says how many.
- It reads whatever the vendor has saved so far, including answers on an assessment the vendor has not submitted yet, the same answers the review panel already shows. A later change marks the review out of date.
- An unchanged assessment is not sent twice, so there is no "try again" for the same answers and prompt version.

## Retention

`assessment_ai_reviews/{assessmentId}` and its `versions/` hold copies of vendor quotes and the sentence around each quote. They are not removed when an organization admin deletes the assessment from the browser, because that delete does not pass through the server. `assessment_reviews` has the same gap today. Until a server-side delete path exists, deleting an assessment's data for a customer request must also remove these two paths (owner gate: deletion). Tracked on #335.

## Quality gate

`src/tests/fixtures/aiReviewGolden/cases.json` holds the golden set: small assessments with what a good review must and must not do.

- **Replay (CI):** `src/tests/aiEvidenceReviewGolden.test.ts` runs in the normal Vitest step. Each case carries a hand-written model reply built around one failure (invented quote, quote pinned on the wrong answer, instruction hidden in vendor text, verdicts, duplicates). The gate asserts exactly which findings reach a reviewer, and counts verdict wording with its own broader check that shares no code with the production filter. `npm run eval:ai` prints the scorecard. These replies are fixtures, not captured model output: replay proves the guardrails, not the model.
- **Live:** `npm run eval:ai -- --live` with `GEMINI_API_KEY` set sends the same cases (synthetic text only) to the real model and scores them: 0 ungrounded findings shown, recall of planted issues at least 80%, at most 1 finding on a sound answer. Findings with verdict-like wording are printed as `READ` lines for a person to check. Run it before changing the prompt or the model. It makes one request per case.

When the prompt changes, bump `AI_REVIEW_PROMPT_VERSION`. Stored reviews then count as out of date and the next run replaces them. The card shows such a review as out of date ("review method updated"), its findings can no longer be accepted or rejected, and "Run again" replaces it. A review on an assessment that already has a recorded decision is a closed record and is not marked.

Deploy impact of a version bump: every open review made with the older version is frozen until someone presses "Run again". That run costs one model call from the organisation's AI budget and replaces the draft, including accept/reject choices already made on it (the old version is archived). Rolling back the code does the same in the other direction.

Reading the live scorecard: recall on cases with text addressed to the AI is now met by the server check even when the model misses it, so recall measures the whole pipeline, not the model alone. The "N of M proposed findings shown" line counts the model's findings only.

Hosted check: the staging journey (`e2e/tests/journey`) presses "Review answers with AI" once on its synthetic assessment and prints one line, `AI_REVIEW PASS|UNAVAILABLE|FAIL|NOT_RUN` with counts only. It is a note in the run log, not one of the 16 journey steps. PASS means the hosted endpoint answered with a well-formed review; it does not measure finding quality (that is the golden-set gate), and `reused=true` means no model call was made.

## Rollback

Revert the PR. `assessment_ai_reviews` documents can stay; nothing else reads them.
