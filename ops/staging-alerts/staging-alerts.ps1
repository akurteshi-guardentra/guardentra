# Staging alerts for guardentra-staging (Dec 13 launch checklist, item 3).
# Prepared by Duet. First applied 2026-12-15. The default mode only prints the plan and makes no network call.
#   .\staging-alerts.ps1                  Plan: print every resource that Apply would create
#   .\staging-alerts.ps1 -Mode Status     read-only: list what exists
#   .\staging-alerts.ps1 -Mode Apply      CREATES resources. Needs Atdhe's separate yes.
#   .\staging-alerts.ps1 -Mode TestLog    WRITES one test log line; it should send one email. Same yes.
#   .\staging-alerts.ps1 -Mode Remove     deletes only resources this script created
# Windows PowerShell 5.1, gcloud signed in as the owner. Staging only: the project is not a parameter.
param(
  [ValidateSet('Plan', 'Status', 'Apply', 'TestLog', 'Remove')][string]$Mode = 'Plan',
  [string]$Recipient = 'admin@guardentra.com',
  [ValidateRange(1, 10000)][int]$AuthFailuresPer5Min = 10,
  [ValidateRange(1, 10000)][int]$AuditFailuresPer5Min = 1
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Proj = 'guardentra-staging'
$Service = 'guardentra'
$HealthHost = 'guardentra--guardentra-staging.us-east4.hosted.app'
$Mon = "https://monitoring.googleapis.com/v3/projects/$Proj"
$Log = 'https://logging.googleapis.com/v2'
$Owned = @{ managed_by = 'duet-staging-alerts' }
$Res = "resource.type=`"cloud_run_revision`" AND resource.labels.service_name=`"$Service`""

function New-LogMetric($name, $description, $filter) {
  [ordered]@{ name = $name; description = "$description (managed_by duet-staging-alerts)"; filter = "$Res AND $filter"
    metricDescriptor = [ordered]@{ metricKind = 'DELTA'; valueType = 'INT64'; unit = '1' } }
}
function Get-TextFilter($text) { "(textPayload:`"$text`" OR jsonPayload.message:`"$text`")" }

$Metrics = @(
  # Cloud Run's own request_count has no URL path, so /api/* needs a counter over the request log.
  (New-LogMetric 'staging_api_5xx' 'Requests to /api/* answered 5xx' `
    "logName=`"projects/$Proj/logs/run.googleapis.com%2Frequests`" AND httpRequest.status>=500 AND httpRequest.requestUrl=~`"^https?://[^/]+/api/`""),
  (New-LogMetric 'staging_auth_token_failed' 'ID token verification failures' (Get-TextFilter '[auth] ID token verification failed')),
  (New-LogMetric 'staging_audit_emit_batch_failed' 'Audit emit-batch authorization errors' (Get-TextFilter '[audit] emit-batch authorization failed'))
)

$Channel = [ordered]@{ type = 'email'; displayName = 'Staging alerts email'; labels = @{ email_address = $Recipient }; userLabels = $Owned; enabled = $true }

$Uptime = [ordered]@{
  displayName = 'Staging /api/health'
  monitoredResource = [ordered]@{ type = 'uptime_url'; labels = [ordered]@{ project_id = $Proj; host = $HealthHost } }
  httpCheck = [ordered]@{ path = '/api/health'; port = 443; useSsl = $true; validateSsl = $true; requestMethod = 'GET' }
  contentMatchers = @([ordered]@{ content = '"status":"ok"'; matcher = 'CONTAINS_STRING' })
  period = '300s'; timeout = '10s'
  selectedRegions = @('EUROPE', 'USA_VIRGINIA', 'USA_OREGON')
  userLabels = $Owned
}

function New-Policy($name, $condition, $doc) {
  [ordered]@{ displayName = $name; combiner = 'OR'; enabled = $true; userLabels = $Owned
    documentation = [ordered]@{ mimeType = 'text/markdown'; content = $doc }
    conditions = @([ordered]@{ displayName = $name; conditionThreshold = $condition })
    alertStrategy = [ordered]@{ autoClose = '1800s' } }
}
function New-CountCondition($metric, $align, $over, $duration) {
  $c = [ordered]@{
    filter = "metric.type=`"logging.googleapis.com/user/$metric`" AND resource.type=`"cloud_run_revision`""
    aggregations = @([ordered]@{ alignmentPeriod = $align; perSeriesAligner = 'ALIGN_DELTA'; crossSeriesReducer = 'REDUCE_SUM' })
    comparison = 'COMPARISON_GT'; thresholdValue = $over; duration = $duration
  }
  # Google refuses this setting (400) when the duration is under 60 seconds.
  if ($duration -ne '0s') { $c.evaluationMissingData = 'EVALUATION_MISSING_DATA_INACTIVE' }
  $c
}
function Get-Policies($uptimeId) {
  $up = [ordered]@{
    filter = "metric.type=`"monitoring.googleapis.com/uptime_check/check_passed`" AND resource.type=`"uptime_url`" AND metric.labels.check_id=`"$uptimeId`""
    aggregations = @([ordered]@{ alignmentPeriod = '600s'; perSeriesAligner = 'ALIGN_NEXT_OLDER'; crossSeriesReducer = 'REDUCE_COUNT_FALSE'; groupByFields = @('resource.label.*') })
    comparison = 'COMPARISON_GT'; thresholdValue = 1; duration = '300s'
  }
  @(
    (New-Policy 'Staging: /api/health is down' $up 'At least 2 of 3 regions fail the staging /api/health check for 5 minutes.'),
    (New-Policy 'Staging: /api 5xx for 5 minutes' (New-CountCondition 'staging_api_5xx' '60s' 0 '300s') 'At least one 5xx on /api/* in every minute for 5 minutes. Rollback trigger in ops/prod-release-acceptance/RUNBOOK.md: 5xx on /api/* sustained > 5 min.'),
    (New-Policy 'Staging: ID token failures spike' (New-CountCondition 'staging_auth_token_failed' '300s' ($AuthFailuresPer5Min - 1) '0s') "At least $AuthFailuresPer5Min '[auth] ID token verification failed' lines in 5 minutes."),
    (New-Policy 'Staging: audit emit-batch errors' (New-CountCondition 'staging_audit_emit_batch_failed' '300s' ($AuditFailuresPer5Min - 1) '0s') "At least $AuditFailuresPer5Min '[audit] emit-batch authorization failed' line(s) in 5 minutes.")
  )
}

if ($Mode -eq 'Plan') {
  [ordered]@{ project = $Proj; notificationChannel = $Channel; uptimeCheck = $Uptime; logMetrics = $Metrics; alertPolicies = (Get-Policies '<id of the uptime check>') } | ConvertTo-Json -Depth 12
  Write-Host 'PLAN ONLY. Nothing was read, created or sent.'
  return
}

$token = (& gcloud auth print-access-token).Trim()
if (-not $token) { throw 'gcloud is not signed in. Nothing changed.' }
$hdr = @{ Authorization = "Bearer $token"; 'x-goog-user-project' = $Proj }
function Invoke-Api($method, $uri, $body) {
  $a = @{ Method = $method; Uri = $uri; Headers = $hdr }
  if ($body) { $a.Body = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 12)); $a.ContentType = 'application/json; charset=utf-8' }
  Invoke-RestMethod @a
}
function Get-ErrorText($err) {
  if ($err.ErrorDetails.Message) { return $err.ErrorDetails.Message }
  try { $s = $err.Exception.Response.GetResponseStream(); $s.Position = 0; (New-Object IO.StreamReader $s).ReadToEnd() } catch { $err.Exception.Message }
}
function Get-All($uri, $field) {
  $out = @(); $page = ''
  do {
    $r = Invoke-Api 'GET' ("$uri" + '?pageSize=100' + $(if ($page) { '&pageToken=' + [uri]::EscapeDataString($page) }))
    $out += @($r.$field | Where-Object { $_ }); $page = $r.nextPageToken
  } while ($page)
  , $out
}
function Get-Existing {
  @{
    policies = @((Get-All "$Mon/alertPolicies" 'alertPolicies') | Where-Object { $_.userLabels.managed_by -eq $Owned.managed_by })
    uptime   = @((Get-All "$Mon/uptimeCheckConfigs" 'uptimeCheckConfigs') | Where-Object { $_.userLabels.managed_by -eq $Owned.managed_by })
    channels = @((Get-All "$Mon/notificationChannels" 'notificationChannels') | Where-Object { $_.userLabels.managed_by -eq $Owned.managed_by })
    metrics  = @((Get-All "$Log/projects/$Proj/metrics" 'metrics') | Where-Object { $Metrics.name -contains $_.name -and $_.description -match 'managed_by duet-staging-alerts' })
  }
}
function Show-Existing($e) {
  foreach ($k in 'channels', 'uptime', 'metrics', 'policies') {
    Write-Host "$k ($($e[$k].Count))"
    $e[$k] | ForEach-Object { Write-Host "  $($_.name)  $($_.displayName)" }
  }
}
function Confirm-Project($what) {
  Write-Host $what
  if ((Read-Host "Type $Proj to continue") -ne $Proj) { throw 'Not confirmed. Nothing changed.' }
}

$have = Get-Existing
if ($Mode -eq 'Status') { Show-Existing $have; Write-Host 'Read-only. Nothing was changed.'; return }

if ($Mode -eq 'Apply') {
  if ($have.policies.Count + $have.uptime.Count + $have.channels.Count + $have.metrics.Count -gt 0) {
    Show-Existing $have; throw 'Some of these already exist. Run -Mode Remove first. Nothing changed.'
  }
  Confirm-Project "Creates 1 email channel ($Recipient), 1 uptime check, 3 log metrics and 4 alert policies in $Proj."
  $ch = Invoke-Api 'POST' "$Mon/notificationChannels" $Channel
  $uc = Invoke-Api 'POST' "$Mon/uptimeCheckConfigs" $Uptime
  foreach ($m in $Metrics) { $null = Invoke-Api 'POST' "$Log/projects/$Proj/metrics" $m }
  $uptimeId = ($uc.name -split '/')[-1]
  foreach ($p in (Get-Policies $uptimeId)) {
    $p.notificationChannels = @($ch.name)
    # A new log metric can take several minutes before a policy may refer to it.
    for ($try = 1; ; $try++) {
      try { $null = Invoke-Api 'POST' "$Mon/alertPolicies" $p; break }
      catch {
        $code = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
        if ($code -ne 404 -or $try -ge 20) { Write-Host "Stopped at '$($p.displayName)'. Run -Mode Remove to clean up. Google said: $(Get-ErrorText $_)"; throw }
        Write-Host "  waiting for the metric behind '$($p.displayName)' ($try)"; Start-Sleep -Seconds 30
      }
    }
  }
  Show-Existing (Get-Existing); Write-Host 'Applied. Next: -Mode TestLog, then check the inbox.'
  return
}

if ($Mode -eq 'TestLog') {
  if ($have.policies.Count -ne 4) { throw 'The four policies are not in place. Nothing written.' }
  if ($AuditFailuresPer5Min -ne 1) { throw 'One test line only triggers the audit alert when its threshold is 1. Nothing written.' }
  Confirm-Project 'Writes ONE synthetic audit error line to the staging log. It should send one alert email.'
  $rev = (Invoke-RestMethod "https://$HealthHost/api/health").release.revision
  $id = [guid]::NewGuid().ToString()
  $entry = [ordered]@{
    logName = "projects/$Proj/logs/duet-alert-test"; severity = 'ERROR'
    resource = [ordered]@{ type = 'cloud_run_revision'; labels = [ordered]@{ project_id = $Proj; service_name = $Service; revision_name = $rev; configuration_name = $Service; location = 'us-east4' } }
    textPayload = "[audit] emit-batch authorization failed SYNTHETIC ALERT TEST $id"
  }
  $null = Invoke-Api 'POST' "$Log/entries:write" ([ordered]@{ entries = @($entry) })
  Write-Host "Written test line $id. Proof is the email in the inbox of $Recipient, not this message."
  return
}

if ($Mode -eq 'Remove') {
  Show-Existing $have
  Confirm-Project "Deletes only the resources listed above from $Proj."
  foreach ($x in $have.policies) { $null = Invoke-Api 'DELETE' "https://monitoring.googleapis.com/v3/$($x.name)" }
  foreach ($x in $have.uptime) { $null = Invoke-Api 'DELETE' "https://monitoring.googleapis.com/v3/$($x.name)" }
  foreach ($x in $have.metrics) { $null = Invoke-Api 'DELETE' "$Log/projects/$Proj/metrics/$($x.name)" }
  foreach ($x in $have.channels) { $null = Invoke-Api 'DELETE' "https://monitoring.googleapis.com/v3/$($x.name)" }
  Show-Existing (Get-Existing)
}
