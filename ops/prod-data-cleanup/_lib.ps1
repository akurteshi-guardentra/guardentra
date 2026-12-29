# Shared by 02-CLEANUP.ps1 and 03-RESTORE.ps1. Prints no token. Changes nothing by itself.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Get-TargetConfig([string]$Target) {
  switch ($Target) {
    'prod'     { return @{ project = 'guardentra-prod'; bucket = 'guardentra-prod.firebasestorage.app'; fs = 'https://firestore.googleapis.com/v1'; auth = 'https://identitytoolkit.googleapis.com/v1'; gcs = 'https://storage.googleapis.com'; emulator = $false } }
    'staging'  { return @{ project = 'guardentra-staging'; bucket = 'guardentra-staging.firebasestorage.app'; fs = 'https://firestore.googleapis.com/v1'; auth = 'https://identitytoolkit.googleapis.com/v1'; gcs = 'https://storage.googleapis.com'; emulator = $false } }
    'emulator' { return @{ project = 'demo-guardentra-cleanup'; bucket = 'demo-guardentra-cleanup.appspot.com'; fs = 'http://127.0.0.1:8080/v1'; auth = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1'; gcs = 'http://127.0.0.1:9199'; emulator = $true } }
  }
  throw "Unknown target '$Target'."
}

function Initialize-Session([string]$Target) {
  $script:T = Get-TargetConfig $Target
  $script:P = $script:T.project
  if ($script:T.emulator) {
    $script:Account = 'emulator'
    $script:H = @{ Authorization = 'Bearer owner'; 'Content-Type' = 'application/json' }
  } else {
    # gcloud may write notices to its error stream; that must not stop the script here.
    $eap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
      $script:Account = (gcloud config get-value account 2>$null)
      $token = (gcloud auth print-access-token --project $script:P 2>$null)
    } finally { $ErrorActionPreference = $eap }
    if (-not $script:Account) { throw 'No gcloud account is signed in. Stop.' }
    if (-not $token) { throw 'Could not get an access token from gcloud. Stop.' }
    $script:H = @{ Authorization = "Bearer $token"; 'X-Goog-User-Project' = $script:P; 'Content-Type' = 'application/json' }
  }
  $script:Base = "$($script:T.fs)/projects/$($script:P)/databases/(default)/documents"
  $script:AllowWrites = $false
  Write-Host "Target  : $Target  (project $($script:P))"
  Write-Host "Account : $($script:Account)"
}

# Every read goes through here: GET, or one of the read-only POST methods.
function Read-Api([string]$Method, [string]$Uri, $Body) {
  if ($Method -eq 'GET') { return Invoke-RestMethod -Method Get -Uri $Uri -Headers $script:H }
  if ($Method -eq 'POST' -and $Uri.EndsWith(':listCollectionIds')) {
    return Invoke-RestMethod -Method Post -Uri $Uri -Headers $script:H -Body ($Body | ConvertTo-Json -Depth 12)
  }
  throw "Refused: $Method $Uri is not a read-only call."
}
function Read-Raw([string]$Uri) {
  $r = Invoke-WebRequest -Method Get -Uri $Uri -Headers $script:H -UseBasicParsing
  return $r.Content
}

# Every change goes through here. It refuses unless the caller switched writes on,
# and it only knows the few calls the two scripts need.
function Write-Api([string]$Kind, [string]$Uri, $Body) {
  if (-not $script:AllowWrites) { throw "Refused: a change was attempted in preview mode ($Kind)." }
  switch ($Kind) {
    'delete-document' {
      # One document, and only if it is unchanged since the copy was saved.
      if ($Uri -ne "$($script:Base):commit") { throw 'Refused: not the commit address.' }
      $w = @($Body.writes)
      if ($w.Count -ne 1 -or -not $w[0].delete -or -not $w[0].currentDocument.updateTime -or $w[0].delete -like '*/documents/system/*') { throw 'Refused: only a single guarded delete is allowed.' }
      return Invoke-RestMethod -Method Post -Uri $Uri -Headers $script:H -Body ($Body | ConvertTo-Json -Depth 8)
    }
    'delete-file'     { if ($Uri -notlike "$($script:T.gcs)/storage/v1/b/$($script:T.bucket)/o/*") { throw 'Refused: not a file address.' }; return Invoke-RestMethod -Method Delete -Uri $Uri -Headers $script:H }
    'delete-account'  { if ($script:NeverDeleteAccounts -contains [string]$Body.localId) { throw 'Refused: this account must stay.' }; if ($Uri -ne "$($script:T.auth)/projects/$($script:P)/accounts:delete") { throw 'Refused: not the account address.' }; return Invoke-RestMethod -Method Post -Uri $Uri -Headers $script:H -Body ($Body | ConvertTo-Json -Depth 6) }
    'create-document' { if ($Uri -notlike "$($script:Base)/*currentDocument.exists=false*") { throw 'Refused: a restore never overwrites.' }; return Invoke-RestMethod -Method Patch -Uri $Uri -Headers $script:H -Body ([Text.Encoding]::UTF8.GetBytes([string]$Body)) }
    'create-account'  { if ($Uri -ne "$($script:T.auth)/projects/$($script:P)/accounts") { throw 'Refused: not the account address.' }; return Invoke-RestMethod -Method Post -Uri $Uri -Headers $script:H -Body ([Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 6))) }
  }
  throw "Refused: unknown kind of change '$Kind'."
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

$script:NeverDeleteAccounts = @()
$script:MaxDocsPerCollection = 2000
# Adds every document below ParentUri/CollectionId to $Sink (sub-collections included).
function Add-Docs([string]$ParentUri, [string]$CollectionId, [int]$Depth, $Sink) {
  $pageToken = $null; $n = 0
  do {
    $uri = "$ParentUri/$CollectionId" + '?pageSize=100&showMissing=true'
    if ($pageToken) { $uri += '&pageToken=' + [uri]::EscapeDataString($pageToken) }
    $r = Read-Api 'GET' $uri $null
    foreach ($d in @($r.documents)) {
      if ($null -eq $d) { continue }
      $n++
      if ($n -gt $script:MaxDocsPerCollection) { throw "Collection $CollectionId holds more than $($script:MaxDocsPerCollection) documents. This script is only for a small database. Stop." }
      $path = ($d.name -split '/documents/', 2)[1]
      [void]$Sink.Add(@{ path = $path; missing = ($null -eq $d.createTime); updateTime = $d.updateTime; fields = $d.fields })
      # These hold many small records and never have documents below them.
      if ($Depth -eq 0 -and (@('mail', 'audit_material_intents', 'rate_limits', 'mail_quota', 'stripeWebhookEvents') -contains $CollectionId)) { continue }
      if ($Depth -lt 4) {
        $docUri = "$($script:Base)/$path"
        foreach ($sub in (Get-CollectionIds $docUri)) { Add-Docs $docUri $sub ($Depth + 1) $Sink }
      }
    }
    $pageToken = $r.nextPageToken
  } while ($pageToken)
}

function Get-AllDocs {
  $sink = New-Object System.Collections.ArrayList
  foreach ($c in (Get-CollectionIds $script:Base)) { Add-Docs $script:Base $c 0 $sink }
  return ,$sink
}

function Get-AllAccounts {
  $accounts = New-Object System.Collections.ArrayList
  $next = $null
  do {
    $uri = "$($script:T.auth)/projects/$($script:P)/accounts:batchGet?maxResults=500"
    if ($next) { $uri += '&nextPageToken=' + [uri]::EscapeDataString($next) }
    $r = Read-Api 'GET' $uri $null
    foreach ($u in @($r.users)) {
      if ($null -eq $u) { continue }
      # The full record for the saved copy, without anything password-related.
      $rec = [ordered]@{}
      foreach ($pr in $u.PSObject.Properties) { if ($pr.Name -notmatch '(?i)(password|salt|hash)') { $rec[$pr.Name] = $pr.Value } }
      [void]$accounts.Add(@{
        record = $rec; lastRefreshAt = $u.lastRefreshAt
        uid = [string]$u.localId; email = $u.email; emailVerified = [bool]$u.emailVerified; displayName = $u.displayName
        disabled = [bool]$u.disabled; createdAtMs = [string]$u.createdAt; lastLoginAtMs = [string]$u.lastLoginAt
        providers = @($u.providerUserInfo | Where-Object { $_ } | ForEach-Object { $_.providerId })
      })
    }
    $next = $r.nextPageToken
  } while ($next)
  return ,$accounts
}

function Get-AllFiles {
  $files = New-Object System.Collections.ArrayList
  $next = $null
  do {
    $uri = "$($script:T.gcs)/storage/v1/b/$($script:T.bucket)/o?maxResults=1000"
    if ($next) { $uri += '&pageToken=' + [uri]::EscapeDataString($next) }
    $r = Read-Api 'GET' $uri $null
    foreach ($f in @($r.items)) { if ($f) { [void]$files.Add(@{ name = [string]$f.name; size = [long]$f.size; generation = [string]$f.generation; md5Hash = [string]$f.md5Hash; contentType = [string]$f.contentType }) } }
    $next = $r.nextPageToken
  } while ($next)
  return ,$files
}

# The workspace ids a document names, in any of the fields the app uses for that.
function Get-OrgRefs($doc) {
  $refs = @()
  if ($null -eq $doc.fields) { return ,$refs }
  foreach ($name in @('organizationId', 'orgId', 'tenantId', 'clientOrgId', 'partnerOrgId')) {
    $p = $doc.fields.PSObject.Properties[$name]
    if ($p -and $p.Value.stringValue) { $refs += [string]$p.Value.stringValue }
  }
  # One level down as well: email records keep it in notification.organizationId, journal entries in envelope.tenantId.
  foreach ($top in $doc.fields.PSObject.Properties) {
    if ($top.Value.mapValue -and $top.Value.mapValue.fields) {
      foreach ($name in @('organizationId', 'orgId', 'tenantId')) {
        $inner = $top.Value.mapValue.fields.PSObject.Properties[$name]
        if ($inner -and $inner.Value.stringValue) { $refs += [string]$inner.Value.stringValue }
      }
    }
  }
  return ,@($refs | Select-Object -Unique)
}

function Save-Text([string]$Path, [string]$Text) {
  $dir = Split-Path -Parent $Path
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}
function Encode-ObjectName([string]$Name) { return [uri]::EscapeDataString($Name) }

# A time from the API or from a JSON file, as one comparable UTC text (to the second). Empty stays empty.
function Get-UtcSecond($v) {
  if ($null -eq $v -or [string]$v -eq '') { return '' }
  if ($v -is [datetime]) { return $v.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'") }
  $s = [string]$v
  if ($s -match '^\d+$') { return [DateTimeOffset]::FromUnixTimeMilliseconds([long]$s).UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'") }
  return ([DateTimeOffset]::Parse($s, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal)).UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
}
