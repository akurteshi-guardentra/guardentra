variable "project_id" {
  description = "Production GCP/Firebase project. Any other project is forbidden."
  type        = string
  default     = "guardentra-prod"

  validation {
    condition     = var.project_id == "guardentra-prod"
    error_message = "This root may target only guardentra-prod."
  }
}

variable "project_number" {
  description = "Project number of guardentra-prod (used for the Cloud Tasks service agent). Confirm in the read-only inventory."
  type        = string
  default     = "191663365586"

  validation {
    condition     = can(regex("^[0-9]{6,}$", var.project_number))
    error_message = "project_number must be the numeric project number."
  }
}

variable "region" {
  description = "Region of the App Hosting backend, the scanner VM and the scan queue."
  type        = string
  default     = "us-central1"

  validation {
    condition     = var.region == "us-central1"
    error_message = "Region is pinned to us-central1, where the production backend and scanner run."
  }
}

variable "zone" {
  description = "Zone of the scanner VM."
  type        = string
  default     = "us-central1-a"

  validation {
    condition     = var.zone == "us-central1-a"
    error_message = "Zone is pinned to us-central1-a, where the scanner VM was built."
  }
}

variable "runtime_service_account_email" {
  description = "App Hosting runtime service account of guardentra-prod."
  type        = string
  default     = "firebase-app-hosting-compute@guardentra-prod.iam.gserviceaccount.com"

  validation {
    condition     = var.runtime_service_account_email == "firebase-app-hosting-compute@guardentra-prod.iam.gserviceaccount.com"
    error_message = "Runtime identity must be the guardentra-prod App Hosting service account."
  }
}

variable "scanner_machine_type" {
  description = "Scanner VM size. e2-micro is the approved size; e2-small needs a new owner spend approval."
  type        = string
  default     = "e2-micro"

  validation {
    condition     = contains(["e2-micro", "e2-small"], var.scanner_machine_type)
    error_message = "Only e2-micro (approved) or e2-small (needs a new spend approval) are allowed."
  }
}

variable "scanner_internal_ip" {
  description = "Reserved internal address of the scanner VM. The app reads it as CLAMAV_HOST in apphosting.prod.yaml."
  type        = string
  default     = "10.128.0.2"

  validation {
    condition     = can(cidrhost("${var.scanner_internal_ip}/32", 0)) && can(regex("^10\\.128\\.(0|[1-9]|1[0-5])\\.", var.scanner_internal_ip)) && !contains(["10.128.0.0", "10.128.0.1", "10.128.15.255"], var.scanner_internal_ip)
    error_message = "The scanner address must be inside the us-central1 default subnet 10.128.0.0/20."
  }
}

variable "scanner_client_ranges" {
  description = "Private ranges allowed to reach clamd on tcp:3310: the subnet the app's VPC egress uses and the VM's own subnet."
  type        = list(string)
  default     = ["10.128.0.0/20"]

  validation {
    condition = length(var.scanner_client_ranges) > 0 && alltrue([
      for r in var.scanner_client_ranges : can(cidrhost(r, 0)) && can(regex("^(10\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.|192\\.168\\.)", r))
    ])
    error_message = "Only private (RFC 1918) ranges may reach the scanner. clamd has no login."
  }
}

variable "scan_queue_max_concurrent" {
  description = "Scans dispatched at once. 1 since scanner step A4-1: a 25 MB scan takes about 19 s on the e2-micro."
  type        = number
  default     = 1

  validation {
    condition     = var.scan_queue_max_concurrent >= 1 && var.scan_queue_max_concurrent <= 5
    error_message = "Between 1 and 5."
  }
}

variable "scan_queue_max_per_second" {
  description = "New scans dispatched per second. 1 since scanner step A4-1."
  type        = number
  default     = 1

  validation {
    condition     = var.scan_queue_max_per_second >= 1 && var.scan_queue_max_per_second <= 5
    error_message = "Between 1 and 5."
  }
}
