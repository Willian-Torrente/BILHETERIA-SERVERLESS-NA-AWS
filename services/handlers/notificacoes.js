// Envia os e-mails (SES). Lê a fila de notificações, que recebe do EventBridge:
//   PedidoEmitido      -> ingressos do pedido para quem comprou
//   LembreteEvento     -> lembrete do evento para cada participante
//   CertificadoEmitido -> link do certificado
import { randomUUID } from 'node:crypto';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { ddb, table, keys, get, batchGet, epochSeconds, isConditionalFailure } from '../lib/db.js';
import { orderEmail, reminderEmail, certificateEmail } from '../lib/emails.js';
import { log } from '../lib/log.js';

const ses = new SESv2Client({});
const siteUrl = () => process.env.SITE_URL ?? '';

async function send(mail) {
  if (!mail.to) return;
  if (process.env.EMAIL_MODE === 'log') {
    // Modo de desenvolvimento sem SES configurado: registra o assunto, não o destinatário.
    log.info('email_simulado', { assunto: mail.subject });
    return;
  }
  await ses.send(
    new SendEmailCommand({
      FromEmailAddress: process.env.SENDER_EMAIL,
      Destination: { ToAddresses: [mail.to] },
      Content: {
        Simple: {
          Subject: { Data: mail.subject, Charset: 'UTF-8' },
          Body: { Text: { Data: mail.text, Charset: 'UTF-8' }, Html: { Data: mail.html, Charset: 'UTF-8' } },
        },
      },
    }),
  );
}

async function buildEmails(type, detail) {
  if (type === 'PedidoEmitido') {
    const order = await get(keys.order(detail.orderId));
    if (!order?.ticketIds?.length) return [];
    const tickets = await batchGet(order.ticketIds.map(keys.ticket));
    return [orderEmail({ order, tickets, siteUrl: siteUrl() })];
  }
  if (type === 'LembreteEvento') {
    const event = await get(keys.event(detail.eventId));
    const tickets = (await batchGet((detail.ticketIds ?? []).map(keys.ticket))).filter((t) => t.status === 'VALIDO');
    if (!event || tickets.length === 0) return [];
    return [reminderEmail({ event, tickets, siteUrl: siteUrl() })];
  }
  if (type === 'CertificadoEmitido') {
    const cert = await get(keys.cert(detail.certCode));
    const ticket = cert && (await get(keys.ticket(cert.ticketId)));
    if (!cert || !ticket) return [];
    return [certificateEmail({ cert, to: ticket.holderEmail, siteUrl: siteUrl() })];
  }
  log.warn('notificacao_desconhecida', { tipo: type });
  return [];
}

async function handleMessage(ebEvent) {
  const type = ebEvent['detail-type'];
  const detail = ebEvent.detail ?? {};
  const ticketIds = Array.isArray(detail.ticketIds) ? [...detail.ticketIds].sort() : [];
  const identity =
    type === 'PedidoEmitido' && detail.orderId
      ? `${type}#${detail.orderId}`
      : type === 'CertificadoEmitido' && detail.certCode
        ? `${type}#${detail.certCode}`
        : type === 'LembreteEvento' && detail.eventId
          ? `${type}#${detail.eventId}#${ticketIds.join(',')}`
          : ebEvent.id;
  const marker = keys.notification(identity);
  const now = epochSeconds();
  const claim = randomUUID();
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: table(),
        Key: marker,
        UpdateExpression: 'SET #type = :type, #kind = :kind, #status = :processing, #claim = :claim, #lease = :lease, #ttl = :ttl',
        ConditionExpression: 'attribute_not_exists(pk) OR (#status = :processing AND #lease <= :now)',
        ExpressionAttributeNames: {
          '#type': 'type',
          '#kind': 'kind',
          '#status': 'status',
          '#claim': 'claimToken',
          '#lease': 'leaseUntil',
          '#ttl': 'ttl',
        },
        ExpressionAttributeValues: {
          ':type': 'NOTIF',
          ':kind': type,
          ':processing': 'PROCESSING',
          ':claim': claim,
          ':lease': now + 120,
          ':now': now,
          ':ttl': now + 7 * 24 * 3600,
        },
      }),
    );
  } catch (err) {
    if (isConditionalFailure(err)) return 'DUPLICADO';
    throw err;
  }

  const emails = await buildEmails(type, detail);
  for (const mail of emails) await send(mail);
  await ddb.send(
    new UpdateCommand({
      TableName: table(),
      Key: marker,
      UpdateExpression: 'SET #status = :sent REMOVE #claim, #lease',
      ConditionExpression: '#status = :processing AND #claim = :claim',
      ExpressionAttributeNames: { '#status': 'status', '#claim': 'claimToken', '#lease': 'leaseUntil' },
      ExpressionAttributeValues: { ':sent': 'SENT', ':processing': 'PROCESSING', ':claim': claim },
    }),
  );
  return emails.length ? 'ENVIADO' : 'NADA_A_ENVIAR';
}

export async function handler(event) {
  const batchItemFailures = [];
  for (const record of event.Records ?? []) {
    try {
      const ebEvent = JSON.parse(record.body);
      const result = await handleMessage(ebEvent);
      log.info('notificacao', { tipo: ebEvent['detail-type'], resultado: result });
    } catch (err) {
      log.error('notificacao_com_erro', { messageId: record.messageId, erro: err.message, tipo: err.name });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}
