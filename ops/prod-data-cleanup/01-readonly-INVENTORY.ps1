# READ-ONLY. Production (guardentra-prod) by default, or -Target staging. Changes nothing: no write, no delete, no setting.
# Lists what is stored: database documents, sign-in accounts, stored files.
# The result holds names and addresses, so it is written ONLY to .\out-private\ on this PC.
# Never commit or upload that folder. Long texts are cut and secret-looking fields are removed.
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\01-readonly-INVENTORY.ps1
param([ValidateSet('prod', 'staging')][string]$Target = 'prod')
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$P = "guardentra-$Target"
$Bucket = "guardentra-$Target.firebasestorage.app"
$OutDir = Join-Path $PSScriptRoot 'out-private'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$MaxDocsPerCollection = 5000
# Collections that can be large and never have sub-collections worth walking.
$NoSubWalk = @('mail', 'rate_limits', 'mail_quota', 'stripeWebhookEvents', 'audit_material_intents', 'ai_file_review_quota')

$account = (gcloud config get-value account 2>$null)
if (-not $account) { throw 'No gcloud account is signed in. Stop.' }
Write-Host "Project : $P (read-only inventory)"
Write-Host "Account : $account"
$token = (gcloud auth print-access-token --project $P 2>$null)
if (-not $token) { throw 'Could not get an access token from gcloud. Stop.' }
$H = @{ Authorization = "Bearer $token"; 'X-Goog-User-Project' = $P; 'Content-Type' = 'application/json' }
$Base = "https://firestore.googleapis.com/v1/projects/$P/databases/(default)/documents"

# The only calls this script can make: GET, and the two read-only POST methods below.
function Read-Api([string]$Method, [string]$Uri, $Body) {
  if ($Method -eq 'GET') { return Invoke-RestMethod -Method Get -Uri $Uri -Headers $H }
  if ($Method -eq 'POST' -and ($Uri.EndsWith(':listCollectionIds') -or $Uri.EndsWith(':runAggregationQuery'))) {
    return Invoke-RestMethod -Method Post -Uri $Uri -Headers $H -Body ($Body | ConvertTo-Json -Depth 12)
  }
  throw "Refused: $Method $Uri is not a read-only call."
}

$SecretName = '(?i)(token|secret|password|passwd|hash|salt|apikey|api_key|signature|credential)'
function Convert-Value($v, [string]$name) {
  if ($null -eq $v) { return $null }
  $props = @($v.PSObject.Properties.Name)
  if ($name -match $SecretName) { return '[removed]' }
  if ($props -contains 'stringValue') {
    $s = [string]$v.stringValue
    if ($s.Length -gt 200) { return ($s.Substring(0, 80) + " ...[cut, $($s.Length) chars]") }
    return $s
  }
  if ($props -contains 'integerValue') { return [long]$v.integerValue }
  if ($props -contains 'doubleValue') { return [double]$v.doubleValue }
  if ($props -contains 'booleanValue') { return [bool]$v.booleanValue }
  if ($props -contains 'timestampValue') { return [string]$v.timestampValue }
  if ($props -contains 'nullValue') { return $null }
  if ($props -contains 'referenceValue') { return [string]$v.referenceValue }
  if ($props -contains 'bytesValue') { return '[bytes]' }
  if ($props -contains 'geoPointValue') { return '[geo]' }
  if ($props -contains 'arrayValue') {
    $list = New-Object System.Collections.ArrayList
    if ($v.arrayValue.values) { foreach ($item in @($v.arrayValue.values)) { [void]$list.Add((Convert-Value $item $name)) } }
    return ,$list.ToArray()
  }
  if ($props -contains 'mapValue') { return (Convert-Fields $v.mapValue.fields) }
  return '[unknown type]'
}
function Convert-Fields($fields) {
  $o = [ordered]@{}
  if ($null -ne $fields) {
    foreach ($p in $fields.PSObject.Properties) { $o[$p.Name] = Convert-Value $p.Value $p.Name }
  }
  return $o
}

function Get-CollectionIds([string]$ParentUri) {
  $ids = @(); $pageToken = $null
  do {
    $body = @{ pageSize = 300 }
    if ($pageToken) { $body.pageToken = $pageToken }
    $r = Read-Api 'POST' ($ParentUri + ':listCollectionIds') $body
    if ($r.collectionIds) { $ids += @($r.collectionIds) }
    $pageToken = $r.nextPageToken
  } while ($pageToken)
  return ,$ids
}

# Returns @{ docs = [...]; truncated = bool }. showMissing also returns ids that have only sub-collections.
function Get-Docs([string]$ParentUri, [string]$CollectionId) {
  $docs = New-Object System.Collections.ArrayList
  $pageToken = $null; $truncated = $false
  do {
    $uri = "$ParentUri/$CollectionId" + '?pageSize=100&showMissing=true'
    if ($pageToken) { $uri += '&pageToken=' + [uri]::EscapeDataString($pageToken) }
    $r = Read-Api 'GET' $uri $null
    foreach ($d in @($r.documents)) {
      if ($null -eq $d) { continue }
      $path = ($d.name -split '/documents/', 2)[1]
      $missing = ($null -eq $d.createTime)
      [void]$docs.Add([ordered]@{
        path = $path; id = ($path -split '/')[-1]; missing = $missing
        createTime = $d.createTime; updateTime = $d.updateTime
        fields = (Convert-Fields $d.fields)
      })
    }
    $pageToken = $r.nextPageToken
    if ($docs.Count -ge $MaxDocsPerCollection -and $pageToken) { $truncated = $true; $pageToken = $null }
  } while ($pageToken)
  return @{ docs = $docs.ToArray(); truncated = $truncated }
}

function Get-Count([string]$CollectionId) {
  $body = @{ structuredAggregationQuery = @{ structuredQuery = @{ from = @(@{ collectionId = $CollectionId }) }; aggregations = @(@{ alias = 'n'; count = @{} }) } }
  $answer = @(Read-Api 'POST' ($Base + ':runAggregationQuery') $body)
  return [long]$answer[0].result.aggregateFields.n.integerValue
}

function Walk([string]$ParentUri, [string]$CollectionId, [int]$Depth, $Sink, [bool]$WalkSubs) {
  $got = Get-Docs $ParentUri $CollectionId
  foreach ($d in $got.docs) {
    [void]$Sink.Add($d)
    if ($WalkSubs -and $Depth -lt 4) {
      $docUri = "$Base/$($d.path)"
      foreach ($sub in (Get-CollectionIds $docUri)) { $null = Walk $docUri $sub ($Depth + 1) $Sink $true }
    }
  }
  return $got.truncated
}

$result = [ordered]@{ takenAt = (Get-Date).ToUniversalTime().ToString('o'); project = $P; account = $account }

Write-Host 'Databases ...'
try { $result.databases = @((Read-Api 'GET' "https://firestore.googleapis.com/v1/projects/$P/databases" $null).databases | ForEach-Object { [ordered]@{ name = $_.name; location = $_.locationId; pitr = $_.pointInTimeRecoveryEnablement; deleteProtection = $_.deleteProtectionState } }) }
catch { $result.databases = "could not list: $($_.Exception.Message)" }

Write-Host 'Database documents ...'
$rootIds = Get-CollectionIds $Base
$collections = [ordered]@{}
foreach ($c in $rootIds) {
  $sink = New-Object System.Collections.ArrayList
  $walkSubs = -not ($NoSubWalk -contains $c)
  $truncated = Walk $Base $c 0 $sink $walkSubs
  $count = $null
  try { $count = Get-Count $c } catch { $count = "count failed: $($_.Exception.Message)" }
  $collections[$c] = [ordered]@{ count = $count; listed = $sink.Count; truncated = $truncated; subCollectionsWalked = $walkSubs; docs = $sink.ToArray() }
  Write-Host ("  {0,-34} {1} document(s) incl. sub-collections listed, top-level count {2}" -f $c, $sink.Count, $count)
}
$result.collections = $collections

Write-Host 'Sign-in accounts ...'
$accounts = New-Object System.Collections.ArrayList
$next = $null
do {
  $uri = "https://identitytoolkit.googleapis.com/v1/projects/$P/accounts:batchGet?maxResults=500"
  if ($next) { $uri += '&nextPageToken=' + [uri]::EscapeDataString($next) }
  $r = Read-Api 'GET' $uri $null
  foreach ($u in @($r.users)) {
    if ($null -eq $u) { continue }
    [void]$accounts.Add([ordered]@{
      uid = $u.localId; email = $u.email; emailVerified = [bool]$u.emailVerified; displayName = $u.displayName
      disabled = [bool]$u.disabled; createdAtMs = $u.createdAt; lastLoginAtMs = $u.lastLoginAt; lastRefreshAt = $u.lastRefreshAt
      providers = @($u.providerUserInfo | Where-Object { $_ } | ForEach-Object { $_.providerId })
      secondSteps = @($u.mfaInfo | Where-Object { $_ }).Count
      hasCustomClaims = [bool]$u.customAttributes
    })
  }
  $next = $r.nextPageToken
} while ($next)
$result.accounts = $accounts.ToArray()
Write-Host "  $($accounts.Count) account(s)"

Write-Host 'Stored files ...'
try { $result.buckets = @((Read-Api 'GET' "https://storage.googleapis.com/storage/v1/b?project=$P&fields=items(name,location,timeCreated)" $null).items | ForEach-Object { $_.name }) }
catch { $result.buckets = "could not list: $($_.Exception.Message)" }
$files = New-Object System.Collections.ArrayList
$next = $null
do {
  $uri = "https://storage.googleapis.com/storage/v1/b/$Bucket/o?maxResults=1000&fields=nextPageToken,items(name,size,timeCreated,contentType)"
  if ($next) { $uri += '&pageToken=' + [uri]::EscapeDataString($next) }
  $r = Read-Api 'GET' $uri $null
  foreach ($f in @($r.items)) { if ($f) { [void]$files.Add([ordered]@{ name = $f.name; size = [long]$f.size; timeCreated = $f.timeCreated; contentType = $f.contentType }) } }
  $next = $r.nextPageToken
} while ($next)
$result.files = $files.ToArray()
Write-Host "  $($files.Count) file(s) in $Bucket"

$outFile = Join-Path $OutDir ("inventory-$Target-" + (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss') + 'Z.json')
[IO.File]::WriteAllText($outFile, ($result | ConvertTo-Json -Depth 40 -Compress), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "DONE. Nothing was changed. Result: $outFile"
