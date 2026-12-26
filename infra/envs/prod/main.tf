# Production infrastructure of guardentra-prod, written down as code (#436 B12).
#
# NOT APPLIED. Everything here already exists: it was built by hand-run, owner-approved
# scripts (#73, 19-24 Dec 2026). This root describes that state so a change can be
# reviewed as a diff and the environment can be rebuilt. Read README.md before any
# terraform command that needs credentials.
terraform {
  backend "gcs" {}

  required_version = ">= 1.7.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

locals {
  required_services = toset([
    "cloudtasks.googleapis.com",
    "compute.googleapis.com",
    "iap.googleapis.com",
    "networkmanagement.googleapis.com",
    "secretmanager.googleapis.com",
  ])

  scanner_tag         = "guardentra-clamav"
  runtime_member      = "serviceAccount:${var.runtime_service_account_email}"
  cloud_tasks_agent   = "serviceAccount:service-${var.project_number}@gcp-sa-cloudtasks.iam.gserviceaccount.com"
  iap_tcp_range       = "35.235.240.0/20"
  scanner_port        = "3310"
  default_subnet_link = "projects/${var.project_id}/regions/${var.region}/subnetworks/default"
}

resource "google_project_service" "required" {
  for_each = local.required_services

  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

# The default network and subnet are Google-created. They are read, never managed.
data "google_compute_network" "default" {
  project = var.project_id
  name    = "default"

  depends_on = [google_project_service.required["compute.googleapis.com"]]
}

# ---------------------------------------------------------------------------
# Outbound internet for VMs without an external address in the us-central1 default
# subnet. Today that is only the scanner VM (virus signature updates). No inbound.
# ---------------------------------------------------------------------------

resource "google_compute_router" "nat" {
  project = var.project_id
  name    = "guardentra-prod-nat-router"
  region  = var.region
  network = data.google_compute_network.default.id

  lifecycle {
    # Replacing this would open a gap in the scanner's protection or drop grants.
    prevent_destroy = true
  }
}

resource "google_compute_router_nat" "nat" {
  project                            = var.project_id
  name                               = "guardentra-prod-nat"
  router                             = google_compute_router.nat.name
  region                             = var.region
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "LIST_OF_SUBNETWORKS"

  subnetwork {
    name                    = local.default_subnet_link
    source_ip_ranges_to_nat = ["ALL_IP_RANGES"]
  }

  log_config {
    enable = true
    filter = "ERRORS_ONLY"
  }

  lifecycle {
    # Replacing this would open a gap in the scanner's protection or drop grants.
    prevent_destroy = true
  }
}

# ---------------------------------------------------------------------------
# Firewall. clamd has no login, so the network is its only protection:
# allow the app's private range (priority 800), deny everyone else (priority 900).
# ---------------------------------------------------------------------------

resource "google_compute_firewall" "scanner_allow_app" {
  project       = var.project_id
  name          = "allow-guardentra-prod-clamav"
  network       = data.google_compute_network.default.id
  description   = "GuardEntra #73: App Hosting VPC egress + VM subnet -> ClamAV only"
  direction     = "INGRESS"
  priority      = 800
  source_ranges = var.scanner_client_ranges
  target_tags   = [local.scanner_tag]

  allow {
    protocol = "tcp"
    ports    = [local.scanner_port]
  }

  lifecycle {
    # Replacing this would open a gap in the scanner's protection or drop grants.
    prevent_destroy = true
  }
}

resource "google_compute_firewall" "scanner_deny_other" {
  project       = var.project_id
  name          = "deny-guardentra-prod-clamav-other"
  network       = data.google_compute_network.default.id
  description   = "GuardEntra #73: clamd has no auth; only the allow rule above may reach it"
  direction     = "INGRESS"
  priority      = 900
  source_ranges = ["0.0.0.0/0"]
  target_tags   = [local.scanner_tag]

  deny {
    protocol = "tcp"
    ports    = [local.scanner_port]
  }

  lifecycle {
    # Replacing this would open a gap in the scanner's protection or drop grants.
    prevent_destroy = true
  }
}

resource "google_compute_firewall" "scanner_iap_ssh" {
  project       = var.project_id
  name          = "allow-iap-ssh-clamav"
  network       = data.google_compute_network.default.id
  description   = "GuardEntra #73: admin ssh via IAP only"
  direction     = "INGRESS"
  priority      = 1000
  source_ranges = [local.iap_tcp_range]
  target_tags   = [local.scanner_tag]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }

  lifecycle {
    # Replacing this would open a gap in the scanner's protection or drop grants.
    prevent_destroy = true
  }
}

# ---------------------------------------------------------------------------
# Scanner VM: no external address. Its identity holds only the log and metric
# writer roles; the broad cloud-platform scope is what the VM was created with,
# so IAM, not the scope, is what limits it.
# ---------------------------------------------------------------------------

resource "google_service_account" "scanner_vm" {
  project      = var.project_id
  account_id   = "clamav-vm"
  display_name = "GuardEntra ClamAV VM (logs/metrics only)"

  lifecycle {
    # Replacing this would open a gap in the scanner's protection or drop grants.
    prevent_destroy = true
  }
}

resource "google_project_iam_member" "scanner_vm_logs" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.scanner_vm.email}"
}

resource "google_project_iam_member" "scanner_vm_metrics" {
  project = var.project_id
  role    = "roles/monitoring.metricWriter"
  member  = "serviceAccount:${google_service_account.scanner_vm.email}"
}

resource "google_compute_address" "scanner" {
  project      = var.project_id
  name         = "guardentra-prod-clamav-ip"
  region       = var.region
  address_type = "INTERNAL"
  subnetwork   = local.default_subnet_link
  address      = var.scanner_internal_ip

  lifecycle {
    # Replacing this would open a gap in the scanner's protection or drop grants.
    prevent_destroy = true
  }
}

resource "google_compute_instance" "scanner" {
  project      = var.project_id
  name         = "guardentra-prod-clamav-01"
  zone         = var.zone
  machine_type = var.scanner_machine_type
  tags         = [local.scanner_tag]

  labels = {
    app     = "guardentra"
    purpose = "malware-scanner"
    issue   = "73"
  }

  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 20
      type  = "pd-standard"
    }
  }

  # No access_config block: the VM has no external address.
  network_interface {
    subnetwork = local.default_subnet_link
    network_ip = google_compute_address.scanner.address
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  service_account {
    email  = google_service_account.scanner_vm.email
    scopes = ["cloud-platform"]
  }

  metadata = {
    enable-oslogin = "TRUE"
    # Byte for byte the script the VM was created with. Do not reformat the file.
    startup-script = file("${path.module}/clamav-startup.sh")
  }

  allow_stopping_for_update = false

  lifecycle {
    prevent_destroy = true
    # The image family resolves to a dated image at creation; a newer Debian
    # image must never replace the running disk.
    ignore_changes = [boot_disk[0].initialize_params[0].image]
  }
}

# ---------------------------------------------------------------------------
# Scan queue and the identities around it.
# Whether the queue is paused or running is an operating switch (scanner step A4)
# and is deliberately not managed here.
# ---------------------------------------------------------------------------

resource "google_cloud_tasks_queue" "evidence_scan" {
  project  = var.project_id
  name     = "evidence-malware-scan"
  location = var.region

  rate_limits {
    max_concurrent_dispatches = var.scan_queue_max_concurrent
    max_dispatches_per_second = var.scan_queue_max_per_second
  }

  retry_config {
    max_attempts = 10
    min_backoff  = "10s"
    max_backoff  = "300s"
  }

  lifecycle {
    # A deleted queue name cannot be reused for about seven days.
    prevent_destroy = true
  }

  depends_on = [google_project_service.required["cloudtasks.googleapis.com"]]
}

resource "google_service_account" "scan_task" {
  project      = var.project_id
  account_id   = "evidence-scan-task"
  display_name = "GuardEntra evidence scan task OIDC identity (no roles)"

  lifecycle {
    # Replacing this would open a gap in the scanner's protection or drop grants.
    prevent_destroy = true
  }
}

# The app may add tasks to this one queue. No project-wide Cloud Tasks role.
resource "google_cloud_tasks_queue_iam_member" "runtime_enqueuer" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_tasks_queue.evidence_scan.name
  role     = "roles/cloudtasks.enqueuer"
  member   = local.runtime_member
}

# The app may name the task identity on a task; Cloud Tasks may sign tokens as it.
resource "google_service_account_iam_member" "runtime_uses_scan_task" {
  service_account_id = google_service_account.scan_task.name
  role               = "roles/iam.serviceAccountUser"
  member             = local.runtime_member
}

resource "google_service_account_iam_member" "tasks_agent_signs_scan_task" {
  service_account_id = google_service_account.scan_task.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = local.cloud_tasks_agent
}

# ---------------------------------------------------------------------------
# Scanner shared secret: the container and who may read it. The value is never
# in this code or in Terraform state; versions are added outside Terraform.
# ---------------------------------------------------------------------------

resource "google_secret_manager_secret" "scanner" {
  project   = var.project_id
  secret_id = "EVIDENCE_SCANNER_SECRET"

  labels = {
    issue = "73"
  }

  replication {
    auto {}
  }

  lifecycle {
    # A deleted secret is gone for good.
    prevent_destroy = true
  }

  depends_on = [google_project_service.required["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_iam_member" "runtime_reads_scanner_secret" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.scanner.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = local.runtime_member
}

resource "google_secret_manager_secret_iam_member" "runtime_views_scanner_secret" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.scanner.secret_id
  role      = "roles/secretmanager.viewer"
  member    = local.runtime_member
}
