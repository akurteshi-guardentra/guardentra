# 05-ROLLBACK-prod-mail-worker.ps1  CHANGES PROD (rollback): turns production email OFF.
# Sets MAIL_WORKER_ENABLED=false and redeploys the same package. Queued mail waits; nothing is lost.
# Instant stop with no deploy: delete the Workspace delegation entry for the prod worker's client ID.
# Fallback if the package folder is gone:
#   gcloud functions delete deliverMail --region us-central1 --project guardentra-prod --quiet
#   gcloud functions delete recoverMail --region us-central1 --project guardentra-prod --quiet
# Or flip the flag on the running service without the package:
#   gcloud run services update delivermail --region us-central1 --project guardentra-prod --update-env-vars MAIL_WORKER_ENABLED=false
#   gcloud run services update recovermail --region us-central1 --project guardentra-prod --update-env-vars MAIL_WORKER_ENABLED=false
& {
  $ErrorActionPreference = 'Stop'
  $p = 'guardentra-prod'
  $work = Get-ChildItem $env:TEMP -Directory -Filter 'gentra-prodmail-*' | Sort-Object LastWriteTime -Descending |
    Where-Object { Test-Path (Join-Path $_.FullName 'receipt\mail-worker.receipt.json') } | Select-Object -First 1
  if (-not $work) { throw 'Package folder not found. Use the fallback commands in this file header.' }
  $out = Join-Path $work.FullName 'pkg\guardentra-mail'
  $envFile = Join-Path $out ".env.$p"
  (Get-Content $envFile) -replace '^MAIL_WORKER_ENABLED=.*', 'MAIL_WORKER_ENABLED=false' | Set-Content -Encoding ascii $envFile
  Set-Location $out
  & (Join-Path $work.FullName 'src\node_modules\.bin\firebase.cmd') deploy --only functions --project $p --non-interactive --force
  if ($LASTEXITCODE -ne 0) { throw 'Rollback deploy failed. Use the gcloud run services update fallback in this file header NOW.' }
  $en = gcloud functions describe deliverMail --region us-central1 --project $p --format='value(serviceConfig.environmentVariables.MAIL_WORKER_ENABLED)'
  if ($en -ne 'false') { throw "MAIL_WORKER_ENABLED is '$en'. Use the fallback in this file header NOW." }
  'DONE. Production email is OFF.'
}
