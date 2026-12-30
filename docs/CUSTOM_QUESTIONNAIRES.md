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
| All text of a workspace together | 300,000 bytes (ten questionnaires of fifty full-length questions fit) |

Hidden and text-direction characters are removed from names, questions and answers; the joiners some scripts need for spelling are kept.

A question already asked in the same words by a chosen pack or questionnaire is asked once. A questionnaire that would add no question at all is refused, and the count stored on the assessment is what was really asked. The sender's page sends the version of the list it showed; if an administrator saved a change since, the sender is asked to reload and choose again.

## How it is stored

- `organizations/{orgId}/serverSettings/customQuestionnaires`: `{ version, questionnaires, updatedAt, updatedBy, updatedByName }`, plus a copy of every version under `versions/{n}`. No security rule matches the path, so no browser reads or writes it. Storing them needed no `firestore.rules` change; the rules that keep a sent or unsent questionnaire server-written came with #553.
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

`CUSTOM_QUESTIONNAIRES_ENABLED` (`true` or `1`). Absent means off: the Settings card is not shown, the "Custom" tab says the feature is not available, the save route and an assessment with `customQuestionnaireIds` are refused, and nothing is read. The local demo and the look check turn it on. **Staging sets it** (`apphosting.staging.yaml`), so there the plan alone decides who gets the feature; the proof is `e2e/tests/paid-companies/staging-paid-questionnaires.spec.mjs` in the `paid-companies` suite of Post-release QA (the made-up Enterprise company writes and removes a questionnaire, the Free regression account gets the plan note). **Production sets it** (`apphosting.prod.yaml`, `apphosting.production.yaml`) from the release that carries this line; the security rules of release-candidate commit `8ae06ae` are published in production before that rollout. The whole round on staging (send to a made-up vendor, answer, review) is `staging-paid-questionnaire-send.spec.mjs` in the same suite.

Rollback: remove the switch (or set it to `false`) and roll out. Stored questionnaires stay, and assessments already sent keep their questions and stay answerable and reviewable.

## Plan

Custom questionnaires are part of the **Professional** plan and every higher one (`PLAN_FEATURES.customQuestionnaires`, see [Plans in the app](PLAN_FEATURES.md)). The server decides, in three places:

- `GET /api/org/questionnaires`: a workspace below the plan gets `plan.allowed: false` and an empty list; its stored list is not read. This is a normal answer, not an error, because every "New assessment" asks.
- `POST /api/org/questionnaires`: refused with `403` and `code: 'plan_feature_required'`, decided in the saving transaction.
- `POST /api/org/assessment-create` with `customQuestionnaireIds`: refused the same way, decided in the creating transaction. Sending packs alone is not affected.

The browser shows the usual plan note ("Custom questionnaires is part of the Professional plan. See plans") in the Settings card and on the Custom tab, from the server's answer. A plan counts only while it is paid for. When a plan ends, the stored questionnaires stay where they are but cannot be changed or sent; assessments already sent keep their questions and stay answerable and reviewable.

The price page lists the feature without "(planned)" since the pull request that switched it on for production.

## Not in this version

- Bulk send offers the Guardentra packs only.
- Partner staff cannot pick a client's questionnaires (the read route is the caller's own workspace).
- No free-text answer type: the vendor adds text in the comment box under every question.
- The AI evidence review reads the answers like any other; the "why we ask" notes exist only for Guardentra questions.

## Tests

- `src/tests/customQuestionnaires.test.ts`: input rules, question building, routes.
- `src/tests/customQuestionnaires.firestore.test.ts` (in `npm run test:mail-worker-firestore`): versions, journal, create with questionnaires, other workspace's ids, switch off.
- `src/tests/CustomQuestionnairesCard.test.tsx`: the Settings card.
- `e2e/tests/local/custom-questionnaires.spec.mjs` (in `npm run test:browser-local`): write, send alone, vendor answers, review.
