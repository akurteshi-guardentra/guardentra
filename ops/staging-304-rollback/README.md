# #304 staging rollout and rollback (uploads stay off)

Prepared 2026-12-14 by Duet. **NOT RUN.** Staging only (`guardentra-staging`); nothing here touches production.
Every step that changes staging needs Dot's GO on the exact head **and** Atdhe's explicit yes. Nothing here costs money:
App Hosting re-serves an existing build, and rules releases are free.

## Rollout order (for reference; the rollback depends on it)

1. Read-only receipt **before** anything moves: `.\01-readonly-receipt.ps1 -Label before`. It records the live
   Firestore and Storage ruleset names, App Hosting backends, their live branch, traffic, recent builds, and
   `system/uploads`. Keep the `out\receipt-before-*.json`: the rollback needs the Firestore ruleset name from it.
2. Atdhe merges #304 into `release/rc-2026-10-08`. CI `promote-staging` fast-forwards `deploy/staging`;
   App Hosting builds and rolls out the merge SHA.
3. Check: `GET <staging>/api/portal/session` reports `uploadsEnabled: false`; `/api/health` is 200.
4. **Storage rules, then Firestore rules**, from the merge SHA (owner-gated, separate from the merge):
   `firebase deploy --only storage --project=guardentra-staging`, then
   `firebase deploy --only firestore:rules --project=guardentra-staging`.
   Storage first: from that point direct uploads are denied by rules, whatever app is served.
   The CLI may ask to grant the Storage service agent read access to Firestore (cross-service rules). If that
   is declined, `firestore.get` in storage.rules fails and every upload is denied (fails closed).
5. `.\01-readonly-receipt.ps1 -Label after`.

## What the rollback keeps and what it changes

| Layer | After rollback | Why |
|---|---|---|
| Storage rules | **#304 storage.rules stay live** | They deny every upload unless `system/uploads` is `{enabled:true}`. This is what keeps uploads off. |
| `system/uploads` | Untouched (must be missing or not `enabled:true`) | The script refuses to run otherwise. |
| Firestore rules | Back to the **pre-deploy** ruleset from the "before" receipt | The 36c80b5 portal echoes shortened evidence rows on autosave. The #304 Firestore rules deny that save while uploads are off, so the vendor's answers would be lost (Dot's legacy-row case). |
| App | Existing 36c80b5 staging build (no rebuild) | The last build before #304. |

Order: **Firestore rules first, then the app.** With the #304 app and the old Firestore rules, drafts still save
(the #304 portal leaves evidence out of draft writes). With the old app and the #304 Firestore rules, drafts are
denied. So the rules must move before the app does.

What this staging fallback does **not** give (Dot, Dec 14: 36c80b5 is not a qualified fallback for launch):
- No server-side upload denial in the app. Uploads stay blocked by Storage rules only; a vendor who tries
  the old upload UI gets an error.
- No answers-only Approve. Approvals made under #304 keep `approvalBasis: answers_only` in the
  stored data and audit event, but the 36c80b5 UI and PDF do not show it.

It is a way back for staging, not a launch rollback target. For launch, the #304 merge build is the proposed fallback for
any later candidate (see the plan thread).

### If the failure is found before step 4 (no rules deployed yet)

Staging still has its old rules, so 36c80b5 would allow uploads as it does today. To keep uploads off:
first deploy **only** the #304 storage rules (`firebase deploy --only storage --project=guardentra-staging` from
the merge SHA, owner-gated), then run the rollback script. It skips the Firestore step when the live ruleset already
equals the pre-deploy one.

## Running the rollback

```powershell
.\02-ROLLBACK-staging-304.ps1 -Backend <backend id from the receipt> -PreDeployFirestoreRuleset <rulesetName from receipt-before> -TargetSha 36c80b5
```

It stops at the first problem and changes nothing before the typed confirmation. In order:
1. Reads `system/uploads`; refuses if it is `enabled: true`.
2. Reads the live Storage ruleset and refuses unless its source contains `uploadsEnabled()`, which is
   only true once the #304 rules are live.
3. Finds the newest READY build of the backend whose source hash starts with `TargetSha`, and refuses if there is none.
   READY does not prove the container image survived cleanup; a rollout of a build whose image is gone fails at step 7,
   with Firestore rules already back on the old ruleset (safe: the #304 app saves drafts under them). The fallback then
   is a revert PR on the RC, which needs a new merge and Atdhe's yes.
4. Validates the rollout (`validateOnly=true`).
5. Asks you to type `guardentra-staging`.
6. Points the Firestore release at `PreDeployFirestoreRuleset`, unless it is already there.
7. Rolls out the existing build, waits, and reads back the traffic, both rules releases, `system/uploads`,
   `/api/health` and the unauthenticated `/api/portal/session` probe (a 4xx there is expected without a portal token), into `out\rollback-staging-<stamp>.json`.

Undo, which rolls staging forward again: roll out the #304 merge build from the App Hosting console. Then re-deploy
Firestore rules from the merge SHA. The order matters here too: app first, then the Firestore rules.

## Open items (need Atdhe's access, read-only)
- **Which staging backend is live?** The repo names two. `guardentra` in us-east4 is the one in STAGING_PROMOTION.md
  and the prod prechecks. `guardentra-staging` in us-central1 appears in older state docs. The receipt lists both,
  with their live branch.
- **Staging image cleanup policy.** It is unknown whether the 36c80b5 build image still exists, and whether the
  #304 build would be kept. Step 3 of the script checks the first question.
