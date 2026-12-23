output "site_url" {
  description = "Endereço do site."
  value       = local.site_url
}

output "api_url" {
  description = "API direta (o site usa <site_url>/api)."
  value       = aws_apigatewayv2_api.api.api_endpoint
}

output "login_url" {
  description = "Tela de login do Cognito."
  value       = local.cognito_domain_url
}

output "user_pool_id" {
  description = "Use para pôr pessoas nos grupos organizadores e portaria."
  value       = aws_cognito_user_pool.users.id
}

output "web_client_id" {
  value = aws_cognito_user_pool_client.web.id
}

output "table_name" {
  value = aws_dynamodb_table.main.name
}

output "wakeup_secret_arn" {
  description = "ARN do segredo onde ficam tokens Wakeup e segredos de webhook por organizador."
  value       = aws_secretsmanager_secret.wakeup.arn
}

output "wakeup_webhook_url_template" {
  description = "URL para cadastrar em cada empresa Wakeup, substituindo {organizerId} pelo UUID do organizador do evento."
  value       = "${aws_apigatewayv2_api.api.api_endpoint}/api/payments/wakeup/webhook/{organizerId}"
}

output "site_bucket" {
  value = aws_s3_bucket.site.id
}

output "cloudfront_distribution_id" {
  description = "Para invalidar o cache depois de publicar o site."
  value       = aws_cloudfront_distribution.site.id
}

output "function_names" {
  description = "Nomes das funções (para ver logs ou rodar à mão)."
  value       = { for k, m in local.all_functions : k => m.function_name }
}

output "state_machine_arn" {
  value = aws_sfn_state_machine.order.arn
}

output "payment_webhook_url" {
  description = "Endereço que o gateway de pagamento deve chamar."
  value       = "${local.site_url}/api/payments/webhook"
}

output "next_steps" {
  description = "O que falta fazer à mão."
  value       = <<-EOT
    1. Confirme o e-mail do remetente (${var.sender_email}) no link que o SES enviou.
    2. Confirme a inscrição nos alarmes no e-mail enviado para ${var.alert_email}.
    3. Abra ${local.site_url}, crie sua conta e depois rode:
       aws cognito-idp admin-add-user-to-group --user-pool-id ${aws_cognito_user_pool.users.id} --username SEU_EMAIL --group-name organizadores
  EOT
}
