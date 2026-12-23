import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGroups, router, json, HttpError } from '../../services/lib/http.js';
import { orderItems, MAX_TICKETS_PER_ORDER } from '../../services/lib/validate.js';
import { reminderAt, certificatesAt, atExpression } from '../../services/lib/schedule.js';
import { orderEmail, certificateEmail } from '../../services/lib/emails.js';
import { formatMoney, formatPeriod } from '../../services/lib/format.js';

process.env.LOG_SILENT = '1';

test('grupos do Cognito chegam em vários formatos', () => {
  assert.deepEqual(parseGroups('[organizadores portaria]'), ['organizadores', 'portaria']);
  assert.deepEqual(parseGroups('["organizadores","portaria"]'), ['organizadores', 'portaria']);
  assert.deepEqual(parseGroups(['portaria']), ['portaria']);
  assert.deepEqual(parseGroups('portaria'), ['portaria']);
  assert.deepEqual(parseGroups(undefined), []);
});

test('roteador: rota inexistente, erro de negócio e erro inesperado', async () => {
  const handler = router({
    'GET /ok': async () => json(200, { ok: true }),
    'GET /negocio': async () => {
      throw new HttpError(409, 'Esgotado', { motivo: 'ESGOTADO' });
    },
    'GET /bug': async () => {
      throw new Error('detalhe interno');
    },
    'POST /eco': async (req) => json(200, req.body),
  });
  assert.equal((await handler({ routeKey: 'GET /nada' })).statusCode, 404);
  assert.equal((await handler({ routeKey: 'GET /ok' })).statusCode, 200);
  const negocio = await handler({ routeKey: 'GET /negocio' });
  assert.equal(negocio.statusCode, 409);
  assert.deepEqual(JSON.parse(negocio.body), { erro: 'Esgotado', motivo: 'ESGOTADO' });
  const bug = await handler({ routeKey: 'GET /bug' });
  assert.equal(bug.statusCode, 500);
  assert.doesNotMatch(bug.body, /detalhe interno/);
  const eco = await handler({
    routeKey: 'POST /eco',
    body: Buffer.from('{"a":1}').toString('base64'),
    isBase64Encoded: true,
  });
  assert.deepEqual(JSON.parse(eco.body), { a: 1 });
  assert.equal((await handler({ routeKey: 'POST /eco', body: '{quebrado' })).statusCode, 400);
});

test('itens do pedido: limites e repetição', () => {
  assert.deepEqual(orderItems([{ optionId: 'A1', qty: 2 }]), [{ optionId: 'A1', qty: 2 }]);
  assert.throws(() => orderItems([]), HttpError);
  assert.throws(() => orderItems([{ optionId: 'A1', qty: 0 }]), HttpError);
  assert.throws(() => orderItems([{ optionId: 'A1', qty: 1 }, { optionId: 'A1', qty: 1 }]), /duas vezes/);
  assert.throws(
    () => orderItems([{ optionId: 'A1', qty: MAX_TICKETS_PER_ORDER }, { optionId: 'B2', qty: 1 }]),
    /No máximo/,
  );
});

test('lembrete 24 h antes; evento próximo avisa já; evento passado não agenda', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  assert.equal(reminderAt('2026-12-25T20:00:00Z', now).toISOString(), '2026-12-24T20:00:00.000Z');
  assert.equal(reminderAt('2026-12-21T18:00:00Z', now).toISOString(), '2026-12-21T12:02:00.000Z');
  assert.equal(reminderAt('2026-12-21T11:00:00Z', now), null);
});

test('certificados saem depois do fim, nunca no passado', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  assert.equal(certificatesAt('2026-12-25T22:00:00Z', now, 60).toISOString(), '2026-12-25T23:00:00.000Z');
  assert.equal(certificatesAt('2026-12-20T22:00:00Z', now, 60).toISOString(), '2026-12-21T12:02:00.000Z');
  assert.equal(atExpression(new Date('2026-12-25T23:00:00.123Z')), 'at(2026-12-25T23:00:00)');
});

test('formatação em português e no fuso de Brasília', () => {
  assert.equal(formatMoney(12345).replace(/\s/g, ' '), 'R$ 123,45');
  assert.equal(formatPeriod('2026-12-21T13:00:00Z', '2026-12-21T20:00:00Z'), '21 de dezembro de 2026');
  // 01:00 UTC do dia 22 ainda é dia 21 em Brasília
  assert.equal(formatPeriod('2026-12-21T13:00:00Z', '2026-12-22T01:00:00Z'), '21 de dezembro de 2026');
});

test('e-mails escapam HTML vindo do usuário', () => {
  const mail = orderEmail({
    order: {
      buyerName: '<script>alert(1)</script>',
      buyerEmail: 'a@b.com',
      eventTitle: 'Show & Cia',
      eventStartsAt: '2026-12-25T20:00:00Z',
      totalCents: 5000,
    },
    tickets: [{ optionName: 'Inteira', holderName: 'Ana', code: 'BLT-0123456789-ABCDEFGH' }],
    siteUrl: 'https://exemplo.com',
  });
  assert.equal(mail.to, 'a@b.com');
  assert.doesNotMatch(mail.html, /<script>/);
  assert.match(mail.html, /Show &amp; Cia/);
  assert.match(mail.text, /BLT-0123456789-ABCDEFGH/);

  const cert = certificateEmail({
    cert: { code: 'ABCDEFGHJKMNPQRS', holderName: 'Ana', eventTitle: 'Aula', eventStartsAt: '2026-12-25T20:00:00Z' },
    to: 'ana@exemplo.com',
    siteUrl: 'https://exemplo.com',
  });
  assert.match(cert.text, /https:\/\/exemplo\.com\/api\/certificates\/ABCDEFGHJKMNPQRS\/pdf/);
});
