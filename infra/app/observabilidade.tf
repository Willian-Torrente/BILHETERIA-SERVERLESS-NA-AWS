# Observabilidade (slides 33 a 37): logs estruturados, traces no X-Ray e alarmes que chegam por e-mail.
resource "aws_sns_topic" "alerts" {
  name = "${local.name}-alertas"
}

# A AWS manda um e-mail de confirmação: clique em "Confirm subscription" para receber os alarmes.
resource "aws_sns_topic_subscription" "alerts_email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  alarm_actions = [aws_sns_topic.alerts.arn]

  all_functions = {
    eventos             = module.eventos
    pedidos             = module.pedidos
    "pagamentos-api"    = module.pagamentos_api
    "pagamentos-worker" = module.pagamentos_worker
    "fluxo-pedido"      = module.fluxo_pedido
    checkin             = module.checkin
    avisos              = module.avisos
    certificados        = module.certificados
    notificacoes        = module.notificacoes
  }

  dlqs = {
    pagamentos   = aws_sqs_queue.payments_dlq
    notificacoes = aws_sqs_queue.notifications_dlq
  }
}

# Mensagem parada na DLQ = algo falhou 5 vezes e precisa de uma pessoa olhando.
resource "aws_cloudwatch_metric_alarm" "dlq" {
  for_each            = local.dlqs
  alarm_name          = "${local.name}-dlq-${each.key}"
  alarm_description   = "Há mensagens na DLQ de ${each.key}. Veja docs/04-producao.md (o que fazer quando algo falha)."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = each.value.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  for_each            = local.all_functions
  alarm_name          = "${local.name}-erros-${each.key}"
  alarm_description   = "A função ${each.key} terminou com erro. Veja os logs em ${each.value.log_group_name}."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = each.value.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
}

# O caminho de "liberar a reserva" termina em sucesso; execução com falha é pedido pago sem ingresso.
resource "aws_cloudwatch_metric_alarm" "order_flow_failed" {
  alarm_name          = "${local.name}-pedido-falhou"
  alarm_description   = "Um fluxo de pedido falhou depois das novas tentativas: confira o pedido no console do Step Functions."
  namespace           = "AWS/States"
  metric_name         = "ExecutionsFailed"
  dimensions          = { StateMachineArn = aws_sfn_state_machine.order.arn }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name          = "${local.name}-api-5xx"
  alarm_description   = "A API respondeu erro 5xx mais de 5 vezes em 5 minutos."
  namespace           = "AWS/ApiGateway"
  metric_name         = "5xx"
  dimensions          = { ApiId = aws_apigatewayv2_api.api.id }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
}

# ---------------------------------------------------------------- estornos pendentes
# Pagamento aprovado depois que a reserva expirou, ou com valor diferente do pedido:
# o dinheiro entrou e não há ingresso. Alguém precisa estornar (docs/04-producao.md).
resource "aws_cloudwatch_log_metric_filter" "refund_after_expiry" {
  name           = "${local.name}-pagamento-apos-expirar"
  log_group_name = module.pagamentos_worker.log_group_name
  pattern        = "{ $.evento = \"pagamento_apos_expirar\" }"

  metric_transformation {
    name          = "EstornosPendentes"
    namespace     = "Bilheteria/${var.env}"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_log_metric_filter" "refund_wrong_amount" {
  name           = "${local.name}-valor-divergente"
  log_group_name = module.fluxo_pedido.log_group_name
  pattern        = "{ $.evento = \"reserva_liberada\" && $.motivo = \"ValorDivergente\" }"

  metric_transformation {
    name          = "EstornosPendentes"
    namespace     = "Bilheteria/${var.env}"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "refunds" {
  alarm_name          = "${local.name}-estorno-pendente"
  alarm_description   = "Há pagamento para estornar: procure refundStatus = PENDENTE nos pedidos."
  namespace           = "Bilheteria/${var.env}"
  metric_name         = "EstornosPendentes"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.alarm_actions
}
