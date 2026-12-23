// Consome a fila de pagamentos (SQS) e destrava o fluxo do pedido no Step Functions.
// Idempotente: a mesma mensagem pode chegar mais de uma vez sem duplicar nada.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient, SendTaskSuccessCommand, SendTaskFailureCommand } from '@aws-sdk/client-sfn';
import { ddb, table, keys, get, isConditionalFailure } from '../lib/db.js';
import { log } from '../lib/log.js';

const sfn = new SFNClient({});
const TOKEN_GONE = ['TaskTimedOut', 'InvalidToken', 'TaskDoesNotExist'];

async function flagRefund(order, message) {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.order(order.id),
        UpdateExpression:
          'SET #rs = :pend, #first = if_not_exists(#first, :pid), #all = list_append(if_not_exists(#all, :empty), :new), #upd = :now',
        ConditionExpression:
          'attribute_exists(pk) AND (attribute_not_exists(#first) OR #first <> :pid) AND (attribute_not_exists(#all) OR NOT contains(#all, :pid))',
        ExpressionAttributeNames: {
          '#rs': 'refundStatus',
          '#first': 'refundPaymentId',
          '#all': 'refundPaymentIds',
          '#upd': 'updatedAt',
        },
        ExpressionAttributeValues: {
          ':pend': 'PENDENTE',
          ':pid': message.paymentId,
          ':empty': [],
          ':new': [message.paymentId],
          ':now': new Date().toISOString(),
        },
      }),
    );
  } catch (err) {
    if (isConditionalFailure(err)) return false;
    throw err;
  }
  // Este texto alimenta um filtro de métrica e um alarme no CloudWatch: alguém precisa estornar.
  log.warn('pagamento_apos_expirar', { orderId: order.id, paymentId: message.paymentId });
  return true;
}

async function claimPayment(order, message) {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.order(order.id),
        UpdateExpression: 'SET #pid = :pid, #prov = :prov, #paid = :paid, #amount = :amount, #upd = :now',
        ConditionExpression: '#st = :reserved AND attribute_not_exists(#pid)',
        ExpressionAttributeNames: {
          '#pid': 'paymentId',
          '#prov': 'paymentProvider',
          '#paid': 'paidAt',
          '#amount': 'paidAmountCents',
          '#upd': 'updatedAt',
          '#st': 'status',
        },
        ExpressionAttributeValues: {
          ':pid': message.paymentId,
          ':prov': message.provider,
          ':paid': message.paidAt,
          ':amount': message.amountCents,
          ':now': new Date().toISOString(),
          ':reserved': 'RESERVADO',
        },
      }),
    );
    return { claimed: true };
  } catch (err) {
    if (!isConditionalFailure(err)) throw err;
    return { claimed: false, current: await get(keys.order(order.id), { consistentRead: true }) };
  }
}

export async function processPayment(message) {
  const order = await get(keys.order(message.orderId));
  if (!order) {
    log.warn('pagamento_sem_pedido', { orderId: message.orderId, paymentId: message.paymentId });
    return 'IGNORADO';
  }
  if (
    order.paymentId === message.paymentId ||
    order.refundPaymentId === message.paymentId ||
    order.refundPaymentIds?.includes(message.paymentId)
  ) {
    return 'DUPLICADO';
  }
  if (order.status !== 'RESERVADO') {
    // Pagou depois que a reserva expirou, ou pagou duas vezes: o dinheiro precisa voltar.
    if (message.status === 'approved') {
      await flagRefund(order, message);
      return 'ESTORNO';
    }
    return 'IGNORADO';
  }
  if (order.paymentId) {
    if (message.status === 'approved') {
      await flagRefund(order, message);
      return 'ESTORNO';
    }
    return 'IGNORADO';
  }
  if (!order.taskToken) {
    // O fluxo acabou de começar e ainda não registrou o token: a mensagem volta para a fila.
    throw new Error('Fluxo do pedido ainda sem token; nova tentativa em instantes');
  }

  if (message.status !== 'approved') {
    await sfn.send(
      new SendTaskFailureCommand({
        taskToken: order.taskToken,
        error: 'PagamentoRecusado',
        cause: `Pagamento ${message.paymentId} recusado`,
      }),
    );
    return 'RECUSADO';
  }

  const confirmedWakeupSettlement = message.provider === 'wakeup' && message.settled === true;
  if (message.amountCents !== order.totalCents && !confirmedWakeupSettlement) {
    await flagRefund(order, message);
    try {
      await sfn.send(
        new SendTaskFailureCommand({
          taskToken: order.taskToken,
          error: 'ValorDivergente',
          cause: JSON.stringify({ paymentId: message.paymentId, esperado: order.totalCents, recebido: message.amountCents }),
        }),
      );
    } catch (err) {
      if (TOKEN_GONE.includes(err.name)) return 'ESTORNO';
      throw err;
    }
    return 'DIVERGENTE';
  }

  const claim = await claimPayment(order, message);
  if (!claim.claimed) {
    const current = claim.current;
    if (!current) return 'IGNORADO';
    if (
      current.paymentId === message.paymentId ||
      current.refundPaymentId === message.paymentId ||
      current.refundPaymentIds?.includes(message.paymentId)
    ) {
      return 'DUPLICADO';
    }
    await flagRefund(current, message);
    return 'ESTORNO';
  }

  try {
    await sfn.send(
      new SendTaskSuccessCommand({
        taskToken: order.taskToken,
        output: JSON.stringify({
          paymentId: message.paymentId,
          amountCents: message.amountCents,
          paidAt: message.paidAt,
          provider: message.provider,
        }),
      }),
    );
    return 'CONFIRMADO';
  } catch (err) {
    if (TOKEN_GONE.includes(err.name)) {
      if (message.status === 'approved') await flagRefund(order, message);
      return 'ESTORNO';
    }
    throw err;
  }
}

export async function handler(event) {
  const batchItemFailures = [];
  for (const record of event.Records ?? []) {
    try {
      const result = await processPayment(JSON.parse(record.body));
      log.info('pagamento_processado', { messageId: record.messageId, resultado: result });
    } catch (err) {
      log.error('pagamento_com_erro', { messageId: record.messageId, erro: err.message });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  // Só as mensagens com erro voltam para a fila; depois de 5 tentativas vão para a DLQ.
  return { batchItemFailures };
}
