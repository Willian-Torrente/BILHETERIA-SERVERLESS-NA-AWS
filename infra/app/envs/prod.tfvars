# Produção. Revise domínio, SES, limites e alarmes antes de abrir para o público.
env                       = "prod"
payment_mode              = "indisponivel" # manter bloqueado até aprovar a política de reserva e cancelamento Wakeup
email_mode                = "ses"
reservation_minutes       = 15
certificate_delay_minutes = 60
checkin_opens_hours       = 3
api_rate_limit            = 100
api_burst_limit           = 200
enable_waf                = true
waf_rate_limit            = 1000
log_retention_days        = 90
# domain_name             = "ingressos.suaempresa.com.br"
# hosted_zone_id          = "Z0123456789ABCDEFGHIJ"
