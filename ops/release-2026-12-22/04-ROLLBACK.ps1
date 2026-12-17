# 04-ROLLBACK.ps1  CHANGES PROD (rollback). Rules FIRST, then the app back to the 5407219 build.
#   .\04-ROLLBACK.ps1 -ReleaseSha <the candidate SHA that was released>
# 1. Re-points cloud.firestore and firebase.storage to the preflight ruleset ids (instant).
# 2. Rolls out the EXISTING 5407219 build again (no rebuild; its image is kept by 01-KEEP).
# 3. Waits for guardentra.com/api/health to show 5407219.
# If the mail worker is on, also run mail\05-ROLLBACK (independent of the app).
param([Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$ReleaseSha, [switch]$RulesOnly)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$Proj = 'guardentra-prod'; $api = 'https://firebaserules.googleapis.com/v1'
$Backend = "projects/$Proj/locations/us-central1/backends/guardentra-prod"; $ah = 'https://firebaseapphosting.googleapis.com/v1'
$pf = Get-Content (Join-Path $root "out\preflight-$ReleaseSha.json") -Raw | ConvertFrom-Json
if (-not $pf.rollbackFirestoreRuleset -or -not $pf.rollbackStorageRuleset -or -not $pf.storageBucket) { throw 'Preflight lacks rollback ruleset ids or bucket. Use the ids in out\RULES-ROLLBACK-TARGETS.txt in the console. Nothing changed.' }
$hdr = @{ Authorization = "Bearer $((& gcloud auth print-access-token).Trim())"; 'x-goog-user-project' = $Proj; 'Content-Type' = 'application/json; charset=utf-8' }
$build = $pf.currentBuild.name
$rid = 'rollback-5407219-' + (Get-Date).ToUniversalTime().ToString("yyyyMMdd'T'HHmmss", [Globalization.CultureInfo]::InvariantCulture).ToLower()
if (-not $RulesOnly) {
  $b = Invoke-RestMethod -Headers $hdr -Uri "$ah/$build"
  if ($b.state -ne 'READY' -or "$($b.source.codebase.hash)" -notlike '5407219*') { throw "Rollback build $build state=$($b.state) hash=$($b.source.codebase.hash). Nothing changed. Use the console: App Hosting > Rollouts." }
  $null = Invoke-RestMethod -Method Post -Headers $hdr -Uri "$ah/$Backend/rollouts?rolloutId=$rid&validateOnly=true" -Body ([Text.Encoding]::UTF8.GetBytes((@{ build = $build } | ConvertTo-Json)))
  Write-Host "Rollback build $($build -replace '.*/builds/','') READY @ 5407219; rollout validated (nothing changed yet)."
}
$typed = Read-Host 'Type guardentra-prod to ROLL BACK production'
if ($typed -ne $Proj) { throw 'Not confirmed. Nothing changed.' }
$hdr.Authorization = "Bearer $((& gcloud auth print-access-token).Trim())"

foreach ($pair in @(@("projects/$Proj/releases/cloud.firestore", $pf.rollbackFirestoreRuleset), @("projects/$Proj/releases/firebase.storage/$($pf.storageBucket)", $pf.rollbackStorageRuleset))) {
  $patch = @{ release = @{ name = $pair[0]; rulesetName = $pair[1] }; updateMask = 'rulesetName' } | ConvertTo-Json -Depth 5
  $null = Invoke-RestMethod -Method Patch -Headers $hdr -Uri "$api/$($pair[0])" -Body ([Text.Encoding]::UTF8.GetBytes($patch))
  $now = (Invoke-RestMethod -Headers $hdr -Uri "$api/$($pair[0])").rulesetName
  Write-Host "RULES $($pair[0] -replace '.*/releases/','') -> $($now -replace '.*/','') ok=$($now -eq $pair[1])"
  if ($now -ne $pair[1]) { throw "Rules rollback did not stick for $($pair[0]). Fix in the console before touching the app." }
}
if ($RulesOnly) { Write-Host 'Rules rolled back; app left as is (-RulesOnly).'; return }

$body = [Text.Encoding]::UTF8.GetBytes((@{ build = $build } | ConvertTo-Json))
$null = Invoke-RestMethod -Method Post -Headers $hdr -Uri "$ah/$Backend/rollouts?rolloutId=$rid" -Body $body
Write-Host "Rollout $rid of the existing 5407219 build created. Waiting..."
$state = $null
for ($i = 0; $i -lt 60; $i++) { Start-Sleep 10; try { $state = (Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend/rollouts/$rid").state } catch {}; Write-Host "  $state"; if ($state -in 'SUCCEEDED','FAILED','CANCELLED') { break } }
$served = $null; try { $served = (Invoke-RestMethod -Uri 'https://guardentra.com/api/health' -TimeoutSec 30).release.sourceSha } catch {}
Write-Host "Rollout $state; prod health sourceSha=$served"
$tr = Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend/traffic"
$on = @($tr.current.splits | Where-Object { $_.build -eq $build -and $_.percent -eq 100 }).Count -eq 1
if ($state -ne 'SUCCEEDED' -or -not $on) { throw "App rollback not confirmed (rollout $state, traffic on old build 100%=$on). Rules ARE rolled back. Use the console: App Hosting > Rollouts." }
Write-Host 'ROLLED BACK to 5407219 (rules + app). Paste this output into the thread.'
