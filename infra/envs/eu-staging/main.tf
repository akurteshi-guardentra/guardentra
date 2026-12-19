# Historical EU root. Not current staging or production authority (#134, #116, #126).
# Plan/apply is refused for legacy project guardentra-7f582 and without change_packet_id.
# Do not treat a filled example as approval to apply, and do not point this root at
# guardentra-staging or guardentra-prod by substitution.
#
# Phase 2 starter — EU staging environment root module.
# Deliberately provisions ONLY Secret Manager for now (plan §13 Week 0 step 5).
# Cloud SQL is added here in Week 2, not before — the point of this first PR
# is proving the plan/apply pipeline works, not standing up the full stack.

terraform {
  backend "gcs" {
    bucket = "guardentra-tfstate-eu-staging"
    prefix = "terraform/state"
  }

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

variable "project_id" {
  description = "Explicit GCP project for this historical EU root. Never the legacy project. Supply it only from a fresh issue-bound packet after #116 inventory. Do not default this to a named staging or production project."
  type        = string

  validation {
    condition     = length(trimspace(var.project_id)) > 0 && !can(regex("guardentra-7f582", var.project_id))
    error_message = "project_id must be a non-empty project from a fresh execution packet and must not be legacy guardentra-7f582."
  }
}

variable "region" {
  default = "europe-west3"
}

variable "backend_service_account_email" {
  description = "App Hosting runtime service account for the explicit target project. Must not be a legacy-project service account."
  type        = string

  validation {
    condition     = length(trimspace(var.backend_service_account_email)) > 0 && !can(regex("guardentra-7f582", var.backend_service_account_email))
    error_message = "backend_service_account_email must be non-empty and must not reference legacy guardentra-7f582."
  }
}

variable "change_packet_id" {
  description = "Issue or change-packet id that authorizes plan/apply of this historical root. Required, and not a substitute for a separate execution approval."
  type        = string

  validation {
    condition     = length(trimspace(var.change_packet_id)) > 0
    error_message = "change_packet_id is required. Plan/apply needs a fresh issue-bound execution packet."
  }
}

# Referenced execution gate. Variable validation already rejects an empty packet;
# this check keeps the id in the plan graph so a blank packet cannot be ignored.
check "issue_bound_packet" {
  assert {
    condition     = length(trimspace(var.change_packet_id)) > 0
    error_message = "change_packet_id is required before this historical root can be planned."
  }
}

module "secrets" {
  source                        = "../../modules/secret-manager"
  project_id                    = var.project_id
  region                        = var.region
  backend_service_account_email = var.backend_service_account_email
  secret_names                  = ["PG_CONNECTION_STRING", "AUDIT_DATABASE_URL", "AUDIT_SPINE_ENABLED"]
}

# Path B — private VPC first, then Cloud SQL (both default off).
# Order: enable APIs → enable_vpc=true apply → set vpc_network_id / enable_cloud_sql=true apply.
# Never enable AUDIT_SPINE on production App Hosting from this env.
variable "enable_vpc" {
  type    = bool
  default = false
}

variable "enable_cloud_sql" {
  type    = bool
  default = false
}

variable "vpc_network_id" {
  description = "Override VPC id/self-link for Cloud SQL. Empty = use module.vpc[0] when enable_vpc."
  type        = string
  default     = ""
}

module "vpc" {
  count      = var.enable_vpc ? 1 : 0
  source     = "../../modules/vpc"
  project_id = var.project_id
  region     = var.region
}

locals {
  resolved_vpc_network_id = var.vpc_network_id != "" ? var.vpc_network_id : try(module.vpc[0].network_id, "")
}

module "cloud_sql" {
  count          = var.enable_cloud_sql ? 1 : 0
  source         = "../../modules/cloud-sql"
  project_id     = var.project_id
  region         = var.region
  vpc_network_id = local.resolved_vpc_network_id
}
