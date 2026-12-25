# Bootstrap: roda UMA vez por conta, antes de tudo.
#   - bucket do state do Terraform (versionado, criptografado, privado) com trava nativa
#   - bloqueio de acesso público ao S3 na conta inteira
#   - alerta de orçamento por e-mail (FinOps)
#   - CloudTrail: registro de quem fez o quê na conta (auditoria, LGPD)
#   - papel para o GitHub Actions publicar sem chave de acesso guardada (OIDC)
# O state deste diretório fica local (terraform.tfstate aqui mesmo). Guarde-o ou
# recrie com terraform import se precisar; ele só descreve estas poucas peças.
terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

variable "region" {
  type    = string
  default = "us-east-2"
}

variable "budget_email" {
  description = "Quem recebe os alertas de custo."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Orçamento mensal em dólares. Os alertas saem em 50%, 80% e na previsão de passar de 100%."
  type        = number
  default     = 10
}

variable "enable_cloudtrail" {
  type    = bool
  default = true
}

variable "github_repository" {
  description = "dono/repositorio no GitHub para o deploy automático. Vazio = não cria o papel."
  type        = string
  default     = ""
}

variable "github_sub_prefix" {
  description = <<-EOT
    Início do "sub" do token OIDC quando o repositório usa o formato imutável do GitHub
    (ex.: repo:dono@123/repositorio@456). Veja com:
      gh api repos/DONO/REPO/actions/oidc/customization/sub -q .sub_claim_prefix
    Vazio = formato clássico, repo:dono/repositorio.
  EOT
  type        = string
  default     = ""
}

locals {
  github_sub = var.github_sub_prefix != "" ? var.github_sub_prefix : "repo:${var.github_repository}"
}

provider "aws" {
  region = var.region
  default_tags {
    tags = {
      Projeto       = "bilheteria"
      Ambiente      = "conta"
      GerenciadoPor = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
}

# ---------------------------------------------------------------- S3: nada público na conta (slide 50)
resource "aws_s3_account_public_access_block" "account" {
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# ---------------------------------------------------------------- state do Terraform
resource "aws_s3_bucket" "state" {
  bucket = "bilheteria-tfstate-${local.account_id}"

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    id     = "versoes-antigas"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 90
    }
  }
}

resource "aws_s3_bucket_policy" "state" {
  bucket = aws_s3_bucket.state.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "SoHTTPS"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.state.arn, "${aws_s3_bucket.state.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
  depends_on = [aws_s3_bucket_public_access_block.state]
}

# ---------------------------------------------------------------- orçamento (FinOps, slide 10)
resource "aws_budgets_budget" "monthly" {
  name         = "bilheteria-mensal"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 50
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.budget_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.budget_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.budget_email]
  }
}

# ---------------------------------------------------------------- CloudTrail (auditoria)
resource "aws_s3_bucket" "trail" {
  count  = var.enable_cloudtrail ? 1 : 0
  bucket = "bilheteria-cloudtrail-${local.account_id}"
}

resource "aws_s3_bucket_public_access_block" "trail" {
  count                   = var.enable_cloudtrail ? 1 : 0
  bucket                  = aws_s3_bucket.trail[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "trail" {
  count  = var.enable_cloudtrail ? 1 : 0
  bucket = aws_s3_bucket.trail[0].id
  rule {
    id     = "guardar-1-ano"
    status = "Enabled"
    filter {}
    expiration {
      days = 365
    }
  }
}

resource "aws_s3_bucket_policy" "trail" {
  count  = var.enable_cloudtrail ? 1 : 0
  bucket = aws_s3_bucket.trail[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "CloudTrailConfereAcl"
        Effect    = "Allow"
        Principal = { Service = "cloudtrail.amazonaws.com" }
        Action    = "s3:GetBucketAcl"
        Resource  = aws_s3_bucket.trail[0].arn
        Condition = { StringEquals = { "aws:SourceArn" = "arn:aws:cloudtrail:${var.region}:${local.account_id}:trail/bilheteria-conta" } }
      },
      {
        Sid       = "CloudTrailGrava"
        Effect    = "Allow"
        Principal = { Service = "cloudtrail.amazonaws.com" }
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.trail[0].arn}/AWSLogs/${local.account_id}/*"
        Condition = {
          StringEquals = {
            "s3:x-amz-acl"  = "bucket-owner-full-control"
            "aws:SourceArn" = "arn:aws:cloudtrail:${var.region}:${local.account_id}:trail/bilheteria-conta"
          }
        }
      },
      {
        Sid       = "SoHTTPS"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.trail[0].arn, "${aws_s3_bucket.trail[0].arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
    ]
  })
  depends_on = [aws_s3_bucket_public_access_block.trail]
}

# A primeira trilha de eventos de gerenciamento não paga pelo CloudTrail; só o S3 (centavos).
resource "aws_cloudtrail" "account" {
  count                         = var.enable_cloudtrail ? 1 : 0
  name                          = "bilheteria-conta"
  s3_bucket_name                = aws_s3_bucket.trail[0].id
  is_multi_region_trail         = true
  include_global_service_events = true
  enable_log_file_validation    = true
  depends_on                    = [aws_s3_bucket_policy.trail]
}

# ---------------------------------------------------------------- deploy pelo GitHub Actions (OIDC, sem chave guardada)
resource "aws_iam_openid_connect_provider" "github" {
  count          = var.github_repository == "" ? 0 : 1
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

resource "aws_iam_role" "github_deploy" {
  count = var.github_repository == "" ? 0 : 1
  name  = "github-deploy-bilheteria"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = aws_iam_openid_connect_provider.github[0].arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = { "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com" }
        # Só a branch main (dev) e o ambiente "producao" (com aprovação) podem publicar.
        StringLike = {
          "token.actions.githubusercontent.com:sub" = [
            "${local.github_sub}:ref:refs/heads/main",
            "${local.github_sub}:environment:producao",
          ]
        }
      }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "github_power_user" {
  count      = var.github_repository == "" ? 0 : 1
  role       = aws_iam_role.github_deploy[0].name
  policy_arn = "arn:aws:iam::aws:policy/PowerUserAccess"
}

# PowerUser não mexe em IAM. Aqui ele ganha só o necessário para os papéis "bilheteria-*",
# o que impede o deploy de dar a si mesmo mais poder.
resource "aws_iam_role_policy" "github_iam" {
  count = var.github_repository == "" ? 0 : 1
  name  = "papeis-da-bilheteria"
  role  = aws_iam_role.github_deploy[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "iam:CreateRole", "iam:DeleteRole", "iam:GetRole", "iam:UpdateRole", "iam:UpdateAssumeRolePolicy",
        "iam:TagRole", "iam:UntagRole", "iam:ListRoleTags",
        "iam:PutRolePolicy", "iam:GetRolePolicy", "iam:DeleteRolePolicy", "iam:ListRolePolicies",
        "iam:AttachRolePolicy", "iam:DetachRolePolicy", "iam:ListAttachedRolePolicies",
        "iam:ListInstanceProfilesForRole", "iam:PassRole",
      ]
      Resource = "arn:aws:iam::${local.account_id}:role/bilheteria-*"
    }]
  })
}

# ---------------------------------------------------------------- saídas
output "state_bucket" {
  value = aws_s3_bucket.state.id
}

output "deploy_role_arn" {
  value = var.github_repository == "" ? "(não criado: informe github_repository)" : aws_iam_role.github_deploy[0].arn
}

output "next_steps" {
  value = <<-EOT
    cd ../app
    terraform init -backend-config=envs/dev.backend.hcl -backend-config="bucket=${aws_s3_bucket.state.id}"
  EOT
}
