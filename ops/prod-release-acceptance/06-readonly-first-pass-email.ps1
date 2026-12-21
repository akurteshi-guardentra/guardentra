# READ-ONLY. Counts the assessments that would get an automatic email on the FIRST pass after the
# automatic vendor emails are switched on (ASSESSMENT_REMINDER_WORKER_ENABLED, #365, and
# ASSESSMENT_STATUS_MAIL_ENABLED, #372). Run it before the rollout that switches them on, and show
# the counts to the owner: these emails reach real vendors and customer administrators.
#
#   .\06-readonly-first-pass-email.ps1                      (production)
#   .\06-readonly-first-pass-email.ps1 -Project guardentra-staging
#
# Every call is a Firestore runQuery (a read-only POST). Nothing is created, changed or deleted.
# The output holds counts and assessment ids only: no names, no addresses, no answers.
# It mirrors server/lib/reminders/plan.ts, worker.ts and statusMail.ts as of Release 4. It is an
# upper bound: the server also holds an email back when the vendor contact or the private link is
# missing or was changed, which this script does not read.
# Windows PowerShell 5.1 only (PowerShell 7 turns ISO strings into dates, which breaks paging), gcloud
# signed in as the owner. String comparisons are case-sensitive on purpose, like the server's. Output: .\out\first-pass-email-<project>-<time>.json
#Requires -PSEdition Desktop
param(
  [ValidateSet('guardentra-prod', 'guardentra-staging')][string]$Project = 'guardentra-prod'
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$outDir = Join-Path $root 'out'; New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$token = (& gcloud auth print-access-token 2>$null)
if (-not $token) { 'NO ACCESS TOKEN - run: gcloud auth login'; return }
$hdr = @{ Authorization = "Bearer $($token.Trim())"; 'x-goog-user-project' = $Project; 'Content-Type' = 'application/json; charset=utf-8' }
$docs = "https://firestore.googleapis.com/v1/projects/$Project/databases/(default)/documents"

$DayMs = 86400000.0
$MaxDaysBeforeDue = 30      # plan.ts MAX_DAYS_BEFORE_DUE
$FollowUps = @(7, 14)       # plan.ts OVERDUE_FOLLOW_UP_DAYS
$LastStepWindowDays = 7     # plan.ts OVERDUE_LAST_STEP_WINDOW_DAYS
$MaxOverdueHorizonDays = 21 # plan.ts MAX_OVERDUE_HORIZON_DAYS
$StatusWindowDays = 2       # statusMail.ts STATUS_MAIL_WINDOW_DAYS
$OpenStatuses = @('Sent', 'In Progress', 'Due Soon', 'Overdue')
$DecisionOutcomes = @('approved', 'conditional', 'remediate', 'rejected')  # statusMail.ts DECISION_OUTCOMES

$now = [DateTime]::UtcNow
function Iso([DateTime]$d) { $d.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture) }
function Ms([string]$iso) {
  $d = [DateTime]::MinValue
  $styles = [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal
  if ([DateTime]::TryParse($iso, [Globalization.CultureInfo]::InvariantCulture, $styles, [ref]$d)) {
    return ($d - [DateTime]'1970-01-01').TotalMilliseconds
  }
  return $null
}
$nowMs = Ms (Iso $now)

# One field of a Firestore REST document, as a plain value ($null when absent).
function F($doc, [string]$name) {
  if (-not $doc.fields) { return $null }
  $p = $doc.fields.PSObject.Properties[$name]
  if (-not $p) { return $null }
  $v = $p.Value
  if ($null -ne $v.PSObject.Properties['stringValue']) { return [string]$v.stringValue }
  if ($null -ne $v.PSObject.Properties['booleanValue']) { return [bool]$v.booleanValue }
  if ($null -ne $v.PSObject.Properties['integerValue']) { return [double]$v.integerValue }
  if ($null -ne $v.PSObject.Properties['doubleValue']) { return [double]$v.doubleValue }
  if ($null -ne $v.PSObject.Properties['mapValue']) { return $v.mapValue }
  if ($null -ne $v.PSObject.Properties['nullValue']) { return $null }
  return $v
}
# Present in the server's sense (JavaScript truthiness): absent, empty, false and 0 all count as not set.
function Has($doc, [string]$name) {
  $x = F $doc $name
  if ($null -eq $x) { return $false }
  if ($x -is [bool]) { return $x }
  if ($x -is [double]) { return ($x -ne 0) }
  return ("$x" -ne '')
}
function IdOf($doc) { ($doc.name -split '/')[-1] }

# All assessments whose string field lies in [from, to]. Ordered by the field and the document
# name, and paged with both, so equal values are neither skipped nor read twice.
function Read-Range([string]$field, [string]$from, [string]$to) {
  $all = @(); $cursor = $null
  for ($page = 0; $page -lt 50; $page++) {
    $sq = @{
      from    = @(@{ collectionId = 'assessments' })
      where   = @{ compositeFilter = @{ op = 'AND'; filters = @(
            @{ fieldFilter = @{ field = @{ fieldPath = $field }; op = 'GREATER_THAN_OR_EQUAL'; value = @{ stringValue = $from } } },
            @{ fieldFilter = @{ field = @{ fieldPath = $field }; op = 'LESS_THAN_OR_EQUAL'; value = @{ stringValue = $to } } }
          ) } }
      orderBy = @(
        @{ field = @{ fieldPath = $field }; direction = 'ASCENDING' },
        @{ field = @{ fieldPath = '__name__' }; direction = 'ASCENDING' }
      )
      limit   = 300
    }
    if ($cursor) { $sq.startAt = @{ values = @(@{ stringValue = $cursor.value }, @{ referenceValue = $cursor.name }); before = $false } }
    $body = @{ structuredQuery = $sq } | ConvertTo-Json -Depth 12
    $res = Invoke-RestMethod -Method Post -Uri "${docs}:runQuery" -Headers $hdr -Body ([Text.Encoding]::UTF8.GetBytes($body))
    $got = @($res | Where-Object { $_.document } | ForEach-Object { $_.document })
    if (-not $got.Count) { break }
    $all += $got
    $last = $got[-1]
    $cursor = @{ value = (F $last $field); name = $last.name }
    if ($got.Count -lt 300) { break }
  }
  return , $all
}

# plan.ts wholeDays and overdueSteps.
function WholeDays($value, [int]$max) {
  $n = 0.0
  if ($value -is [bool]) { if ($value) { return 1 } else { return 0 } }   # JavaScript Number(true) is 1
  if ($null -eq $value -or -not [double]::TryParse("$value", [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$n)) { return 0 }
  $n = [Math]::Floor($n)
  if ($n -le 0) { return 0 }
  return [int][Math]::Min($n, $max)
}
function OverdueSteps($daysAfterDue) {
  $first = WholeDays $daysAfterDue 14
  if (-not $first) { return @() }
  return @($first) + @($FollowUps | Where-Object { $_ -gt $first })
}

# plan.ts planReminder: the reminder kind that is due now, or $null.
function Plan-Reminder([double]$dueMs, $schedule, $sentMs) {
  $before = 0; $onDue = $false; $after = $null
  if ($schedule -and $schedule.fields) {
    $before = WholeDays (F $schedule 'daysBeforeDue') $MaxDaysBeforeDue
    $onDue = ((F $schedule 'onDue') -eq $true)
    $after = F $schedule 'daysAfterDue'
  }
  if ($before -gt 0 -and $nowMs -ge ($dueMs - $before * $DayMs) -and $nowMs -lt ($dueMs - ($before - 1) * $DayMs)) {
    if ($null -ne $sentMs -and ($nowMs - $sentMs) -lt $DayMs) { return $null }
    return "before_$before"
  }
  if ($onDue -and $nowMs -ge $dueMs -and $nowMs -lt ($dueMs + $DayMs)) { return 'on_due' }
  $steps = @(OverdueSteps $after)
  if (-not $steps.Count -or $nowMs -lt $dueMs) { return $null }
  $daysLate = [Math]::Floor(($nowMs - $dueMs) / $DayMs)
  $lastStep = $steps[-1]
  if ($daysLate -ge ($lastStep + $LastStepWindowDays)) { return $null }
  $step = 0
  foreach ($s in $steps) { if ($s -le $daysLate) { $step = $s } }
  if (-not $step) { return $null }
  return "after_$step"
}

# ---------- 1. Reminders to vendors (worker.ts) ----------
$dueFrom = Iso ($now.AddDays( - ($MaxOverdueHorizonDays + 1)))
$dueTo = Iso ($now.AddDays($MaxDaysBeforeDue + 1))
$inRange = Read-Range 'dueAt' $dueFrom $dueTo
$reminders = @(); $awaiting = 0; $noSchedule = 0
foreach ($d in $inRange) {
  $open = ((F $d 'portalOpen') -eq $true) -and ($OpenStatuses -ccontains (F $d 'status')) -and
    -not (Has $d 'submittedAt') -and -not (Has $d 'completedAt') -and -not (Has $d 'correctionReopenedAt')
  if (-not $open -or (F $d 'reminderScheduleId') -ceq 'none') { continue }
  $awaiting++
  $schedule = F $d 'reminderSchedule'
  if (-not $schedule -or -not $schedule.fields) { $noSchedule++ }
  $dueMs = Ms (F $d 'dueAt'); if ($null -eq $dueMs) { continue }
  $sentMs = if (Has $d 'sentAt') { Ms (F $d 'sentAt') } else { $null }
  $kind = Plan-Reminder $dueMs $schedule $sentMs
  if (-not $kind -or (F $d 'lastReminderKind') -ceq $kind) { continue }
  if (-not (Has $d 'organizationId')) { continue }
  $reminders += [pscustomobject]@{ assessment = (IdOf $d); kind = $kind; dueAt = (F $d 'dueAt'); organization = (F $d 'organizationId') }
}

# ---------- 2. "Answers are in" to customer administrators (statusMail.ts announceSubmitted) ----------
$winFrom = Iso ($now.AddDays( - $StatusWindowDays)); $winTo = Iso ($now.AddMinutes(1))
$submitted = @()
foreach ($d in (Read-Range 'completedAt' $winFrom $winTo)) {
  if ((F $d 'status') -cne 'Under Review' -or (F $d 'portalOpen') -ne $false) { continue }
  $snap = F $d 'submittedSnapshot'
  $at = if ($snap -and $snap.fields) { F $snap 'submittedAt' } else { $null }
  if (-not $at -or $null -eq (Ms $at)) { continue }
  if ((F $d 'submittedNoticeFor') -ceq $at) { continue }
  if (-not (Has $d 'organizationId')) { continue }
  $submitted += [pscustomobject]@{ assessment = (IdOf $d); submittedAt = $at; organization = (F $d 'organizationId') }
}

# ---------- 3. Decision emails to vendors (statusMail.ts announceDecision) ----------
$decided = @()
foreach ($d in (Read-Range 'decidedAt' $winFrom $winTo)) {
  $outcome = F $d 'decisionOutcome'; $at = F $d 'decidedAt'
  if (-not ($DecisionOutcomes -ccontains $outcome) -or -not $at -or $null -eq (Ms $at)) { continue }
  if ((F $d 'decisionNoticeFor') -ceq $at) { continue }
  if ($outcome -ceq 'remediate' -and (F $d 'portalOpen') -ne $true) { continue }
  if (-not (Has $d 'organizationId')) { continue }
  $decided += [pscustomobject]@{ assessment = (IdOf $d); outcome = $outcome; decidedAt = $at; organization = (F $d 'organizationId') }
}

# ---------- 4. Is something delivering the `mail` queue? (read-only, newest 20 queue documents) ----------
# Queued is not delivered: without a working consumer the automatic emails would pile up and go out
# late. This shows the delivery state of the newest queue documents. Only createdAt and delivery.state
# are requested (field mask), so no address or message text leaves Firestore.
$mailStates = @{}; $mailNewest = $null; $mailRead = 0
try {
  $mq = @{ structuredQuery = @{ select = @{ fields = @(@{ fieldPath = 'createdAt' }, @{ fieldPath = 'delivery.state' }) }; from = @(@{ collectionId = 'mail' }); orderBy = @(@{ field = @{ fieldPath = 'createdAt' }; direction = 'DESCENDING' }); limit = 20 } } | ConvertTo-Json -Depth 8
  $mres = Invoke-RestMethod -Method Post -Uri "${docs}:runQuery" -Headers $hdr -Body ([Text.Encoding]::UTF8.GetBytes($mq))
  foreach ($m in @($mres | Where-Object { $_.document } | ForEach-Object { $_.document })) {
    $mailRead++
    $c = $m.fields.PSObject.Properties['createdAt']
    if ($c -and -not $mailNewest) { $mailNewest = if ($c.Value.PSObject.Properties['timestampValue']) { [string]$c.Value.timestampValue } else { [string]$c.Value.stringValue } }
    $del = F $m 'delivery'
    $state = if ($del -and $del.fields) { [string](F $del 'state') } else { '' }
    if (-not $state) { $state = '(no delivery record)' }
    $mailStates[$state] = 1 + [int]$mailStates[$state]
  }
} catch { $mailStates['(mail queue unreadable)'] = 1 }
$mailSummary = (($mailStates.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ', ')

$result = [pscustomobject]@{
  project                    = $Project
  readAt                     = (Iso $now)
  dueRange                   = "$dueFrom .. $dueTo"
  assessmentsInDueRange      = $inRange.Count
  stillAwaitingVendor        = $awaiting
  awaitingWithoutSchedule    = $noSchedule
  vendorRemindersOnFirstPass = $reminders.Count
  answersAreInOnFirstPass    = $submitted.Count
  decisionEmailsOnFirstPass  = $decided.Count
  mailQueueNewest            = $mailNewest
  mailQueueNewest20States    = $mailSummary
  reminders                  = $reminders
  answersAreIn               = $submitted
  decisions                  = $decided
}
$file = Join-Path $outDir ("first-pass-email-$Project-" + $now.ToString('yyyyMMdd-HHmmss') + '.json')
$result | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 $file

"-- First pass of the automatic emails ($Project, read $(Iso $now))"
"Assessments with a due date the reminders can act on: $($inRange.Count) (still waiting for the vendor: $awaiting, of those without a reminder schedule: $noSchedule)"
"Vendor reminders that would be queued:        $($reminders.Count)"
"'Answers are in' emails to administrators:     $($submitted.Count) assessment(s), up to 5 administrators each"
"Decision emails to vendors:                   $($decided.Count)"
if ($reminders.Count) { $reminders | Group-Object kind | ForEach-Object { "   $($_.Name): $($_.Count)" } }
"Mail queue, newest $mailRead documents (newest created $mailNewest): $mailSummary"
"   Expect mostly SUCCESS. Documents without a delivery record, or PENDING or ERROR, mean the consumer needs a look before the rollout."
"The status emails only look back $StatusWindowDays days, so these counts depend on the time of the rollout: run this again right before it."
"Upper bound: the server also holds an email back when the vendor contact or private link is missing or changed."
"Nothing changed. Saved: $file"
