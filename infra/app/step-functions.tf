# Fluxo do pedido (Step Functions Standard): o "esperar o pagamento" sem servidor ligado.
# Cada pedido é uma execução com o id do pedido como nome, o que impede execuções duplicadas.
resource "aws_iam_role" "sfn" {
  name = "${local.name}-sfn"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "states.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "sfn" {
  name = "fluxo-do-pedido"
  role = aws_iam_role.sfn.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "lambda:InvokeFunction"
        Resource = [module.fluxo_pedido.arn, "${module.fluxo_pedido.arn}:*"]
      },
      { Effect = "Allow", Action = "events:PutEvents", Resource = aws_cloudwatch_event_bus.main.arn },
      {
        Effect = "Allow"
        Action = [
          "logs:CreateLogDelivery", "logs:GetLogDelivery", "logs:UpdateLogDelivery", "logs:DeleteLogDelivery",
          "logs:ListLogDeliveries", "logs:PutResourcePolicy", "logs:DescribeResourcePolicies", "logs:DescribeLogGroups",
        ]
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords", "xray:GetSamplingRules", "xray:GetSamplingTargets"]
        Resource = "*"
      },
    ]
  })
}

resource "aws_cloudwatch_log_group" "sfn" {
  name              = "/aws/vendedlogs/states/${local.name}-pedido"
  retention_in_days = var.log_retention_days
}

resource "aws_sfn_state_machine" "order" {
  name     = "${local.name}-pedido"
  role_arn = aws_iam_role.sfn.arn
  type     = "STANDARD"

  definition = templatefile("${path.module}/statemachine/pedido.asl.json", {
    fluxo_fn_arn        = module.fluxo_pedido.arn
    event_bus_name      = aws_cloudwatch_event_bus.main.name
    reservation_seconds = var.reservation_minutes * 60
  })

  # Só erros, e sem os dados da execução (que têm o id do pedido e do pagamento).
  logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.sfn.arn}:*"
    include_execution_data = false
    level                  = "ERROR"
  }

  tracing_configuration {
    enabled = true
  }

  depends_on = [aws_iam_role_policy.sfn]
}
