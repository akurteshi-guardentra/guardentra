# Kept in this subfolder so that routine validation and the mocked guardrail
# tests do not load it (a mocked provider cannot import). For the first real plan,
# copy this file next to main.tf; remove it again after the import is applied.
#
# Every resource in main.tf already exists in guardentra-prod. These blocks tell
# Terraform to adopt them, so the first plan must read "import" for each and
# "0 to add, 0 to destroy". A plan that wants to create or destroy anything means
# this code and production disagree: stop and fix the code, do not apply.

import {
  for_each = local.required_services
  to       = google_project_service.required[each.value]
  id       = "${var.project_id}/${each.value}"
}

import {
  to = google_compute_router.nat
  id = "projects/${var.project_id}/regions/${var.region}/routers/guardentra-prod-nat-router"
}

import {
  to = google_compute_router_nat.nat
  id = "projects/${var.project_id}/regions/${var.region}/routers/guardentra-prod-nat-router/guardentra-prod-nat"
}

import {
  to = google_compute_firewall.scanner_allow_app
  id = "projects/${var.project_id}/global/firewalls/allow-guardentra-prod-clamav"
}

import {
  to = google_compute_firewall.scanner_deny_other
  id = "projects/${var.project_id}/global/firewalls/deny-guardentra-prod-clamav-other"
}

import {
  to = google_compute_firewall.scanner_iap_ssh
  id = "projects/${var.project_id}/global/firewalls/allow-iap-ssh-clamav"
}

import {
  to = google_service_account.scanner_vm
  id = "projects/${var.project_id}/serviceAccounts/clamav-vm@${var.project_id}.iam.gserviceaccount.com"
}

import {
  to = google_project_iam_member.scanner_vm_logs
  id = "${var.project_id} roles/logging.logWriter serviceAccount:clamav-vm@${var.project_id}.iam.gserviceaccount.com"
}

import {
  to = google_project_iam_member.scanner_vm_metrics
  id = "${var.project_id} roles/monitoring.metricWriter serviceAccount:clamav-vm@${var.project_id}.iam.gserviceaccount.com"
}

import {
  to = google_compute_address.scanner
  id = "projects/${var.project_id}/regions/${var.region}/addresses/guardentra-prod-clamav-ip"
}

import {
  to = google_compute_instance.scanner
  id = "projects/${var.project_id}/zones/${var.zone}/instances/guardentra-prod-clamav-01"
}

import {
  to = google_cloud_tasks_queue.evidence_scan
  id = "projects/${var.project_id}/locations/${var.region}/queues/evidence-malware-scan"
}

import {
  to = google_service_account.scan_task
  id = "projects/${var.project_id}/serviceAccounts/evidence-scan-task@${var.project_id}.iam.gserviceaccount.com"
}

import {
  to = google_cloud_tasks_queue_iam_member.runtime_enqueuer
  id = "projects/${var.project_id}/locations/${var.region}/queues/evidence-malware-scan roles/cloudtasks.enqueuer serviceAccount:${var.runtime_service_account_email}"
}

import {
  to = google_service_account_iam_member.runtime_uses_scan_task
  id = "projects/${var.project_id}/serviceAccounts/evidence-scan-task@${var.project_id}.iam.gserviceaccount.com roles/iam.serviceAccountUser serviceAccount:${var.runtime_service_account_email}"
}

import {
  to = google_service_account_iam_member.tasks_agent_signs_scan_task
  id = "projects/${var.project_id}/serviceAccounts/evidence-scan-task@${var.project_id}.iam.gserviceaccount.com roles/iam.serviceAccountTokenCreator serviceAccount:service-${var.project_number}@gcp-sa-cloudtasks.iam.gserviceaccount.com"
}

import {
  to = google_secret_manager_secret.scanner
  id = "projects/${var.project_id}/secrets/EVIDENCE_SCANNER_SECRET"
}

import {
  to = google_secret_manager_secret_iam_member.runtime_reads_scanner_secret
  id = "projects/${var.project_id}/secrets/EVIDENCE_SCANNER_SECRET roles/secretmanager.secretAccessor serviceAccount:${var.runtime_service_account_email}"
}

import {
  to = google_secret_manager_secret_iam_member.runtime_views_scanner_secret
  id = "projects/${var.project_id}/secrets/EVIDENCE_SCANNER_SECRET roles/secretmanager.viewer serviceAccount:${var.runtime_service_account_email}"
}
