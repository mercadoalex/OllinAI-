# ─────────────────────────────────────────────────────────────────────────────
# OllinAI — Lambda Functions
# ─────────────────────────────────────────────────────────────────────────────
# F1.4: one IAM role and one inline policy per Lambda. Verbs, tables and
# indexes come from the Commands used in src/lambdas/<name>/handler.ts.
# No Lambda shares a role with another.

locals {
  lambda_names = toset([
    "correlator",
    "risk_scorer",
    "dora_computer",
    "recommendation_engine",
    "telemetry_processor",
    "retention_archiver",
  ])

  events_gsi1_arn = "${aws_dynamodb_table.events.arn}/index/GSI1-CorrelationLookup"
  events_gsi2_arn = "${aws_dynamodb_table.events.arn}/index/GSI2-TeamView"
}

# ─── IAM roles (one per Lambda) ──────────────────────────────────────────────

resource "aws_iam_role" "lambda" {
  for_each = local.lambda_names

  name = "${var.project_name}-${replace(each.key, "_", "-")}"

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

# AWS managed policy: logs:CreateLogGroup/CreateLogStream/PutLogEvents. It uses
# Resource "*" for logs, which is the documented AWS behavior.
resource "aws_iam_role_policy_attachment" "lambda_basic" {
  for_each = local.lambda_names

  role       = aws_iam_role.lambda[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

# SQS consumer permissions required by an event source mapping, on one queue.
# Lambdas only receive; none of them sends to SQS.

# ─── Correlator policy ───────────────────────────────────────────────────────

resource "aws_iam_role_policy" "correlator" {
  name = "${var.project_name}-correlator"
  role = aws_iam_role.lambda["correlator"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ConfigQuery"
        Effect   = "Allow"
        Action   = ["dynamodb:Query"]
        Resource = [aws_dynamodb_table.config.arn]
      },
      {
        Sid      = "EventsCorrelationLookup"
        Effect   = "Allow"
        Action   = ["dynamodb:Query"]
        Resource = [local.events_gsi1_arn]
      },
      {
        Sid      = "EventsUpdate"
        Effect   = "Allow"
        Action   = ["dynamodb:UpdateItem"]
        Resource = [aws_dynamodb_table.events.arn]
      },
      {
        Sid      = "IncidentsUpdate"
        Effect   = "Allow"
        Action   = ["dynamodb:UpdateItem"]
        Resource = [aws_dynamodb_table.incidents.arn]
      },
      {
        Sid      = "SQSConsumeIncidents"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = [aws_sqs_queue.incidents.arn]
      },
      {
        Sid      = "PutEventsToBus"
        Effect   = "Allow"
        Action   = ["events:PutEvents"]
        Resource = [aws_cloudwatch_event_bus.ollinai.arn]
      },
    ]
  })
}

# ─── Risk Scorer policy ──────────────────────────────────────────────────────

resource "aws_iam_role_policy" "risk_scorer" {
  name = "${var.project_name}-risk-scorer"
  role = aws_iam_role.lambda["risk_scorer"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ConfigQuery"
        Effect   = "Allow"
        Action   = ["dynamodb:Query"]
        Resource = [aws_dynamodb_table.config.arn]
      },
      {
        Sid      = "EventsQueryUpdate"
        Effect   = "Allow"
        Action   = ["dynamodb:Query", "dynamodb:UpdateItem"]
        Resource = [aws_dynamodb_table.events.arn]
      },
      {
        Sid      = "EventsTeamViewIndex"
        Effect   = "Allow"
        Action   = ["dynamodb:Query"]
        Resource = [local.events_gsi2_arn]
      },
      {
        Sid      = "SQSConsumeDeploymentEvents"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = [aws_sqs_queue.deployment_events.arn]
      },
      {
        # Needed by the (disabled) stream mapping. Scoped to the current stream
        # of the events table, not stream/*. ListStreams is not required by
        # Lambda event source mappings and is not granted.
        Sid    = "EventsStreamRead"
        Effect = "Allow"
        Action = [
          "dynamodb:DescribeStream",
          "dynamodb:GetRecords",
          "dynamodb:GetShardIterator",
        ]
        Resource = [aws_dynamodb_table.events.stream_arn]
      },
      {
        Sid      = "PutEventsToBus"
        Effect   = "Allow"
        Action   = ["events:PutEvents"]
        Resource = [aws_cloudwatch_event_bus.ollinai.arn]
      },
    ]
  })
}

# ─── DORA Computer policy ────────────────────────────────────────────────────

resource "aws_iam_role_policy" "dora_computer" {
  name = "${var.project_name}-dora-computer"
  role = aws_iam_role.lambda["dora_computer"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "EventsAndIncidentsQuery"
        Effect = "Allow"
        Action = ["dynamodb:Query"]
        Resource = [
          aws_dynamodb_table.events.arn,
          local.events_gsi2_arn,
          aws_dynamodb_table.incidents.arn,
        ]
      },
      {
        Sid      = "MetricsPut"
        Effect   = "Allow"
        Action   = ["dynamodb:PutItem"]
        Resource = [aws_dynamodb_table.metrics.arn]
      },
    ]
  })
}

# ─── Recommendation Engine policy ────────────────────────────────────────────

resource "aws_iam_role_policy" "recommendation_engine" {
  name = "${var.project_name}-recommendation-engine"
  role = aws_iam_role.lambda["recommendation_engine"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "EventsQuery"
        Effect   = "Allow"
        Action   = ["dynamodb:Query"]
        Resource = [aws_dynamodb_table.events.arn, local.events_gsi2_arn]
      },
      {
        Sid      = "ConfigQueryPut"
        Effect   = "Allow"
        Action   = ["dynamodb:Query", "dynamodb:PutItem"]
        Resource = [aws_dynamodb_table.config.arn]
      },
    ]
  })
}

# ─── Telemetry Processor policy ──────────────────────────────────────────────

resource "aws_iam_role_policy" "telemetry_processor" {
  name = "${var.project_name}-telemetry-processor"
  role = aws_iam_role.lambda["telemetry_processor"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "EventsQueryUpdate"
        Effect   = "Allow"
        Action   = ["dynamodb:Query", "dynamodb:UpdateItem"]
        Resource = [aws_dynamodb_table.events.arn]
      },
      {
        Sid      = "SQSConsumeAgentTelemetry"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = [aws_sqs_queue.agent_telemetry.arn]
      },
    ]
  })
}

# ─── Retention Archiver policy ───────────────────────────────────────────────
# EXCEPTION (documented in docs/terraform-iam-f1.4.md): this is the only
# role with dynamodb:Scan. handler.ts scans ollinai-config (tenant discovery),
# ollinai-events and ollinai-incidents (expiry by age). Scan is limited to
# those three tables. Follow-up: replace with Query on a GSI and drop Scan.

resource "aws_iam_role_policy" "retention_archiver" {
  name = "${var.project_name}-retention-archiver"
  role = aws_iam_role.lambda["retention_archiver"].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ScanAllowlistRetentionArchiver"
        Effect = "Allow"
        Action = ["dynamodb:Scan"]
        Resource = [
          aws_dynamodb_table.config.arn,
          aws_dynamodb_table.events.arn,
          aws_dynamodb_table.incidents.arn,
        ]
      },
      {
        Sid      = "ExpireItems"
        Effect   = "Allow"
        Action   = ["dynamodb:DeleteItem"]
        Resource = [aws_dynamodb_table.events.arn, aws_dynamodb_table.incidents.arn]
      },
    ]
  })
}

# ─── Correlator Lambda ───────────────────────────────────────────────────────

resource "aws_lambda_function" "correlator" {
  function_name = "${var.project_name}-correlator"
  role          = aws_iam_role.lambda["correlator"].arn
  runtime       = var.lambda_runtime
  handler       = "handler.handler"
  memory_size   = var.lambda_memory_size
  timeout       = var.lambda_timeout

  filename = "${path.module}/placeholder.zip" # Replaced by CI/CD

  environment {
    variables = {
      EVENT_BUS_NAME = aws_cloudwatch_event_bus.ollinai.name
    }
  }
}

resource "aws_lambda_event_source_mapping" "correlator_sqs" {
  event_source_arn                   = aws_sqs_queue.incidents.arn
  function_name                      = aws_lambda_function.correlator.arn
  batch_size                         = 10
  function_response_types            = ["ReportBatchItemFailures"]
  maximum_batching_window_in_seconds = 5
}

# ─── Risk Scorer Lambda ──────────────────────────────────────────────────────

resource "aws_lambda_function" "risk_scorer" {
  function_name = "${var.project_name}-risk-scorer"
  role          = aws_iam_role.lambda["risk_scorer"].arn
  runtime       = var.lambda_runtime
  handler       = "handler.handler"
  memory_size   = var.lambda_memory_size
  timeout       = var.lambda_timeout

  filename = "${path.module}/placeholder.zip"

  environment {
    variables = {
      EVENT_BUS_NAME = aws_cloudwatch_event_bus.ollinai.name
    }
  }
}

resource "aws_lambda_event_source_mapping" "risk_scorer_sqs" {
  event_source_arn                   = aws_sqs_queue.deployment_events.arn
  function_name                      = aws_lambda_function.risk_scorer.arn
  batch_size                         = 10
  function_response_types            = ["ReportBatchItemFailures"]
  maximum_batching_window_in_seconds = 5
}

# DynamoDB Streams trigger provides a more native DynamoDB pattern where the table
# mutation IS the event source, eliminating the need for a separate SQS queue.
# Disabled by default; can be enabled as an alternative to the SQS trigger above.
resource "aws_lambda_event_source_mapping" "risk_scorer_stream" {
  event_source_arn  = aws_dynamodb_table.events.stream_arn
  function_name     = aws_lambda_function.risk_scorer.arn
  starting_position = "LATEST"
  batch_size        = 10
  enabled           = false
}

# ─── DORA Computer Lambda ────────────────────────────────────────────────────

resource "aws_lambda_function" "dora_computer" {
  function_name = "${var.project_name}-dora-computer"
  role          = aws_iam_role.lambda["dora_computer"].arn
  runtime       = var.lambda_runtime
  handler       = "handler.handler"
  memory_size   = var.lambda_memory_size
  timeout       = var.lambda_timeout

  filename = "${path.module}/placeholder.zip"
}

resource "aws_lambda_permission" "dora_eventbridge" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.dora_computer.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.correlation_to_dora.arn
}

# ─── Recommendation Engine Lambda ───────────────────────────────────────────

resource "aws_lambda_function" "recommendation_engine" {
  function_name = "${var.project_name}-recommendation-engine"
  role          = aws_iam_role.lambda["recommendation_engine"].arn
  runtime       = var.lambda_runtime
  handler       = "handler.handler"
  memory_size   = var.lambda_memory_size
  timeout       = var.lambda_timeout

  filename = "${path.module}/placeholder.zip"
}

resource "aws_lambda_permission" "recommendations_eventbridge" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.recommendation_engine.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.correlation_to_recommendations.arn
}

# ─── Telemetry Processor Lambda ──────────────────────────────────────────────

resource "aws_lambda_function" "telemetry_processor" {
  function_name = "${var.project_name}-telemetry-processor"
  role          = aws_iam_role.lambda["telemetry_processor"].arn
  runtime       = var.lambda_runtime
  handler       = "handler.handler"
  memory_size   = 512
  timeout       = 120

  filename = "${path.module}/placeholder.zip"
}

resource "aws_lambda_event_source_mapping" "telemetry_processor_sqs" {
  event_source_arn                   = aws_sqs_queue.agent_telemetry.arn
  function_name                      = aws_lambda_function.telemetry_processor.arn
  batch_size                         = 10
  function_response_types            = ["ReportBatchItemFailures"]
  maximum_batching_window_in_seconds = 10
}

# ─── Retention Archiver Lambda ───────────────────────────────────────────────

resource "aws_lambda_function" "retention_archiver" {
  function_name = "${var.project_name}-retention-archiver"
  role          = aws_iam_role.lambda["retention_archiver"].arn
  runtime       = var.lambda_runtime
  handler       = "handler.handler"
  memory_size   = 512
  timeout       = 900 # 15 minutes max for archival

  filename = "${path.module}/placeholder.zip"
}

resource "aws_lambda_permission" "retention_archiver_schedule" {
  statement_id  = "AllowScheduleInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.retention_archiver.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.retention_archiver_schedule.arn
}
