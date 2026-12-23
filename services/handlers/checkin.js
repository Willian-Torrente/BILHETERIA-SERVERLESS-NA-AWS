// Check-in na portaria: confere a assinatura do QR e marca o ingresso como usado, uma vez só.
import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, table, keys, get, cancellationCodes } from '../lib/db.js';
import { router, json, HttpError, requireGroup } from '../lib/http.js';
import { text } from '../lib/validate.js';
import { verifyTicket } from '../lib/ticket-code.js';
import { getSecrets } from '../lib/secrets.js';
import { formatDateTime } from '../lib/format.js';
import { log } from '../lib/log.js';

const opensHoursBefore = () => Number(process.env.CHECKIN_OPENS_HOURS || 3);

async function checkin(req) {
  const user = requireGroup(req, 'portaria', 'organizadores');
  const code = text(req.body.code, 'code', { max: 64 });
  const { ticketSigningKey } = await getSecrets();

  const ticketId = verifyTicket(code, ticketSigningKey);
  if (!ticketId) return json(400, { resultado: 'INVALIDO', erro: 'QR inválido ou adulterado' });

  const ticket = await get(keys.ticket(ticketId));
  if (!ticket) return json(404, { resultado: 'INVALIDO', erro: 'Ingresso não encontrado' });

  const event = await get(keys.event(ticket.eventId));
  if (!event) return json(404, { resultado: 'INVALIDO', erro: 'Evento não encontrado' });
  if (!user.groups.includes('portaria') && event.organizerId !== user.sub) {
    throw new HttpError(403, 'Este ingresso é de um evento de outro organizador');
  }

  const now = new Date();
  const opens = new Date(new Date(event.startsAt).getTime() - opensHoursBefore() * 3600 * 1000);
  if (event.status !== 'PUBLICADO' || now < opens || now > new Date(event.endsAt)) {
    return json(409, {
      resultado: 'FORA_DO_HORARIO',
      erro: `Check-in de "${event.title}" abre ${formatDateTime(opens.toISOString())}`,
    });
  }
  if (ticket.status === 'CANCELADO') return json(409, { resultado: 'CANCELADO', erro: 'Ingresso cancelado' });

  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: table(),
              Key: keys.ticket(ticketId),
              UpdateExpression: 'SET #st = :usado, #at = :now, #by = :sub',
              ConditionExpression: '#st = :valido',
              ExpressionAttributeNames: { '#st': 'status', '#at': 'checkedInAt', '#by': 'checkedInBy' },
              ExpressionAttributeValues: {
                ':usado': 'USADO',
                ':valido': 'VALIDO',
                ':now': now.toISOString(),
                ':sub': user.sub,
              },
            },
          },
          {
            Update: {
              TableName: table(),
              Key: keys.event(ticket.eventId),
              UpdateExpression: 'ADD #c :one',
              ExpressionAttributeNames: { '#c': 'checkins' },
              ExpressionAttributeValues: { ':one': 1 },
            },
          },
        ],
      }),
    );
  } catch (err) {
    if (cancellationCodes(err)?.[0] === 'ConditionalCheckFailed') {
      const current = await get(keys.ticket(ticketId));
      log.warn('checkin_repetido', { ticketId, eventId: ticket.eventId });
      return json(409, {
        resultado: 'JA_UTILIZADO',
        erro: current?.checkedInAt
          ? `Ingresso já utilizado (${formatDateTime(current.checkedInAt)})`
          : 'Ingresso já utilizado',
        holderName: current?.holderName,
      });
    }
    throw err;
  }

  log.info('checkin_ok', { ticketId, eventId: ticket.eventId });
  return json(200, {
    resultado: 'OK',
    holderName: ticket.holderName,
    optionName: ticket.optionName,
    eventTitle: event.title,
    exigirDocumento: Boolean(ticket.halfPrice),
  });
}

export const handler = router({
  'POST /api/checkin': checkin,
});
