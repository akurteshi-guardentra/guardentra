# Plan-only security regressions; mocked provider, no cloud credentials or backend.
mock_provider "google" {}

run "reject_staging_project" {
  command = plan
  variables {
    project_id = "guardentra-staging"
  }
  expect_failures = [var.project_id]
}

run "reject_other_region" {
  command = plan
  variables {
    region = "us-east4"
  }
  expect_failures = [var.region]
}

run "reject_other_runtime" {
  command = plan
  variables {
    runtime_service_account_email = "firebase-app-hosting-compute@guardentra-staging.iam.gserviceaccount.com"
  }
  expect_failures = [var.runtime_service_account_email]
}

run "reject_public_scanner_clients" {
  command = plan
  variables {
    scanner_client_ranges = ["0.0.0.0/0"]
  }
  expect_failures = [var.scanner_client_ranges]
}

run "reject_bigger_vm_without_review" {
  command = plan
  variables {
    scanner_machine_type = "e2-standard-4"
  }
  expect_failures = [var.scanner_machine_type]
}

run "scanner_is_private" {
  command = plan
  assert {
    condition     = length(google_compute_instance.scanner.network_interface[0].access_config) == 0
    error_message = "The scanner VM must not have an external address."
  }
  assert {
    condition     = google_compute_address.scanner.address_type == "INTERNAL"
    error_message = "The scanner address must be internal."
  }
  assert {
    condition     = google_compute_instance.scanner.shielded_instance_config[0].enable_secure_boot
    error_message = "Secure boot must stay on."
  }
  assert {
    condition     = google_compute_instance.scanner.metadata["enable-oslogin"] == "TRUE"
    error_message = "OS Login must stay on (no project-wide ssh keys)."
  }
}

run "only_the_app_reaches_clamd" {
  command = plan
  assert {
    condition     = google_compute_firewall.scanner_allow_app.priority < google_compute_firewall.scanner_deny_other.priority
    error_message = "The allow rule must be evaluated before the deny rule."
  }
  assert {
    condition     = google_compute_firewall.scanner_allow_app.source_ranges == toset(["10.128.0.0/20"])
    error_message = "Only the app's private range may reach tcp:3310."
  }
  assert {
    condition     = google_compute_firewall.scanner_deny_other.source_ranges == toset(["0.0.0.0/0"]) && one(google_compute_firewall.scanner_deny_other.deny).ports == tolist(["3310"])
    error_message = "Everything else must be denied on tcp:3310."
  }
  assert {
    condition     = google_compute_firewall.scanner_iap_ssh.source_ranges == toset(["35.235.240.0/20"])
    error_message = "ssh must be reachable through IAP only."
  }
}

run "queue_limits_and_least_privilege" {
  command = plan
  assert {
    condition     = google_cloud_tasks_queue.evidence_scan.rate_limits[0].max_concurrent_dispatches == 1
    error_message = "One scan at a time on the e2-micro scanner."
  }
  assert {
    condition     = google_cloud_tasks_queue_iam_member.runtime_enqueuer.role == "roles/cloudtasks.enqueuer"
    error_message = "The app may only enqueue on the scan queue."
  }
  assert {
    condition     = google_project_iam_member.scanner_vm_logs.role == "roles/logging.logWriter" && google_project_iam_member.scanner_vm_metrics.role == "roles/monitoring.metricWriter"
    error_message = "The scanner VM identity may only write logs and metrics."
  }
}
