# Testa o bootstrap sem conta na AWS (provedor simulado).
#   cd infra/bootstrap && terraform init && terraform test

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::bilheteria-teste" }
  }
  mock_resource "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/github-deploy-bilheteria" }
  }
}

variables {
  budget_email = "custos@exemplo.com.br"
}

run "sem_github" {
  command = apply

  assert {
    condition     = aws_s3_bucket.state.bucket == "bilheteria-tfstate-123456789012"
    error_message = "O bucket do state leva o número da conta no nome (nomes de bucket são globais)."
  }

  assert {
    condition     = length(aws_iam_role.github_deploy) == 0 && length(aws_cloudtrail.account) == 1
    error_message = "Sem repositório, não cria o papel do GitHub; o CloudTrail vem ligado."
  }
}

run "com_github" {
  command = apply

  variables {
    github_repository = "fulano/bilheteria"
  }

  assert {
    condition = toset(jsondecode(aws_iam_role.github_deploy[0].assume_role_policy).Statement[0].Condition.StringLike["token.actions.githubusercontent.com:sub"]) == toset([
      "repo:fulano/bilheteria:ref:refs/heads/main",
      "repo:fulano/bilheteria:environment:producao",
    ])
    error_message = "Só a main e o ambiente producao do repositório podem assumir o papel de deploy."
  }

  assert {
    condition     = jsondecode(aws_iam_role_policy.github_iam[0].policy).Statement[0].Resource == "arn:aws:iam::123456789012:role/bilheteria-*"
    error_message = "O deploy só mexe nos papéis bilheteria-*."
  }
}

run "com_github_sub_imutavel" {
  command = apply

  variables {
    github_repository = "fulano/bilheteria"
    github_sub_prefix = "repo:fulano@111/bilheteria@222"
  }

  assert {
    condition = toset(jsondecode(aws_iam_role.github_deploy[0].assume_role_policy).Statement[0].Condition.StringLike["token.actions.githubusercontent.com:sub"]) == toset([
      "repo:fulano@111/bilheteria@222:ref:refs/heads/main",
      "repo:fulano@111/bilheteria@222:environment:producao",
    ])
    error_message = "Com o formato imutável, só a main e o ambiente producao do repositório podem assumir o papel."
  }
}
