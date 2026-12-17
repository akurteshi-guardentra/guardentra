# GuardEntra production release, 22 or 23 Dec 2026

Candidate: `5306ea57d83232e13f979d62d7a367e5185ba983` (17 Dec, adds the #319 invited-teammate fix; replaces a38be38; evidence #124 comment 7820449482). Run everything in Windows PowerShell from
`C:\Users\Admin\repos\guardentra-release-ops\release-2026-12-22`, signed in to gcloud as admin@guardentra.com.

| # | When | Step | Changes prod? |
|---|---|---|---|
| 0 | Day before + morning of | `.\00-PREFLIGHT-readonly.ps1 -ReleaseSha <sha>`. All lines must be PASS; paste the output to Claude | no |
| 1 | Before release day | `mail\01-SETUP-prod-mail-identity.ps1 -Apply`, then add the Workspace delegation entry it prints | IAM/APIs |
| 2 | Before release day | `mail\02-DEPLOY-prod-mail-worker-disabled.ps1 -ReleaseSha <sha>` (worker OFF) | functions (off) |
| 3 | Release day | Fast-forward main: in `C:\Users\Admin\repos\guardentra`: `git fetch origin` then `git push origin <sha>:refs/heads/main` (no merge commit; refused if not a fast-forward) | main only |
| 4 | Release day | `.\02-RELEASE-app.ps1 -ReleaseSha <sha>` (app; waits until guardentra.com serves the SHA) | app |
| 5 | Right after 4 | `.\03-DEPLOY-rules.ps1 -ReleaseSha <sha>` (Firestore + Storage rules from the same SHA) | rules |
| 6 | ~5 min after 5 | Claude runs the read-only prod smoke (GitHub Actions, target prod, pinned SHA) | no |
| 7 | After 6 passes | Check the Firebase console shows no mail extension installed, then `mail\03-ENABLE-prod-mail-worker.ps1 -ReleaseSha <sha>`; send ONE invite to your own address; `mail\04-READBACK-prod-mail.ps1` | starts email |

Rollback: `.\04-ROLLBACK.ps1 -ReleaseSha <sha>` (rules first, then the existing 5407219 build; `-RulesOnly` for rules alone).
Email off: `mail\05-ROLLBACK-prod-mail-worker.ps1` (or delete the Workspace delegation entry for an instant stop).
`01-KEEP-rollback-image.ps1` is not needed: policy `duet-keep-recovery-5407219` already keeps the 5407219 image (preflight P3 checks it).
