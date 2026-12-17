# 02-DEPLOY-prod-mail-worker-disabled.ps1  CHANGES PROD (owner OK needed: "mail M2").
#   .\02-DEPLOY-prod-mail-worker-disabled.ps1 -ReleaseSha <40-char release SHA>
# Builds the Gmail mail worker from the release SHA (packager target production, pinned to
# guardentra-prod) and deploys it DISABLED (MAIL_WORKER_ENABLED=false). It sends nothing.
# Same code that runs on staging. Works in a new %TEMP% folder; your checkout is not touched.
# Then grants run.invoker on the two worker services to the worker SA (fix learned on staging).
# Never: enable, rules, indexes, secrets, DNS, app rollout.
# Rollback: gcloud functions delete deliverMail --region us-central1 --project guardentra-prod --quiet
#           gcloud functions delete recoverMail --region us-central1 --project guardentra-prod --quiet
param([Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$ReleaseSha)
& {
  $ErrorActionPreference = 'Stop'
  $env:CLOUDSDK_CORE_DISABLE_PROMPTS = '1'
  $p = 'guardentra-prod'; $sa = "mail-worker@$p.iam.gserviceaccount.com"; $mbx = 'admin@guardentra.com'
  $work = Join-Path $env:TEMP ("gentra-prodmail-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  $out = Join-Path $work 'pkg\guardentra-mail'; $rcpt = Join-Path $work 'receipt\mail-worker.receipt.json'
  if ((gcloud config get-value account 2>$null) -ne $mbx) { throw "gcloud account is not $mbx. Nothing changed." }
  $loc = (gcloud firestore databases describe --database='(default)' --project $p --format='value(locationId)')
  if ($loc -ne 'nam5' -and $loc -ne 'us-central1') { throw "Prod Firestore is in $loc; the worker region us-central1 would not match. Stop and tell Claude. Nothing changed." }
  $haveSa = & { $ErrorActionPreference = 'Continue'; [bool](gcloud iam service-accounts describe $sa --project $p --format='value(email)' 2>$null) }
  if (-not $haveSa) { throw 'Run 01-SETUP first. Nothing changed.' }

  "== 1. Fresh clone at $ReleaseSha"
  git clone --quiet https://github.com/akurteshi-guardentra/guardentra.git (Join-Path $work 'src')
  Set-Location (Join-Path $work 'src'); git checkout --quiet $ReleaseSha
  if ((git rev-parse HEAD) -ne $ReleaseSha) { throw 'Checkout SHA mismatch.' }
  npm ci --ignore-scripts --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }

  "== 2. Package (target production)"
  node scripts/prepare-mail-worker-package.mjs --source-sha $ReleaseSha --target production --project-id $p `
    --provider gmail_api --database '(default)' --region us-central1 --service-account $sa `
    --mail-from $mbx --gmail-sender $mbx --out-dir $out --receipt $rcpt
  if ($LASTEXITCODE -ne 0) { throw 'packager failed' }

  "== 3. Params (DISABLED)"
  @"
MAIL_WORKER_ENABLED=false
MAIL_WORKER_CUTOVER_AT=
MAIL_WORKER_DATABASE=(default)
MAIL_WORKER_REGION=us-central1
MAIL_WORKER_SERVICE_ACCOUNT=$sa
MAIL_GMAIL_SENDER=$mbx
MAIL_FROM=$mbx
MAIL_FROM_NAME=GuardEntra
MAIL_REPLY_TO=
"@ | Set-Content -Encoding ascii (Join-Path $out ".env.$p")

  "== 4. Deploy codebase guardentra-mail (disabled)"
  Set-Location $out
  npm ci --ignore-scripts --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'npm ci in package folder failed' }
  & (Join-Path $work 'src\node_modules\.bin\firebase.cmd') deploy --only functions --project $p --non-interactive --force
  if ($LASTEXITCODE -ne 0) { throw 'firebase deploy failed (if not logged in: npx firebase login, then re-run)' }

  "== 5. run.invoker for the worker SA on both services"
  foreach ($svc in 'delivermail','recovermail') {
    gcloud run services add-iam-policy-binding $svc --region us-central1 --project $p --member "serviceAccount:$sa" --role roles/run.invoker --format=none
    if ($LASTEXITCODE -ne 0) { throw "run.invoker grant on $svc failed" }
  }

  "== 6. Read-back"
  gcloud functions list --project $p --regions us-central1 --format='table(name,state,serviceConfig.serviceAccountEmail,updateTime)'
  gcloud functions describe deliverMail --region us-central1 --project $p --format='value(state,serviceConfig.environmentVariables.MAIL_WORKER_ENABLED,eventTrigger.eventType)'
  Get-Content $rcpt | Select-String -Pattern '"sourceSha"|"target"|"projectId"|"bundle"'
  $en = gcloud functions describe deliverMail --region us-central1 --project $p --format='value(serviceConfig.environmentVariables.MAIL_WORKER_ENABLED)'
  if ($en -ne 'false') { throw "MAIL_WORKER_ENABLED read back as '$en', expected false. Run 05-ROLLBACK." }
  "DONE. Worker deployed DISABLED from $ReleaseSha. Package: $work. Paste this output into the thread."
}
