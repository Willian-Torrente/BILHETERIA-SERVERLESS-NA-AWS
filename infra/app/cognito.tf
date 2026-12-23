# Autenticação: o Cognito guarda as senhas e entrega o token (JWT) que a API confere.
# Qualquer pessoa pode criar a conta (participante). Organizador e portaria são grupos
# que alguém de dentro atribui (docs/03-deploy.md).
resource "aws_cognito_user_pool" "users" {
  name = local.name

  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  deletion_protection      = var.env == "prod" ? "ACTIVE" : "INACTIVE"

  username_configuration {
    case_sensitive = false
  }

  password_policy {
    minimum_length                   = 10
    require_lowercase                = true
    require_numbers                  = true
    require_uppercase                = false
    require_symbols                  = false
    temporary_password_validity_days = 3
  }

  # MFA por aplicativo autenticador, opcional para o participante (slide 49).
  mfa_configuration = "OPTIONAL"
  software_token_mfa_configuration {
    enabled = true
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  schema {
    name                = "name"
    attribute_data_type = "String"
    required            = true
    mutable             = true

    string_attribute_constraints {
      min_length = 1
      max_length = 120
    }
  }

  # Plano Essentials: necessário para a tela de login nova (managed login).
  user_pool_tier = "ESSENTIALS"

  verification_message_template {
    default_email_option = "CONFIRM_WITH_CODE"
    email_subject        = "Seu código da Bilheteria"
    email_message        = "Seu código de confirmação é {####}"
  }
}

resource "aws_cognito_user_group" "organizadores" {
  user_pool_id = aws_cognito_user_pool.users.id
  name         = "organizadores"
  description  = "Cadastram eventos, opções de ingresso e acompanham as vendas."
}

resource "aws_cognito_user_group" "portaria" {
  user_pool_id = aws_cognito_user_pool.users.id
  name         = "portaria"
  description  = "Fazem o check-in na entrada dos eventos."
}

# Endereço da tela de login: <prefixo>.auth.<região>.amazoncognito.com
resource "aws_cognito_user_pool_domain" "login" {
  domain                = "${local.name}-${random_id.suffix.hex}"
  user_pool_id          = aws_cognito_user_pool.users.id
  managed_login_version = 2
}

locals {
  callback_urls = distinct(concat(["${local.site_url}/"], var.extra_callback_urls))
}

# Cliente público (o site): sem segredo, só fluxo "authorization code" com PKCE.
resource "aws_cognito_user_pool_client" "web" {
  name         = "${local.name}-site"
  user_pool_id = aws_cognito_user_pool.users.id

  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = local.callback_urls
  logout_urls                          = local.callback_urls

  explicit_auth_flows           = ["ALLOW_REFRESH_TOKEN_AUTH"]
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  id_token_validity      = 60
  access_token_validity  = 60
  refresh_token_validity = 30

  token_validity_units {
    id_token      = "minutes"
    access_token  = "minutes"
    refresh_token = "days"
  }

  read_attributes  = ["email", "email_verified", "name"]
  write_attributes = ["email", "name"]
}

# Tela de login gerenciada (versão nova), com o visual padrão.
resource "aws_cognito_managed_login_branding" "web" {
  user_pool_id                = aws_cognito_user_pool.users.id
  client_id                   = aws_cognito_user_pool_client.web.id
  use_cognito_provided_values = true
}
