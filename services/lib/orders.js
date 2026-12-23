import { TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, table, keys, epochSeconds, cancellationCodes } from './db.js';

const NINETY_DAYS = 90 * 24 * 3600;

/**
 * Encerra um pedido RESERVADO e devolve as vagas, numa transação só.
 * Se o pedido já saiu de RESERVADO (pago, expirado...), não faz nada e devolve false.
 */
export async function releaseReservation(order, newStatus, extra = {}) {
  const now = new Date();
  const names = { '#st': 'status', '#upd': 'updatedAt', '#ttl': 'ttl', '#tok': 'taskToken', '#billing': 'billing' };
  const values = {
    ':ns': newStatus,
    ':r': 'RESERVADO',
    ':now': now.toISOString(),
    ':ttl': epochSeconds(now) + NINETY_DAYS,
  };
  let set = 'SET #st = :ns, #upd = :now, #ttl = :ttl';
  Object.entries(extra).forEach(([field, value], i) => {
    names[`#x${i}`] = field;
    values[`:x${i}`] = value;
    set += `, #x${i} = :x${i}`;
  });

  const items = [
    {
      Update: {
        TableName: table(),
        Key: keys.order(order.id),
        UpdateExpression: `${set} REMOVE #tok, #billing`,
        ConditionExpression: '#st = :r',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      },
    },
    ...order.items.map((line) => ({
      Update: {
        TableName: table(),
        Key: keys.option(order.eventId, line.optionId),
        UpdateExpression: 'SET #avail = #avail + :q',
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeNames: { '#avail': 'available' },
        ExpressionAttributeValues: { ':q': line.qty },
      },
    })),
  ];

  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: items }));
    return true;
  } catch (err) {
    const codes = cancellationCodes(err);
    if (codes?.[0] === 'ConditionalCheckFailed') return false;
    throw err;
  }
}

export function publicOrder(o) {
  return {
    id: o.id,
    eventId: o.eventId,
    eventTitle: o.eventTitle,
    eventStartsAt: o.eventStartsAt,
    items: o.items,
    totalCents: o.totalCents,
    status: o.status,
    createdAt: o.createdAt,
    expiresAt: o.expiresAt,
    paidAt: o.paidAt,
          paidAmountCents: o.paidAmountCents,
    refundStatus: o.refundStatus,
    paymentError: o.paymentError ? 'EMISSAO_FALHOU' : undefined,
    payment: o.payment
      ? {
          status: o.payment.status,
          boletoId: o.payment.boletoId,
          nossoNumero: o.payment.nossoNumero,
          dueDate: o.payment.dueDate ?? o.paymentDueDate,
          amountCents: o.payment.amountCents,
          barcode: o.payment.barcode,
          digitableLine: o.payment.digitableLine,
          pixCode: o.payment.pixCode,
        }
      : undefined,
  };
}

export function publicTicket(t) {
  return {
    id: t.id,
    code: t.code,
    eventId: t.eventId,
    eventTitle: t.eventTitle,
    eventStartsAt: t.eventStartsAt,
    eventVenue: t.eventVenue,
    optionName: t.optionName,
    halfPrice: Boolean(t.halfPrice),
    holderName: t.holderName,
    holderEmail: t.holderEmail,
    status: t.status,
    checkedInAt: t.checkedInAt,
    certCode: t.certCode,
  };
}
