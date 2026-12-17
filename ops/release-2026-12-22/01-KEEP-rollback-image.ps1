# 01-KEEP-rollback-image.ps1  CHANGES PROD (owner-approved 17 Dec: "3. yes").
#   .\01-KEEP-rollback-image.ps1 -ReleaseSha <same SHA you gave 00-PREFLIGHT>
# Adds ONE Artifact Registry cleanup policy of type KEEP for the image prod serves today
# (the 5407219 build), so automatic cleanup can never delete the rollback image after the
# release build. Keeps every existing policy unchanged. Cost: storage of one image, about
# USD 0.01/month. Changes nothing else.
# Undo: re-run with -Remove (deletes only the policy named keep-rollback-5407219).
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$ReleaseSha,
  [switch]$Remove
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$pf = Get-Content (Join-Path $root "out\preflight-$ReleaseSha.json") -Raw | ConvertFrom-Json
$PolicyId = 'keep-rollback-5407219'
if (((Get-Date).ToUniversalTime() - [datetime]::Parse($pf.at).ToUniversalTime()).TotalHours -gt 24) { throw 'Preflight is older than 24 hours. Re-run 00-PREFLIGHT first. Nothing changed.' }
if (-not $pf.rollbackDigest -or -not $pf.rollbackRepo -or -not $pf.rollbackImageExists) { throw 'Preflight did not find the rollback image. Nothing changed.' }
if ("$($pf.currentBuild.hash)" -notlike '5407219*') { throw "Prod build is $($pf.currentBuild.hash), not 5407219. Nothing changed." }
if (-not $Remove -and ($pf.rollbackKeepPolicies | Where-Object { $_ } | Measure-Object).Count -gt 0) { Write-Host "Already protected by: $(@($pf.rollbackKeepPolicies) -join ', '). Nothing to do."; return }
$repo = "projects/$($pf.rollbackRepo.project)/locations/$($pf.rollbackRepo.location)/repositories/$($pf.rollbackRepo.repository)"
$api = "https://artifactregistry.googleapis.com/v1/$repo"
$hdr = @{ Authorization = "Bearer $((& gcloud auth print-access-token).Trim())"; 'x-goog-user-project' = 'guardentra-prod' }

$cur = Invoke-RestMethod -Headers $hdr -Uri $api
$policies = @{}
if ($cur.cleanupPolicies) { $cur.cleanupPolicies.PSObject.Properties | ForEach-Object { $policies[$_.Name] = $_.Value } }
Write-Host "Repository: $repo"
Write-Host "Existing policies: $(($policies.Keys | Sort-Object) -join ', ')  dryRun=$($cur.cleanupPolicyDryRun)"
if ($Remove) {
  if (-not $policies.ContainsKey($PolicyId)) { Write-Host 'Policy not present. Nothing changed.'; return }
  $policies.Remove($PolicyId)
} else {
  $policies[$PolicyId] = @{ id = $PolicyId; action = 'KEEP'; condition = @{ versionNamePrefixes = @($pf.rollbackDigest.Substring(0, 64)) } }
}
$typed = Read-Host "Type guardentra-prod to $(if ($Remove) {'remove'} else {'add'}) policy $PolicyId for $($pf.rollbackDigest.Substring(0,19))..."
if ($typed -ne 'guardentra-prod') { throw 'Not confirmed. Nothing changed.' }
$body = [Text.Encoding]::UTF8.GetBytes((@{ cleanupPolicies = $policies } | ConvertTo-Json -Depth 8))
$null = Invoke-RestMethod -Method Patch -Headers $hdr -ContentType 'application/json; charset=utf-8' -Body $body -Uri "$api`?updateMask=cleanupPolicies"
$after = Invoke-RestMethod -Headers $hdr -Uri $api
$names = @($after.cleanupPolicies.PSObject.Properties.Name)
Write-Host "After: $(($names | Sort-Object) -join ', ')"
$after.cleanupPolicies | ConvertTo-Json -Depth 8
$lost = @($policies.Keys | Where-Object { $names -notcontains $_ })
if ($lost.Count) { throw "Policies missing after the change: $($lost -join ', '). Check the console." }
if (-not $Remove) {
  $k = $after.cleanupPolicies.$PolicyId
  if ($k.action -ne 'KEEP' -or @($k.condition.versionNamePrefixes) -notcontains $pf.rollbackDigest.Substring(0, 64)) { throw 'Keep policy not read back as expected. Check the console.' }
} elseif ($names -contains $PolicyId) { throw 'Policy still present after removal.' }
Write-Host 'DONE and verified. Paste the lines above into the thread.'
