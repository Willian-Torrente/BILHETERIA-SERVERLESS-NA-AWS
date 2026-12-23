import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

const client = new SecretsManagerClient({});
let cache;

export class WakeupConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WakeupConfigurationError';
  }
}

async function loadConfig() {
  if (process.env.WAKEUP_SECRETS_JSON) return JSON.parse(process.env.WAKEUP_SECRETS_JSON);
  if (!process.env.WAKEUP_SECRET_ARN) throw new WakeupConfigurationError('Integração Wakeup não configurada');

  const result = await client.send(new GetSecretValueCommand({ SecretId: process.env.WAKEUP_SECRET_ARN }));
  return JSON.parse(result.SecretString ?? '{}');
}

export async function getWakeupCredential(organizerId) {
  if (!cache) {
    cache = loadConfig().catch((err) => {
      cache = undefined;
      throw err;
    });
  }
  const config = await cache;
  const credential = config && typeof config === 'object' ? config.organizers?.[organizerId] : undefined;
  const apiToken = typeof credential?.apiToken === 'string' ? credential.apiToken.trim() : '';
  const webhookSecret = typeof credential?.webhookSecret === 'string' ? credential.webhookSecret.trim() : '';
  const dueDays = credential?.dueDays;

  if (!apiToken || !webhookSecret || !Number.isInteger(dueDays) || dueDays < 1) {
    throw new WakeupConfigurationError('As credenciais Wakeup deste organizador estão incompletas');
  }

  return {
    apiToken,
    webhookSecret,
    dueDays,
  };
}
