# 01-SETUP-prod-mail-identity.ps1  CHANGES PROD IAM/APIs when run with -Apply (owner OK needed: "mail M1").
# Same setup that runs on staging since 7 Nov, for guardentra-prod. Default is a dry run that only prints.
#   .\01-SETUP-prod-mail-identity.ps1          (dry run)
#   .\01-SETUP-prod-mail-identity.ps1 -Apply   (asks y/N before every step)
# Steps:
#   1. Enable the APIs a 2nd-gen Firestore-triggered function needs, only those still off:
#      gmail, iamcredentials, cloudfunctions, run, eventarc, cloudbuild, artifactregistry, pubsub,
#      cloudscheduler (recoverMail runs every minute)
#      (no charge to enable; usage at this volume stays in the free tiers)
#   2. Create service account mail-worker@guardentra-prod (NO key is ever created)
#   3. That SA gets roles/iam.serviceAccountTokenCreator on ITSELF only (keyless Gmail delegation)
#   4. That SA gets roles/datastore.user (read/update `mail` docs) and roles/eventarc.eventReceiver
#   5. The default compute (build) account gets roles/cloudbuild.builds.builder (Functions builds)
# Never: SA keys, secrets, rules, DNS, deploys, other projects.
# Rollback: remove the Workspace delegation entry, then
#   gcloud iam service-accounts delete mail-worker@guardentra-prod.iam.gserviceaccount.com --project guardentra-prod
param([switch]$Apply)
$ErrorActionPreference = 'Stop'
$env:CLOUDSDK_CORE_DISABLE_PROMPTS = '1'
$p = 'guardentra-prod'; $id = 'mail-worker'; $sa = "$id@$p.iam.gserviceaccount.com"
if ((gcloud config get-value account 2>$null) -ne 'admin@guardentra.com') { throw 'gcloud account is not admin@guardentra.com. Nothing changed.' }
function Step($text, [scriptblock]$action) {
  Write-Host "`n== $text" -ForegroundColor Cyan
  if (-not $Apply) { Write-Host '   (dry run: not applied)'; return }
  if ((Read-Host '   Apply this step? [y/N]') -ne 'y') { Write-Host '   skipped'; return }
  & $action
  if ($LASTEXITCODE -ne 0) { throw "Step failed: $text (exit $LASTEXITCODE). Later steps not run." }
}
$need = 'gmail.googleapis.com','iamcredentials.googleapis.com','cloudfunctions.googleapis.com','run.googleapis.com','eventarc.googleapis.com','cloudbuild.googleapis.com','artifactregistry.googleapis.com','pubsub.googleapis.com','cloudscheduler.googleapis.com'
$on = @(gcloud services list --enabled --project $p --format='value(config.name)')
$missing = @($need | Where-Object { $on -notcontains $_ })
Write-Host "Project $p  mode $(if ($Apply) {'APPLY'} else {'DRY RUN'})"
Write-Host "APIs still off: $(if ($missing.Count) { $missing -join ', ' } else { 'none' })"
$exists = & { $ErrorActionPreference = 'Continue'; [bool](gcloud iam service-accounts describe $sa --project $p --format='value(email)' 2>$null) }
Write-Host "Service account exists: $exists"

Step "Enable missing APIs ($($missing.Count))" { if ($missing.Count) { gcloud services enable @missing --project $p } }
Step "Create $sa (no key)" { if (-not $exists) { gcloud iam service-accounts create $id --project $p --display-name 'GuardEntra mail worker (Gmail, keyless)' } else { '   already exists' } }
Step 'tokenCreator on ITSELF only' { gcloud iam service-accounts add-iam-policy-binding $sa --project $p --member "serviceAccount:$sa" --role roles/iam.serviceAccountTokenCreator --format=none }
Step 'datastore.user on the project' {
  gcloud projects add-iam-policy-binding $p --member "serviceAccount:$sa" --role roles/datastore.user --condition=None --format=none
}
Step 'eventarc.eventReceiver on the project' {
  gcloud projects add-iam-policy-binding $p --member "serviceAccount:$sa" --role roles/eventarc.eventReceiver --condition=None --format=none
}
# Functions (2nd gen) build with the project's default compute account. An org policy stops Google
# granting it roles automatically, so without this the first deploy fails with
# "missing permission on the build service account" (seen on prod 17 Dec; staging has this role).
$pn = (gcloud projects describe $p --format='value(projectNumber)')
Step "cloudbuild.builds.builder for the build account $pn-compute@developer" {
  gcloud projects add-iam-policy-binding $p --member "serviceAccount:$pn-compute@developer.gserviceaccount.com" --role roles/cloudbuild.builds.builder --condition=None --format=none
}

Write-Host "`n-- Read-back"
$ErrorActionPreference = 'Continue'   # read-back only from here; a missing SA in dry run must not crash
$client = (gcloud iam service-accounts describe $sa --project $p --format='value(uniqueId)' 2>$null)
Write-Host "Service account: $sa"
Write-Host "Client ID for Workspace delegation: $client"
gcloud projects get-iam-policy $p --flatten='bindings[].members' --filter="bindings.members:serviceAccount:$sa" --format='value(bindings.role)'
gcloud iam service-accounts keys list --iam-account $sa --project $p --managed-by=user --format='value(name)' | Measure-Object | ForEach-Object { "User-managed keys: $($_.Count) (must be 0)" }
Write-Host @"

NEXT (owner, admin.google.com): Security > Access and data control > API controls >
  Manage domain-wide delegation > Add new
    Client ID : $client
    Scope     : https://www.googleapis.com/auth/gmail.send   (ONLY this one)
Then paste this output into the thread.
"@
