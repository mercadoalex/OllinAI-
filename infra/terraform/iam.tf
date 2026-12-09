# ─────────────────────────────────────────────────────────────────────────────
# OllinAI — IAM Roles (Data Residency Cross-Account)
# ─────────────────────────────────────────────────────────────────────────────

# ─── Data Residency Processor Role ──────────────────────────────────────────
# This role is assumed by the residency-processor Lambda to read from
# tenant S3 buckets in other AWS accounts. It has its own role (not shared
# with other Lambdas) and can only assume ollinai-data-residency-* roles in
# the accounts listed in var.residency_allowed_account_ids.

resource "aws_iam_role" "residency_processor" {
  name = "${var.project_name}-residency-processor"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Action = "sts:AssumeRole"
      Effect = "Allow"
      Principal = {
        Service = "lambda.amazonaws.com"
      }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "residency_processor_basic" {
  role       = aws_iam_role.residency_processor.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# Cross-account by design, but limited to explicit account IDs. With the
# default empty list no policy is created and the Lambda cannot assume anything.
resource "aws_iam_role_policy" "residency_processor_sts" {
  count = length(var.residency_allowed_account_ids) > 0 ? 1 : 0

  name = "${var.project_name}-residency-sts"
  role = aws_iam_role.residency_processor.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["sts:AssumeRole"]
      Resource = [
        for account_id in var.residency_allowed_account_ids :
        "arn:aws:iam::${account_id}:role/${var.project_name}-data-residency-*"
      ]
      Condition = {
        StringEquals = {
          "sts:ExternalId" = var.residency_external_id
        }
      }
    }]
  })
}
