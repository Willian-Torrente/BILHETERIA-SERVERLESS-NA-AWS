terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # O state fica num bucket S3 criado pelo infra/bootstrap, com trava nativa (use_lockfile).
  # Os valores vêm de envs/<ambiente>.backend.hcl:  terraform init -backend-config=envs/dev.backend.hcl
  backend "s3" {}
}

# FinOps (slide 10): toda peça criada leva estas etiquetas, para o Cost Explorer separar o custo.
locals {
  tags = {
    Projeto       = "bilheteria"
    Ambiente      = var.env
    Responsavel   = var.owner
    GerenciadoPor = "terraform"
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = local.tags
  }
}

# CloudFront só aceita certificado (ACM) e WAF criados em us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = local.tags
  }
}
