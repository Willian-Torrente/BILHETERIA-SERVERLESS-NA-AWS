import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

// Segredos fora do código: a chave que assina os ingressos e o segredo do webhook de pagamento
// ficam no Secrets Manager. A função lê uma vez por instância e guarda em memória.
// APP_SECRETS_JSON existe só para testes locais.
let cache;

export function getSecrets() {
  if (!cache) {
    cache = load().catch((err) => {
      cache = undefined;
      throw err;
    });
  }
  return cache;
}

async function load() {
  if (process.env.APP_SECRETS_JSON) return JSON.parse(process.env.APP_SECRETS_JSON);
  const client = new SecretsManagerClient({});
  const result = await client.send(new GetSecretValueCommand({ SecretId: process.env.SECRET_ARN }));
  return JSON.parse(result.SecretString);
}
