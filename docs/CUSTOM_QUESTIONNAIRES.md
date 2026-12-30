# Custom questionnaires (#528)

A workspace writes its own questions for vendors and sends them like the Guardentra packs.

## What a person does

1. **Settings, "Your own questionnaires"** (administrators): add a questionnaire, give it a name, write the questions. Each question has an answer type (Yes / No / Partially / Not applicable, one of your own answers, or several of your own answers) and one of the five topics of the vendor's questionnaire. Members can read the list.
2. **New assessment, tab "Custom"**: pick one or more questionnaires. They are added to the packs picked on the other tabs; with no pack picked, the questionnaire is sent on its own.
3. The vendor answers the questions in the same questionnaire, under the topic chosen. The reviewer sees them with the other answers; the PDF report and the answer summary include them.

## Limits

| | |
|---|---|
| Questionnaires per workspace | 10 |
| Questions per questionnaire | 50 |
| Own questions in one assessment | 100 |
| Name | 3 to 80 characters, unique in the workspace |
| Question | 10 to 300 characters, no repeats inside a questionnaire |
| Own answers | 2 to 8, up to 80 characters each |

Hidden and text-direction characters are removed from names, questions and answers.

## How it is stored

- `organizations/{orgId}/serverSettings/customQuestionnaires`: `{ version, questionnaires, updatedAt, updatedBy, updatedByName }`, plus a copy of every version under `versions/{n}`. No security rule matches the path, so no browser reads or writes it. There is **no `firestore.rules` change**.
- Routes: `GET /api/org/questionnaires` (any member with a claimed seat, own workspace only) and `POST /api/org/questionnaires` (administrators; the whole list with the version looked at, so a second editor is shown the newer list instead of replacing it).
- A questionnaire and a question keep their id across edits. New ids come from the server (`cq_…`, `cqq_…`).
- Audit journal, in the same transaction as the save: `organization.custom_questionnaires_changed` with the version, counts and a hash of the text. The text itself is not in the journal.

## How it reaches the vendor

`POST /api/org/assessment-create` accepts `customQuestionnaireIds`. The browser sends only ids; the server reads the questions from the workspace the caller acts in, inside the create transaction, and copies them into the assessment after the pack questions:

- question ids continue the pack numbering (`q_N`); `controlKey` is `custom:{questionnaireId}:{questionId}`;
- the size limit of the assessment tier (Lite, Standard, Enhanced) applies to pack questions only;
- a question whose wording is already in the assessment is not asked twice;
- `frameworks` contains `custom` exactly when a questionnaire was chosen; `frameworkName` (which the vendor sees) lists the questionnaire names; the assessment also keeps `customQuestionnaires` (id, name, size) and `customQuestionnairesVersion`;
- the `assessment.created` journal entry names the questionnaire ids and the version.

An assessment keeps the copy it was created with. Editing or removing a questionnaire later changes nothing that was already sent. An id that is not stored for the workspace (removed meanwhile, or another workspace's id) refuses the whole request with 409.

## Switch

`CUSTOM_QUESTIONNAIRES_ENABLED` (`true` or `1`). Absent means off: the Settings card is not shown, the "Custom" tab says the feature is not available, the save route and an assessment with `customQuestionnaireIds` are refused, and nothing is read. The local demo and the look check turn it on. No hosting file sets it yet.

Rollback: set the switch to `false`. Stored questionnaires stay, and assessments already sent keep their questions and stay answerable and reviewable.

## Not in this version

- Bulk send offers the Guardentra packs only.
- Partner staff cannot pick a client's questionnaires (the read route is the caller's own workspace).
- No free-text answer type: the vendor adds text in the comment box under every question.
- No plan check: like every other feature today, it is not tied to a price plan.
- The AI evidence review reads the answers like any other; the "why we ask" notes exist only for Guardentra questions.

## Tests

- `src/tests/customQuestionnaires.test.ts`: input rules, question building, routes.
- `src/tests/customQuestionnaires.firestore.test.ts` (in `npm run test:mail-worker-firestore`): versions, journal, create with questionnaires, other workspace's ids, switch off.
- `src/tests/CustomQuestionnairesCard.test.tsx`: the Settings card.
- `e2e/tests/local/custom-questionnaires.spec.mjs` (in `npm run test:browser-local`): write, send alone, vendor answers, review.
