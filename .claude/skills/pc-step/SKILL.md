---
name: pc-step
description: Use when a step must run on the owner's PC (their gcloud/firebase sign-in or a local-only check): prepare the script, hand it to the owner and Duet, and record the pasted result.
---

# PC step (owner and Duet)

Work on the owner's PC is limited to `C:\Users\Admin\repos`. The shell there is Windows PowerShell.

1. Write the script in `/mnt/project-files/ops/<task>/` with a numbered name. Read-only scripts start with `0x-readonly`; anything that changes state is in capitals (`03-DEPLOY-...`, `04-ROLLBACK-...`) and has its rollback script next to it.
2. Each script prints the project, account and SHA it acts on before doing anything, and stops if they do not match.
3. Copy it to `C:\Users\Admin\repos\guardentra-release-ops\<task>\` (Duet or the device folder tools). Never copy secrets, keys or tokens.
4. Read-only scripts Duet may run. State-changing scripts go through `owner-approval-packet`, and the owner runs them.
5. The owner pastes the output into the lane thread. Pasted text arrives HTML-escaped; decode before reading.
6. Post the result with `evidence-comment`, labelled OWNER REPORTED unless you verified it yourself.
