# SES: confirmação de compra, aviso do evento e certificado por e-mail.
# Conta nova começa no "sandbox": só envia para endereços verificados, até 200 por dia.
# Para vender de verdade, peça a saída do sandbox (docs/04-producao.md).
locals {
  sender_email = var.sender_email
  test_emails  = toset([for e in var.test_emails : lower(e) if lower(e) != lower(var.sender_email)])
}

# O SES manda um link de confirmação para o remetente. Clique nele antes de testar.
resource "aws_ses_email_identity" "sender" {
  email = var.sender_email
}

# Destinatários de teste (sandbox): cada um recebe um link de confirmação.
resource "aws_ses_email_identity" "test" {
  for_each = local.test_emails
  email    = each.value
}

# Com domínio próprio: verifica o domínio inteiro com DKIM, o que melhora a entrega
# (menos e-mails na caixa de spam). Os 3 registros CNAME vão para o Route 53.
resource "aws_ses_domain_identity" "domain" {
  count  = local.use_domain ? 1 : 0
  domain = var.domain_name
}

resource "aws_ses_domain_dkim" "domain" {
  count  = local.use_domain ? 1 : 0
  domain = aws_ses_domain_identity.domain[0].domain
}

resource "aws_route53_record" "ses_dkim" {
  count   = local.use_domain ? 3 : 0
  zone_id = var.hosted_zone_id
  name    = "${aws_ses_domain_dkim.domain[0].dkim_tokens[count.index]}._domainkey.${var.domain_name}"
  type    = "CNAME"
  ttl     = 1800
  records = ["${aws_ses_domain_dkim.domain[0].dkim_tokens[count.index]}.dkim.amazonses.com"]
}
