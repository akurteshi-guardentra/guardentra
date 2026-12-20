# #73 staging scanner rehearsal: run sheet

Staging only. Approved 20 Dec 2026 18:40Z (under US$1). The scanner VM costs about US$0.07 an hour while it
runs, so do steps 1 to 5 in one sitting (about 30 to 45 minutes) and always finish with step 5.

PC folder: C:\Users\Admin\repos\guardentra-release-ops\73-staging-rehearsal\ . Normal Windows PowerShell
window (not ISE), gcloud signed in as admin@guardentra.com. First: `Unblock-File .\REHEARSAL.ps1`

| # | What | Command |
|---|---|---|
| 1 | Look only | `.\REHEARSAL.ps1` and paste the output to Claude |
| 2 | Start the scanner, staging uploads on | `.\REHEARSAL.ps1 -Start` |
| 3 | Two test uploads | by hand on staging, below |
| 4 | Read the stored results | `.\REHEARSAL.ps1 -Check -AssessmentId <id>` once per assessment |
| 5 | Uploads back as before, scanner off | `.\REHEARSAL.ps1 -Stop` |

## Step 3: the two test uploads (synthetic files only, never a real document)

Staging: https://guardentra--guardentra-staging.us-east4.hosted.app . Use a test vendor with your own email and
two separate assessments.

Test files: `C:\Users\Admin\repos\scan-test-73\` (the folder from October). The clean file is any one-line PDF
exported from Word. The test "virus" is the harmless EICAR text named `eicar-test.pdf`; Windows Defender deletes
it unless that folder has a temporary exclusion (Windows Security > Virus & threat protection > Manage settings >
Exclusions). To create it again:

```powershell
$dir = 'C:\Users\Admin\repos\scan-test-73'; New-Item -ItemType Directory -Force $dir | Out-Null
[IO.File]::WriteAllText("$dir\eicar-test.pdf", 'X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-' + 'ANTIVIRUS-TEST-FILE!$H+H*')
```

**Assessment A (clean file).** Send the assessment, open the portal link, upload the clean PDF on a question that
asks for evidence. Expected: "Waiting for the virus check", then within about a minute (reload) "Virus check
passed". Submit. As reviewer: the file opens and Approve works.

**Assessment B (test virus).** Send a second assessment, upload `eicar-test.pdf`. Expected after about a minute:
blocked by the security check. Submit. As reviewer: the file cannot be opened and Approve is blocked. Then Reject
it to close it out.

If a file stays on "Waiting for the virus check" for more than 3 minutes or reads as failed: stop, run step 4
for that assessment, then step 5, and paste both outputs to Claude.

Afterwards: delete `eicar-test.pdf` and remove the Defender exclusion. The two test assessments stay on staging
as evidence.

## Undo

Step 5 is the undo: it puts the staging uploads switch back to what it was and stops the VM. If it reports
that the VM stop failed, run it again or stop `guardentra-staging-clamav-01` in the Cloud console.
