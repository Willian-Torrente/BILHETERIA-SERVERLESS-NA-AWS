# Onde fica o state do ambiente dev. O nome do bucket vem do infra/bootstrap:
#   terraform init -backend-config=envs/dev.backend.hcl -backend-config="bucket=NOME_DO_BUCKET"
key          = "dev/terraform.tfstate"
region       = "us-east-2"
encrypt      = true
use_lockfile = true
