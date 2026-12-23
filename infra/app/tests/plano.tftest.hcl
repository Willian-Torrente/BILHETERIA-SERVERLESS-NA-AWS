# Testa a infraestrutura inteira sem conta na AWS: o provedor "aws" é simulado (mock),
# então nada é criado. Pega erros de expressão, dependências circulares e regras do projeto.
#   cd infra/app && terraform init -backend=false && terraform test
# Precisa do npm run build antes (as funções e o site são empacotados a partir de dist/).

mock_provider "aws" {
  # Valores com formato de verdade onde o provedor confere o formato (ARN, id do user pool).
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/bilheteria-teste" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:sa-east-1:123456789012:bilheteria-alertas" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = {
      arn = "arn:aws:sqs:sa-east-1:123456789012:bilheteria-fila"
      url = "https://sqs.sa-east-1.amazonaws.com/123456789012/bilheteria-fila"
    }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:sa-east-1:123456789012:log-group:/bilheteria" }
  }
  mock_resource "aws_cloudwatch_event_bus" {
    defaults = { arn = "arn:aws:events:sa-east-1:123456789012:event-bus/bilheteria" }
  }
  mock_resource "aws_cloudwatch_event_rule" {
    defaults = { arn = "arn:aws:events:sa-east-1:123456789012:rule/bilheteria/notificacoes" }
  }
  mock_resource "aws_cognito_user_pool" {
    defaults = { id = "sa-east-1_AbCdEf123" }
  }
  mock_resource "aws_lambda_function" {
    defaults = {
      arn        = "arn:aws:lambda:sa-east-1:123456789012:function:bilheteria-teste"
      invoke_arn = "arn:aws:apigateway:sa-east-1:lambda:path/2015-03-31/functions/arn:aws:lambda:sa-east-1:123456789012:function:bilheteria-teste/invocations"
    }
  }
  mock_resource "aws_sfn_state_machine" {
    defaults = { arn = "arn:aws:states:sa-east-1:123456789012:stateMachine:bilheteria-pedido" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:sa-east-1:123456789012:secret:bilheteria-app-AbCdEf" }
  }
  mock_resource "aws_dynamodb_table" {
    defaults = { arn = "arn:aws:dynamodb:sa-east-1:123456789012:table/bilheteria" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = {
      arn                         = "arn:aws:s3:::bilheteria-site"
      bucket_regional_domain_name = "bilheteria-site.s3.sa-east-1.amazonaws.com"
    }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = {
      api_endpoint  = "https://abc123.execute-api.sa-east-1.amazonaws.com"
      execution_arn = "arn:aws:execute-api:sa-east-1:123456789012:abc123"
    }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = {
      domain_name    = "d111111abcdef8.cloudfront.net"
      hosted_zone_id = "Z2FDTNDATAQYW2"
      arn            = "arn:aws:cloudfront::123456789012:distribution/EDFDVBD6EXAMPLE"
    }
  }
  mock_resource "aws_ses_domain_dkim" {
    defaults = { dkim_tokens = ["token1", "token2", "token3"] }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:123456789012:certificate/abc"
      domain_validation_options = [{
        domain_name           = "ingressos.exemplo.com.br"
        resource_record_name  = "_x.ingressos.exemplo.com.br."
        resource_record_type  = "CNAME"
        resource_record_value = "_y.acm-validations.aws."
      }]
    }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:123456789012:certificate/abc"
      domain_validation_options = [{
        domain_name           = "ingressos.exemplo.com.br"
        resource_record_name  = "_x.ingressos.exemplo.com.br."
        resource_record_type  = "CNAME"
        resource_record_value = "_y.acm-validations.aws."
      }]
    }
  }
  mock_resource "aws_acm_certificate_validation" {
    defaults = { certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/abc" }
  }
  mock_resource "aws_wafv2_web_acl" {
    defaults = { arn = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/x/1" }
  }
}

variables {
  owner        = "teste"
  sender_email = "remetente@exemplo.com.br"
  alert_email  = "alertas@exemplo.com.br"
}

run "dev_sem_dominio" {
  command = apply

  variables {
    env                 = "dev"
    test_emails         = ["Remetente@exemplo.com.br", "pessoa@exemplo.com.br"]
    extra_callback_urls = ["http://localhost:5173/"]
  }

  assert {
    condition     = length(aws_apigatewayv2_route.this) == length(jsondecode(file("../../services/routes.json")))
    error_message = "Toda rota de services/routes.json precisa virar rota no API Gateway."
  }

  assert {
    condition = alltrue([
      for k, r in aws_apigatewayv2_route.this :
      r.authorization_type == (jsondecode(file("../../services/routes.json"))[k].auth ? "JWT" : "NONE")
    ])
    error_message = "Rota com auth=true precisa exigir o token do Cognito."
  }

  assert {
    condition     = jsondecode(aws_sfn_state_machine.order.definition).States.AguardarPagamento.TimeoutSeconds == 900
    error_message = "A reserva deve durar reservation_minutes (15 min = 900 s)."
  }

  assert {
    condition     = output.site_url == "https://d111111abcdef8.cloudfront.net"
    error_message = "Sem domínio, o site fica no endereço do CloudFront."
  }

  assert {
    condition     = strcontains(aws_s3_object.config.content, "\"paymentMode\":\"simulado\"")
    error_message = "O config.js precisa levar o modo de pagamento."
  }

  assert {
    condition     = contains(keys(aws_s3_object.site), "index.html") && contains(keys(aws_s3_object.site), "app.js") && !contains(keys(aws_s3_object.site), "config.js")
    error_message = "O site vem de dist/site, e o config.js é gerado pelo Terraform."
  }

  assert {
    condition     = length(aws_ses_email_identity.test) == 1
    error_message = "O remetente não deve ser verificado duas vezes."
  }

  assert {
    condition     = toset(aws_cognito_user_pool_client.web.callback_urls) == toset(["https://d111111abcdef8.cloudfront.net/", "http://localhost:5173/"])
    error_message = "O login volta para o site e, em dev, também para o modo local."
  }

  assert {
    condition     = aws_dynamodb_table.main.deletion_protection_enabled == false && aws_cognito_user_pool.users.deletion_protection == "INACTIVE"
    error_message = "Em dev dá para destruir tudo."
  }

  assert {
    condition     = length(aws_wafv2_web_acl.site) == 0 && length(aws_acm_certificate.site) == 0
    error_message = "WAF e domínio são opcionais."
  }
}

run "prod_com_dominio_e_waf" {
  command = apply

  variables {
    env            = "prod"
    payment_mode   = "indisponivel"
    domain_name    = "ingressos.exemplo.com.br"
    hosted_zone_id = "Z0123456789ABCDEFGHIJ"
    enable_waf     = true
  }

  assert {
    condition     = output.site_url == "https://ingressos.exemplo.com.br"
    error_message = "Com domínio, o site usa o domínio."
  }

  assert {
    condition     = aws_cloudfront_distribution.site.web_acl_id == "arn:aws:wafv2:us-east-1:123456789012:global/webacl/x/1"
    error_message = "O WAF precisa ficar na frente do CloudFront."
  }

  assert {
    condition     = length(aws_route53_record.ses_dkim) == 3 && length(aws_route53_record.site) == 2 && aws_route53_record.cert_validation[0].name == "_x.ingressos.exemplo.com.br."
    error_message = "Domínio: 3 registros DKIM e os registros A/AAAA do site."
  }

  assert {
    condition     = aws_dynamodb_table.main.deletion_protection_enabled && aws_secretsmanager_secret.app.recovery_window_in_days == 30
    error_message = "Em produção a tabela e o segredo ficam protegidos contra exclusão."
  }

  assert {
    condition     = !contains(aws_cognito_user_pool_client.web.callback_urls, "http://localhost:5173/")
    error_message = "Produção não aceita login voltando para localhost."
  }
}

run "dominio_sem_zona_e_barrado" {
  command = plan

  variables {
    env         = "dev"
    domain_name = "ingressos.exemplo.com.br"
  }

  expect_failures = [var.hosted_zone_id]
}
