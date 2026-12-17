# ROLLBACK (CHANGES STAGING, owner-gated): take staging off the #304 build while uploads stay off.
# Prepared 2026-12-14 by Duet, NOT RUN. Staging only; refuses any other project. See README.md.
# Needs Dot's GO and Atdhe's yes. Windows PowerShell 5.1, gcloud signed in as the owner.
#   .\02-ROLLBACK-staging-304.ps1 -Backend projects/guardentra-staging/locations/<loc>/backends/<id> `
#       -PreDeployFirestoreRuleset projects/guardentra-staging/rulesets/<id from receipt-before> -TargetSha 36c80b5
#
# Keeps: the #304 Storage rules (deny all uploads unless system/uploads is {enabled:true}) and system/uploads.
# Changes, in this order: Firestore rules release -> pre-deploy ruleset; then App Hosting -> existing TargetSha build.
# Stops at the first problem; changes nothing before the typed confirmation.
param(
  [Parameter(Mandatory = $true)][string]$Backend,
  [Parameter(Mandatory = $true)][string]$PreDeployFirestoreRuleset,
  [string]$TargetSha = '36c80b5'
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Proj = 'guardentra-staging'
$Bucket = 'guardentra-staging.firebasestorage.app'
$ah = 'https://firebaseapphosting.googleapis.com/v1'
$rules = 'https://firebaserules.googleapis.com/v1'
if (-not $Backend.StartsWith("projects/$Proj/")) { throw "Backend must be in $Proj. Nothing changed." }
if (-not $PreDeployFirestoreRuleset.StartsWith("projects/$Proj/rulesets/")) { throw "Ruleset must be in $Proj. Nothing changed." }

$token = (& gcloud auth print-access-token).Trim()
if (-not $token) { throw 'gcloud is not signed in. Nothing changed.' }
$hdr = @{ Authorization = "Bearer $token"; 'x-goog-user-project' = $Proj }
function Send-Json($method, $uri, $obj) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Depth 6))
  Invoke-RestMethod -Method $method -Headers $hdr -ContentType 'application/json; charset=utf-8' -Body $bytes -Uri $uri
}
function Read-UploadsSwitch {
  try {
    $d = Invoke-RestMethod -Headers $hdr -Uri "https://firestore.googleapis.com/v1/projects/$Proj/databases/(default)/documents/system/uploads"
    if ($d.fields.enabled.booleanValue -eq $true) { return 'on' } else { return 'off (present, not enabled:true)' }
  } catch {
    if ("$($_.Exception.Message)" -match '404|Not Found') { return 'off (missing)' }
    return "unknown: $($_.Exception.Message)"
  }
}

# 1. Uploads switch must be off
$sw = Read-UploadsSwitch
if (-not $sw.StartsWith('off')) { throw "system/uploads is '$sw'. Uploads are not provably off. Nothing changed." }
Write-Host "1/7 system/uploads: $sw"

# 2. #304 Storage rules must be live (they are what keeps uploads off after the app moves back)
$stRel = Invoke-RestMethod -Headers $hdr -Uri "$rules/projects/$Proj/releases/firebase.storage/$Bucket"
$stRs = Invoke-RestMethod -Headers $hdr -Uri "$rules/$($stRel.rulesetName)"
$stSrc = ($stRs.source.files | ForEach-Object { $_.content }) -join "`n"
if ($stSrc -notmatch 'function uploadsEnabled\(\)') {
  throw "Live Storage rules ($($stRel.rulesetName)) are not the #304 rules. Deploy storage.rules from the merge SHA first (README). Nothing changed."
}
Write-Host "2/7 Storage rules $($stRel.rulesetName) contain the uploads switch. They stay live."

# 3. Target build: newest READY build from TargetSha
$builds = @()
$page = $null
do {
  $uri = "$ah/$Backend/builds?pageSize=50" + $(if ($page) { "&pageToken=$page" } else { '' })
  $r = Invoke-RestMethod -Headers $hdr -Uri $uri
  $builds += @($r.builds); $page = $r.nextPageToken
} while ($page)
$target = $builds | Where-Object { $_.state -eq 'READY' -and "$($_.source.codebase.hash)" -like "$TargetSha*" } |
  Sort-Object { [datetime]$_.createTime } -Descending | Select-Object -First 1
if (-not $target) { throw "No READY build from $TargetSha on $Backend (image cleanup?). Fallback is a revert PR on the RC (README). Nothing changed." }
$before = Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend/traffic"
Write-Host "3/7 Target $($target.name) @ $($target.source.codebase.hash). Current traffic: $(($before.current.splits | ForEach-Object { "$($_.build -replace '.*/builds/','') $($_.percent)%" }) -join ', ')"

# 4. Validate only
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$rolloutId = ('rollback-' + $TargetSha + '-' + $stamp).ToLower()
$null = Send-Json Post "$ah/$Backend/rollouts?rolloutId=$rolloutId&validateOnly=true" @{ build = $target.name }
$fsRel = Invoke-RestMethod -Headers $hdr -Uri "$rules/projects/$Proj/releases/cloud.firestore"
$null = Invoke-RestMethod -Headers $hdr -Uri "$rules/$PreDeployFirestoreRuleset"
Write-Host "4/7 Rollout validated. Firestore release now $($fsRel.rulesetName); target $PreDeployFirestoreRuleset exists."

# 5. Confirm
$typed = Read-Host "5/7 Type the project name ($Proj) to roll staging back to $TargetSha (Storage rules and uploads switch untouched)"
if ($typed -ne $Proj) { throw 'Not confirmed. Nothing changed.' }

# 6. Firestore rules first (the old portal's autosave is denied by the #304 Firestore rules)
if ($fsRel.rulesetName -ne $PreDeployFirestoreRuleset) {
  $null = Send-Json Patch "$rules/projects/$Proj/releases/cloud.firestore" @{ release = @{ name = "projects/$Proj/releases/cloud.firestore"; rulesetName = $PreDeployFirestoreRuleset } }
  Write-Host "6/7 Firestore release -> $PreDeployFirestoreRuleset"
} else { Write-Host '6/7 Firestore release already on the pre-deploy ruleset; skipped.' }

# 7. App rollout of the EXISTING build, then read back
$null = Send-Json Post "$ah/$Backend/rollouts?rolloutId=$rolloutId" @{ build = $target.name }
Write-Host "7/7 Rollout $rolloutId created. Waiting (up to 10 min)..."
$state = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Seconds 10
  try { $ro = Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend/rollouts/$rolloutId"; $state = $ro.state } catch { $state = "read error: $($_.Exception.Message)" }
  Write-Host "     $state"
  if ($state -eq 'SUCCEEDED' -or $state -eq 'FAILED' -or $state -eq 'CANCELLED') { break }
}
$after = Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend/traffic"
$fsAfter = Invoke-RestMethod -Headers $hdr -Uri "$rules/projects/$Proj/releases/cloud.firestore"
$stAfter = Invoke-RestMethod -Headers $hdr -Uri "$rules/projects/$Proj/releases/firebase.storage/$Bucket"
$be = Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend"
$base = "https://$($be.uri)"
$health = $null; try { $health = (Invoke-WebRequest -UseBasicParsing -Uri "$base/api/health" -TimeoutSec 30).StatusCode } catch { $health = "ERROR $($_.Exception.Message)" }
$session = $null; try { $session = (Invoke-RestMethod -Uri "$base/api/portal/session" -TimeoutSec 30) } catch { $session = "ERROR $($_.Exception.Message)" }
$result = [ordered]@{
  rolloutId = $rolloutId; state = $state; targetBuild = $target.name; targetHash = $target.source.codebase.hash
  trafficBefore = $before.current.splits; trafficAfter = $after.current.splits
  firestoreRulesBefore = $fsRel.rulesetName; firestoreRulesAfter = $fsAfter.rulesetName
  storageRulesBefore = $stRel.rulesetName; storageRulesAfter = $stAfter.rulesetName
  systemUploadsAfter = (Read-UploadsSwitch); health = $health; portalSession = $session
}
$outDir = Join-Path $PSScriptRoot 'out'; New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$result | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 (Join-Path $outDir "rollback-staging-$stamp.json")
$result | ConvertTo-Json -Depth 8
$ok = $state -eq 'SUCCEEDED' -and $fsAfter.rulesetName -eq $PreDeployFirestoreRuleset -and $stAfter.rulesetName -eq $stRel.rulesetName -and "$($result.systemUploadsAfter)".StartsWith('off')
if ($ok) { Write-Host "DONE: staging serves $TargetSha; Storage rules unchanged; uploads off. Paste the lines above into the plan thread." }
else { Write-Host 'CHECK: something did not read back as expected. Paste the lines above into the plan thread.' }
