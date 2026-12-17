# 03-DEPLOY-rules.ps1  CHANGES PROD (release day). Step 2 of 2: Firestore + Storage RULES from the same SHA.
#   .\03-DEPLOY-rules.ps1 -ReleaseSha <40-char candidate SHA>
# Gates: prod /api/health serves the candidate (app first); live rulesets are still the preflight ids.
# Takes firestore.rules and storage.rules from GitHub at the exact SHA, creates two rulesets, points
# cloud.firestore and firebase.storage/<bucket> at them, reads both back. Indexes are not touched
# (no index changes between 5407219 and the candidate).
# Rollback: 04-ROLLBACK.ps1 (re-points both releases to the preflight ids, then the app).
param([Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$ReleaseSha)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$Proj = 'guardentra-prod'; $api = 'https://firebaserules.googleapis.com/v1'
$pf = Get-Content (Join-Path $root "out\preflight-$ReleaseSha.json") -Raw | ConvertFrom-Json
function LfHash([string]$s) { $b = [Text.Encoding]::UTF8.GetBytes(($s -replace "`r`n", "`n")); -join ([Security.Cryptography.SHA256]::Create().ComputeHash($b) | ForEach-Object { $_.ToString('x2') }) }
function Raw($path) { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 60 -Uri "https://raw.githubusercontent.com/akurteshi-guardentra/guardentra/$ReleaseSha/$path"; [Text.UTF8Encoding]::new($false).GetString($r.RawContentStream.ToArray()) }

$served = (Invoke-RestMethod -Uri 'https://guardentra.com/api/health' -TimeoutSec 30).release.sourceSha
if ($served -ne $ReleaseSha) { throw "Prod serves $served, not the candidate. Run 02-RELEASE-app first. Nothing changed." }
$hdr = @{ Authorization = "Bearer $((& gcloud auth print-access-token).Trim())"; 'x-goog-user-project' = $Proj; 'Content-Type' = 'application/json; charset=utf-8' }
$fsRel = "projects/$Proj/releases/cloud.firestore"
$stRel = "projects/$Proj/releases/firebase.storage/$($pf.storageBucket)"
$fsNow = (Invoke-RestMethod -Headers $hdr -Uri "$api/$fsRel").rulesetName
$stNow = (Invoke-RestMethod -Headers $hdr -Uri "$api/$stRel").rulesetName
if ($fsNow -ne $pf.rollbackFirestoreRuleset -or $stNow -ne $pf.rollbackStorageRuleset) { throw "Live rules changed since preflight (firestore $fsNow, storage $stNow). Nothing changed." }
"rollback firestore=$fsNow`nrollback storage=$stNow" | Set-Content -Encoding ascii (Join-Path $root 'out\RULES-ROLLBACK-TARGETS.txt')

$fsSrc = Raw 'firestore.rules'; $stSrc = Raw 'storage.rules'
Write-Host "Candidate rules: firestore $(LfHash $fsSrc)  storage $(LfHash $stSrc)"
$typed = Read-Host 'Type guardentra-prod to publish the new Firestore and Storage rules'
if ($typed -ne $Proj) { throw 'Not confirmed. Nothing changed.' }

function New-Ruleset($name, $src) {
  $body = @{ source = @{ files = @(@{ name = $name; content = $src }) } } | ConvertTo-Json -Depth 6
  (Invoke-RestMethod -Method Post -Headers $hdr -Uri "$api/projects/$Proj/rulesets" -Body ([Text.Encoding]::UTF8.GetBytes($body))).name
}
function Set-Release($rel, $rs) {
  $patch = @{ release = @{ name = $rel; rulesetName = $rs }; updateMask = 'rulesetName' } | ConvertTo-Json -Depth 5
  $null = Invoke-RestMethod -Method Patch -Headers $hdr -Uri "$api/$rel" -Body ([Text.Encoding]::UTF8.GetBytes($patch))
}
if (-not $pf.storageBucket) { throw 'Preflight has no storage bucket. Re-run 00-PREFLIGHT. Nothing changed.' }
$fsNew = New-Ruleset 'firestore.rules' $fsSrc
$stNew = New-Ruleset 'storage.rules' $stSrc
Set-Release $fsRel $fsNew
Write-Host 'Firestore rules published.'
try { Set-Release $stRel $stNew; Write-Host 'Storage rules published.' }
catch { throw "Storage rules publish FAILED after Firestore was published: rules are split. Run .\04-ROLLBACK.ps1 -ReleaseSha $ReleaseSha -RulesOnly now, then tell Claude. Error: $($_.Exception.Message)" }
$ok = $true
foreach ($pair in @(@($fsRel, $fsSrc), @($stRel, $stSrc))) {
  $rb = Invoke-RestMethod -Headers $hdr -Uri "$api/$($pair[0])"
  $live = Invoke-RestMethod -Headers $hdr -Uri "$api/$($rb.rulesetName)"
  $m = (LfHash $live.source.files[0].content) -eq (LfHash $pair[1]); if (-not $m) { $ok = $false }
  Write-Host "READBACK $($pair[0] -replace '.*/releases/','') -> $($rb.rulesetName -replace '.*/','') matches_candidate=$m"
}
if (-not $ok) { throw 'Read-back mismatch. Run 04-ROLLBACK.ps1 now.' }
Write-Host 'RULES LIVE. Tell Claude: it runs the read-only prod smoke. Then mail 03-ENABLE.'
