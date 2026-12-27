output "project_id" {
  value = var.project_id
}

output "scanner_internal_ip" {
  description = "Must equal CLAMAV_HOST in apphosting.prod.yaml."
  value       = google_compute_address.scanner.address
}

output "scan_queue" {
  value = google_cloud_tasks_queue.evidence_scan.id
}

output "scan_task_service_account" {
  description = "Must equal EVIDENCE_SCANNER_TASK_SERVICE_ACCOUNT in apphosting.prod.yaml."
  value       = google_service_account.scan_task.email
}
