# ─────────────────────────────────────────────────────────────────────────────
# OllinAI — IAM Role for Vercel (DynamoDB + SQS access via OIDC federation)
#
# F1.4 / ADR 0003: no long-lived cloud keys. Vercel functions exchange their
# per-request OIDC token for temporary credentials of this role. There is no
# IAM user and no access key, so nothing secret is stored in Terraform state
# or outputs.
#
# App side: set AWS_ROLE_ARN (output vercel_role_arn) and AWS_REGION in Vercel
# and build the AWS SDK clients with awsCredentialsProvider from
# "@vercel/functions/oidc". See docs/terraform-iam-f1.4.md.
# ─────────────────────────────────────────────────────────────────────────────

locals {
  vercel_oidc_issuer   = "oidc.vercel.com/${var.vercel_team_slug}"
  vercel_oidc_audience = "https://vercel.com/${var.vercel_team_slug}"

  # Only these subjects can assume the role (exact match, no wildcards).
  vercel_oidc_subjects = [
    for env in var.vercel_environments :
    "owner:${var.vercel_team_slug}:project:${var.vercel_project_name}:environment:${env}"
  ]
}

resource "aws_iam_openid_connect_provider" "vercel" {
  url            = "https://${local.vercel_oidc_issuer}"
  client_id_list = [local.vercel_oidc_audience]
}

resource "aws_iam_role" "vercel_app" {
  name = "${var.project_name}-vercel-app"
  path = "/service-accounts/"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = "sts:AssumeRoleWithWebIdentity"
      Principal = {
        Federated = aws_iam_openid_connect_provider.vercel.arn
      }
      Condition = {
        StringEquals = {
          "${local.vercel_oidc_issuer}:aud" = local.vercel_oidc_audience
          "${local.vercel_oidc_issuer}:sub" = local.vercel_oidc_subjects
        }
      }
    }]
  })

  tags = {
    Purpose = "Vercel serverless functions access to DynamoDB and SQS (OIDC)"
  }
}

# ─── DynamoDB Policy ─────────────────────────────────────────────────────────
# Verbs derived from the Commands used in src/app and src/lib. No Scan, no
# BatchGetItem, no ConditionCheckItem (TransactWriteCommand only uses Put and
# is authorized through dynamodb:PutItem). Index ARNs are listed one by one.
# The ollinai-ml table is not used by the app and is not granted.

resource "aws_iam_role_policy" "vercel_dynamodb" {
  name = "${var.project_name}-vercel-dynamodb"
  role = aws_iam_role.vercel_app.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ConfigReadWrite"
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
          "dynamodb:DeleteItem",
          "dynamodb:Query",
        ]
        Resource = [aws_dynamodb_table.config.arn]
      },
      {
        # PutItem + BatchWriteItem: webhook ingestion and demo seeding.
        Sid    = "EventsReadWrite"
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:BatchWriteItem",
          "dynamodb:Query",
        ]
        Resource = [aws_dynamodb_table.events.arn]
      },
      {
        Sid    = "EventsIndexQuery"
        Effect = "Allow"
        Action = ["dynamodb:Query"]
        Resource = [
          "${aws_dynamodb_table.events.arn}/index/GSI2-TeamView",
          "${aws_dynamodb_table.events.arn}/index/GSI3-Deduplication",
        ]
      },
      {
        Sid    = "IncidentsReadWrite"
        Effect = "Allow"
        Action = [
          "dynamodb:PutItem",
          "dynamodb:BatchWriteItem",
          "dynamodb:Query",
        ]
        Resource = [aws_dynamodb_table.incidents.arn]
      },
      {
        Sid      = "IncidentsIndexQuery"
        Effect   = "Allow"
        Action   = ["dynamodb:Query"]
        Resource = ["${aws_dynamodb_table.incidents.arn}/index/GSI1-TimeRange"]
      },
      {
        Sid    = "MetricsReadWrite"
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:BatchWriteItem",
          "dynamodb:Query",
        ]
        Resource = [aws_dynamodb_table.metrics.arn]
      },
      {
        Sid      = "AuditAppendAndRead"
        Effect   = "Allow"
        Action   = ["dynamodb:PutItem", "dynamodb:Query"]
        Resource = [aws_dynamodb_table.audit.arn]
      },
      {
        Sid      = "AttestationsWrite"
        Effect   = "Allow"
        Action   = ["dynamodb:PutItem"]
        Resource = [aws_dynamodb_table.attestations.arn]
      },
    ]
  })
}

# ─── SQS Policy ─────────────────────────────────────────────────────────────
# The app only sends (src/lib/sqs/client.ts resolves the URL with GetQueueUrl).
# Receive/Delete in that file are not called by any route.

resource "aws_iam_role_policy" "vercel_sqs" {
  name = "${var.project_name}-vercel-sqs"
  role = aws_iam_role.vercel_app.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid    = "SQSSend"
      Effect = "Allow"
      Action = [
        "sqs:SendMessage",
        "sqs:GetQueueUrl",
      ]
      Resource = [
        aws_sqs_queue.deployment_events.arn,
        aws_sqs_queue.incidents.arn,
        aws_sqs_queue.agent_telemetry.arn,
      ]
    }]
  })
}

# ─── Outputs (non-secret) ───────────────────────────────────────────────────

output "vercel_role_arn" {
  description = "ARN of the role Vercel assumes via OIDC. Set it as AWS_ROLE_ARN in Vercel env vars (not a secret)."
  value       = aws_iam_role.vercel_app.arn
}
