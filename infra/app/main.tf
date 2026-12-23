# Bilheteria serverless: tudo o que o ambiente precisa nasce deste diretório.
#   dynamodb.tf       banco (tabela única) com backup contínuo
#   secrets.tf        chave que assina os ingressos e segredo do webhook
#   lambdas.tf        as 9 funções, cada uma com o seu papel IAM
#   api.tf            API Gateway (HTTP API) com login do Cognito
#   cognito.tf        usuários, grupos (organizadores, portaria) e tela de login
#   filas.tf          SQS de pagamentos e de notificações, com DLQ
#   eventos.tf        EventBridge (barramento + agendamentos)
#   step-functions.tf fluxo do pedido: espera o pagamento ou libera a reserva
#   email.tf          SES
#   site.tf           S3 + CloudFront (site e /api no mesmo endereço)
#   dominio.tf        domínio próprio, opcional
#   waf.tf            WAF, opcional
#   observabilidade.tf alarmes por e-mail

data "aws_caller_identity" "current" {}

resource "random_id" "suffix" {
  byte_length = 3
}

locals {
  name       = "bilheteria-${var.env}"
  account_id = data.aws_caller_identity.current.account_id
  use_domain = var.domain_name != ""
  site_url   = local.use_domain ? "https://${var.domain_name}" : "https://${aws_cloudfront_distribution.site.domain_name}"
  dist_dir   = abspath("${path.root}/../../dist")
}
