# READ-ONLY receipt of staging state around the #304 rollout. Changes nothing.
# Prepared 2026-12-14 by Duet, NOT RUN. Windows PowerShell 5.1, gcloud signed in as the owner.
#   .\01-readonly-receipt.ps1 -Label before     (before the merge / rules deploy)
#   .\01-readonly-receipt.ps1 -Label after      (after the rules deploy, or after a rollback)
# Writes out\receipt-<Label>-<stamp>.json. Paste it into the plan thread.
param([Parameter(Mandatory = $true)][ValidateSet('before', 'after', 'check')][string]$Label)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Proj = 'guardentra-staging'
$Bucket = 'guardentra-staging.firebasestorage.app'
$ah = 'https://firebaseapphosting.googleapis.com/v1'
$rules = 'https://firebaserules.googleapis.com/v1'

$token = (& gcloud auth print-access-token).Trim()
if (-not $token) { throw 'gcloud is not signed in. Nothing read.' }
$hdr = @{ Authorization = "Bearer $token"; 'x-goog-user-project' = $Proj }
function Get-Safe($uri) { try { Invoke-RestMethod -Headers $hdr -Uri $uri } catch { "ERROR $($_.Exception.Message)" } }

$fsRel = Get-Safe "$rules/projects/$Proj/releases/cloud.firestore"
$stRel = Get-Safe "$rules/projects/$Proj/releases/firebase.storage/$Bucket"
$stSrc = $null
if ($stRel.rulesetName) {
  $rs = Get-Safe "$rules/$($stRel.rulesetName)"
  $stSrc = ($rs.source.files | ForEach-Object { $_.content }) -join "`n"
}

$backends = @()
foreach ($loc in @('us-east4', 'us-central1')) {
  $list = Get-Safe "$ah/projects/$Proj/locations/$loc/backends"
  foreach ($b in @($list.backends)) {
    if (-not $b.name) { continue }
    $traffic = Get-Safe "$ah/$($b.name)/traffic"
    $builds = Get-Safe "$ah/$($b.name)/builds?pageSize=10"
    $backends += [ordered]@{
      name = $b.name; uri = $b.uri
      liveBranch = $traffic.rolloutPolicy.codebaseBranch
      trafficCurrent = $traffic.current.splits
      recentBuilds = @($builds.builds | ForEach-Object { [ordered]@{ name = $_.name; state = $_.state; hash = $_.source.codebase.hash; createTime = $_.createTime } })
    }
  }
}

$uploads = Get-Safe "https://firestore.googleapis.com/v1/projects/$Proj/databases/(default)/documents/system/uploads"
$uploadsEnabledTrue = ($uploads -isnot [string]) -and ($uploads.fields.enabled.booleanValue -eq $true)
$uploadsMissing = ($uploads -is [string]) -and ($uploads -match '404|NOT_FOUND')

$probe = @()
foreach ($b in $backends) {
  if (-not $b.uri) { continue }
  $base = "https://$($b.uri)"
  $h = $null; try { $h = (Invoke-WebRequest -UseBasicParsing -Uri "$base/api/health" -TimeoutSec 30).StatusCode } catch { $h = "ERROR $($_.Exception.Message)" }
  $probe += [ordered]@{ base = $base; health = $h }
}

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$result = [ordered]@{
  label = $Label; at = $stamp; project = $Proj
  firestoreRelease = $fsRel
  storageRelease = $stRel
  storageRulesHaveUploadsSwitch = [bool]($stSrc -match 'uploadsEnabled\(\)')
  systemUploads = [ordered]@{ missing = $uploadsMissing; enabledTrue = $uploadsEnabledTrue; raw = $uploads }
  backends = $backends
  health = $probe
}
$outDir = Join-Path $PSScriptRoot 'out'; New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$file = Join-Path $outDir "receipt-$Label-$stamp.json"
$result | ConvertTo-Json -Depth 10 | Set-Content -Encoding UTF8 $file
$result | ConvertTo-Json -Depth 10
Write-Host "Written $file. Nothing was changed."
if ($uploadsEnabledTrue) { Write-Host 'WARNING: system/uploads is enabled:true on staging. Uploads are ON.' }
