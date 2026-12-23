# EventBridge: os serviços publicam fatos ("pedido emitido", "certificado emitido") e não precisam
# saber quem escuta. Hoje quem escuta é o e-mail; amanhã pode ser WhatsApp, CRM, nota fiscal.
resource "aws_cloudwatch_event_bus" "main" {
  name = local.name
}

resource "aws_cloudwatch_event_rule" "notifications" {
  name           = "${local.name}-notificacoes"
  description    = "Fatos que viram e-mail para o participante."
  event_bus_name = aws_cloudwatch_event_bus.main.name
  event_pattern = jsonencode({
    source        = [{ prefix = "bilheteria." }]
    "detail-type" = ["PedidoEmitido", "LembreteEvento", "CertificadoEmitido"]
  })
}

resource "aws_cloudwatch_event_target" "notifications" {
  rule           = aws_cloudwatch_event_rule.notifications.name
  event_bus_name = aws_cloudwatch_event_bus.main.name
  target_id      = "fila-notificacoes"
  arn            = aws_sqs_queue.notifications.arn

  retry_policy {
    maximum_event_age_in_seconds = 24 * 3600
    maximum_retry_attempts       = 185
  }

  dead_letter_config {
    arn = aws_sqs_queue.notifications_dlq.arn
  }
}

# Guarda 7 dias de eventos: dá para reenviar (replay) se o e-mail ficou fora do ar.
resource "aws_cloudwatch_event_archive" "main" {
  name             = local.name
  event_source_arn = aws_cloudwatch_event_bus.main.arn
  retention_days   = 7
}

# A DLQ de notificações também recebe o que o EventBridge não conseguiu entregar.
resource "aws_sqs_queue_policy" "notifications_dlq" {
  queue_url = aws_sqs_queue.notifications_dlq.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "events.amazonaws.com" }
      Action    = "sqs:SendMessage"
      Resource  = aws_sqs_queue.notifications_dlq.arn
      Condition = { ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.notifications.arn } }
    }]
  })
}

# ---------------------------------------------------------------- agendamentos (EventBridge Scheduler)
# Ao publicar um evento, a função de eventos cria dois agendamentos de uma vez só:
#   lembrete-<id>     24 h antes do início -> função avisos
#   certificados-<id> depois do fim        -> função certificados
# Cada agendamento se apaga sozinho depois de rodar.
resource "aws_scheduler_schedule_group" "events" {
  name = local.name
}

resource "aws_iam_role" "scheduler" {
  name = "${local.name}-scheduler"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  name = "chamar-avisos-e-certificados"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "lambda:InvokeFunction"
      Resource = [module.avisos.arn, module.certificados.arn]
    }]
  })
}
