# 03-ENABLE-prod-mail-worker.ps1  CHANGES PROD: starts sending email (owner OK needed: "mail M3").
# Run on release day AFTER the new app is live, and after the Workspace delegation entry exists.
#   1. Checks the worker is deployed and still disabled, from the same release SHA
#   2. Refuses if any Firebase extension instance exists (no second consumer of `mail`)
#   3. Creates the index mail(delivery.owner ASC, delivery.dueAt ASC) if missing; waits READY
#   4. MAIL_WORKER_CUTOVER_AT = now (UTC), MAIL_WORKER_ENABLED=true; redeploys the SAME package
# Mail queued BEFORE the cutover time (the old November backlog) is never sent.
# Then: send ONE invite on guardentra.com from your own test org to your own address, run 04-READBACK.
# Rollback: 05-ROLLBACK (worker off). Instant stop with no deploy: delete the delegation entry.
param([Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$ReleaseSha)
& {
  $ErrorActionPreference = 'Stop'
  $env:CLOUDSDK_CORE_DISABLE_PROMPTS = '1'
  $p = 'guardentra-prod'
  if ((gcloud config get-value account 2>$null) -ne 'admin@guardentra.com') { throw 'gcloud account is not admin@guardentra.com. Nothing changed.' }
  $work = Get-ChildItem $env:TEMP -Directory -Filter 'gentra-prodmail-*' | Sort-Object LastWriteTime -Descending |
    Where-Object { Test-Path (Join-Path $_.FullName 'receipt\mail-worker.receipt.json') } | Select-Object -First 1
  if (-not $work) { throw 'No package folder from 02-DEPLOY found in %TEMP%. Nothing changed.' }
  $out = Join-Path $work.FullName 'pkg\guardentra-mail'
  $receipt = Get-Content (Join-Path $work.FullName 'receipt\mail-worker.receipt.json') -Raw | ConvertFrom-Json
  if ($receipt.projectId -ne $p -or $receipt.target -ne 'production') { throw "Package is $($receipt.target)/$($receipt.projectId). Nothing changed." }
  if ($receipt.sourceSha -ne $ReleaseSha) {
    # A package built from an earlier candidate is accepted only if nothing the worker is built from
    # changed between that commit and the release SHA (GitHub compare, public repo).
    $cmp = Invoke-RestMethod -Uri "https://api.github.com/repos/akurteshi-guardentra/guardentra/compare/$($receipt.sourceSha)...$ReleaseSha" -TimeoutSec 60
    if ($cmp.status -ne 'ahead') { throw "Package commit $($receipt.sourceSha) is not an ancestor of the release (compare=$($cmp.status)). Re-run 02 with the release SHA. Nothing changed." }
    $workerFiles = @($cmp.files | Where-Object { $_.filename -match '^(server/mailWorker|server/lib/mailWorker/|server/lib/mailQueue\.ts|scripts/prepare-mail-worker-package\.mjs|package(-lock)?\.json$)' } | ForEach-Object { $_.filename })
    if ($workerFiles -contains 'package.json') {
      # The packager reads only the build:mail-worker* scripts and overrides from package.json
      # (dependencies come from package-lock.json, checked above). Another script line changing
      # (a38be38 -> a6035a9 added test:browser-local) does not change the package.
      $raw = 'https://raw.githubusercontent.com/akurteshi-guardentra/guardentra'
      $old = Invoke-RestMethod -Uri "$raw/$($receipt.sourceSha)/package.json" -TimeoutSec 60
      $new = Invoke-RestMethod -Uri "$raw/$ReleaseSha/package.json" -TimeoutSec 60
      $sig = { param($j) ConvertTo-Json -Depth 20 -Compress @($j.scripts.'build:mail-worker', $j.scripts.'build:mail-worker-gmail', $j.overrides, $j.dependencies, $j.devDependencies) }
      if ((& $sig $old) -eq (& $sig $new)) {
        '   package.json changed only outside the mail build scripts, overrides and dependencies.'
        $workerFiles = @($workerFiles | Where-Object { $_ -ne 'package.json' })
      }
    }
    if ($workerFiles.Count -gt 0 -or @($cmp.files).Count -ge 300) { throw "Worker inputs changed since the package commit ($($workerFiles -join ', ')). Re-run 02 with the release SHA. Nothing changed." }
    "   Package built from $($receipt.sourceSha.Substring(0,7)); no worker input changed up to $($ReleaseSha.Substring(0,7))."
  }

  "== 1. Worker must be deployed and disabled"
  $enabled = gcloud functions describe deliverMail --region us-central1 --project $p --format='value(serviceConfig.environmentVariables.MAIL_WORKER_ENABLED)'
  if ($enabled -ne 'false') { throw "MAIL_WORKER_ENABLED is '$enabled', expected false. Nothing changed." }

  "== 2. No other consumer"
  $tok = gcloud auth print-access-token
  $h = @{ Authorization = "Bearer $tok"; 'x-goog-user-project' = $p }
  $extOn = [bool](gcloud services list --enabled --project $p --format='value(config.name)' | Select-String -SimpleMatch 'firebaseextensions.googleapis.com')
  $extCount = 0
  if ($extOn) {
    $ext = Invoke-RestMethod -Headers $h -Uri "https://firebaseextensions.googleapis.com/v1beta/projects/$p/instances"
    $extCount = ($ext.instances | Where-Object { $_ } | Measure-Object).Count
  } else { '   Extensions API is off, so no extension can be installed.' }
  if ($extCount -gt 0) { throw "Extension instances exist: $(($ext.instances | % { $_.name }) -join ', '). Stop: possible double send. Nothing changed." }
  $extFn = gcloud functions list --project $p --format='value(name)' | Select-String 'ext-firestore-send-email'
  if ($extFn) { throw 'An ext-firestore-send-email function exists. Stop: possible double send. Nothing changed.' }

  "== 3. Index mail(delivery.owner, delivery.dueAt)"
  function Get-MailIndex {
    $all = @(gcloud firestore indexes composite list --project $p --format=json | ConvertFrom-Json)
    @($all | ForEach-Object { $_ }) | Where-Object { $_.name -match '/collectionGroups/mail/' -and $_.queryScope -eq 'COLLECTION' -and ((@($_.fields) | ForEach-Object { "$($_.fieldPath):$($_.order)" }) -join ',') -like 'delivery.owner:ASCENDING,delivery.dueAt:ASCENDING*' } | Select-Object -First 1
  }
  if (-not (Get-MailIndex)) {
    gcloud firestore indexes composite create --project $p --collection-group=mail --query-scope=COLLECTION `
      '--field-config=field-path=delivery.owner,order=ascending' '--field-config=field-path=delivery.dueAt,order=ascending' --async
    if ($LASTEXITCODE -ne 0) { throw 'Index create failed. Nothing else changed.' }
  }
  for ($i = 0; $i -lt 60; $i++) { $idx = Get-MailIndex; "   index: $($idx.state)"; if ($idx.state -eq 'READY') { break }; Start-Sleep 20 }
  if ($idx.state -ne 'READY') { throw 'Index not READY after 20 min. Worker still disabled.' }

  $typed = Read-Host 'Type guardentra-prod to START sending production email'
  if ($typed -ne $p) { throw 'Not confirmed. Worker still disabled.' }

  "== 4. Enable with cutover = now"
  $cut = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
  $envFile = Join-Path $out ".env.$p"
  (Get-Content $envFile) -replace '^MAIL_WORKER_ENABLED=.*', 'MAIL_WORKER_ENABLED=true' -replace '^MAIL_WORKER_CUTOVER_AT=.*', "MAIL_WORKER_CUTOVER_AT=$cut" | Set-Content -Encoding ascii $envFile
  Set-Location $out
  & (Join-Path $work.FullName 'src\node_modules\.bin\firebase.cmd') deploy --only functions --project $p --non-interactive --force
  if ($LASTEXITCODE -ne 0) { throw 'Enable deploy failed. Run 05-ROLLBACK to make sure the worker is off.' }
  $rb = gcloud functions describe deliverMail --region us-central1 --project $p --format='value(serviceConfig.environmentVariables.MAIL_WORKER_ENABLED,serviceConfig.environmentVariables.MAIL_WORKER_CUTOVER_AT)'
  "Read-back: $rb"
  if ($rb -notmatch "^true\s+$([regex]::Escape($cut))$") { throw 'Read-back does not show ENABLED=true with this cutover. Check, or run 05-ROLLBACK.' }
  "DONE. Production email is on (cutover $cut). Send ONE invite to your own address, then run 04-READBACK."
}
