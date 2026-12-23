# Domínio próprio (opcional): certificado TLS gratuito do ACM e registro no Route 53.
# Sem domain_name, o site fica em https://<algo>.cloudfront.net e nada daqui é criado.
resource "aws_acm_certificate" "site" {
  count             = local.use_domain ? 1 : 0
  provider          = aws.us_east_1 # o CloudFront só lê certificados de us-east-1
  domain_name       = var.domain_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

locals {
  # Chave conhecida já no plan (o domínio), valores que só existem depois de pedir o certificado.
  cert_validation = local.use_domain ? one([
    for o in aws_acm_certificate.site[0].domain_validation_options : o if o.domain_name == var.domain_name
  ]) : null
}

resource "aws_route53_record" "cert_validation" {
  count           = local.use_domain ? 1 : 0
  zone_id         = var.hosted_zone_id
  name            = local.cert_validation.resource_record_name
  type            = local.cert_validation.resource_record_type
  ttl             = 300
  records         = [local.cert_validation.resource_record_value]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "site" {
  count                   = local.use_domain ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.site[0].arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}

resource "aws_route53_record" "site" {
  for_each = local.use_domain ? toset(["A", "AAAA"]) : toset([])
  zone_id  = var.hosted_zone_id
  name     = var.domain_name
  type     = each.value

  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}
