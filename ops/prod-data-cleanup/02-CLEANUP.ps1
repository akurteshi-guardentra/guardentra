# Deletes exactly the items listed in a targets file, and nothing else.
# Without -Execute it is a PREVIEW: it reads, compares and saves a copy, and changes nothing in the cloud.
#   Preview : powershell -NoProfile -ExecutionPolicy Bypass -File .\02-CLEANUP.ps1 -Target prod -TargetsFile .\targets.prod.json
#   Delete  : the same line plus  -Execute -ConfirmPhrase "<the phrase the preview printed>"
# Stops without deleting when the live data differs from the list: an item that belongs to a listed
# workspace but is not on the list, a sign-in since the list was made, or a listed item that must stay.
param(
  [Parameter(Mandatory = $true)][ValidateSet('prod', 'staging', 'emulator')][string]$Target,
  [Parameter(Mandatory = $true)][string]$TargetsFile,
  # The file 01-readonly-INVENTORY.ps1 wrote when the list was made. Needed for production.
  [string]$InventoryFile = '',
  # Preview every group, approved or not. Cannot be combined with -Execute.
  [switch]$PreviewAll,
  [switch]$Execute,
  [string]$ConfirmPhrase = ''
)
. (Join-Path $PSScriptRoot '_lib.ps1')
Initialize-Session $Target

$TargetsFile = (Resolve-Path $TargetsFile).Path
$targets = Get-Content -Raw -Encoding UTF8 -Path $TargetsFile | ConvertFrom-Json
if ($Target -eq 'prod' -and -not $InventoryFile) { throw 'For production give -InventoryFile (the inventory the list was made from). Stop.' }
$inventoryRefresh = $null
if ($InventoryFile) {
  $inv = Get-Content -Raw -Encoding UTF8 -Path (Resolve-Path $InventoryFile).Path | ConvertFrom-Json
  if ($inv.project -ne $T.project) { throw "The inventory file is from project '$($inv.project)'. Stop." }
  $inventoryRefresh = @{}
  foreach ($ia in @($inv.accounts)) { if ($ia) { $inventoryRefresh[[string]$ia.uid] = (Get-UtcSecond $ia.lastRefreshAt) } }
}
$script:NeverDeleteAccounts = @($targets.expectedToStay.accounts | Where-Object { $_ })
if ($targets.project -ne $P) { throw "The targets file is for project '$($targets.project)', not '$P'. Stop." }
$mustStay = @($targets.mustStay | Where-Object { $_ })
$protected = @($targets.protected | Where-Object { $_ })
$groups = @($targets.groups | Where-Object { $_.approved -is [bool] -and $_.approved })
$skipped = @($targets.groups | Where-Object { -not ($_.approved -is [bool] -and $_.approved) })
if ($PreviewAll -and $Execute) { throw '-PreviewAll is for looking only and cannot be combined with -Execute. Stop.' }
if ($PreviewAll) { $groups = @($targets.groups); $skipped = @(); Write-Host 'PREVIEW OF ALL GROUPS, approved or not.' }
if ($Execute -and $Target -ne 'emulator' -and ([string]$targets.approvedBy -like 'NOT YET*' -or -not $targets.approvedBy)) { throw 'The targets file does not record the owner approval (approvedBy). Stop.' }
Write-Host ("Groups approved for deletion : {0}" -f (($groups | ForEach-Object { $_.key }) -join ', '))
Write-Host ("Groups NOT approved (left alone): {0}" -f (($skipped | ForEach-Object { $_.key }) -join ', '))
if ($groups.Count -eq 0) { Write-Host 'No group is approved. Nothing to do. Nothing was changed.'; exit 0 }

Write-Host 'Reading the live data ...'
$docs = Get-AllDocs
$accounts = Get-AllAccounts
$files = Get-AllFiles
$docByPath = @{}; foreach ($d in $docs) { $docByPath[$d.path] = $d }
$accByUid = @{}; foreach ($a in $accounts) { $accByUid[$a.uid] = $a }
$fileByName = @{}; foreach ($f in $files) { $fileByName[$f.name] = $f }
Write-Host ("  {0} document(s), {1} sign-in account(s), {2} file(s)" -f $docs.Count, $accounts.Count, $files.Count)

$problems = New-Object System.Collections.ArrayList
$delDocs = New-Object System.Collections.ArrayList
$delAccounts = New-Object System.Collections.ArrayList
$delFiles = New-Object System.Collections.ArrayList
$alreadyGone = New-Object System.Collections.ArrayList
$approvedOrgIds = @($groups | Where-Object { $_.orgId } | ForEach-Object { [string]$_.orgId })

foreach ($g in $groups) {
  $listedDocs = @($g.documents | Where-Object { $_ })
  $listedAccounts = @($g.accounts | Where-Object { $_ })
  $listedFiles = @($g.files | Where-Object { $_ })

  # 1. Nothing on the list may be an item that must stay.
  foreach ($dp in $listedDocs) {
    if ($mustStay -contains $dp -or $protected -contains $dp -or $dp -like 'system/*') { [void]$problems.Add("[$($g.key)] $dp must stay and is on the delete list.") }
  }

  foreach ($u in $listedAccounts) { if ($script:NeverDeleteAccounts -ccontains $u) { [void]$problems.Add("[$($g.key)] account $u must stay and is on the delete list.") } }

  # 2. A workspace group: find everything that belongs to the workspace in the live data.
  if ($g.orgId) {
    $org = [string]$g.orgId
    $found = New-Object System.Collections.ArrayList
    $rootIds = New-Object System.Collections.ArrayList
    [void]$rootIds.Add($org)
    foreach ($d in $docs) {
      if ((Get-OrgRefs $d) -contains $org) {
        [void]$found.Add($d.path)
        $seg = $d.path -split '/'
        if ($seg.Count -eq 2 -and $seg[0] -ne 'users') { [void]$rootIds.Add($seg[1]) }
      }
    }
    # Documents kept under the id of the workspace or of one of its vendors or assessments.
    foreach ($d in $docs) {
      $seg = $d.path -split '/'
      if ($seg[0] -eq 'system') { continue }
      if ($rootIds -contains $seg[1] -and -not ($found -contains $d.path)) { [void]$found.Add($d.path) }
    }
    # Records named after one of its vendors or assessments, such as mail/notify_assessment_invite_<assessment id>
    # or vendor_invites/vendor_welcome_<vendor id>.
    $longIds = @($rootIds | Where-Object { $_.Length -ge 20 -and ($_ -like 'asm_*' -or $_ -like 'vendor_*') })
    foreach ($d in $docs) {
      $seg = $d.path -split '/'
      if ($seg[0] -eq 'system' -or ($found -contains $d.path)) { continue }
      foreach ($id in $longIds) { if ($seg[1].Contains("_$id")) { [void]$found.Add($d.path); break } }
    }
    $memberUids = @($docs | Where-Object { ($_.path -split '/').Count -eq 2 -and $_.path -like 'users/*' -and (Get-OrgRefs $_) -contains $org } | ForEach-Object { ($_.path -split '/')[1] })
    foreach ($uid in $memberUids) {
      foreach ($d in $docs) {
        if ($d.path -like "users/$uid/*" -and -not ($found -contains $d.path)) { [void]$found.Add($d.path) }
        if ($d.path -like "org_memberships/${uid}_*") {
          $other = @((Get-OrgRefs $d) | Where-Object { $_ -ne $org })
          if ($other.Count -gt 0) { [void]$problems.Add("[$($g.key)] member $uid also belongs to another workspace ($($d.path)). Its account cannot be deleted.") }
          if (-not ($found -contains $d.path)) { [void]$found.Add($d.path) }
        }
      }
    }
    $foundAccounts = New-Object System.Collections.ArrayList
    foreach ($uid in $memberUids) { if ($accByUid.ContainsKey($uid)) { [void]$foundAccounts.Add($uid) } }
    $foundFiles = New-Object System.Collections.ArrayList
    foreach ($id in $rootIds) {
      if ($accByUid.ContainsKey("portal_$id")) { [void]$foundAccounts.Add("portal_$id") }
      foreach ($f in $files) { if ($f.name -like "portal/$id/*" -and -not ($foundFiles -contains $f.name)) { [void]$foundFiles.Add($f.name) } }
    }
    foreach ($f in $files) { if ($f.name -like "orgs/$org/*" -and -not ($foundFiles -contains $f.name)) { [void]$foundFiles.Add($f.name) } }

    foreach ($dp in $found) { if (-not ($listedDocs -contains $dp)) { [void]$problems.Add("[$($g.key)] NEW since the list: document $dp belongs to the workspace but is not on the list.") } }
    foreach ($u in $foundAccounts) { if (-not ($listedAccounts -contains $u)) { [void]$problems.Add("[$($g.key)] NEW since the list: sign-in account $u belongs to the workspace but is not on the list.") } }
    foreach ($n in $foundFiles) { if (-not ($listedFiles -contains $n)) { [void]$problems.Add("[$($g.key)] NEW since the list: file $n belongs to the workspace but is not on the list.") } }
    foreach ($dp in $listedDocs) { if ($docByPath.ContainsKey($dp) -and -not ($found -contains $dp)) { [void]$problems.Add("[$($g.key)] $dp is on the list but does not belong to workspace $org.") } }
    # After an interrupted run the profile or assessment may already be gone. The account or file then
    # still counts as the workspace's when its profile or assessment is on this group's own list.
    $listedIds = @($listedDocs | Where-Object { ($_ -split '/').Count -eq 2 -and ($_ -like 'assessments/*' -or $_ -like 'vendors/*') -and -not $docByPath.ContainsKey($_) } | ForEach-Object { ($_ -split '/')[1] })
    foreach ($u in $listedAccounts) {
      if (-not $accByUid.ContainsKey($u) -or ($foundAccounts -contains $u)) { continue }
      if (($listedDocs -contains "users/$u") -and -not $docByPath.ContainsKey("users/$u")) { [void]$foundAccounts.Add($u); continue }
      if ($u -like 'portal_*' -and ($listedIds -contains $u.Substring(7))) { [void]$foundAccounts.Add($u) }
    }
    foreach ($n in $listedFiles) {
      if (-not $fileByName.ContainsKey($n) -or ($foundFiles -contains $n)) { continue }
      $seg = $n -split '/'
      if ($seg[0] -eq 'portal' -and ($listedIds -contains $seg[1])) { [void]$foundFiles.Add($n) }
    }
    foreach ($u in $listedAccounts) { if ($accByUid.ContainsKey($u) -and -not ($foundAccounts -contains $u)) { [void]$problems.Add("[$($g.key)] account $u is on the list but does not belong to workspace $org.") } }
    foreach ($n in $listedFiles) { if ($fileByName.ContainsKey($n) -and -not ($foundFiles -contains $n)) { [void]$problems.Add("[$($g.key)] file $n is on the list but does not belong to workspace $org.") } }
  } else {
    # A group without a workspace: single items. A document here may name only a workspace that is deleted in the same run.
    foreach ($dp in $listedDocs) {
      if (-not $docByPath.ContainsKey($dp)) { continue }
      foreach ($ref in (Get-OrgRefs $docByPath[$dp])) {
        if (-not ($approvedOrgIds -contains $ref)) { [void]$problems.Add("[$($g.key)] $dp names workspace $ref, which is not being deleted.") }
      }
    }
    # An account here must have no profile: an account with a profile belongs to a workspace group.
    foreach ($u in $listedAccounts) { if ($docByPath.ContainsKey("users/$u")) { [void]$problems.Add("[$($g.key)] account $u has a user profile, so it belongs to a workspace group.") } }
  }

  # 3. Nobody may have signed in since the list was made.
  if ($g.lastSignInMs) {
    foreach ($prop in $g.lastSignInMs.PSObject.Properties) {
      if (-not $accByUid.ContainsKey($prop.Name)) { continue }
      $liveMs = $accByUid[$prop.Name].lastLoginAtMs
      if ($prop.Value -is [datetime]) { $recorded = $prop.Value.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'") } else { $recorded = [string]$prop.Value }
      # The list records either the exact milliseconds or the UTC second (yyyy-MM-ddTHH:mm:ssZ).
      # An empty value in the list means "never signed in" (for example an account put back by 03-RESTORE).
      if ($recorded -eq '') { $same = (-not $liveMs) }
      elseif ($recorded -match '^\d+$') { $same = ($liveMs -eq $recorded) }
      else { $same = ($liveMs -and ([DateTimeOffset]::FromUnixTimeMilliseconds([long]$liveMs).UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'") -eq $recorded)) }
      if (-not $same) {
        [void]$problems.Add("[$($g.key)] account $($prop.Name) has signed in since the list was made. Somebody uses it.")
      }
    }
  }
  # ... and no session may have been renewed since (a signed-in browser keeps the same sign-in time).
  if ($inventoryRefresh) {
    foreach ($u in $listedAccounts) {
      if (-not $accByUid.ContainsKey($u) -or $u -like 'portal_*') { continue }
      if (-not $inventoryRefresh.ContainsKey($u)) { [void]$problems.Add("[$($g.key)] account $u is not in the inventory file."); continue }
      if ((Get-UtcSecond $accByUid[$u].lastRefreshAt) -ne $inventoryRefresh[$u]) { [void]$problems.Add("[$($g.key)] account $u was active since the list was made (session renewed). Somebody uses it.") }
    }
  }
  foreach ($u in $listedAccounts) {
    if ($accByUid.ContainsKey($u) -and -not ($u -like 'portal_*') -and -not ($g.lastSignInMs -and $g.lastSignInMs.PSObject.Properties[$u])) {
      [void]$problems.Add("[$($g.key)] account $u has no recorded last sign-in in the targets file.")
    }
  }

  # A journal entry may go only while it is still waiting: once it is being sealed it stays.
  foreach ($dp in $listedDocs) {
    if ($dp -like 'audit_material_intents/*' -and $docByPath.ContainsKey($dp)) {
      $st = $docByPath[$dp].fields.PSObject.Properties['state']
      if (-not $st -or $st.Value.stringValue -ne 'pending') { [void]$problems.Add("[$($g.key)] journal entry $dp is no longer waiting. It must stay.") }
    }
  }
  foreach ($dp in $listedDocs) { if ($docByPath.ContainsKey($dp)) { if (-not $docByPath[$dp].missing) { [void]$delDocs.Add($dp) } } else { [void]$alreadyGone.Add("document $dp") } }
  foreach ($u in $listedAccounts) { if ($accByUid.ContainsKey($u)) { [void]$delAccounts.Add($u) } else { [void]$alreadyGone.Add("account $u") } }
  foreach ($n in $listedFiles) { if ($fileByName.ContainsKey($n)) { [void]$delFiles.Add($n) } else { [void]$alreadyGone.Add("file $n") } }
}

foreach ($dp in $mustStay) { if (-not $docByPath.ContainsKey($dp)) { [void]$problems.Add("$dp must stay but is not there now.") } }
foreach ($x in @($delDocs | Group-Object | Where-Object { $_.Count -gt 1 })) { [void]$problems.Add("$($x.Name) is listed twice.") }

if ($problems.Count -gt 0) {
  Write-Host ''
  Write-Host "STOP. The live data does not match the list ($($problems.Count) point(s)). Nothing was changed."
  foreach ($x in $problems) { Write-Host "  - $x" }
  exit 2
}

# Save a copy of everything that is about to go. Kept only on this PC.
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss') + 'Z'
$backupDir = Join-Path (Join-Path $PSScriptRoot 'out-private') "copy-$Target-$stamp"
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$index = New-Object System.Collections.ArrayList
$i = 0
foreach ($dp in $delDocs) {
  $i++
  $raw = Read-Raw "$Base/$dp"
  $file = ('doc-{0:D4}.json' -f $i)
  Save-Text (Join-Path $backupDir $file) $raw
  $ut = [regex]::Match($raw, '"updateTime"\s*:\s*"([^"]+)"').Groups[1].Value
  if ($ut -ne $docByPath[$dp].updateTime -and ([datetime]$ut).ToUniversalTime() -ne ([datetime]$docByPath[$dp].updateTime).ToUniversalTime()) { throw "Document $dp changed while the copy was being made. Stop. Nothing was deleted." }
  [void]$index.Add(@{ kind = 'document'; path = $dp; file = $file; updateTime = $ut })
}
$i = 0
foreach ($n in $delFiles) {
  $i++
  $file = ('file-{0:D4}.bin' -f $i)
  $out = Join-Path $backupDir $file
  Invoke-WebRequest -Method Get -Uri "$($T.gcs)/storage/v1/b/$($T.bucket)/o/$(Encode-ObjectName $n)?alt=media" -Headers $H -UseBasicParsing -OutFile $out
  $meta = $fileByName[$n]
  if ((Get-Item $out).Length -ne $meta.size) { throw "The copy of file $n has the wrong size. Stop. Nothing was deleted." }
  if ($meta.md5Hash) {
    $md5 = [Convert]::ToBase64String([Security.Cryptography.MD5]::Create().ComputeHash([IO.File]::ReadAllBytes($out)))
    if ($md5 -ne $meta.md5Hash) { throw "The copy of file $n does not match the stored file. Stop. Nothing was deleted." }
  }
  Save-Text (Join-Path $backupDir ($file + '.meta.json')) (Read-Raw "$($T.gcs)/storage/v1/b/$($T.bucket)/o/$(Encode-ObjectName $n)")
  [void]$index.Add(@{ kind = 'file'; name = $n; file = $file; size = $meta.size; generation = $meta.generation; contentType = $meta.contentType })
}
foreach ($u in $delAccounts) { $a = $accByUid[$u]; [void]$index.Add(@{ kind = 'account'; uid = $u; email = $a.email; displayName = $a.displayName; emailVerified = $a.emailVerified; providers = $a.providers; createdAtMs = $a.createdAtMs; lastLoginAtMs = $a.lastLoginAtMs; record = $a.record }) }
Save-Text (Join-Path $backupDir 'index.json') (ConvertTo-Json -InputObject @{ targetsFile = (Split-Path -Leaf $TargetsFile); reason = [string]$targets.reason; approvedBy = [string]$targets.approvedBy; groups = @($groups | ForEach-Object { $_.key }); project = $P; target = $Target; takenAt = $stamp; items = $index.ToArray() } -Depth 12)
Write-Host "Copy saved: $backupDir  ($($delDocs.Count) document(s), $($delFiles.Count) file(s), $($delAccounts.Count) account record(s) without passwords)"

Write-Host ''
Write-Host 'WOULD BE DELETED:'
foreach ($n in $delFiles) { Write-Host "  file      $n" }
foreach ($dp in ($delDocs | Sort-Object)) { Write-Host "  document  $dp" }
foreach ($u in $delAccounts) { Write-Host "  account   $u" }
if ($alreadyGone.Count -gt 0) { Write-Host 'ALREADY GONE (on the list, not in the live data):'; foreach ($x in $alreadyGone) { Write-Host "  $x" } }
$remainingDocs = @($docs | Where-Object { -not $_.missing -and -not ($delDocs -contains $_.path) })
Write-Host ("WOULD REMAIN: {0} document(s), {1} sign-in account(s), {2} file(s)" -f $remainingDocs.Count, ($accounts.Count - $delAccounts.Count), ($files.Count - $delFiles.Count))
foreach ($d in ($remainingDocs | Sort-Object { $_.path })) { Write-Host "  stays     $($d.path)" }
foreach ($a in $accounts) { if (-not ($delAccounts -contains $a.uid)) { Write-Host "  stays     account $($a.uid)" } }

if ($targets.expectedToStay) {
  $expDocs = @($targets.expectedToStay.documents | Where-Object { $_ }); $expAcc = @($targets.expectedToStay.accounts | Where-Object { $_ }); $expFiles = @($targets.expectedToStay.files | Where-Object { $_ })
  $skippedDocs = @($skipped | ForEach-Object { $_.documents } | Where-Object { $_ }); $skippedAcc = @($skipped | ForEach-Object { $_.accounts } | Where-Object { $_ }); $skippedFiles = @($skipped | ForEach-Object { $_.files } | Where-Object { $_ })
  $new = New-Object System.Collections.ArrayList
  foreach ($d in $remainingDocs) { if (-not ($expDocs -contains $d.path) -and -not ($skippedDocs -contains $d.path) -and -not ($protected -contains $d.path)) { [void]$new.Add("document $($d.path)") } }
  foreach ($a in $accounts) { if (-not ($delAccounts -contains $a.uid) -and -not ($expAcc -contains $a.uid) -and -not ($skippedAcc -contains $a.uid)) { [void]$new.Add("account $($a.uid)") } }
  foreach ($f in $files) { if (-not ($delFiles -contains $f.name) -and -not ($expFiles -contains $f.name) -and -not ($skippedFiles -contains $f.name)) { [void]$new.Add("file $($f.name)") } }
  if ($new.Count -gt 0) { Write-Host "NEW SINCE THE LIST WAS MADE ($($new.Count)). These are NOT on the list and are left alone. Tell the owner:"; foreach ($x in $new) { Write-Host "  new       $x" } }
  else { Write-Host 'Nothing new since the list was made.' }
}

$phrase = "DELETE $($delDocs.Count) documents, $($delAccounts.Count) accounts, $($delFiles.Count) files in $P"
if (-not $Execute) {
  if ($PreviewAll) { Write-Host ''; Write-Host 'PREVIEW ONLY (all groups). Nothing was changed.'; exit 0 }
  Write-Host ''
  Write-Host 'PREVIEW ONLY. Nothing was changed.'
  Write-Host "To delete exactly this, the phrase is: $phrase"
  exit 0
}
if ($ConfirmPhrase -cne $phrase) { Write-Host ''; Write-Host "STOP. The confirm phrase does not match what would be deleted now. Nothing was changed. Expected: $phrase"; exit 3 }

$script:AllowWrites = $true
$done = New-Object System.Collections.ArrayList
try {
  foreach ($n in $delFiles) {
    Write-Api 'delete-file' "$($T.gcs)/storage/v1/b/$($T.bucket)/o/$(Encode-ObjectName $n)?ifGenerationMatch=$($fileByName[$n].generation)" $null | Out-Null
    [void]$done.Add("file $n")
  }
  # Order: files, then every document except profiles and workspaces (deepest first), then the sign-in
  # accounts, and the profile and workspace documents last. A run that stops half way can then be run
  # again: what still exists can still be matched to its workspace.
  $utByPath = @{}; foreach ($x in $index) { if ($x.kind -eq 'document') { $utByPath[$x.path] = $x.updateTime } }
  $isLast = { param($q) (($q -split '/').Count -eq 2) -and ($q -like 'organizations/*' -or $q -like 'users/*') }
  $first = @($delDocs | Where-Object { -not (& $isLast $_) } | Sort-Object @{ Expression = { ($_ -split '/').Count }; Descending = $true }, @{ Expression = { $_ } })
  $last = @($delDocs | Where-Object { & $isLast $_ } | Sort-Object @{ Expression = { if ($_ -like 'users/*') { 0 } else { 1 } } }, @{ Expression = { $_ } })
  $deleteDoc = {
    param($q)
    $name = "projects/$P/databases/(default)/documents/$q"
    Write-Api 'delete-document' "${Base}:commit" @{ writes = @(@{ delete = $name; currentDocument = @{ updateTime = $utByPath[$q] } }) } | Out-Null
    [void]$done.Add("document $q")
  }
  foreach ($dp in $first) { & $deleteDoc $dp }
  foreach ($u in $delAccounts) {
    Write-Api 'delete-account' "$($T.auth)/projects/$P/accounts:delete" @{ localId = $u } | Out-Null
    [void]$done.Add("account $u")
  }
  foreach ($dp in $last) { & $deleteDoc $dp }
} catch {
  Write-Host ''
  Write-Host "STOPPED on an error after $($done.Count) deletion(s): $($_.Exception.Message)"
  Save-Text (Join-Path $backupDir 'deleted-so-far.txt') ($done -join "`n")
  Write-Host "What was deleted so far is in $backupDir\deleted-so-far.txt. Run the preview again to see what is left; run 03-RESTORE.ps1 to put back."
  exit 4
} finally { $script:AllowWrites = $false }

Write-Host ''
Write-Host 'Checking the result ...'
$after = Get-AllDocs; $afterAcc = Get-AllAccounts; $afterFiles = Get-AllFiles
$fail = New-Object System.Collections.ArrayList
$afterPaths = @($after | Where-Object { -not $_.missing } | ForEach-Object { $_.path })
foreach ($dp in $delDocs) { if ($afterPaths -contains $dp) { [void]$fail.Add("document $dp is still there") } }
foreach ($u in $delAccounts) { if (@($afterAcc | Where-Object { $_.uid -eq $u }).Count -gt 0) { [void]$fail.Add("account $u is still there") } }
foreach ($n in $delFiles) { if (@($afterFiles | Where-Object { $_.name -eq $n }).Count -gt 0) { [void]$fail.Add("file $n is still there") } }
foreach ($dp in $mustStay) { if (-not ($afterPaths -contains $dp)) { [void]$fail.Add("$dp must stay but is gone") } }
foreach ($d in $remainingDocs) { if (-not ($afterPaths -contains $d.path)) { [void]$fail.Add("$($d.path) was not on the list but is gone") } }
foreach ($d in $after) { foreach ($ref in (Get-OrgRefs $d)) { if ($approvedOrgIds -contains $ref) { [void]$fail.Add("$($d.path) still names deleted workspace $ref") } } }
# A shell that was already there before this run (and is not on the list) is not this run's doing.
$shellsBefore = @($docs | Where-Object { $_.missing } | ForEach-Object { $_.path })
foreach ($d in $after) { if ($d.missing -and -not ($shellsBefore -contains $d.path)) { [void]$fail.Add("$($d.path) is an empty shell with documents below it") } }
Write-Host ("NOW THERE: {0} document(s), {1} sign-in account(s), {2} file(s)" -f $afterPaths.Count, $afterAcc.Count, $afterFiles.Count)
foreach ($dp in ($afterPaths | Sort-Object)) { Write-Host "  $dp" }
Save-Text (Join-Path $backupDir 'deleted.txt') ($done -join "`n")
if ($fail.Count -gt 0) { Write-Host "CHECK FAILED ($($fail.Count)):"; foreach ($x in $fail) { Write-Host "  - $x" }; exit 5 }
Write-Host "DONE. Deleted $($done.Count) item(s). The copy is in $backupDir"
