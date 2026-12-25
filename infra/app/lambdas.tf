# As 9 funções. Cada uma tem o seu papel IAM só com o que precisa (menor privilégio, slide 49).
locals {
  table_resources = [aws_dynamodb_table.main.arn, "${aws_dynamodb_table.main.arn}/index/*"]
  lambda_dir      = "${local.dist_dir}/lambdas"

  ddb = {
    read  = ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:BatchGetItem"]
    write = ["dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:ConditionCheckItem"]
  }

  read_secret = {
    Effect   = "Allow"
    Action   = "secretsmanager:GetSecretValue"
    Resource = aws_secretsmanager_secret.app.arn
  }

  read_wakeup_secret = {
    Effect   = "Allow"
    Action   = "secretsmanager:GetSecretValue"
    Resource = aws_secretsmanager_secret.wakeup.arn
  }

  common_env = {
    TABLE_NAME = aws_dynamodb_table.main.name
  }
}

# ---------------------------------------------------------------- cadastro de evento e vitrine
module "eventos" {
  source             = "../modules/lambda"
  name               = "${local.name}-eventos"
  source_dir         = "${local.lambda_dir}/eventos"
  log_retention_days = var.log_retention_days
  environment = merge(local.common_env, {
    SCHEDULE_GROUP      = aws_scheduler_schedule_group.events.name
    SCHEDULER_ROLE_ARN  = aws_iam_role.scheduler.arn
    AVISOS_FN_ARN       = module.avisos.arn
    CERTIFICADOS_FN_ARN = module.certificados.arn
    CERT_DELAY_MINUTES  = tostring(var.certificate_delay_minutes)
  })
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = concat(local.ddb.read, local.ddb.write), Resource = local.table_resources },
      {
        Effect   = "Allow"
        Action   = ["scheduler:CreateSchedule", "scheduler:UpdateSchedule", "scheduler:DeleteSchedule"]
        Resource = "arn:aws:scheduler:${var.region}:${local.account_id}:schedule/${aws_scheduler_schedule_group.events.name}/*"
      },
      { Effect = "Allow", Action = "iam:PassRole", Resource = aws_iam_role.scheduler.arn },
    ]
  })
}

# ---------------------------------------------------------------- compra
module "pedidos" {
  source             = "../modules/lambda"
  name               = "${local.name}-pedidos"
  source_dir         = "${local.lambda_dir}/pedidos"
  log_retention_days = var.log_retention_days
  environment = merge(local.common_env, {
    STATE_MACHINE_ARN   = aws_sfn_state_machine.order.arn
    RESERVATION_MINUTES = tostring(var.reservation_minutes)
    PAYMENTS_QUEUE_URL  = aws_sqs_queue.payments.url
    PAYMENT_MODE        = var.payment_mode
    WAKEUP_SECRET_ARN   = aws_secretsmanager_secret.wakeup.arn
  })
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = concat(local.ddb.read, local.ddb.write), Resource = local.table_resources },
      { Effect = "Allow", Action = "states:StartExecution", Resource = aws_sfn_state_machine.order.arn },
      { Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.payments.arn },
      local.read_wakeup_secret,
    ]
  })
}

# ---------------------------------------------------------------- pagamento: entrada (webhook) e processamento
module "pagamentos_api" {
  source             = "../modules/lambda"
  name               = "${local.name}-pagamentos-api"
  source_dir         = "${local.lambda_dir}/pagamentos-api"
  log_retention_days = var.log_retention_days
  environment = merge(local.common_env, {
    SECRET_ARN         = aws_secretsmanager_secret.app.arn
    WAKEUP_SECRET_ARN  = aws_secretsmanager_secret.wakeup.arn
    PAYMENTS_QUEUE_URL = aws_sqs_queue.payments.url
    PAYMENT_MODE       = var.payment_mode
  })
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:UpdateItem"], Resource = local.table_resources },
      { Effect = "Allow", Action = "sqs:SendMessage", Resource = aws_sqs_queue.payments.arn },
      local.read_secret,
      local.read_wakeup_secret,
    ]
  })
}

module "pagamentos_worker" {
  source             = "../modules/lambda"
  name               = "${local.name}-pagamentos-worker"
  source_dir         = "${local.lambda_dir}/pagamentos-worker"
  timeout            = 30
  log_retention_days = var.log_retention_days
  environment        = local.common_env
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:UpdateItem"], Resource = local.table_resources },
      # SendTask* não aceita restrição por recurso: o token já identifica a execução.
      { Effect = "Allow", Action = ["states:SendTaskSuccess", "states:SendTaskFailure"], Resource = "*" },
      {
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
        Resource = aws_sqs_queue.payments.arn
      },
    ]
  })
}

# ---------------------------------------------------------------- tarefas do fluxo do pedido (Step Functions)
module "fluxo_pedido" {
  source             = "../modules/lambda"
  name               = "${local.name}-fluxo-pedido"
  source_dir         = "${local.lambda_dir}/fluxo-pedido"
  timeout            = 30
  log_retention_days = var.log_retention_days
  environment = merge(local.common_env, {
    SECRET_ARN = aws_secretsmanager_secret.app.arn
  })
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = concat(local.ddb.read, local.ddb.write), Resource = local.table_resources },
      local.read_secret,
    ]
  })
}

# ---------------------------------------------------------------- check-in
module "checkin" {
  source             = "../modules/lambda"
  name               = "${local.name}-checkin"
  source_dir         = "${local.lambda_dir}/checkin"
  log_retention_days = var.log_retention_days
  environment = merge(local.common_env, {
    SECRET_ARN          = aws_secretsmanager_secret.app.arn
    CHECKIN_OPENS_HOURS = tostring(var.checkin_opens_hours)
  })
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:ConditionCheckItem"], Resource = local.table_resources },
      local.read_secret,
    ]
  })
}

# ---------------------------------------------------------------- aviso do evento (24 h antes)
module "avisos" {
  source             = "../modules/lambda"
  name               = "${local.name}-avisos"
  source_dir         = "${local.lambda_dir}/avisos"
  timeout            = 300
  log_retention_days = var.log_retention_days
  environment = merge(local.common_env, {
    EVENT_BUS_NAME = aws_cloudwatch_event_bus.main.name
  })
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:UpdateItem"], Resource = local.table_resources },
      { Effect = "Allow", Action = "events:PutEvents", Resource = aws_cloudwatch_event_bus.main.arn },
    ]
  })
}

# ---------------------------------------------------------------- certificados (emissão, validação e PDF)
module "certificados" {
  source             = "../modules/lambda"
  name               = "${local.name}-certificados"
  source_dir         = "${local.lambda_dir}/certificados"
  timeout            = 300
  memory_size        = 512
  log_retention_days = var.log_retention_days
  environment = merge(local.common_env, {
    EVENT_BUS_NAME = aws_cloudwatch_event_bus.main.name
    SITE_URL       = local.site_url
  })
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = concat(local.ddb.read, local.ddb.write), Resource = local.table_resources },
      { Effect = "Allow", Action = "events:PutEvents", Resource = aws_cloudwatch_event_bus.main.arn },
    ]
  })
}

# ---------------------------------------------------------------- e-mails
module "notificacoes" {
  source             = "../modules/lambda"
  name               = "${local.name}-notificacoes"
  source_dir         = "${local.lambda_dir}/notificacoes"
  timeout            = 30
  log_retention_days = var.log_retention_days
  environment = merge(local.common_env, {
    SENDER_EMAIL = local.sender_email
    SITE_URL     = local.site_url
    EMAIL_MODE   = var.email_mode
  })
  policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:UpdateItem"], Resource = local.table_resources },
      { Effect = "Allow", Action = "ses:SendEmail", Resource = "arn:aws:ses:${var.region}:${local.account_id}:identity/*" },
      {
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
        Resource = aws_sqs_queue.notifications.arn
      },
    ]
  })
}
