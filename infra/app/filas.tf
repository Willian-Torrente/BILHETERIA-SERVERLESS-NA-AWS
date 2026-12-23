# Filas SQS: absorvem picos e repetem o que falhou. O que falhar 5 vezes vai para a DLQ
# (fila de mensagens mortas), que dispara alarme (observabilidade.tf). Slide 26: projetar para falha.
locals {
  # A AWS recomenda visibilidade de pelo menos 6x o tempo máximo da função que consome a fila.
  payments_visibility      = 6 * 30
  notifications_visibility = 6 * 30
}

# ---------------------------------------------------------------- pagamentos
resource "aws_sqs_queue" "payments_dlq" {
  name                      = "${local.name}-pagamentos-dlq"
  message_retention_seconds = 14 * 24 * 3600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "payments" {
  name                       = "${local.name}-pagamentos"
  visibility_timeout_seconds = local.payments_visibility
  message_retention_seconds  = 4 * 24 * 3600
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.payments_dlq.arn
    maxReceiveCount     = 5
  })
}

resource "aws_lambda_event_source_mapping" "payments" {
  event_source_arn        = aws_sqs_queue.payments.arn
  function_name           = module.pagamentos_worker.arn
  batch_size              = 10
  function_response_types = ["ReportBatchItemFailures"]

  scaling_config {
    maximum_concurrency = 5
  }
}

# ---------------------------------------------------------------- notificações (e-mails)
resource "aws_sqs_queue" "notifications_dlq" {
  name                      = "${local.name}-notificacoes-dlq"
  message_retention_seconds = 14 * 24 * 3600
  sqs_managed_sse_enabled   = true
}

resource "aws_sqs_queue" "notifications" {
  name                       = "${local.name}-notificacoes"
  visibility_timeout_seconds = local.notifications_visibility
  message_retention_seconds  = 4 * 24 * 3600
  sqs_managed_sse_enabled    = true

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.notifications_dlq.arn
    maxReceiveCount     = 5
  })
}

# Só o EventBridge (pela regra de notificações) pode colocar mensagens nesta fila.
resource "aws_sqs_queue_policy" "notifications" {
  queue_url = aws_sqs_queue.notifications.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "events.amazonaws.com" }
      Action    = "sqs:SendMessage"
      Resource  = aws_sqs_queue.notifications.arn
      Condition = { ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.notifications.arn } }
    }]
  })
}

resource "aws_lambda_event_source_mapping" "notifications" {
  event_source_arn        = aws_sqs_queue.notifications.arn
  function_name           = module.notificacoes.arn
  batch_size              = 5
  function_response_types = ["ReportBatchItemFailures"]

  # Poucas em paralelo: o SES tem limite de envios por segundo (1/s no sandbox).
  scaling_config {
    maximum_concurrency = 2
  }
}
