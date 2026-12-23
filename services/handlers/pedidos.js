// Compra: reserva sem overbooking, consulta de pedidos e "meus ingressos".
import { TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import {
  ddb,
  table,
  keys,
  get,
  queryAll,
  batchGet,
  sleep,
  epochSeconds,
  cancellationCodes,
  isConditionalFailure,
} from '../lib/db.js';
import { router, json, HttpError, requireUser } from '../lib/http.js';
import { text, email, orderItems, billingCustomer } from '../lib/validate.js';
import { newId } from '../lib/ids.js';
import { loadEvent } from '../lib/catalog.js';
import { releaseReservation, publicOrder, publicTicket } from '../lib/orders.js';
import { log } from '../lib/log.js';
import { getWakeupCredential, WakeupConfigurationError } from '../lib/wakeup-config.js';
import {
  consultarBoleto,
  baixarPdfBoleto,
  dataVencimentoAposDias,
  emitirBoleto,
  normalizarBoleto,
  WakeupApiError,
} from '../lib/wakeup-api.js';

const sfn = new SFNClient({});
const sqs = new SQSClient({});
const reservationMinutes = () => Number(process.env.RESERVATION_MINUTES || 15);

/** Inicia o fluxo do pedido no Step Functions. Nome da execução = id do pedido (idempotente). */
async function startFlow(orderId) {
  try {
    await sfn.send(
      new StartExecutionCommand({
        stateMachineArn: process.env.STATE_MACHINE_ARN,
        name: orderId,
        input: JSON.stringify({ orderId }),
      }),
    );
  } catch (err) {
    if (err.name !== 'ExecutionAlreadyExists') throw err;
  }
}

/** Transação com nova tentativa e espera crescente quando duas compras disputam o mesmo item. */
async function transactWithRetry(items) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ddb.send(new TransactWriteCommand({ TransactItems: items }));
    } catch (err) {
      const codes = cancellationCodes(err) ?? [];
      const retryable =
        err.name === 'TransactionInProgressException' ||
        (codes.length > 0 &&
          !codes.includes('ConditionalCheckFailed') &&
          codes.some((c) => c === 'TransactionConflict' || c === 'ThrottlingError'));
      if (!retryable || attempt >= 4) throw err;
      await sleep(25 * 2 ** attempt + Math.random() * 25);
    }
  }
}

function paymentMessage(order, boleto, paidAmountCents = boleto.paidAmountCents ?? boleto.amountCents ?? order.totalCents) {
  return {
    paymentId: `wakeup_${boleto.boletoId ?? boleto.nossoNumero ?? order.id}`,
    orderId: order.id,
    status: 'approved',
    amountCents: paidAmountCents,
    paidAt: boleto.paidAt ?? new Date().toISOString(),
    provider: 'wakeup',
    settled: true,
  };
}

async function storeWakeupBoleto(order, boleto, status, { removeBilling = false } = {}) {
  const payment = { provider: 'wakeup', status, ...boleto };
  const now = new Date().toISOString();
  const remove = removeBilling ? ' REMOVE #billing' : '';
  const protectExistingBoleto = status !== 'LIQUIDADO';
  try {
    await ddb.send(new UpdateCommand({
      TableName: table(),
      Key: keys.order(order.id),
      UpdateExpression: `SET #payment = :payment, #checked = :now, #upd = :now${remove}`,
      ExpressionAttributeNames: {
        '#payment': 'payment',
        '#checked': 'wakeupCheckedAt',
        '#upd': 'updatedAt',
        ...(protectExistingBoleto ? { '#payStatus': 'status', '#boletoId': 'boletoId' } : {}),
        ...(removeBilling ? { '#billing': 'billing' } : {}),
      },
      ExpressionAttributeValues: {
        ':payment': payment,
        ':now': now,
        ...(protectExistingBoleto ? { ':liquidado': 'LIQUIDADO', ':uncertain': 'EMISSAO_INCERTA' } : {}),
      },
      ConditionExpression:
        `attribute_exists(pk)${protectExistingBoleto ? ' AND (attribute_not_exists(#payment.#payStatus) OR #payment.#payStatus <> :liquidado) AND (attribute_not_exists(#payment.#boletoId) OR #payment.#payStatus = :uncertain)' : ''}`,
    }));
  } catch (err) {
    if (!isConditionalFailure(err)) throw err;
    const current = await get(keys.order(order.id), { consistentRead: true });
    if (!current) throw err;
    return current;
  }
  return { ...order, payment, wakeupCheckedAt: now };
}

async function enqueueSettledPayment(order, boleto) {
  if (boleto.status !== 'LIQUIDADO') return;
  await sqs.send(new SendMessageCommand({
    QueueUrl: process.env.PAYMENTS_QUEUE_URL,
    MessageBody: JSON.stringify(paymentMessage(order, boleto)),
  }));
}

async function emitWakeupBoleto(order) {
  let credential;
  try {
    credential = await getWakeupCredential(order.organizerId);
  } catch (err) {
    if (err instanceof WakeupConfigurationError) throw new HttpError(503, 'A cobrança deste organizador ainda não está configurada.');
    throw err;
  }

  try {
    const result = await emitirBoleto({
      token: credential.apiToken,
      externalId: order.id,
      valueCents: order.totalCents,
      dueDate: order.paymentDueDate,
      customer: order.billing,
    });
    if (result.processing) {
      await storeWakeupBoleto(order, { externalId: order.id }, 'EMISSAO_PENDENTE');
      return;
    }

    const boleto = normalizarBoleto(result.boleto);
    const updated = await storeWakeupBoleto(order, boleto, boleto.status ?? 'PENDENTE', { removeBilling: true });
    await enqueueSettledPayment(updated, boleto);
  } catch (err) {
    if (err instanceof WakeupApiError && err.retryable) {
      await storeWakeupBoleto(order, { externalId: order.id }, 'EMISSAO_INCERTA');
      return;
    }
    if (err instanceof WakeupApiError) {
      await releaseReservation(order, 'RECUSADO', { paymentError: `WAKEUP_${err.status || 'ERRO'}` });
      throw new HttpError(422, 'A Wakeup não conseguiu emitir o boleto. Confira os dados de cobrança e tente novamente.');
    }
    throw err;
  }
}

async function syncWakeupBoleto(order) {
  if (order.paymentProvider !== 'wakeup' || order.status !== 'RESERVADO') return order;
  const lastCheck = Date.parse(order.wakeupCheckedAt ?? '1970-01-01T00:00:00.000Z');
  if (Date.now() - lastCheck < 15_000) return order;

  const now = new Date();
  const cutoff = new Date(now.getTime() - 15_000).toISOString();
  try {
    await ddb.send(new UpdateCommand({
      TableName: table(),
      Key: keys.order(order.id),
      UpdateExpression: 'SET #checked = :now',
      ConditionExpression: 'attribute_exists(pk) AND #st = :reserved AND (attribute_not_exists(#checked) OR #checked < :cutoff)',
      ExpressionAttributeNames: { '#checked': 'wakeupCheckedAt', '#st': 'status' },
      ExpressionAttributeValues: { ':now': now.toISOString(), ':cutoff': cutoff, ':reserved': 'RESERVADO' },
    }));
  } catch (err) {
    if (isConditionalFailure(err)) return order;
    throw err;
  }

  let providerBoleto;
  try {
    const credential = await getWakeupCredential(order.organizerId);
    providerBoleto = await consultarBoleto({ token: credential.apiToken, identifier: order.id });
  } catch (err) {
    log.warn('wakeup_consulta_falhou', { orderId: order.id, status: err.status ?? 0 });
    return { ...order, wakeupCheckedAt: now.toISOString() };
  }
  if (!providerBoleto) {
    if (order.payment?.status === 'EMISSAO_PENDENTE' && order.billing) {
      await emitWakeupBoleto(order);
      return (await get(keys.order(order.id))) ?? order;
    }
    return { ...order, wakeupCheckedAt: now.toISOString() };
  }

  const boleto = normalizarBoleto(providerBoleto);
  const updated = await storeWakeupBoleto(order, boleto, boleto.status ?? 'PENDENTE', { removeBilling: true });
  await enqueueSettledPayment(updated, boleto);
  return updated;
}

async function replay(orderId, user) {
  let order = await get(keys.order(orderId));
  if (!order || order.userId !== user.sub) throw new HttpError(409, 'Chave de idempotência já usada');
  if (
    order.paymentProvider === 'wakeup' &&
    order.status === 'RESERVADO' &&
    order.payment?.status === 'EMISSAO_INCERTA' &&
    Date.now() - Date.parse(order.wakeupCheckedAt ?? '1970-01-01T00:00:00.000Z') >= 15_000
  ) {
    await emitWakeupBoleto(order);
    order = (await get(keys.order(orderId))) ?? order;
  }
  if (order.status === 'RESERVADO') await startFlow(order.id);
  return json(200, { pedido: publicOrder(order), repetido: true });
}

async function createOrder(req) {
  const user = requireUser(req);
  const idemKey = req.headers['idempotency-key'];
  if (!idemKey || !/^[A-Za-z0-9_-]{8,64}$/.test(idemKey)) {
    throw new HttpError(400, 'Envie o cabeçalho Idempotency-Key (8 a 64 letras, números, - ou _)');
  }
  const body = req.body;
  const eventId = text(body.eventId, 'eventId', { max: 20 });
  const items = orderItems(body.items);

  // Mesmo clique enviado de novo (rede instável, botão apertado duas vezes): devolve o mesmo pedido.
  const previous = await get(keys.idempotency(user.sub, idemKey));
  if (previous) return replay(previous.orderId, user);

  const data = await loadEvent(eventId);
  if (!data || data.event.status !== 'PUBLICADO') throw new HttpError(404, 'Evento não encontrado');
  if (new Date(data.event.startsAt) <= new Date()) throw new HttpError(409, 'As vendas deste evento já encerraram');

  const lines = items.map((item) => {
    const option = data.options.find((o) => o.id === item.optionId);
    if (!option) throw new HttpError(400, 'Opção de ingresso não encontrada');
    if (item.qty > option.maxPerOrder) {
      throw new HttpError(400, `No máximo ${option.maxPerOrder} por pedido em "${option.name}"`);
    }
    return {
      optionId: option.id,
      name: option.name,
      qty: item.qty,
      priceCents: option.priceCents,
      halfPrice: Boolean(option.halfPrice),
    };
  });

  const totalCents = lines.reduce((sum, line) => sum + line.qty * line.priceCents, 0);
  if (totalCents > 0 && process.env.PAYMENT_MODE === 'indisponivel') {
    throw new HttpError(503, 'A cobrança online ainda não foi configurada. Tente novamente quando o pagamento estiver disponível.');
  }

  let billing;
  let paymentDueDate;
  if (totalCents > 0 && process.env.PAYMENT_MODE === 'gateway') {
    billing = billingCustomer(body.cliente, { name: user.name, email: user.email });
    try {
      const credential = await getWakeupCredential(data.event.organizerId);
      paymentDueDate = dataVencimentoAposDias(credential.dueDays);
    } catch (err) {
      if (err instanceof WakeupConfigurationError || err instanceof WakeupApiError) {
        throw new HttpError(503, 'A cobrança Wakeup deste organizador ainda não está configurada.');
      }
      throw err;
    }
  }

  const now = new Date();
  const orderId = newId(12);
  const order = {
    ...keys.order(orderId),
    type: 'ORDER',
    id: orderId,
    eventId,
    organizerId: data.event.organizerId,
    eventTitle: data.event.title,
    eventStartsAt: data.event.startsAt,
    userId: user.sub,
    buyerName: user.name,
    buyerEmail: user.email,
    items: lines,
    totalCents,
    ...(billing ? { billing, paymentProvider: 'wakeup', paymentDueDate } : {}),
    status: 'RESERVADO',
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + reservationMinutes() * 60_000).toISOString(),
    gsi2pk: `USER#${user.sub}`,
    gsi2sk: `ORDER#${now.toISOString()}`,
  };

  // Tudo ou nada: grava a chave de idempotência, baixa as vagas de cada opção (só se houver vaga)
  // e cria o pedido. Duas pessoas disputando a última vaga: uma ganha, a outra recebe "esgotado".
  const transaction = [
    {
      Put: {
        TableName: table(),
        Item: { ...keys.idempotency(user.sub, idemKey), orderId, ttl: epochSeconds(now) + 24 * 3600 },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
    {
      ConditionCheck: {
        TableName: table(),
        Key: keys.event(eventId),
        ConditionExpression: '#st = :published',
        ExpressionAttributeNames: { '#st': 'status' },
        ExpressionAttributeValues: { ':published': 'PUBLICADO' },
      },
    },
    ...lines.map((line) => ({
      Update: {
        TableName: table(),
        Key: keys.option(eventId, line.optionId),
        UpdateExpression: 'SET #avail = #avail - :q',
        ConditionExpression: 'attribute_exists(pk) AND #avail >= :q',
        ExpressionAttributeNames: { '#avail': 'available' },
        ExpressionAttributeValues: { ':q': line.qty },
      },
    })),
    { Put: { TableName: table(), Item: order, ConditionExpression: 'attribute_not_exists(pk)' } },
  ];

  try {
    await transactWithRetry(transaction);
  } catch (err) {
    const codes = cancellationCodes(err);
    if (codes?.[0] === 'ConditionalCheckFailed') {
      const again = await get(keys.idempotency(user.sub, idemKey));
      if (again) return replay(again.orderId, user);
    }
    if (codes?.[1] === 'ConditionalCheckFailed') {
      throw new HttpError(409, 'O evento foi alterado ou cancelado durante a reserva. Atualize a página e tente novamente.');
    }
    const soldOut = codes?.findIndex((c, i) => i >= 2 && i <= lines.length + 1 && c === 'ConditionalCheckFailed') ?? -1;
    if (soldOut >= 2) {
      const line = lines[soldOut - 2];
      throw new HttpError(409, `Esgotado: "${line.name}" não tem mais ${line.qty > 1 ? `${line.qty} vagas` : 'vagas'}`, {
        motivo: 'ESGOTADO',
        optionId: line.optionId,
      });
    }
    if (codes) throw new HttpError(409, 'Muita gente comprando agora. Tente de novo em instantes.', { motivo: 'CONCORRENCIA' });
    throw err;
  }

  try {
    await startFlow(orderId);
  } catch (err) {
    log.error('fluxo_nao_iniciado', { orderId, erro: err.message });
    await releaseReservation(order, 'CANCELADO');
    throw new HttpError(503, 'Não foi possível concluir a reserva. Tente de novo.');
  }

  if (order.paymentProvider === 'wakeup') await emitWakeupBoleto(order);

  // Evento gratuito (aula aberta, palestra): não há o que pagar. O pedido entra na mesma fila de
  // pagamentos como "aprovado, R$ 0", e o resto do fluxo (emissão, e-mail) é igual.
  if (order.totalCents === 0) {
    try {
      await sqs.send(
        new SendMessageCommand({
          QueueUrl: process.env.PAYMENTS_QUEUE_URL,
          MessageBody: JSON.stringify({
            paymentId: `gratuito_${orderId}`,
            orderId,
            status: 'approved',
            amountCents: 0,
            paidAt: now.toISOString(),
            provider: 'gratuito',
          }),
        }),
      );
    } catch (err) {
      // Sem a mensagem, a reserva só expira e as vagas voltam: nada fica preso.
      log.error('pedido_gratuito_nao_enfileirado', { orderId, erro: err.message });
    }
  }

  log.info('pedido_reservado', { orderId, eventId, ingressos: lines.reduce((s, l) => s + l.qty, 0) });
  const created = (await get(keys.order(orderId))) ?? order;
  return json(201, { pedido: publicOrder(created) });
}

async function getOrder(req) {
  const user = requireUser(req);
  let order = await get(keys.order(text(req.params.id, 'id', { max: 20 })));
  if (!order || order.userId !== user.sub) throw new HttpError(404, 'Pedido não encontrado');
  if (order.paymentProvider === 'wakeup' && order.status === 'RESERVADO') {
    if (
      order.payment?.status === 'EMISSAO_INCERTA' &&
      Date.now() - Date.parse(order.wakeupCheckedAt ?? '1970-01-01T00:00:00.000Z') >= 15_000
    ) await emitWakeupBoleto(order);
    else order = await syncWakeupBoleto(order);
    order = (await get(keys.order(order.id))) ?? order;
  }
  let tickets = [];
  if (order.ticketIds?.length) {
    tickets = (await batchGet(order.ticketIds.map(keys.ticket))).map(publicTicket);
  }
  return json(200, { pedido: publicOrder(order), ingressos: tickets });
}

async function downloadBoletoPdf(req) {
  const user = requireUser(req);
  const orderId = text(req.params.id, 'id', { max: 20 });
  const order = await get(keys.order(orderId));
  if (!order || order.userId !== user.sub) throw new HttpError(404, 'Pedido não encontrado');
  if (order.paymentProvider !== 'wakeup' || !(order.payment?.boletoId || order.payment?.nossoNumero)) {
    throw new HttpError(404, 'PDF do boleto não disponível');
  }

  let credential;
  try {
    credential = await getWakeupCredential(order.organizerId);
  } catch (err) {
    if (err instanceof WakeupConfigurationError) throw new HttpError(503, 'Integração Wakeup não configurada');
    throw err;
  }
  try {
    const pdf = await baixarPdfBoleto({
      token: credential.apiToken,
      identifier: order.payment.boletoId ?? order.payment.nossoNumero,
    });
    return {
      statusCode: 200,
      isBase64Encoded: true,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="boleto-${order.id}.pdf"`,
        'cache-control': 'private, no-store',
      },
      body: pdf.toString('base64'),
    };
  } catch (err) {
    if (err instanceof WakeupApiError && err.status === 404) throw new HttpError(404, 'PDF do boleto não encontrado');
    if (err instanceof WakeupApiError) throw new HttpError(502, 'A Wakeup não conseguiu baixar o PDF do boleto');
    throw err;
  }
}

async function listByUser(user, prefix) {
  return queryAll({
    IndexName: 'gsi2',
    KeyConditionExpression: 'gsi2pk = :p AND begins_with(gsi2sk, :prefix)',
    ExpressionAttributeValues: { ':p': `USER#${user.sub}`, ':prefix': prefix },
    ScanIndexForward: false,
  });
}

async function myOrders(req) {
  const user = requireUser(req);
  return json(200, { pedidos: (await listByUser(user, 'ORDER#')).map(publicOrder) });
}

async function myTickets(req) {
  const user = requireUser(req);
  return json(200, { ingressos: (await listByUser(user, 'TICKET#')).map(publicTicket) });
}

/** Nomear o ingresso: quem compra para outra pessoa informa nome e e-mail de quem vai usar. */
async function renameTicket(req) {
  const user = requireUser(req);
  const ticketId = text(req.params.id, 'id', { max: 20 });
  const holderName = text(req.body.holderName, 'holderName', { min: 3, max: 120 });
  const holderEmail = email(req.body.holderEmail, 'holderEmail');
  try {
    const result = await ddb.send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.ticket(ticketId),
        UpdateExpression: 'SET #hn = :hn, #he = :he, #upd = :upd',
        ConditionExpression: '#uid = :sub AND #st = :valido',
        ExpressionAttributeNames: {
          '#hn': 'holderName',
          '#he': 'holderEmail',
          '#upd': 'updatedAt',
          '#uid': 'userId',
          '#st': 'status',
        },
        ExpressionAttributeValues: {
          ':hn': holderName,
          ':he': holderEmail,
          ':upd': new Date().toISOString(),
          ':sub': user.sub,
          ':valido': 'VALIDO',
        },
        ReturnValues: 'ALL_NEW',
      }),
    );
    return json(200, { ingresso: publicTicket(result.Attributes) });
  } catch (err) {
    if (isConditionalFailure(err)) throw new HttpError(409, 'Só dá para alterar ingresso seu que ainda não foi usado');
    throw err;
  }
}

export const handler = router({
  'POST /api/orders': createOrder,
  'GET /api/orders/{id}': getOrder,
  'GET /api/orders/{id}/boleto.pdf': downloadBoletoPdf,
  'GET /api/me/orders': myOrders,
  'GET /api/me/tickets': myTickets,
  'PUT /api/me/tickets/{id}': renameTicket,
});
