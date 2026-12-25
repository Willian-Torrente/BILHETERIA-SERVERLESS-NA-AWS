variable "env" {
  description = "Nome do ambiente: dev ou prod."
  type        = string

  validation {
    condition     = contains(["dev", "prod"], var.env)
    error_message = "Use dev ou prod."
  }
}

variable "region" {
  description = "Região da AWS. us-east-2 (Ohio) é a região liberada para o projeto da conta."
  type        = string
  default     = "us-east-2"
}

variable "owner" {
  description = "Quem responde por estes recursos (vai na etiqueta Responsavel)."
  type        = string
}

variable "sender_email" {
  description = "Remetente dos e-mails. Sem domínio próprio, o SES manda um link de verificação para este endereço."
  type        = string
}

variable "test_emails" {
  description = "Enquanto o SES está em sandbox, só estes destinatários (verificados) recebem e-mail."
  type        = list(string)
  default     = []
}

variable "alert_email" {
  description = "Quem recebe os alarmes (DLQ com mensagens, erros nas funções, pagamento após o prazo)."
  type        = string
}

variable "email_mode" {
  description = "ses envia de verdade; log só registra (útil antes de configurar o SES)."
  type        = string
  default     = "ses"

  validation {
    condition     = contains(["ses", "log"], var.email_mode)
    error_message = "Use ses ou log."
  }
}

variable "payment_mode" {
  description = "simulado libera pagamento de teste; indisponivel bloqueia pedidos pagos; gateway usa emissão direta de boleto Wakeup."
  type        = string
  default     = "simulado"

  validation {
    condition     = contains(["simulado", "indisponivel", "gateway"], var.payment_mode) && (var.env != "prod" || var.payment_mode != "simulado")
    error_message = "Use simulado, indisponivel ou gateway. Produção não pode usar pagamento simulado; configure gateway depois de integrar um provedor."
  }
}

variable "reservation_minutes" {
  description = "Por quanto tempo a reserva segura as vagas esperando o pagamento."
  type        = number
  default     = 15
}

variable "certificate_delay_minutes" {
  description = "Quanto tempo depois do fim do evento os certificados são emitidos."
  type        = number
  default     = 60
}

variable "checkin_opens_hours" {
  description = "Quantas horas antes do início o check-in abre."
  type        = number
  default     = 3
}

variable "api_rate_limit" {
  description = "Requisições por segundo na API (média). Acima disso o API Gateway responde 429."
  type        = number
  default     = 50
}

variable "api_burst_limit" {
  description = "Pico de requisições aceito de uma vez."
  type        = number
  default     = 100
}

variable "enable_waf" {
  description = "Liga o WAF na frente do CloudFront (cerca de US$ 8 por mês)."
  type        = bool
  default     = false
}

variable "waf_rate_limit" {
  description = "Máximo de requisições por IP a cada 5 minutos, com o WAF ligado."
  type        = number
  default     = 1000
}

variable "domain_name" {
  description = "Domínio próprio (ex.: ingressos.suaempresa.com.br). Vazio = endereço do CloudFront."
  type        = string
  default     = ""
}

variable "hosted_zone_id" {
  description = "Zona do Route 53 do domínio. Obrigatória se domain_name for preenchido."
  type        = string
  default     = ""

  validation {
    condition     = var.domain_name == "" || var.hosted_zone_id != ""
    error_message = "Com domain_name preenchido, informe também hosted_zone_id (a zona do Route 53)."
  }
}

variable "extra_callback_urls" {
  description = "Outros endereços aceitos pelo login do Cognito depois de entrar e sair."
  type        = list(string)
  default     = []
}

variable "log_retention_days" {
  description = "Por quantos dias os logs ficam guardados."
  type        = number
  default     = 14
}
