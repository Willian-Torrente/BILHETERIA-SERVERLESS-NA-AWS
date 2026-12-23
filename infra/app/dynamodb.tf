# Banco serverless: paga por leitura/escrita, sem servidor para instalar ou atualizar.
resource "aws_dynamodb_table" "main" {
  name         = local.name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }
  attribute {
    name = "gsi1pk"
    type = "S"
  }
  attribute {
    name = "gsi1sk"
    type = "S"
  }
  attribute {
    name = "gsi2pk"
    type = "S"
  }
  attribute {
    name = "gsi2sk"
    type = "S"
  }

  # gsi1: eventos publicados por data; ingressos de cada evento
  global_secondary_index {
    name            = "gsi1"
    projection_type = "ALL"

    key_schema {
      attribute_name = "gsi1pk"
      key_type       = "HASH"
    }
    key_schema {
      attribute_name = "gsi1sk"
      key_type       = "RANGE"
    }
  }

  # gsi2: eventos de cada organizador; pedidos e ingressos de cada pessoa
  global_secondary_index {
    name            = "gsi2"
    projection_type = "ALL"

    key_schema {
      attribute_name = "gsi2pk"
      key_type       = "HASH"
    }
    key_schema {
      attribute_name = "gsi2sk"
      key_type       = "RANGE"
    }
  }

  # Itens temporários (chave de idempotência, marcador de e-mail) se apagam sozinhos.
  ttl {
    attribute_name = "ttl"
    enabled        = true
  }

  # Backup contínuo dos últimos 35 dias (slide 51: backup também é dado).
  point_in_time_recovery {
    enabled = true
  }

  # Criptografia em repouso com chave do KMS gerenciada pela AWS.
  server_side_encryption {
    enabled = true
  }

  deletion_protection_enabled = var.env == "prod"
}
