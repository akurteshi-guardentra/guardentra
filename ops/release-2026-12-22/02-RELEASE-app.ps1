# 02-RELEASE-app.ps1  CHANGES PROD (release day, owner GO 17 Dec). Step 1 of 2: the APP.
#   .\02-RELEASE-app.ps1 -ReleaseSha <40-char candidate SHA>
# Order matters: the 5407219 app does not work under the new rules (w23), so the app goes first
# and 03-DEPLOY-rules follows right after. Rules stay untouched here.
# Gates: preflight < 24 h old and all PASS fields good; the keep policy for the rollback image exists;
#        main already equals the candidate (you fast-forwarded it); prod still serves 5407219.
# Then: builds the exact SHA with the backend's prod environment and rolls it out
#       (same command as the 2 Nov release), waits until guardentra.com/api/health serves the SHA.
# Rollback: 04-ROLLBACK.ps1 (rules first, then the 5407219 build; no rebuild).
param([Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$ReleaseSha)
$ErrorActionPreference = 'Stop'
$env:CLOUDSDK_CORE_DISABLE_PROMPTS = '1'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$Proj = 'guardentra-prod'; $Repo = 'akurteshi-guardentra/guardentra'
$Backend = "projects/$Proj/locations/us-central1/backends/guardentra-prod"; $ah = 'https://firebaseapphosting.googleapis.com/v1'
$pf = Get-Content (Join-Path $root "out\preflight-$ReleaseSha.json") -Raw | ConvertFrom-Json
if (([DateTimeOffset]::UtcNow - [DateTimeOffset]::Parse($pf.at, [Globalization.CultureInfo]::InvariantCulture)).TotalHours -gt 24) { throw 'Preflight older than 24 h. Re-run 00-PREFLIGHT. Nothing changed.' }
if (@($pf.checkRuns) -notcontains 'verify=success' -or @($pf.checkRuns) -notcontains 'dispatcher=success') { throw 'Preflight did not see verify + dispatcher success on the candidate. Nothing changed.' }
if ($pf.rcCompare -ne 'identical') { throw "Candidate is not the RC head (compare=$($pf.rcCompare)). Nothing changed." }
if ("$($pf.currentBuild.hash)" -notlike '5407219*') { throw "Prod build is $($pf.currentBuild.hash), not 5407219. Nothing changed." }
if (($pf.rollbackKeepPolicies | Where-Object { $_ } | Measure-Object).Count -eq 0) { throw 'No KEEP policy covers the rollback image. Nothing changed.' }
if (-not $pf.rollbackImageExists -or -not $pf.rollbackFirestoreRuleset -or -not $pf.rollbackStorageRuleset) { throw 'Preflight is missing the rollback image or ruleset ids. Nothing changed.' }
if ($pf.uploadsSwitch -ne 'missing (off)' -and $pf.uploadsSwitch -ne 'enabled=False') { throw "Uploads switch is '$($pf.uploadsSwitch)'. Nothing changed." }
$hdr = @{ Authorization = "Bearer $((& gcloud auth print-access-token).Trim())"; 'x-goog-user-project' = $Proj }

# Keep policies still present
$repoApi = "https://artifactregistry.googleapis.com/v1/projects/$($pf.rollbackRepo.project)/locations/$($pf.rollbackRepo.location)/repositories/$($pf.rollbackRepo.repository)"
$pol = (Invoke-RestMethod -Headers $hdr -Uri $repoApi).cleanupPolicies
foreach ($n in @($pf.rollbackKeepPolicies)) { if ($pol.$n.action -ne 'KEEP') { throw "Keep policy $n is gone. Nothing changed." } }
# main == candidate
$main = (Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/branches/main" -TimeoutSec 60).commit.sha
if ($main -ne $ReleaseSha) { throw "main is $main, not the candidate. Fast-forward main first (see RELEASE-DAY.md). Nothing changed." }
# prod still on the preflight build
$t = Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend/traffic"
$curName = @($t.current.splits | Sort-Object percent -Descending)[0].build
if ($curName -ne $pf.currentBuild.name) { throw "Prod traffic is on $curName, preflight saw $($pf.currentBuild.name). Re-run preflight. Nothing changed." }
Write-Host "Gates OK. Prod serves $($curName -replace '.*/builds/','') @ $($pf.currentBuild.hash). main = candidate."

$typed = Read-Host "Type guardentra-prod to build and roll out $($ReleaseSha.Substring(0,7)) to production"
if ($typed -ne $Proj) { throw 'Not confirmed. Nothing changed.' }
$T0 = (Get-Date).ToUniversalTime()
# Fresh firebase-tools in its own %TEMP% folder (a broken npx cache crashed the 19 Dec first try).
$fb = Join-Path $env:TEMP ("gentra-fbtools-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
npm install --prefix $fb --no-audit --no-fund --loglevel=error firebase-tools@14.27.0
if ($LASTEXITCODE -ne 0) { throw 'Installing firebase-tools failed. Nothing changed.' }
& (Join-Path $fb 'node_modules\.bin\firebase.cmd') --version
if ($LASTEXITCODE -ne 0) { throw 'firebase-tools does not start. Nothing changed.' }
& (Join-Path $fb 'node_modules\.bin\firebase.cmd') apphosting:rollouts:create guardentra-prod --project $Proj --git-commit $ReleaseSha --force
if ($LASTEXITCODE -ne 0) { throw 'Rollout command failed. Prod should still serve the old build: check App Hosting > Rollouts, then re-run 00-PREFLIGHT.' }

Write-Host 'Waiting for guardentra.com to serve the candidate (up to 20 min)...'
$served = $null
for ($i = 0; $i -lt 80; $i++) {
  try { $served = (Invoke-RestMethod -Uri 'https://guardentra.com/api/health' -TimeoutSec 20).release.sourceSha } catch { $served = $null }
  if ($served -eq $ReleaseSha) { break }
  Start-Sleep -Seconds 15
}
$t2 = Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend/traffic"
$res = [ordered]@{ at = (Get-Date).ToUniversalTime().ToString('o'); startedAt = $T0.ToString('o'); servedSha = $served; trafficAfter = $t2.current.splits; rollbackBuild = $pf.currentBuild.name }
$res | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 (Join-Path $root "out\release-app-$ReleaseSha.json")
$res | ConvertTo-Json -Depth 6
if ($served -ne $ReleaseSha) {
  $ro = Invoke-RestMethod -Headers $hdr -Uri "$ah/$Backend/rollouts?pageSize=5&orderBy=createTime%20desc"
  Write-Host "Newest rollouts: $((@($ro.rollouts) | ForEach-Object { "$($_.name -replace '.*/rollouts/','') $($_.state)" }) -join '; ')"
  Write-Host "Traffic now: $((@($t2.current.splits) | ForEach-Object { "$($_.build -replace '.*/builds/','') $($_.percent)%" }) -join ', ')"
  throw 'Health does not show the candidate yet. Do NOT run 03. If the newest rollout FAILED, prod is still on 5407219. If it SUCCEEDED, wait and re-check health, then run 03.'
}
Write-Host "APP LIVE: prod serves $ReleaseSha. Next, right away: .\03-DEPLOY-rules.ps1 -ReleaseSha $ReleaseSha"
