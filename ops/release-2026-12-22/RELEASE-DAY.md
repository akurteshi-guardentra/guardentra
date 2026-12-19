# GuardEntra production release, 22 or 23 Dec 2026

Candidate: `a6035a91cd6cac4c203839aa1610a4817d77cf2d` (17 Dec: #319 invite fix + #321/#322 blank-page-after-deploy fix + #323 test diagnostics; replaces 5306ea5). Run everything in Windows PowerShell from
`C:\Users\Admin\repos\guardentra-release-ops\release-2026-12-22`, signed in to gcloud as admin@guardentra.com.

| # | When | Step | Changes prod? |
|---|---|---|---|
| 0 | Day before + morning of | `.\00-PREFLIGHT-readonly.ps1 -ReleaseSha <sha>`. All lines must be PASS; paste the output to Claude | no |
| 1 | DONE 17 Dec 20:15Z (#72 comment 7819567150) | `mail\01-SETUP-prod-mail-identity.ps1 -Apply`, then add the Workspace delegation entry it prints (client ID 113213807980535042105, scope `https://www.googleapis.com/auth/gmail.send` only). **Confirm in admin.google.com that the entry exists before step 7** | IAM/APIs |
| 2 | DONE 17 Dec 20:53Z from a38be38 (#72 comment 7820811935) | `mail\02-DEPLOY-prod-mail-worker-disabled.ps1 -ReleaseSha <sha>` (worker OFF). No re-run needed: the package built from a6035a9 is byte-identical (bundle `sha256:c68adea9…`, same package.json and lock; rebuilt and compared 19 Dec), and 03-ENABLE accepts the a38be38 package because only a non-mail script line changed in package.json | functions (off) |
| 3 | Release day | Fast-forward main: in `C:\Users\Admin\repos\guardentra`: `git fetch origin` then `git push origin <sha>:refs/heads/main` (no merge commit; refused if not a fast-forward) | main only |
| 4 | Release day | `.\02-RELEASE-app.ps1 -ReleaseSha <sha>` (app; waits until guardentra.com serves the SHA) | app |
| 5 | Right after 4 | `.\03-DEPLOY-rules.ps1 -ReleaseSha <sha>` (Firestore + Storage rules from the same SHA) | rules |
| 6 | ~5 min after 5 | Claude runs the read-only prod smoke (GitHub Actions, target prod, pinned SHA) | no |
| 7 | After 6 passes | Check the Firebase console shows no mail extension installed, then `mail\03-ENABLE-prod-mail-worker.ps1 -ReleaseSha <sha>`; send ONE invite to your own address; `mail\04-READBACK-prod-mail.ps1` | starts email |
| 8 | After 7 | **Owner launch check on guardentra.com** (covers the three checks Dot asked for on 17 Dec; staging automation covers them except the real inbox link): in your own test org, (a) open the invite from step 7 **from your inbox** and confirm the vendor portal opens for that assessment, shows the uploads-off notice and has no file picker; (b) answer and submit; (c) record an **Approved** decision; (d) sign out, sign in again, confirm the review still says Approved with your notes; (e) print the decision packet and confirm it says Approved. Tell Claude PASS/FAIL per letter. Keep the test org until a separate cleanup decision | test data in your own org |
| 9 | After 8 passes | Protect `main` (AGENTS.md target): Claude applies `05-PROTECT-main.json` via the GitHub API on your word "protect main", then reads it back. Done after the fast-forward because it requires pull requests into main from then on | GitHub settings only |

Rollback: `.\04-ROLLBACK.ps1 -ReleaseSha <sha>` (rules first, then the existing 5407219 build; `-RulesOnly` for rules alone).
Email off: `mail\05-ROLLBACK-prod-mail-worker.ps1` (or delete the Workspace delegation entry for an instant stop).
`01-KEEP-rollback-image.ps1` is not needed: policy `duet-keep-recovery-5407219` already keeps the 5407219 image (preflight P3 checks it).

## Recovery plan (production)

| Situation | Action | Time |
|---|---|---|
| App or rules misbehave after release | `.\04-ROLLBACK.ps1 -ReleaseSha <sha>`: Firestore + Storage rules back to the preflight rulesets (efdb7dee / 76913163), then the existing 5407219 build (kept by `duet-keep-recovery-5407219`; no rebuild). Pre-validated before it changes anything | ~5 min |
| Only the rules are wrong | `.\04-ROLLBACK.ps1 -ReleaseSha <sha> -RulesOnly` | seconds |
| Email misbehaves | `mail\05-ROLLBACK-prod-mail-worker.ps1` (worker off; queued mail waits), or delete the Workspace delegation entry for an instant stop | 1-3 min |
| Data loss or corruption | Preflight P7 reports point-in-time recovery, delete protection and backup schedules for the prod database. If they are off, there is no restore point: turning them on is a separate owner decision (PITR and backups cost a little storage) | - |
| Uploads must stay off | `system/uploads` missing = off; no code change or deploy turns it on (NO_UPLOAD_LAUNCH.md) | - |

Staging evidence for the release gate: app-only rollback rehearsal 17 Dec (back to the previous app in 48 s, forward again in ~5 min, rules untouched); hosted journey on every candidate (#124).
