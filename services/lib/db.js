import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  BatchGetCommand,
} from '@aws-sdk/lib-dynamodb';

// Uma tabela só (single-table design). Chaves:
//   EVENT#<id>   / META            evento
//   EVENT#<id>   / OPTION#<id>     opção de ingresso (preço, capacidade, vagas)
//   ORDER#<id>   / META            pedido
//   TICKET#<id>  / META            ingresso
//   CERT#<code>  / META            certificado
//   IDEMP#<usuário>#<chave> / META chave de idempotência da compra (expira em 24 h)
//   NOTIF#<id>   / META            reivindicação e estado do envio da notificação (TTL de 7 dias)
// Índices: gsi1 (eventos publicados por data, ingressos por evento) e gsi2 (por organizador, por usuário).
const raw = new DynamoDBClient(
  process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {},
);

export const ddb = DynamoDBDocumentClient.from(raw, {
  marshallOptions: { removeUndefinedValues: true },
});

export const table = () => process.env.TABLE_NAME;

export const keys = {
  event: (id) => ({ pk: `EVENT#${id}`, sk: 'META' }),
  option: (eventId, optionId) => ({ pk: `EVENT#${eventId}`, sk: `OPTION#${optionId}` }),
  order: (id) => ({ pk: `ORDER#${id}`, sk: 'META' }),
  ticket: (id) => ({ pk: `TICKET#${id}`, sk: 'META' }),
  cert: (code) => ({ pk: `CERT#${code}`, sk: 'META' }),
  idempotency: (sub, key) => ({ pk: `IDEMP#${sub}#${key}`, sk: 'META' }),
  notification: (id) => ({ pk: `NOTIF#${id}`, sk: 'META' }),
};

export const epochSeconds = (date = new Date()) => Math.floor(date.getTime() / 1000);

export async function get(key, { consistentRead = false } = {}) {
  const result = await ddb.send(new GetCommand({ TableName: table(), Key: key, ConsistentRead: consistentRead }));
  return result.Item ?? null;
}

/** Query com paginação: devolve todos os itens. */
export async function queryAll(params) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await ddb.send(new QueryCommand({ TableName: table(), ...params, ExclusiveStartKey }));
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

/** BatchGet em lotes de 100, repetindo as chaves que o DynamoDB devolver como não processadas. */
export async function batchGet(keyList) {
  const items = [];
  for (let i = 0; i < keyList.length; i += 100) {
    let request = { [table()]: { Keys: keyList.slice(i, i + 100) } };
    for (let attempt = 0; request && attempt < 5; attempt++) {
      const result = await ddb.send(new BatchGetCommand({ RequestItems: request }));
      items.push(...(result.Responses?.[table()] ?? []));
      const pending = result.UnprocessedKeys?.[table()];
      request = pending?.Keys?.length ? { [table()]: pending } : null;
      if (request) await sleep(50 * 2 ** attempt);
    }
  }
  return items;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const isConditionalFailure = (err) => err?.name === 'ConditionalCheckFailedException';

/** Motivos por item de uma transação cancelada, na ordem dos itens; null se não for cancelamento. */
export function cancellationCodes(err) {
  if (err?.name !== 'TransactionCanceledException') return null;
  return (err.CancellationReasons ?? []).map((r) => r?.Code ?? 'None');
}
