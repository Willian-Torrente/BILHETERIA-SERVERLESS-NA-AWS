// Certificado: depois do fim do evento, o Scheduler chama "gerar" e cada ingresso com check-in
// ganha um certificado com código de validação. O PDF é montado na hora em que é pedido.
import { TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, table, keys, get, queryAll, cancellationCodes } from '../lib/db.js';
import { router, json, HttpError } from '../lib/http.js';
import { newId } from '../lib/ids.js';
import { publish } from '../lib/bus.js';
import { certificatePdf } from '../lib/pdf.js';
import { log } from '../lib/log.js';

const siteUrl = () => process.env.SITE_URL ?? '';

async function generate(eventId) {
  const event = await get(keys.event(eventId));
  if (!event) return { emitidos: 0 };
  const tickets = await queryAll({
    IndexName: 'gsi1',
    KeyConditionExpression: 'gsi1pk = :p',
    ExpressionAttributeValues: { ':p': `EVENT#${eventId}#TICKETS` },
  });

  const issued = [];
  const now = new Date().toISOString();
  for (const ticket of tickets.filter((t) => t.status === 'USADO' && !t.certCode)) {
    const code = newId(16);
    const cert = {
      ...keys.cert(code),
      type: 'CERT',
      code,
      ticketId: ticket.id,
      eventId,
      eventTitle: event.title,
      eventStartsAt: event.startsAt,
      eventEndsAt: event.endsAt,
      workloadHours: event.workloadHours ?? 0,
      organizerName: event.organizerName,
      holderName: ticket.holderName,
      issuedAt: now,
    };
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: table(), Item: cert, ConditionExpression: 'attribute_not_exists(pk)' } },
            {
              Update: {
                TableName: table(),
                Key: keys.ticket(ticket.id),
                UpdateExpression: 'SET #cc = :code',
                ConditionExpression: 'attribute_not_exists(#cc) AND #st = :usado',
                ExpressionAttributeNames: { '#cc': 'certCode', '#st': 'status' },
                ExpressionAttributeValues: { ':code': code, ':usado': 'USADO' },
              },
            },
          ],
        }),
      );
      issued.push(code);
    } catch (err) {
      if (!cancellationCodes(err)) throw err;
      log.warn('certificado_ja_existia', { ticketId: ticket.id });
    }
  }

  await publish(
    issued.map((certCode) => ({ source: 'bilheteria.certificados', type: 'CertificadoEmitido', detail: { certCode } })),
  );
  await ddb.send(
    new UpdateCommand({
      TableName: table(),
      Key: keys.event(eventId),
      UpdateExpression: 'SET #c = :now',
      ExpressionAttributeNames: { '#c': 'certificatesIssuedAt' },
      ExpressionAttributeValues: { ':now': now },
    }),
  );
  log.info('certificados_emitidos', { eventId, quantidade: issued.length });
  return { emitidos: issued.length };
}

async function findCert(rawCode) {
  const code = String(rawCode ?? '').toUpperCase().trim();
  if (!/^[0-9A-Z]{16}$/.test(code)) throw new HttpError(404, 'Certificado não encontrado', { valido: false });
  const cert = await get(keys.cert(code));
  if (!cert) throw new HttpError(404, 'Certificado não encontrado', { valido: false });
  return cert;
}

const http = router({
  // Validação pública: qualquer pessoa com o código confere se o certificado é verdadeiro.
  'GET /api/certificates/{code}': async (req) => {
    const cert = await findCert(req.params.code);
    return json(200, {
      valido: true,
      certificado: {
        code: cert.code,
        holderName: cert.holderName,
        eventTitle: cert.eventTitle,
        eventStartsAt: cert.eventStartsAt,
        eventEndsAt: cert.eventEndsAt,
        workloadHours: cert.workloadHours,
        organizerName: cert.organizerName,
        issuedAt: cert.issuedAt,
      },
    });
  },
  'GET /api/certificates/{code}/pdf': async (req) => {
    const cert = await findCert(req.params.code);
    const pdf = certificatePdf(cert, `${siteUrl()}/#/certificado/${cert.code}`);
    return {
      statusCode: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `inline; filename="certificado-${cert.code}.pdf"`,
        'cache-control': 'private, max-age=300',
      },
      isBase64Encoded: true,
      body: pdf.toString('base64'),
    };
  },
});

export async function handler(event) {
  if (event?.requestContext?.http) return http(event);
  if (event?.action === 'gerar') return generate(event.eventId);
  throw new Error('Chamada não reconhecida');
}
