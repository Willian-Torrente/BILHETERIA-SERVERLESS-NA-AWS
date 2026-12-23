# Onde fica o state do ambiente prod. O nome do bucket vem do infra/bootstrap:
#   terraform init -reconfigure -backend-config=envs/prod.backend.hcl -backend-config="bucket=NOME_DO_BUCKET"
key          = "prod/terraform.tfstate"
region       = "sa-east-1"
encrypt      = true
use_lockfile = true
