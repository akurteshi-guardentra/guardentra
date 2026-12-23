# AI evidence review

Issues #335 (written answers) and #437 (uploaded files). Live on the assessment review screen (`/assessments`, review panel). Hidden modules are not involved; the older `POST /api/ai/evidence-review` used by `/vendors/legacy` is unchanged.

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
| A finding cannot be accepted after the vendor changes the answers | `handleAiReviewDecision` returns 409 when the source hash no longer matches, and also when the review was made with an older prompt version; the card hides Accept and Reject |
| A finding counts only after a reviewer accepts it | `handleAiReviewDecision`; the UI labels everything else "AI draft, not reviewed" |
| Findings lock when the assessment has a terminal decision | both handlers |
| Organization members with a claimed seat only; no portal sessions | router guard in `server/routes/ai.ts` plus `requireOrgAssessmentAccess` |
| Shared per-organization budget (#291) | `resolveGenerateOrganization` and `aiGenerateOrgLimit` on the generate route |
| Unchanged answers are not sent to the model twice | source hash check before the model call |
| Files are read only while uploads are switched on | `uploadsStateFor` reads `system/uploads`; `eligibleReviewFiles` returns nothing unless it is on. If the switch cannot be read, no review is started (503) and a stored review is shown as if uploads were off |
| Only files the malware scanner marked clean are read, at the generation it marked clean | `eligibleReviewFiles` in `src/lib/aiReview/reviewFiles.ts` (trust record `clean`, path of this assessment, recorded generation) and the pinned read in `server/lib/aiReviewFileReader.ts` |
| A quote from a file is found on the page it cites | `validateModelFindings`: field `file` is only ever checked against that page's text, which the server extracted |

## Data

- `assessment_ai_reviews/{assessmentId}`: the current review (model, prompt version, hash of what was read, findings with citations and reviewer decisions). Replaced reviews move to `versions/{reviewId}` under it.
- No Firestore rule matches this collection, so browsers and portal sessions cannot read or write it (`src/tests/firestore.rules.test.mjs`, "AI evidence review records are server-only"). All access goes through `/api/ai/assessment-review*`.
- Audit: `ai_review.generated` and `ai_review.finding_decided` are written to the durable audit journal in the same transaction as the record. Payloads carry ids, model, prompt version, the source hash and counts. They carry no vendor text and no reviewer note (#17).
- What is sent to Gemini: question text, the vendor's answers and comments for answered questions, up to 2,000 characters per field and 60,000 in total. Vendor and organization names are not added by us.
- With uploads switched on (#437), the text of clean uploaded PDF files is sent too, page by page, with the file name: up to 300,000 characters per review. A vendor's report names the vendor and its auditor, and such reports are usually shared under a confidentiality agreement. Before uploads are switched on in production, the customer-facing texts (privacy notice, subprocessor list, DPA) must say that uploaded documents are processed by the AI provider. Owner gate.
- File bytes and extracted text are held in memory for the request only. The review record stores the quotes, the sentence around each quote, and for each file its name, the question it was attached to, whether it was read and how many pages. The audit entry carries counts only.

## Uploaded files (#437)

Off wherever uploads are off (`docs/release/NO_UPLOAD_LAUNCH.md`). With the switch off nothing below runs and the review is exactly the written-answers review: same prompt, same prompt version, same source hash.

1. **Which files.** The files listed under `evidenceByQuestion` whose backend trust record is `clean`, belongs to this assessment's `portal/{assessmentId}/` path and carries a Storage generation. Type, size and generation come from the trust record, never from what the vendor's browser saved. Pending, failed and quarantined files, and files without a record, are never fetched.
2. **Reading.** The server fetches exactly the clean generation and extracts the text itself (`unpdf`, PDF only). The model never receives file bytes. A clean malware verdict does not make a file safe to parse: a PDF under 1 MB can inflate to hundreds of megabytes (measured: about 700 MB for a 300 KB file when parsed inside the server process). So the PDF is parsed in a separate operating-system process (`extractPdfTextInChild`), never in the process that serves requests. That process gets no environment variables, a 128 MB V8 heap limit and a 200 MB kernel limit on its data segment (`ulimit -d`), and the server kills it when its resident memory passes 200 MB, its output passes a size limit, or the time limit passes. If the kernel limit cannot be set, or the parser's memory cannot be seen, no file is parsed. Once per server process a small program that keeps allocating is run under the same wrapper (`kernelLimitEnforced`); if it is not stopped, the limit is not real on this platform and no file is parsed (`limit_not_enforced` in the log). Text is capped per page and in total while it is collected. If the parser dies, only that file is lost; it is listed as not read and the review continues. Only bytes that start with a `%PDF-` header reach the parser. Measured on 23 Dec 2026 in the build container: 200- and 400-page text PDFs are read in under a second; a 1 MB file inflating to 1,000 MB is stopped by the kernel limit, and by the watchdog alone at about 270 MB, in under a second. An address-space limit (`ulimit -v`) is not used: Node reserves about 1 GB of address space, so that limit either refuses ordinary reports or protects nothing.
   - This bounds resources; it is not a sandbox. The parser runs as the same user, with the same network, as the server. Script evaluation in the PDF library is off, but a flaw in that library that let a file run code would not be contained. Keep `unpdf` patched.
   - Not yet proven on the hosting platform: that `ulimit -d` is enforced and `/proc/<pid>/statm` can be read there. The code checks both and refuses to parse when they do not hold, so the failure mode is "files not read", shown on the card and logged as `start_failed`. The staging uploads rehearsal must show: a 200-page report is read, an inflating file is refused, instance memory stays flat.
3. **Limits.** 8 files opened per review, 10 MB per file, 400 pages per file, 8,000 characters per page, 300,000 characters of file text per review. Whole pages are sent in order until the limit; the card says how many pages of each file were read. At most 2 reviews read files at the same time in one server process; a further one is turned away before anything is fetched. One parse runs at a time and at most 3 wait. A parse has 20 seconds including its wait for a turn, a fetch has 15 seconds, and all files of one review share 40 seconds, measured again after each fetch. A file not read because of time, a busy parser, a failed fetch or a parser that could not start is marked "could not be read just now" and the same answers and files can be read again at most twice (`MAX_FILE_RETRIES`). A rerun is counted before any model call. It replaces the stored review only when everything read before was read again and more was added (`rerunOutcome`); otherwise the stored findings and their decisions are kept and no model call is made. When the reader was too busy to read anything, the request ends with "try again" (503): nothing is stored, no model call is made and no rerun is used up. One review runs per assessment at a time in a server process; a second request gets "already running" (409). A file the parser refuses, or that breaks a limit, stays "could not be opened". The server logs a reason code with an exit code or signal (no file name, path or text).
4. **Not read in this version.** Scanned PDFs without a text layer, images, Word and Excel files. The card lists each with the reason.
5. **Mapping to the questions.** The files prompt (`buildEvidenceReviewFilesPrompt`, version `evidence-review-files-v1`) asks for findings that cite both a page and the answer it relates to: support, conflict, an auditor's exception, a carve-out, a report that does not cover what the answer relies on, plus the report's own facts (kind, issuer, period, opinion). The card derives "Files mapped to the questions" from those findings, so every row is still a draft the reviewer accepts or rejects.
6. **Out of date.** The source hash covers the eligible files (path and generation). A new, replaced or no-longer-clean file, or the switch going off, marks the review out of date, and findings can then not be accepted. A review with a file that could not be read for a passing reason can be run again for the same inputs.
7. **Cost.** One model call per review, as before. Gemini price list on 23 Dec 2026: gemini-3.5-flash US$1.50 per 1M input tokens and US$9.00 per 1M output tokens. A written-answers review is an estimated 1 to 5 cents. A review with a 100-page report (about 300,000 characters, the cap) is an estimated 15 to 20 cents. These are estimates from character counts; `npm run eval:ai -- --live --files-only` prints the token counts the API reports. The per-organization AI limit (#291) applies unchanged; it is a rate limit (30 AI requests a minute per organization), not a spend cap. A review is paid for once per set of answers and files, so repeated clicks cost nothing. A daily cap on reviews with files per organization is a follow-up before production. The model deadline for a review with files is 90 seconds instead of 30, so with slow files a request can take up to about two and a half minutes; the hosting path has not been tried with a request that long.

## Limits to state plainly

- Without uploads it reviews written answers and comments only. With uploads on it also reads clean PDF files that have a text layer; see the section above for what it does not read.
- A quote from a file proves those words are on that page of the uploaded file. It does not prove the document is genuine or current; the reviewer opens the file to check.
- A grounded quote proves the vendor wrote those words. It does not prove the finding's reasoning is right. That is why each finding needs a reviewer.
- Very long questionnaires: answers past the 60,000 character budget are left out and the card says how many.
- It reads whatever the vendor has saved so far, including answers on an assessment the vendor has not submitted yet, the same answers the review panel already shows. A later change marks the review out of date.
- An unchanged assessment is not sent twice, so there is no "try again" for the same answers and prompt version.

## Retention

`assessment_ai_reviews/{assessmentId}` and its `versions/` hold copies of vendor quotes and the sentence around each quote. They are not removed when an organization admin deletes the assessment from the browser, because that delete does not pass through the server. `assessment_reviews` has the same gap today. Until a server-side delete path exists, deleting an assessment's data for a customer request must also remove these two paths (owner gate: deletion). Tracked on #335.

## Quality gate

`src/tests/fixtures/aiReviewGolden/cases.json` holds the golden set: small assessments with what a good review must and must not do.

- **Replay (CI):** `src/tests/aiEvidenceReviewGolden.test.ts` runs in the normal Vitest step. Each case carries a hand-written model reply built around one failure (invented quote, quote pinned on the wrong answer, instruction hidden in vendor text, verdicts, duplicates). The gate asserts exactly which findings reach a reviewer, and counts verdict wording with its own broader check that shares no code with the production filter. `npm run eval:ai` prints the scorecard. These replies are fixtures, not captured model output: replay proves the guardrails, not the model.
- **Files:** three of the cases carry synthetic report pages (`files` in the case) and run through the files prompt and the same checks: a report mapped to four questions, a document with text addressed to the AI, and a certificate that is not the report the answer names.
- **Live:** `npm run eval:ai -- --live` with `GEMINI_API_KEY` set sends the same cases (synthetic text only) to the real model and scores them: 0 ungrounded findings shown, recall of planted issues at least 80%, at most 1 finding on a sound answer. Findings with verdict-like wording are printed as `READ` lines for a person to check. Run it before changing the prompt or the model. It makes one request per case.

The files prompt has not had a live run yet. One is required before uploads are switched on anywhere a customer can reach (owner's OK for the spend, #437).

When the prompt changes, bump `AI_REVIEW_PROMPT_VERSION` (written answers) or `AI_REVIEW_FILES_PROMPT_VERSION` (reviews with files). Stored reviews then count as out of date and the next run replaces them. The card shows such a review as out of date ("review method updated"), its findings can no longer be accepted or rejected, and "Run again" replaces it. A review on an assessment that already has a recorded decision is a closed record and is not marked.

Deploy impact of a version bump: every open review made with the older version is frozen until someone presses "Run again". That run costs one model call from the organisation's AI budget and replaces the draft, including accept/reject choices already made on it (the old version is archived). Findings accepted before the update can still be added to the decision notes from the frozen review; do that before running again, because the archive has no screen. If the AI is unavailable or the budget is used up, the frozen review cannot be replaced until it is available again. After a rollback to code without this marking, newer reviews stay usable and are replaced only when someone runs the review again after the answers change.

Hosted check: the staging journey (`e2e/tests/journey`) presses "Review answers with AI" once on its synthetic assessment and prints one line, `AI_REVIEW PASS|UNAVAILABLE|FAIL|NOT_RUN` with counts only. It is a note in the run log, not one of the 16 journey steps. PASS means the hosted endpoint answered with a well-formed review; it does not measure finding quality (that is the golden-set gate), and `reused=true` means no model call was made.

## Rollback

Revert the PR. `assessment_ai_reviews` documents can stay; nothing else reads them. For file reading alone: with uploads off it does nothing; after a revert, reviews made with the files prompt show as out of date ("review method updated") until run again.
