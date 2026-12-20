# REHEARSAL.ps1  #73 staging scanner rehearsal. STAGING ONLY (guardentra-staging). Never touches production.
# Owner OK: decision card 20 Dec 2026 18:40Z ("Yes, run the rehearsal", under US$1).
# Cost: the staging scanner VM bills about US$0.07 an hour only while it runs. -Stop ends that.
#   .\REHEARSAL.ps1                  shows the current state; changes nothing
#   .\REHEARSAL.ps1 -Start           starts the scanner VM, waits for it, switches staging uploads ON
#   .\REHEARSAL.ps1 -Check -AssessmentId <id>   read-only: shows the virus-check result stored for that assessment
#   .\REHEARSAL.ps1 -Stop            switches staging uploads back to what they were, stops the VM
# Without a keyboard (Remote Control): add -ConfirmProject guardentra-staging to -Start / -Stop.
# Normal Windows PowerShell window (not ISE), gcloud signed in as admin@guardentra.com.
# Output is saved under ~\guardentra-73-staging-rehearsal\ . Paste it to Claude after each run.
param([switch]$Start, [switch]$Stop, [switch]$Check, [string]$AssessmentId, [string]$ConfirmProject)
$ErrorActionPreference = 'Stop'
$env:CLOUDSDK_CORE_DISABLE_PROMPTS = '1'
$P = 'guardentra-staging'; $Vm = 'guardentra-staging-clamav-01'; $Zone = 'us-central1-a'
$Queue = 'evidence-malware-scan'; $QRegion = 'us-central1'; $ExpectedIp = '10.128.0.2'
$Health = 'https://guardentra--guardentra-staging.us-east4.hosted.app/api/health'
$OutDir = Join-Path $HOME 'guardentra-73-staging-rehearsal'; New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$PrevFile = Join-Path $OutDir 'uploads-switch-before.txt'
if (@($Start, $Stop, $Check | Where-Object { $_ }).Count -gt 1) { throw 'Use only one of -Start, -Stop, -Check. Nothing changed.' }

function Quiet([scriptblock]$read) { $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; try { & $read 2>$null } finally { $ErrorActionPreference = $old } }
function Hdr { $tok = (Quiet { gcloud auth print-access-token }); if (-not $tok) { throw 'No gcloud token. Run: gcloud auth login' }; @{ Authorization = "Bearer $($tok.Trim())"; 'x-goog-user-project' = $P } }
$Docs = "https://firestore.googleapis.com/v1/projects/$P/databases/(default)/documents"
function Read-Switch {
  # Returns 'missing', 'true' or 'false'.
  try { $d = Invoke-RestMethod -Method Get -Headers (Hdr) -ErrorAction Stop -Uri "$Docs/system/uploads"; if ($d.fields.enabled.booleanValue -eq $true) { 'true' } else { 'false' } }
  catch { if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { 'missing' } else { throw "Could not read the uploads switch: $($_.Exception.Message)" } }
}
function Write-Switch([bool]$value) {
  $h = Hdr; $h['Content-Type'] = 'application/json'
  $body = @{ fields = @{
    enabled   = @{ booleanValue = $value }
    updatedAt = @{ timestampValue = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
    updatedBy = @{ stringValue = 'owner, 73 staging rehearsal REHEARSAL.ps1' }
  } } | ConvertTo-Json -Depth 5
  Invoke-RestMethod -Method Patch -Headers $h -Body $body -ErrorAction Stop -Uri "$Docs/system/uploads" | Out-Null
}
function Show-State {
  Write-Host "`n-- State ($P)"
  Write-Host ("VM:      " + (Quiet { gcloud compute instances describe $Vm --zone $Zone --project $P --format='value(status,machineType.basename(),networkInterfaces[0].networkIP)' }))
  Write-Host ("Queue:   " + (Quiet { gcloud tasks queues describe $Queue --location $QRegion --project $P --format='value(state,rateLimits.maxConcurrentDispatches)' }))
  Write-Host ("Uploads: " + (Read-Switch))
  try { Write-Host ("Staging: " + (Invoke-RestMethod $Health -TimeoutSec 30 | ConvertTo-Json -Depth 4 -Compress)) } catch { Write-Host "Staging health error: $($_.Exception.Message)" }
}

$log = Join-Path $OutDir ("rehearsal-{0:yyyyMMdd-HHmmss}.txt" -f (Get-Date))
Start-Transcript -Path $log | Out-Null
try {
  if ((Quiet { gcloud config get-value account }) -ne 'admin@guardentra.com') { throw 'gcloud account is not admin@guardentra.com. Nothing changed.' }

  if ($Check) {
    if ($AssessmentId -notmatch '^[A-Za-z0-9_-]{4,}$') { throw 'Give -AssessmentId <id> (from the assessment page address). Nothing changed.' }
    $d = Invoke-RestMethod -Method Get -Headers (Hdr) -ErrorAction Stop -Uri "$Docs/assessments/$AssessmentId`?mask.fieldPaths=evidenceTrustByStoragePath&mask.fieldPaths=status"
    $map = $d.fields.evidenceTrustByStoragePath.mapValue.fields
    Write-Host "Assessment $AssessmentId  status: $($d.fields.status.stringValue)"
    if (-not $map) { Write-Host 'No virus-check records stored yet.' }
    else { foreach ($k in $map.PSObject.Properties) { $f = $k.Value.mapValue.fields; $s = $f.scanner.mapValue.fields
      Write-Host ("  {0}`n     state={1} engine={2} verdict={3} signature={4}" -f $k.Name, $f.state.stringValue, $s.engine.stringValue, $s.verdict.stringValue, $s.signature.stringValue) } }
    Write-Host "`n-- Scanner log lines, last hour"
    Quiet { gcloud logging read 'resource.type="cloud_run_revision" AND ("evidence-scan" OR "evidence-scanner" OR "clamd")' --project $P --freshness=1h --limit 30 --format='table(timestamp,severity,textPayload)' }
    return
  }

  if (-not $Start -and -not $Stop) { Show-State; Write-Host "`nNothing changed."; return }

  # -ConfirmProject guardentra-staging answers the prompt for a run without a keyboard (Remote Control).
  if (-not $ConfirmProject) { $ConfirmProject = Read-Host "This changes STAGING only. Type the project id ($P) to continue" }
  if ($ConfirmProject -ne $P) { throw 'Project id not confirmed. Nothing changed.' }

  if ($Start) {
    $before = Read-Switch
    if (-not (Test-Path $PrevFile)) { [IO.File]::WriteAllText($PrevFile, $before) }   # keep the ORIGINAL value across re-runs
    Write-Host "Uploads switch before the rehearsal: $before (saved for -Stop)"
    Write-Host "== Start VM $Vm (billing starts now, about US`$0.07 an hour)"
    gcloud compute instances start $Vm --zone $Zone --project $P --quiet
    if ($LASTEXITCODE -ne 0) { throw 'VM start failed. Uploads were not switched on.' }
    $ip = Quiet { gcloud compute instances describe $Vm --zone $Zone --project $P --format='value(networkInterfaces[0].networkIP)' }
    if ($ip -ne $ExpectedIp) { throw "VM internal IP is '$ip', not $ExpectedIp (staging points at $ExpectedIp). Uploads were not switched on. Run -Stop and paste this to Claude." }
    Write-Host '== Wait for the virus scanner service inside the VM (up to 10 minutes; it loads its signatures first)'
    $ready = $false
    for ($i = 1; $i -le 20; $i++) {
      Start-Sleep -Seconds 30
      $serial = (Quiet { gcloud compute instances get-serial-port-output $Vm --zone $Zone --project $P }) -join "`n"
      if ($serial -match 'Started clamav-daemon|clamd\[\d+\]:.*(Self checking|Listening daemon|TCP: Bound)') { $ready = $true; break }
      Write-Host "   waiting ($($i * 30)s)"
    }
    if (-not $ready) { Write-Host 'Could not confirm from the VM console that the scanner service started. The first upload will show it: a file that stays "Waiting for the virus check" for over 3 minutes or reads as failed means stop and paste this output.' -ForegroundColor Yellow }
    $q = Quiet { gcloud tasks queues describe $Queue --location $QRegion --project $P --format='value(state)' }
    if ($q -ne 'RUNNING') { throw "Queue state is '$q', not RUNNING. Uploads were not switched on. Run -Stop and paste this to Claude." }
    Write-Host '== Switch staging uploads ON'
    Write-Switch $true
    Show-State
    Write-Host "`nNext: do the two test uploads in RUN.md, then .\REHEARSAL.ps1 -Check -AssessmentId <id> for each, then .\REHEARSAL.ps1 -Stop"
  }

  if ($Stop) {
    $prev = if (Test-Path $PrevFile) { (Get-Content $PrevFile -Raw).Trim() } else { 'unknown' }
    if ($prev -eq 'true') { Write-Host '== Staging uploads were already ON before the rehearsal: left ON' }
    else { Write-Host "== Switch staging uploads OFF (before the rehearsal: $prev)"; Write-Switch $false }
    Write-Host "== Stop VM $Vm (billing for the VM stops)"
    gcloud compute instances stop $Vm --zone $Zone --project $P --quiet
    if ($LASTEXITCODE -ne 0) { throw 'VM stop FAILED: the VM may still be running and billing. Run -Stop again or stop it in the Cloud console.' }
    if (Test-Path $PrevFile) { Move-Item $PrevFile ($PrevFile -replace '\.txt$', ("-{0:yyyyMMdd-HHmmss}.txt" -f (Get-Date))) }
    Show-State
    Write-Host "`nExpected: VM TERMINATED. Paste this output to Claude."
  }
}
finally { Stop-Transcript | Out-Null; Write-Host "Saved: $log" }
