# 00-PREFLIGHT-readonly.ps1  READ-ONLY. Production preflight for the 22-23 Dec release.
#   .\00-PREFLIGHT-readonly.ps1 -ReleaseSha <40-char candidate SHA>
# Every call is an HTTP GET, a gcloud list/describe, or a Firestore read-only query.
# Nothing is created, changed or deleted. No secret values, recipients, subjects or bodies are read.
# Windows PowerShell 5.1, gcloud signed in as admin@guardentra.com.
# Output: .\out\preflight-<sha>.json  (01-KEEP-rollback-image.ps1 reads it)
param([Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$ReleaseSha)

$ErrorActionPreference = 'Continue'
$env:CLOUDSDK_CORE_DISABLE_PROMPTS = '1'   # never answer an "enable API?" prompt: stays read-only
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$outDir = Join-Path $root 'out'; New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$Proj = 'guardentra-prod'
$Backend = "projects/$Proj/locations/us-central1/backends/guardentra-prod"
$Repo = 'akurteshi-guardentra/guardentra'
$ah = 'https://firebaseapphosting.googleapis.com/v1'
$ProdShaPrefix = '5407219'

$token = (& gcloud auth print-access-token 2>$null)
if (-not $token) { 'NO ACCESS TOKEN - run: gcloud auth login'; return }
$hdr = @{ Authorization = "Bearer $($token.Trim())"; 'x-goog-user-project' = $Proj }
function Get-Api($uri) { try { Invoke-RestMethod -Method Get -Uri $uri -Headers $hdr -ErrorAction Stop } catch { [pscustomobject]@{ apiError = $_.Exception.Message } } }
$R = [ordered]@{ releaseSha = $ReleaseSha; account = (& gcloud config get-value account 2>$null); at = (Get-Date).ToUniversalTime().ToString('o') }
function Show($id, $text, $status) { Write-Host ("[{0}] {1,-3} {2}" -f $status, $id, $text) }

# P1 GitHub: candidate is the RC head, main is an ancestor (fast-forward possible), checks green
$cmpRc = $null; try { $cmpRc = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/compare/release/rc-2026-10-08...$ReleaseSha" -TimeoutSec 60 } catch {}
$cmpMain = $null; try { $cmpMain = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/compare/main...$ReleaseSha" -TimeoutSec 60 } catch {}
$runs = $null; try { $runs = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/commits/$ReleaseSha/check-runs?per_page=100" -TimeoutSec 60 } catch {}
$names = @($runs.check_runs | ForEach-Object { "$($_.name)=$($_.conclusion)" })
$R.checkRuns = $names
$ciOk = ($names -contains 'verify=success') -and ($names -contains 'dispatcher=success')
Show 'P1' "CI on candidate: $($names -join ', ')" $(if ($ciOk) { 'PASS' } else { 'FAIL' })
$R.rcCompare = $cmpRc.status; $R.mainCompare = $cmpMain.status; $R.mainBehindBy = $cmpMain.behind_by
Show 'P1' "candidate vs RC head = $($cmpRc.status) (want identical); main -> candidate = $($cmpMain.status), behind_by $($cmpMain.behind_by) (want ahead, 0)" $(if ($cmpRc.status -eq 'identical' -and $cmpMain.status -eq 'ahead' -and $cmpMain.behind_by -eq 0) { 'PASS' } else { 'FAIL' })

# P2 Prod serves 5407219 now
$traffic = Get-Api "$ah/$Backend/traffic"
$R.trafficSplits = $traffic.current.splits
$curBuildName = @($traffic.current.splits | Sort-Object percent -Descending)[0].build
$cur = Get-Api "$ah/$curBuildName"
$R.currentBuild = [ordered]@{ name = $curBuildName; hash = $cur.source.codebase.hash; state = $cur.state; image = $cur.image; createTime = $cur.createTime }
$health = $null; try { $health = Invoke-RestMethod -Uri 'https://guardentra.com/api/health' -TimeoutSec 30 } catch { $health = "ERROR $($_.Exception.Message)" }
$R.health = $health
Show 'P2' "prod build $($curBuildName -replace '.*/builds/','') @ $($cur.source.codebase.hash) state $($cur.state)" $(if ("$($cur.source.codebase.hash)" -like "$ProdShaPrefix*") { 'PASS' } else { 'CHECK' })

# P3 Rollback image: does the current build's image still exist, and what cleanup policy applies?
$img = "$($cur.image)"
$R.rollbackImage = $img
$digest = if ($img -match '@(sha256:[0-9a-f]{64})') { $Matches[1] } elseif ($img) { "$(& gcloud artifacts docker images describe $img --format='value(image_summary.digest)' 2>$null)".Trim() } else { $null }
if ($digest -notmatch '^sha256:[0-9a-f]{64}$') { $digest = $null }
$R.rollbackDigest = $digest
$repos = @(& gcloud artifacts repositories list --project $Proj --format=json 2>$null | ConvertFrom-Json) | ForEach-Object { $_ }
$R.arRepos = @($repos | ForEach-Object { [ordered]@{ name = $_.name; format = $_.format; cleanupPolicies = $_.cleanupPolicies; dryRun = $_.cleanupPolicyDryRun } })
$imgRepo = $null
if ($img -match '^([a-z0-9-]+)-docker\.pkg\.dev/([^/]+)/([^/]+)/') { $imgRepo = [ordered]@{ location = $Matches[1]; project = $Matches[2]; repository = $Matches[3] } }
$R.rollbackRepo = $imgRepo
$repoDoc = if ($imgRepo) { Get-Api "https://artifactregistry.googleapis.com/v1/projects/$($imgRepo.project)/locations/$($imgRepo.location)/repositories/$($imgRepo.repository)" } else { $null }
$R.rollbackRepoPolicies = $repoDoc.cleanupPolicies
$tag = if ($img -match ':([^/:@]+)$') { $Matches[1] } else { '' }
$keepCover = @()
if ($repoDoc.cleanupPolicies) {
  foreach ($pp in $repoDoc.cleanupPolicies.PSObject.Properties) {
    $c = $pp.Value.condition
    if ($pp.Value.action -ne 'KEEP' -or -not $c) { continue }
    $hit = (@($c.versionNamePrefixes) | Where-Object { $_ -and $digest -and $digest.StartsWith($_) }) -or (@($c.tagPrefixes) | Where-Object { $_ -and $tag -and $tag.StartsWith($_) })
    if ($hit) { $keepCover += $pp.Name }
  }
}
$R.rollbackKeepPolicies = $keepCover
$imgExists = $false
if ($digest -and $imgRepo) { $base = $img -replace '(@sha256:[0-9a-f]{64}|:[^/:@]+)$', ''; $d = & gcloud artifacts docker images describe "$base@$digest" --format='value(image_summary.digest)' 2>$null; $imgExists = ("$d".Trim() -eq $digest) }
$R.rollbackImageExists = $imgExists
Show 'P3' "rollback image $digest exists=$imgExists in repo $($imgRepo.repository) ($($imgRepo.location)); KEEP policies covering it: $(if ($keepCover.Count) { $keepCover -join ', ' } else { 'NONE' })" $(if ($imgExists -and $keepCover.Count) { 'PASS' } else { 'FAIL' })

# P4 Rules now (these are the rollback targets)
$fsRel = Get-Api "https://firebaserules.googleapis.com/v1/projects/$Proj/releases/cloud.firestore"
$bucket = (Get-Api "https://firebase.googleapis.com/v1beta1/projects/$Proj").resources.storageBucket
if (-not $bucket) {
  $rels = Get-Api "https://firebaserules.googleapis.com/v1/projects/$Proj/releases?pageSize=100"
  $st = @($rels.releases | Where-Object { $_.name -match '/releases/firebase\.storage/' }) | Select-Object -First 1
  if ($st) { $bucket = $st.name -replace '.*/releases/firebase\.storage/', '' }
}
$stRel = if ($bucket) { Get-Api "https://firebaserules.googleapis.com/v1/projects/$Proj/releases/firebase.storage/$bucket" } else { $null }
$R.rollbackFirestoreRuleset = $fsRel.rulesetName; $R.storageBucket = $bucket; $R.rollbackStorageRuleset = $stRel.rulesetName
Show 'P4' "rollback targets: firestore $($fsRel.rulesetName -replace '.*/','')  storage $($stRel.rulesetName -replace '.*/','') (bucket $bucket)" $(if ($fsRel.rulesetName -and $stRel.rulesetName) { 'PASS' } else { 'CHECK' })

# P5 Uploads switch must be off in prod
$up = Get-Api "https://firestore.googleapis.com/v1/projects/$Proj/databases/(default)/documents/system/uploads"
$upState = if ($up.apiError -match '404|NOT_FOUND') { 'missing (off)' } elseif ($up.fields) { "enabled=$($up.fields.enabled.booleanValue)" } else { "read error: $($up.apiError)" }
$R.uploadsSwitch = $upState
Show 'P5' "system/uploads: $upState" $(if ($upState -eq 'missing (off)' -or $upState -eq 'enabled=False') { 'PASS' } else { 'FAIL' })

# P6 Mail: queue (states only), consumers, APIs, DB location, sender DNS
$db = Get-Api "https://firestore.googleapis.com/v1/projects/$Proj/databases/(default)"
$R.firestoreLocation = $db.locationId
$q = @{ structuredQuery = @{ from = @(@{ collectionId = 'mail' }); select = @{ fields = @(@{ fieldPath = 'delivery.state' }, @{ fieldPath = 'source' }) }; limit = 500 } } | ConvertTo-Json -Depth 8
$mail = $null; try { $mail = Invoke-RestMethod -Method Post -Headers $hdr -ContentType 'application/json' -Body $q -Uri "https://firestore.googleapis.com/v1/projects/$Proj/databases/(default)/documents:runQuery" } catch { $mail = $null }
$docs = @($mail | Where-Object { $_.document } | ForEach-Object { [pscustomobject]@{ created = $_.document.createTime; state = "$($_.document.fields.delivery.mapValue.fields.state.stringValue)"; source = "$($_.document.fields.source.stringValue)" } })
$agg = @{ structuredAggregationQuery = @{ structuredQuery = @{ from = @(@{ collectionId = 'mail' }) }; aggregations = @(@{ alias = 'n'; count = @{} }) } } | ConvertTo-Json -Depth 8
$total = $null; try { $total = (Invoke-RestMethod -Method Post -Headers $hdr -ContentType 'application/json' -Body $agg -Uri "https://firestore.googleapis.com/v1/projects/$Proj/databases/(default)/documents:runAggregationQuery")[0].result.aggregateFields.n.integerValue } catch {}
$R.mailQueue = [ordered]@{ total = $total; sampled = $docs.Count; count = $docs.Count; oldest = ($docs | Sort-Object created | Select-Object -First 1).created; newest = ($docs | Sort-Object created | Select-Object -Last 1).created; byState = @($docs | Group-Object state, source | ForEach-Object { "$($_.Name)=$($_.Count)" }) }
$apis = @(& gcloud services list --enabled --project $Proj --format='value(config.name)' 2>$null)
$need = 'gmail.googleapis.com','iamcredentials.googleapis.com','cloudfunctions.googleapis.com','run.googleapis.com','eventarc.googleapis.com','cloudbuild.googleapis.com','artifactregistry.googleapis.com','pubsub.googleapis.com','cloudscheduler.googleapis.com'
$R.mailApis = [ordered]@{}; foreach ($a in $need) { $R.mailApis[$a] = [bool]($apis -contains $a) }
$fns = @(& gcloud functions list --project $Proj --format='value(name,state)' 2>$null)
$ext = Get-Api "https://firebaseextensions.googleapis.com/v1beta/projects/$Proj/instances"
$R.functions = $fns
$R.extensionsApiEnabled = [bool]($apis -contains 'firebaseextensions.googleapis.com')
$R.extensions = if ($ext.apiError) { "unknown ($($ext.apiError -replace '\s+',' '))" } else { @($ext.instances | ForEach-Object { "$($_.name -replace '.*/','') $($_.state)" }) }
$sa = "mail-worker@$Proj.iam.gserviceaccount.com"
$R.mailWorkerSa = (& gcloud iam service-accounts describe $sa --project $Proj --format='value(email,uniqueId,disabled)' 2>$null)
$dns = [ordered]@{}
foreach ($n in 'guardentra.com','_dmarc.guardentra.com','google._domainkey.guardentra.com') { try { $dns[$n] = @(Resolve-DnsName -Type TXT $n -ErrorAction Stop | ForEach-Object { ($_.Strings -join '') } | Where-Object { $_ -match 'v=spf1|v=DMARC1|v=DKIM1' } | ForEach-Object { $_.Substring(0, [Math]::Min(60, $_.Length)) }) } catch { $dns[$n] = 'none' } }
$R.senderDns = $dns
Show 'P6' "mail queue $total docs (states from first $($docs.Count)) (oldest $($R.mailQueue.oldest)); DB $($db.locationId); functions $($fns.Count); extensions $(if ($ext.apiError) { "unknown (API enabled=$($R.extensionsApiEnabled))" } else { @($ext.instances | Where-Object { $_ }).Count }); SA exists=$([bool]$R.mailWorkerSa)" 'INFO'
Show 'P6' ("APIs missing for the worker: " + ((@($need | Where-Object { -not $R.mailApis[$_] })) -join ', ')) 'INFO'
Show 'P6' ("DNS: " + (($dns.GetEnumerator() | ForEach-Object { "$($_.Key)=$(if ($_.Value -eq 'none' -or @($_.Value).Count -eq 0) {'none'} else {'present'})" }) -join '  ')) 'INFO'

# P7 Data recovery posture (read-only): PITR, delete protection, scheduled backups
$sched = Get-Api "https://firestore.googleapis.com/v1/projects/$Proj/databases/(default)/backupSchedules"
$R.dataRecovery = [ordered]@{ pitr = $db.pointInTimeRecoveryEnablement; versionRetention = $db.versionRetentionPeriod; deleteProtection = $db.deleteProtectionState; backupSchedules = @($sched.backupSchedules | ForEach-Object { "$(if ($_.dailyRecurrence) {'daily'} elseif ($_.weeklyRecurrence) {'weekly'} else {'?'}) retention=$($_.retention)" }) }
Show 'P7' "data recovery: PITR=$($db.pointInTimeRecoveryEnablement) deleteProtection=$($db.deleteProtectionState) backupSchedules=$(($sched.backupSchedules | Where-Object { $_ } | Measure-Object).Count)" 'INFO'

$file = Join-Path $outDir "preflight-$ReleaseSha.json"
$R | ConvertTo-Json -Depth 10 | Set-Content -Encoding UTF8 $file
Write-Host "`nSaved $file. Paste everything above (no secrets in it) into the thread."
