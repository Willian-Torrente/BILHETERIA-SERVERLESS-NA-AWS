import { createHmac, timingSafeEqual } from 'node:crypto';
import { base32 } from './ids.js';

// O código do ingresso vai no QR e pode ser digitado na portaria:
//   BLT-<id do ingresso, 10 caracteres>-<assinatura HMAC, 8 caracteres>
// A assinatura impede inventar ingressos; o uso único é garantido no banco (escrita condicional).
const PREFIX = 'BLT';
const ID_RE = /^[0-9A-HJKMNP-TV-Z]{10}$/;

function signature(ticketId, key) {
  const mac = createHmac('sha256', key).update(`ingresso:${ticketId}`).digest();
  return base32(mac.subarray(0, 5)); // 40 bits: 8 caracteres
}

export function signTicket(ticketId, key) {
  if (!ID_RE.test(ticketId)) throw new Error('Identificador de ingresso inválido');
  if (!key) throw new Error('Chave de assinatura ausente');
  return `${PREFIX}-${ticketId}-${signature(ticketId, key)}`;
}

// Quem digita pode trocar O por 0 ou I/L por 1: o alfabeto de Crockford aceita os dois.
const fixTypos = (part) => part.replace(/O/g, '0').replace(/[IL]/g, '1');

/** Devolve o id do ingresso se o código for autêntico; senão, null. */
export function verifyTicket(code, key) {
  const cleaned = String(code ?? '').toUpperCase().replace(/\s+/g, '');
  const match = /^BLT-?([0-9A-Z]{10})-?([0-9A-Z]{8})$/.exec(cleaned);
  if (!match || !key) return null;
  const ticketId = fixTypos(match[1]);
  const given = fixTypos(match[2]);
  if (!ID_RE.test(ticketId)) return null;
  const expected = Buffer.from(signature(ticketId, key), 'ascii');
  const received = Buffer.from(given, 'ascii');
  if (expected.length !== received.length) return null;
  return timingSafeEqual(expected, received) ? ticketId : null;
}
