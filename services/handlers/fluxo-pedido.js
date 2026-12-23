// Tarefas chamadas pelo Step Functions no fluxo de cada pedido:
//   registrarToken  -> guarda o token de espera; o fluxo fica parado até o pagamento chegar
//   emitirIngressos -> pagamento confirmado: cria os ingressos com QR assinado
//   liberarReserva  -> prazo esgotado ou pagamento recusado: devolve as vagas
import { UpdateCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, table, keys, get, isConditionalFailure, cancellationCodes } from '../lib/db.js';
import { newId } from '../lib/ids.js';
import { signTicket } from '../lib/ticket-code.js';
import { getSecrets } from '../lib/secrets.js';
import { releaseReservation } from '../lib/orders.js';
import { log } from '../lib/log.js';

class FlowError extends Error {
  constructor(name, message) {
    super(message);
    this.name = name;
  }
}

async function registerToken({ orderId, taskToken }) {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.order(orderId),
        UpdateExpression: 'SET #tok = :t',
        ConditionExpression: '#st = :r',
        ExpressionAttributeNames: { '#tok': 'taskToken', '#st': 'status' },
        ExpressionAttributeValues: { ':t': taskToken, ':r': 'RESERVADO' },
      }),
    );
  } catch (err) {
    if (isConditionalFailure(err)) throw new FlowError('PedidoNaoReservado', `Pedido ${orderId} não está reservado`);
    throw err;
  }
  return { registrado: true };
}

async function issueTickets({ orderId, pagamento }) {
  const order = await get(keys.order(orderId));
  if (!order) throw new FlowError('PedidoNaoEncontrado', `Pedido ${orderId} não existe`);
  if (order.status === 'EMITIDO') return { orderId, eventId: order.eventId, ticketIds: order.ticketIds };
  if (order.status !== 'RESERVADO') throw new FlowError('PedidoNaoReservado', `Pedido em ${order.status}`);

  const event = await get(keys.event(order.eventId));
  const { ticketSigningKey } = await getSecrets();
  const now = new Date().toISOString();
  const tickets = [];
  for (const line of order.items) {
    for (let i = 0; i < line.qty; i++) {
      const id = newId(10);
      tickets.push({
        ...keys.ticket(id),
        type: 'TICKET',
        id,
        code: signTicket(id, ticketSigningKey),
        orderId,
        eventId: order.eventId,
        eventTitle: order.eventTitle,
        eventStartsAt: event?.startsAt ?? order.eventStartsAt,
        eventVenue: event?.venue,
        optionId: line.optionId,
        optionName: line.name,
        halfPrice: Boolean(line.halfPrice),
        holderName: order.buyerName,
        holderEmail: order.buyerEmail,
        userId: order.userId,
        status: 'VALIDO',
        createdAt: now,
        gsi1pk: `EVENT#${order.eventId}#TICKETS`,
        gsi1sk: `TICKET#${id}`,
        gsi2pk: `USER#${order.userId}`,
        gsi2sk: `TICKET#${now}#${id}`,
      });
    }
  }

  const transaction = [
    {
      Update: {
        TableName: table(),
        Key: keys.order(orderId),
        UpdateExpression:
          'SET #st = :emitido, #pid = :pid, #paid = :paidAt, #amount = :amount, #prov = :prov, #tids = :tids, #upd = :now REMOVE #tok, #billing',
        ConditionExpression: '#st = :r',
        ExpressionAttributeNames: {
          '#st': 'status',
          '#pid': 'paymentId',
          '#paid': 'paidAt',
          '#amount': 'paidAmountCents',
          '#prov': 'paymentProvider',
          '#tids': 'ticketIds',
          '#upd': 'updatedAt',
          '#tok': 'taskToken',
          '#billing': 'billing',
        },
        ExpressionAttributeValues: {
          ':emitido': 'EMITIDO',
          ':pid': pagamento?.paymentId ?? 'desconhecido',
          ':paidAt': pagamento?.paidAt ?? now,
          ':amount': pagamento?.amountCents ?? order.totalCents,
          ':prov': pagamento?.provider ?? 'gateway',
          ':tids': tickets.map((t) => t.id),
          ':now': now,
          ':r': 'RESERVADO',
        },
      },
    },
    ...tickets.map((t) => ({
      Put: { TableName: table(), Item: t, ConditionExpression: 'attribute_not_exists(pk)' },
    })),
  ];

  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: transaction }));
  } catch (err) {
    if (cancellationCodes(err)?.[0] === 'ConditionalCheckFailed') {
      const again = await get(keys.order(orderId));
      if (again?.status === 'EMITIDO') return { orderId, eventId: again.eventId, ticketIds: again.ticketIds };
    }
    throw err;
  }
  log.info('ingressos_emitidos', { orderId, quantidade: tickets.length });
  return { orderId, eventId: order.eventId, ticketIds: tickets.map((t) => t.id) };
}

const STATUS_BY_ERROR = {
  'States.Timeout': 'EXPIRADO',
  PagamentoRecusado: 'RECUSADO',
};

async function release({ orderId, erro }) {
  const order = await get(keys.order(orderId));
  if (!order || order.status !== 'RESERVADO') return { liberado: false, status: order?.status ?? 'INEXISTENTE' };
  const reason = erro?.Error ?? 'desconhecido';
  const status = STATUS_BY_ERROR[reason] ?? 'CANCELADO';
  const extra = {};
  if (reason === 'ValorDivergente') {
    extra.refundStatus = 'PENDENTE';
    try {
      const paymentId = JSON.parse(erro?.Cause ?? '{}')?.paymentId;
      if (typeof paymentId === 'string' && paymentId) extra.refundPaymentId = paymentId;
    } catch {
      // O worker normalmente grava o identificador antes de sinalizar o erro ao Step Functions.
    }
  }
  if (reason === 'States.Timeout' && order.paymentId) {
    // Um callback pode ter sido aceito na fila e o worker cair antes de destravar o fluxo.
    // Ao expirar a reserva, o pagamento já reivindicado precisa ir para conciliação/estorno.
    extra.refundStatus = 'PENDENTE';
    extra.refundPaymentId = order.paymentId;
  }
  const released = await releaseReservation(order, status, extra);
  log.info('reserva_liberada', { orderId, status, motivo: reason, liberado: released });
  return { liberado: released, status };
}

export async function handler(input) {
  switch (input?.action) {
    case 'registrarToken':
      return registerToken(input);
    case 'emitirIngressos':
      return issueTickets(input);
    case 'liberarReserva':
      return release(input);
    default:
      throw new FlowError('AcaoDesconhecida', `Ação desconhecida: ${input?.action}`);
  }
}
