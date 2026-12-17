# 04-READBACK-prod-mail.ps1  (#72)  READ-ONLY
# Shows the delivery status of the 5 newest production `mail` docs. Prints only the doc id and the
# worker's delivery fields: no recipient, subject or body. Changes nothing.
& {
  $ErrorActionPreference = 'Stop'
  $p = 'guardentra-prod'
  $tok = gcloud auth print-access-token
  $h = @{ Authorization = "Bearer $tok"; 'x-goog-user-project' = $p; 'Content-Type' = 'application/json' }
  $body = @{ structuredQuery = @{
      from = @(@{ collectionId = 'mail' })
      where = @{ fieldFilter = @{ field = @{ fieldPath = 'delivery.owner' }; op = 'EQUAL'; value = @{ stringValue = 'guardentra.mail.v1' } } }
      select = @{ fields = @(@{ fieldPath = 'delivery' }, @{ fieldPath = 'source' }, @{ fieldPath = 'createdAt' }) }
      limit = 5 } } | ConvertTo-Json -Depth 10
  $res = Invoke-RestMethod -Method Post -Headers $h -Body $body `
    -Uri "https://firestore.googleapis.com/v1/projects/$p/databases/(default)/documents:runQuery"
  $rows = foreach ($r in $res) {
    if (-not $r.document) { continue }
    $f = $r.document.fields; $d = $f.delivery.mapValue.fields
    [pscustomobject]@{
      id       = ($r.document.name -split '/')[-1]
      created  = $r.document.createTime
      owner    = $d.owner.stringValue
      state    = $d.state.stringValue
      code     = $d.code.stringValue
      attempts = $d.attempts.integerValue
    }
  }
  $rows | Format-Table -AutoSize
  "Docs above = only mail handled by the NEW worker (owner guardentra.mail.v1). Empty = worker has not handled any yet."
  "Logs (last 15 worker events, allowlisted fields only):"
  gcloud logging read 'resource.labels.service_name="delivermail" AND jsonPayload.event="mail_delivery"' --project $p --limit 15 --freshness 1h --format='table(timestamp,jsonPayload.state,jsonPayload.code,jsonPayload.attempts)'
  "Worker warnings/errors in the last hour (if any):"
  gcloud logging read '(resource.labels.service_name="delivermail" OR resource.labels.service_name="recovermail") AND severity>=WARNING' --project $p --limit 10 --freshness 1h --format='table(timestamp,severity,resource.labels.service_name,jsonPayload.event,jsonPayload.code)'
  "Eventarc trigger:"
  gcloud eventarc triggers list --location us-central1 --project $p --format='table(name,serviceAccount,destination.cloudRun.service)'
}
