# Ambiente de desenvolvimento: pagamento simulado e certificados 5 minutos após o fim (para testar rápido).
# Os e-mails (sender_email, alert_email, owner, test_emails) ficam fora daqui, em envs/dev.local.tfvars
# (que não vai para o Git) ou em variáveis TF_VAR_* do GitHub Actions.
env                       = "dev"
payment_mode              = "simulado"
email_mode                = "ses"
reservation_minutes       = 15
certificate_delay_minutes = 5
checkin_opens_hours       = 3
api_rate_limit            = 20
api_burst_limit           = 40
enable_waf                = false
log_retention_days        = 14
extra_callback_urls       = ["http://localhost:5173/"]
