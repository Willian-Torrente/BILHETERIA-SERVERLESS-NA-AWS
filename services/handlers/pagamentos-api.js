// Entrada dos pagamentos: webhook do gateway (público, assinado) e simulador para desenvolvimento.
// As duas rotas só validam e põem a mensagem na fila: responder rápido ao gateway e não perder nada.
import { randomUUID } from 'node:crypto';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, table, keys, get, isConditionalFailure } from '../lib/db.js';
import { router, json, HttpError, requireUser, rawBody } from '../lib/http.js';
import { text } from '../lib/validate.js';
import { getSecrets } from '../lib/secrets.js';
import { validSignature, parsePaymentMessage } from '../lib/webhook.js';
import { log } from '../lib/log.js';
import { getWakeupCredential, WakeupConfigurationError } from '../lib/wakeup-config.js';
import { parseWakeupWebhook } from '../lib/wakeup-webhook.js';

const sqs = new SQSClient({});

async function enqueue(message) {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: process.env.PAYMENTS_QUEUE_URL,
      MessageBody: JSON.stringify(message),
    }),
  );
}

async function webhook(req) {
  const raw = rawBody(req.event);
  const { webhookSecret } = await getSecrets();
  if (!validSignature(raw, req.headers['x-signature'], webhookSecret)) {
    log.warn('webhook_assinatura_invalida', { ip: req.event.requestContext?.http?.sourceIp });
    throw new HttpError(401, 'Assinatura inválida');
  }
  const message = parsePaymentMessage(raw);
  await enqueue(message);
  log.info('pagamento_recebido', { orderId: message.orderId, paymentId: message.paymentId, status: message.status });
  return json(200, { recebido: true });
}

async function wakeupWebhook(req) {
  const raw = rawBody(req.event);
  let credential;
  try {
    credential = await getWakeupCredential(req.params.organizerId);
  } catch (err) {
    if (err instanceof WakeupConfigurationError) throw new HttpError(503, 'Webhook Wakeup não configurado');
    throw err;
  }
  if (!validSignature(raw, req.headers['x-faturamento-signature'], credential.webhookSecret)) {
    log.warn('wakeup_webhook_assinatura_invalida', { ip: req.event.requestContext?.http?.sourceIp });
    throw new HttpError(401, 'Assinatura Wakeup inválida');
  }

  const incoming = parseWakeupWebhook(raw);
  const order = await get(keys.order(incoming.externalId), { consistentRead: true });
  if (!order || order.organizerId !== req.params.organizerId || order.paymentProvider !== 'wakeup') {
    throw new HttpError(404, 'Pedido Wakeup não encontrado');
  }

  const payment = {
    ...(order.payment ?? {}),
    ...incoming.boleto,
    provider: 'wakeup',
    ...(incoming.eventId ? { webhookEventId: incoming.eventId } : {}),
    receivedAt: new Date().toISOString(),
  };
  const now = new Date().toISOString();
  const protectSettled = !incoming.settled;
  try {
    await ddb.send(new UpdateCommand({
      TableName: table(),
      Key: keys.order(order.id),
      UpdateExpression: 'SET #payment = :payment, #upd = :now REMOVE #billing',
      ExpressionAttributeNames: {
        '#payment': 'payment',
        '#upd': 'updatedAt',
        '#billing': 'billing',
        ...(protectSettled ? { '#paymentStatus': 'status', '#orderStatus': 'status' } : {}),
      },
      ExpressionAttributeValues: {
        ':payment': payment,
        ':now': now,
        ...(protectSettled ? { ':liquidado': 'LIQUIDADO', ':emitido': 'EMITIDO' } : {}),
      },
      ConditionExpression: protectSettled
        ? 'attribute_exists(pk) AND #orderStatus <> :emitido AND (attribute_not_exists(#payment.#paymentStatus) OR #payment.#paymentStatus <> :liquidado)'
        : 'attribute_exists(pk)',
    }));
  } catch (err) {
    if (!isConditionalFailure(err)) throw err;
    // Uma notificação de emissão atrasada nunca deve rebaixar um boleto já liquidado.
    return json(200, { recebido: true, ignorado: true });
  }

  if (incoming.settled) {
    await enqueue({
      paymentId: `wakeup_${incoming.boleto.boletoId ?? incoming.boleto.nossoNumero ?? order.id}`,
      orderId: order.id,
      status: 'approved',
      amountCents: incoming.boleto.paidAmountCents ?? order.totalCents,
      paidAt: incoming.boleto.paidAt ?? now,
      provider: 'wakeup',
      settled: true,
    });
  }

  log.info('wakeup_webhook_recebido', {
    orderId: order.id,
    evento: incoming.eventName,
    eventId: incoming.eventId,
  });
  return json(200, { recebido: true });
}

// Simulador: faz o papel do gateway enquanto não há conta num gateway real.
// Só existe com PAYMENT_MODE=simulado; em produção a rota responde 404.
async function simulate(req) {
  if (process.env.PAYMENT_MODE !== 'simulado') throw new HttpError(404, 'Rota não encontrada');
  const user = requireUser(req);
  const orderId = text(req.body.orderId, 'orderId', { max: 20 });
  const order = await get(keys.order(orderId));
  if (!order || order.userId !== user.sub) throw new HttpError(404, 'Pedido não encontrado');
  if (order.status !== 'RESERVADO') throw new HttpError(409, 'Este pedido não está aguardando pagamento');
  const message = {
    paymentId: `sim_${randomUUID()}`,
    orderId,
    status: req.body.outcome === 'recusado' ? 'rejected' : 'approved',
    amountCents: order.totalCents,
    paidAt: new Date().toISOString(),
    provider: 'simulado',
  };
  await enqueue(message);
  log.info('pagamento_simulado', { orderId, paymentId: message.paymentId, status: message.status });
  return json(202, { pagamento: message });
}

export const handler = router({
  'POST /api/payments/webhook': webhook,
  'POST /api/payments/wakeup/webhook/{organizerId}': wakeupWebhook,
  'POST /api/payments/simulate': simulate,
});
