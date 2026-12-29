# Puts back what 02-CLEANUP.ps1 deleted, from the copy it saved. Never overwrites an existing item.
# Without -Execute it only prints what it would put back.
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\03-RESTORE.ps1 -Target prod -CopyDir .\out-private\copy-prod-<time> [-Execute] [-IncludeMail] [-IncludeAccounts]
# Email records are left out unless -IncludeMail: a restored record counts as new and the email program may send it.
# Sign-in accounts come back with the same id and address but WITHOUT a password: the person must use "Forgot password".
param(
  [Parameter(Mandatory = $true)][ValidateSet('prod', 'staging', 'emulator')][string]$Target,
  [Parameter(Mandatory = $true)][string]$CopyDir,
  [switch]$Execute, [switch]$IncludeMail, [switch]$IncludeAccounts
)
. (Join-Path $PSScriptRoot '_lib.ps1')
Initialize-Session $Target
$CopyDir = (Resolve-Path $CopyDir).Path
$index = Get-Content -Raw -Encoding UTF8 -Path (Join-Path $CopyDir 'index.json') | ConvertFrom-Json
if ($index.project -ne $P) { throw "This copy is from project '$($index.project)', not '$P'. Stop." }
if ($Execute) { $script:AllowWrites = $true }
$n = 0; $skipped = 0
# Parents first.
$docItems = @($index.items | Where-Object { $_.kind -eq 'document' } | Sort-Object { ($_.path -split '/').Count }, path)
foreach ($it in $docItems) {
  if ($it.path -like 'mail/*' -and -not $IncludeMail) { Write-Host "  left out (email record): $($it.path)"; $skipped++; continue }
  if (-not $Execute) { Write-Host "  would put back document $($it.path)"; continue }
  try {
    # Only the content goes back: the address is in the URL and the times are set by the database.
    $saved = [IO.File]::ReadAllText((Join-Path $CopyDir $it.file), [Text.Encoding]::UTF8) | ConvertFrom-Json
    if (-not ($saved.name -like "*/documents/$($it.path)")) { throw 'the saved file is for another document' }
    $f = $saved.fields; if ($null -eq $f) { $f = @{} }
    $raw = ConvertTo-Json -InputObject @{ fields = $f } -Depth 100 -Compress
    Write-Api 'create-document' ("$Base/$($it.path)" + '?currentDocument.exists=false') $raw | Out-Null; $n++; Write-Host "  put back document $($it.path)"
  }
  catch { Write-Host "  NOT put back $($it.path): $($_.Exception.Message)"; $skipped++ }
}
foreach ($it in @($index.items | Where-Object { $_.kind -eq 'file' })) {
  if (-not $Execute) { Write-Host "  would put back file $($it.name)"; continue }
  $uri = "$($T.gcs)/upload/storage/v1/b/$($T.bucket)/o?uploadType=media&ifGenerationMatch=0&name=$(Encode-ObjectName $it.name)"
  $hdr = @{}; foreach ($k in $H.Keys) { $hdr[$k] = $H[$k] }; $hdr['Content-Type'] = $(if ($it.contentType) { $it.contentType } else { 'application/octet-stream' })
  try { Invoke-RestMethod -Method Post -Uri $uri -Headers $hdr -InFile (Join-Path $CopyDir $it.file) | Out-Null; $n++; Write-Host "  put back file $($it.name) (without its download and scan marks)" }
  catch { Write-Host "  NOT put back file $($it.name): $($_.Exception.Message)"; $skipped++ }
}
foreach ($it in @($index.items | Where-Object { $_.kind -eq 'account' })) {
  if (-not $IncludeAccounts -or $it.uid -like 'portal_*') { Write-Host "  left out (sign-in account): $($it.uid)"; $skipped++; continue }
  if (-not $Execute) { Write-Host "  would put back account $($it.uid) without a password"; continue }
  $body = @{ localId = $it.uid; emailVerified = [bool]$it.emailVerified }
  if ($it.email) { $body.email = $it.email }
  if ($it.displayName) { $body.displayName = $it.displayName }
  try { Write-Api 'create-account' "$($T.auth)/projects/$P/accounts" $body | Out-Null; $n++; Write-Host "  put back account $($it.uid) without a password" }
  catch { Write-Host "  NOT put back account $($it.uid): $($_.Exception.Message)"; $skipped++ }
}
$script:AllowWrites = $false
if ($Execute) { Write-Host "DONE. Put back $n item(s), left out or failed $skipped." } else { Write-Host 'PREVIEW ONLY. Nothing was changed.' }
