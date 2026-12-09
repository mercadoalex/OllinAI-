# ─────────────────────────────────────────────────────────────────────────────
# OllinAI — Input Variables
# ─────────────────────────────────────────────────────────────────────────────

variable "aws_region" {
  description = "AWS region for all resources"
  type        = string
  default     = "us-east-2"
}

variable "environment" {
  description = "Deployment environment (dev, staging, production)"
  type        = string
  default     = "production"

  validation {
    condition     = contains(["dev", "staging", "production"], var.environment)
    error_message = "Environment must be one of: dev, staging, production."
  }
}

variable "project_name" {
  description = "Project name used for resource naming"
  type        = string
  default     = "ollinai"
}

# ─── DynamoDB ────────────────────────────────────────────────────────────────

variable "dynamodb_billing_mode" {
  description = "DynamoDB billing mode (PAY_PER_REQUEST or PROVISIONED)"
  type        = string
  default     = "PAY_PER_REQUEST"
}

variable "enable_dax" {
  description = "Enable DAX cluster for DynamoDB read acceleration"
  type        = bool
  default     = false
}

variable "dax_node_type" {
  description = "DAX cluster node type"
  type        = string
  default     = "dax.t3.small"
}

# ─── Lambda ──────────────────────────────────────────────────────────────────

variable "lambda_runtime" {
  description = "Lambda runtime for Node.js functions"
  type        = string
  default     = "nodejs20.x"
}

variable "lambda_memory_size" {
  description = "Default Lambda memory size in MB"
  type        = number
  default     = 256
}

variable "lambda_timeout" {
  description = "Default Lambda timeout in seconds"
  type        = number
  default     = 60
}

# ─── SageMaker ───────────────────────────────────────────────────────────────

variable "enable_sagemaker" {
  description = "Enable SageMaker resources (Phase 2)"
  type        = bool
  default     = false
}

variable "sagemaker_instance_type" {
  description = "SageMaker training instance type"
  type        = string
  default     = "ml.m5.large"
}

# ─── ECR ─────────────────────────────────────────────────────────────────────

variable "ecr_image_tag_mutability" {
  description = "Tag mutability for ECR repositories"
  type        = string
  default     = "IMMUTABLE"
}


# ─── Global Tables (Multi-Region) ────────────────────────────────────────────

variable "enable_global_tables" {
  description = "Enable DynamoDB Global Tables for multi-region replication (Enterprise tier)"
  type        = bool
  default     = false
}

variable "global_table_regions" {
  description = "Additional AWS regions for Global Tables replication"
  type        = list(string)
  default     = ["eu-west-1", "ap-southeast-1"]
}

# ─── Vercel OIDC (F1.4) ──────────────────────────────────────────────────────

variable "vercel_team_slug" {
  description = "Vercel team slug. Used for the OIDC issuer (https://oidc.vercel.com/<slug>) and audience."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]*$", var.vercel_team_slug))
    error_message = "vercel_team_slug must be lowercase letters, digits and hyphens."
  }
}

variable "vercel_project_name" {
  description = "Vercel project name allowed to assume the role (exact match)."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9._-]+$", var.vercel_project_name))
    error_message = "vercel_project_name must not contain wildcards or special characters."
  }
}

variable "vercel_environments" {
  description = "Vercel environments allowed to assume the role."
  type        = list(string)
  default     = ["production"]

  validation {
    condition     = length(var.vercel_environments) > 0 && alltrue([for e in var.vercel_environments : contains(["production", "preview", "development"], e)])
    error_message = "vercel_environments must be a non-empty subset of: production, preview, development."
  }
}

# ─── Data residency (F1.4) ───────────────────────────────────────────────────

variable "residency_allowed_account_ids" {
  description = "AWS account IDs of tenants whose ollinai-data-residency-* role the residency processor may assume. Empty means no cross-account access."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for a in var.residency_allowed_account_ids : can(regex("^[0-9]{12}$", a))])
    error_message = "Each account ID must be 12 digits."
  }
}

variable "residency_external_id" {
  description = "ExternalId required when assuming tenant residency roles (confused deputy protection). No default: set a unique, hard to guess value and have tenants configure it in their trust policy."
  type        = string

  validation {
    condition     = length(var.residency_external_id) >= 16
    error_message = "residency_external_id must have at least 16 characters."
  }
}
