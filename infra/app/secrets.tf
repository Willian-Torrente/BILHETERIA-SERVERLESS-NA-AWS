# Segredos fora do código (slide 50). Gerados aqui, guardados no Secrets Manager.
# Eles também ficam no state do Terraform: por isso o bucket do state é privado e criptografado.
resource "random_password" "ticket_signing_key" {
  length  = 48
  special = false
}

resource "random_password" "webhook_secret" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "app" {
  name                    = "${local.name}/app"
  description             = "Chave que assina os QR dos ingressos e segredo do webhook de pagamento."
  recovery_window_in_days = var.env == "prod" ? 30 : 0
}

# Token Wakeup e segredo de webhook ficam em um segredo separado, sem valor no Terraform state.
# O conteúdo é provisionado pelo operador depois que cada organizador tiver sua empresa Wakeup.
resource "aws_secretsmanager_secret" "wakeup" {
  name                    = "${local.name}/wakeup"
  description             = "Tokens Wakeup e segredos de webhook por organizador da bilheteria."
  recovery_window_in_days = var.env == "prod" ? 30 : 0
}

resource "aws_secretsmanager_secret_version" "app" {
  secret_id = aws_secretsmanager_secret.app.id
  secret_string = jsonencode({
    ticketSigningKey = random_password.ticket_signing_key.result
    webhookSecret    = random_password.webhook_secret.result
  })
}
