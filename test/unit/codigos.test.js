import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newId, base32, ALPHABET } from '../../services/lib/ids.js';
import { signTicket, verifyTicket } from '../../services/lib/ticket-code.js';
import { signPayload, validSignature, parsePaymentMessage } from '../../services/lib/webhook.js';

const KEY = 'chave-de-teste-bem-comprida-para-hmac';

test('newId usa só o alfabeto de Crockford', () => {
  for (let i = 0; i < 200; i++) {
    const id = newId(12);
    assert.equal(id.length, 12);
    for (const ch of id) assert.ok(ALPHABET.includes(ch), `caractere inesperado ${ch}`);
  }
});

test('base32 de 5 bytes tem 8 caracteres', () => {
  assert.equal(base32(Buffer.from([0, 0, 0, 0, 0])), '00000000');
  assert.equal(base32(Buffer.from([255, 255, 255, 255, 255])), 'ZZZZZZZZ');
});

test('ingresso assinado é aceito, e o id volta', () => {
  const id = newId(10);
  const code = signTicket(id, KEY);
  assert.match(code, /^BLT-[0-9A-Z]{10}-[0-9A-Z]{8}$/);
  assert.equal(verifyTicket(code, KEY), id);
});

test('código digitado em minúsculas, sem hífen ou com O no lugar de 0 ainda vale', () => {
  const id = '0123456789';
  const code = signTicket(id, KEY);
  assert.equal(verifyTicket(code.toLowerCase(), KEY), id);
  assert.equal(verifyTicket(code.replace(/-/g, ' '), KEY), id);
  assert.equal(verifyTicket(code.replace('BLT-0', 'BLT-O'), KEY), id);
});

test('ingresso adulterado ou com outra chave é recusado', () => {
  const id = newId(10);
  const code = signTicket(id, KEY);
  const last = code.at(-1) === 'A' ? 'B' : 'A';
  assert.equal(verifyTicket(code.slice(0, -1) + last, KEY), null);
  assert.equal(verifyTicket(code, 'outra-chave'), null);
  assert.equal(verifyTicket('qualquer coisa', KEY), null);
  assert.equal(verifyTicket('', KEY), null);
});

test('webhook: assinatura certa passa, errada não', () => {
  const body = JSON.stringify({ orderId: 'ABCDEFGHJK12', paymentId: 'p1', status: 'approved', amountCents: 5000 });
  const sig = signPayload(body, 'segredo');
  assert.equal(validSignature(body, sig, 'segredo'), true);
  assert.equal(validSignature(body, `sha256=${sig}`, 'segredo'), true);
  assert.equal(validSignature(body + ' ', sig, 'segredo'), false);
  assert.equal(validSignature(body, sig, 'outro'), false);
  assert.equal(validSignature(body, undefined, 'segredo'), false);
  assert.equal(validSignature(body, 'xyz', 'segredo'), false);
});

test('mensagem de pagamento incompleta é recusada', () => {
  assert.throws(() => parsePaymentMessage('{"orderId":"x"}'), /incompleta/);
  assert.throws(() => parsePaymentMessage('não é json'), /inválido/);
  const ok = parsePaymentMessage({ orderId: 'ABCDEFGHJK12', paymentId: 'p1', status: 'rejected', amountCents: 0 });
  assert.equal(ok.status, 'rejected');
  assert.ok(ok.paidAt);
});
