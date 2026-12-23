import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from './http.js';

// Formato genérico de webhook: corpo JSON e cabeçalho x-signature = HMAC-SHA256 do corpo, em hex.
// Cada gateway real (Mercado Pago, Stripe, Pagar.me) tem o seu jeito de assinar: troque
// validSignature e parsePaymentMessage pelo do gateway escolhido. O resto do fluxo não muda.

export function signPayload(raw, secret) {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

export function validSignature(raw, header, secret) {
  if (!header || !secret) return false;
  const given = String(header).trim().replace(/^sha256=/, '');
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  return timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(signPayload(raw, secret), 'hex'));
}

/** Valida e normaliza a mensagem de pagamento. */
export function parsePaymentMessage(raw) {
  let msg;
  try {
    msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new HttpError(400, 'Corpo inválido');
  }
  const ok =
    msg &&
    typeof msg.paymentId === 'string' &&
    msg.paymentId.length <= 100 &&
    typeof msg.orderId === 'string' &&
    /^[0-9A-Z]{12}$/.test(msg.orderId) &&
    ['approved', 'rejected'].includes(msg.status) &&
    Number.isInteger(msg.amountCents) &&
    msg.amountCents >= 0;
  if (!ok) throw new HttpError(400, 'Mensagem de pagamento incompleta');
  return {
    paymentId: msg.paymentId,
    orderId: msg.orderId,
    status: msg.status,
    amountCents: msg.amountCents,
    paidAt: typeof msg.paidAt === 'string' ? msg.paidAt : new Date().toISOString(),
    provider: typeof msg.provider === 'string' ? msg.provider.slice(0, 30) : 'gateway',
  };
}
