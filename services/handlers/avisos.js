// Aviso do evento: o EventBridge Scheduler chama esta função 24 h antes do início.
// Ela não envia e-mail: publica um evento "LembreteEvento" por participante, que cai na fila de
// notificações. Assim mil participantes viram mil mensagens na fila, enviadas no ritmo do SES.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, table, keys, get, queryAll } from '../lib/db.js';
import { publish } from '../lib/bus.js';
import { log } from '../lib/log.js';

export async function handler(input) {
  if (input?.action !== 'lembrete') throw new Error(`Ação desconhecida: ${input?.action}`);
  const event = await get(keys.event(input.eventId));
  if (!event || event.status !== 'PUBLICADO') {
    log.info('lembrete_ignorado', { eventId: input.eventId, status: event?.status });
    return { participantes: 0 };
  }

  const tickets = await queryAll({
    IndexName: 'gsi1',
    KeyConditionExpression: 'gsi1pk = :p',
    ExpressionAttributeValues: { ':p': `EVENT#${event.id}#TICKETS` },
  });

  // Um e-mail por pessoa, com todos os ingressos dela.
  const byHolder = new Map();
  for (const t of tickets.filter((t) => t.status === 'VALIDO')) {
    const key = (t.holderEmail ?? '').toLowerCase();
    if (!byHolder.has(key)) byHolder.set(key, []);
    byHolder.get(key).push(t.id);
  }

  await publish(
    [...byHolder.values()].map((ticketIds) => ({
      source: 'bilheteria.avisos',
      type: 'LembreteEvento',
      detail: { eventId: event.id, ticketIds: ticketIds.slice(0, 20) },
    })),
  );

  await ddb.send(
    new UpdateCommand({
      TableName: table(),
      Key: keys.event(event.id),
      UpdateExpression: 'SET #r = :now',
      ExpressionAttributeNames: { '#r': 'reminderSentAt' },
      ExpressionAttributeValues: { ':now': new Date().toISOString() },
    }),
  );
  log.info('lembretes_publicados', { eventId: event.id, participantes: byHolder.size });
  return { participantes: byHolder.size };
}
