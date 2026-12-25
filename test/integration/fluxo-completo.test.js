// Teste de ponta a ponta contra o DynamoDB Local (as regras de vaga, idempotência e uso único
// rodam de verdade). Step Functions, Scheduler e EventBridge são simulados.
//
//   docker run --rm -p 8000:8000 amazon/dynamodb-local
//   npm run test:integration
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DynamoDBClient, CreateTableCommand } from '@aws-sdk/client-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { SFNClient, StartExecutionCommand, SendTaskSuccessCommand } from '@aws-sdk/client-sfn';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { SchedulerClient, UpdateScheduleCommand, CreateScheduleCommand } from '@aws-sdk/client-scheduler';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';

const endpoint = process.env.DYNAMODB_ENDPOINT ?? 'http://localhost:8000';
Object.assign(process.env, {
  DYNAMODB_ENDPOINT: endpoint,
  AWS_REGION: 'sa-east-1',
  AWS_ACCESS_KEY_ID: 'local',
  AWS_SECRET_ACCESS_KEY: 'local',
  TABLE_NAME: `bilheteria-teste-${Date.now()}`,
  APP_SECRETS_JSON: JSON.stringify({ ticketSigningKey: 'chave-integracao', webhookSecret: 'w' }),
  CHECKIN_OPENS_HOURS: '720',
  EMAIL_MODE: 'log',
  SITE_URL: 'https://bilheteria.exemplo',
  LOG_SILENT: '1',
});

const available = await fetch(endpoint).then(() => true, () => false);

const sfn = mockClient(SFNClient);
const scheduler = mockClient(SchedulerClient);
const bus = mockClient(EventBridgeClient);
const sqs = mockClient(SQSClient);
sqs.on(SendMessageCommand).resolves({ MessageId: 'm' });
sfn.on(SendTaskSuccessCommand).resolves({});
sfn.on(StartExecutionCommand).resolves({ executionArn: 'arn:teste' });
scheduler.on(UpdateScheduleCommand).rejects(Object.assign(new Error('não existe'), { name: 'ResourceNotFoundException' }));
scheduler.on(CreateScheduleCommand).resolves({});
bus.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [] });

const eventos = (await import('../../services/handlers/eventos.js')).handler;
const pedidos = (await import('../../services/handlers/pedidos.js')).handler;
const fluxo = (await import('../../services/handlers/fluxo-pedido.js')).handler;
const checkin = (await import('../../services/handlers/checkin.js')).handler;
const certificados = (await import('../../services/handlers/certificados.js')).handler;
const notificacoes = (await import('../../services/handlers/notificacoes.js')).handler;
const avisos = (await import('../../services/handlers/avisos.js')).handler;
const pagamentosWorker = (await import('../../services/handlers/pagamentos-worker.js')).handler;
const { get, keys } = await import('../../services/lib/db.js');

const user = (sub, groups = []) => ({ sub, email: `${sub}@exemplo.com`, name: `Pessoa ${sub}`, 'cognito:groups': `[${groups.join(' ')}]` });
const call = async (handler, routeKey, { claims, params, body, headers } = {}) => {
  const res = await handler({
    routeKey,
    pathParameters: params,
    headers: headers ?? {},
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: { http: { method: routeKey.split(' ')[0] }, authorizer: claims ? { jwt: { claims } } : undefined },
  });
  return { status: res.statusCode, body: res.isBase64Encoded ? res.body : JSON.parse(res.body) };
};
const buy = (sub, eventId, optionId, key = randomUUID()) =>
  call(pedidos, 'POST /api/orders', {
    claims: user(sub),
    headers: { 'idempotency-key': key },
    body: { eventId, items: [{ optionId, qty: 1 }] },
  });

before(async () => {
  if (!available) return;
  const client = new DynamoDBClient({ endpoint });
  const attr = (name) => ({ AttributeName: name, AttributeType: 'S' });
  const gsi = (name) => ({
    IndexName: name,
    KeySchema: [
      { AttributeName: `${name}pk`, KeyType: 'HASH' },
      { AttributeName: `${name}sk`, KeyType: 'RANGE' },
    ],
    Projection: { ProjectionType: 'ALL' },
  });
  await client.send(
    new CreateTableCommand({
      TableName: process.env.TABLE_NAME,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk'].map(attr),
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [gsi('gsi1'), gsi('gsi2')],
    }),
  );
});

test('do cadastro do evento ao certificado', { skip: !available && 'DynamoDB Local não está rodando' }, async (t) => {
  const org = user('org1', ['organizadores']);
  const portaria = user('porteiro', ['portaria']);
  const startsAt = new Date(Date.now() + 2 * 24 * 3600e3).toISOString();
  const endsAt = new Date(Date.now() + 2 * 24 * 3600e3 + 4 * 3600e3).toISOString();
  let eventId;
  let optionId;

  await t.test('cadastro de evento e opção; publicar agenda lembrete e certificados', async () => {
    const created = await call(eventos, 'POST /api/org/events', {
      claims: org,
      body: { title: 'Aula aberta de nuvem', venue: 'Auditório', startsAt, endsAt, workloadHours: 4 },
    });
    assert.equal(created.status, 201);
    eventId = created.body.evento.id;

    const semOpcao = await call(eventos, 'PUT /api/org/events/{id}', { claims: org, params: { id: eventId }, body: { status: 'PUBLICADO' } });
    assert.equal(semOpcao.status, 409);

    const option = await call(eventos, 'POST /api/org/events/{id}/options', {
      claims: org,
      params: { id: eventId },
      body: { name: 'Inteira', priceCents: 5000, capacity: 3 },
    });
    assert.equal(option.status, 201);
    optionId = option.body.opcao.id;

    const intruso = await call(eventos, 'POST /api/org/events', { claims: user('x'), body: {} });
    assert.equal(intruso.status, 403);

    const published = await call(eventos, 'PUT /api/org/events/{id}', { claims: org, params: { id: eventId }, body: { status: 'PUBLICADO' } });
    assert.equal(published.status, 200);
    assert.equal(scheduler.commandCalls(CreateScheduleCommand).length, 2);

    const vitrine = await call(eventos, 'GET /api/events');
    assert.ok(vitrine.body.eventos.some((e) => e.id === eventId));
  });

  const orders = [];
  await t.test('8 pessoas disputam 3 vagas: 3 compram, 5 recebem "esgotado"', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => buy(`comprador${i}`, eventId, optionId)));
    const ok = results.filter((r) => r.status === 201);
    const esgotado = results.filter((r) => r.status === 409 && r.body.motivo === 'ESGOTADO');
    assert.equal(ok.length, 3, JSON.stringify(results.map((r) => r.status)));
    assert.equal(esgotado.length, 5);
    orders.push(...ok.map((r) => r.body.pedido));
    const option = await get(keys.option(eventId, optionId));
    assert.equal(option.available, 0);
  });

  await t.test('mesmo clique repetido devolve o mesmo pedido', async () => {
    const key = randomUUID();
    const option2 = await call(eventos, 'POST /api/org/events/{id}/options', {
      claims: org,
      params: { id: eventId },
      body: { name: 'Meia', priceCents: 2500, capacity: 5, halfPrice: true },
    });
    const first = await buy('repetidor', eventId, option2.body.opcao.id, key);
    const second = await buy('repetidor', eventId, option2.body.opcao.id, key);
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(second.body.pedido.id, first.body.pedido.id);
    assert.equal((await get(keys.option(eventId, option2.body.opcao.id))).available, 4);
  });

  let ticket;
  await t.test('pagamento confirmado emite ingresso (e repetir não duplica)', async () => {
    const order = orders[0];
    await fluxo({ action: 'registrarToken', orderId: order.id, taskToken: 'tok' });
    const pagamento = { paymentId: 'pay-1', paidAt: new Date().toISOString(), provider: 'teste' };
    const issued = await fluxo({ action: 'emitirIngressos', orderId: order.id, pagamento });
    const again = await fluxo({ action: 'emitirIngressos', orderId: order.id, pagamento });
    assert.equal(issued.ticketIds.length, 1);
    assert.deepEqual(again.ticketIds, issued.ticketIds);
    const stored = await get(keys.order(order.id));
    assert.equal(stored.status, 'EMITIDO');
    assert.equal(stored.taskToken, undefined);
    ticket = await get(keys.ticket(issued.ticketIds[0]));
    assert.match(ticket.code, /^BLT-/);
  });

  await t.test('reserva vencida devolve a vaga, e outra pessoa consegue comprar', async () => {
    const released = await fluxo({ action: 'liberarReserva', orderId: orders[1].id, erro: { Error: 'States.Timeout' } });
    assert.deepEqual(released, { liberado: true, status: 'EXPIRADO' });
    assert.equal((await get(keys.option(eventId, optionId))).available, 1);
    const twice = await fluxo({ action: 'liberarReserva', orderId: orders[1].id, erro: { Error: 'States.Timeout' } });
    assert.equal(twice.liberado, false);
    assert.equal((await get(keys.option(eventId, optionId))).available, 1);
    assert.equal((await buy('atrasado', eventId, optionId)).status, 201);
  });

  await t.test('check-in aceita uma vez, recusa a segunda e recusa QR forjado', async () => {
    const first = await call(checkin, 'POST /api/checkin', { claims: portaria, body: { code: ticket.code } });
    assert.equal(first.status, 200);
    assert.equal(first.body.resultado, 'OK');
    const second = await call(checkin, 'POST /api/checkin', { claims: portaria, body: { code: ticket.code } });
    assert.equal(second.status, 409);
    assert.equal(second.body.resultado, 'JA_UTILIZADO');
    const forged = await call(checkin, 'POST /api/checkin', { claims: portaria, body: { code: 'BLT-0123456789-ABCDEFGH' } });
    assert.equal(forged.body.resultado, 'INVALIDO');
    const participante = await call(checkin, 'POST /api/checkin', { claims: user('comprador0'), body: { code: ticket.code } });
    assert.equal(participante.status, 403);
    assert.equal((await get(keys.event(eventId))).checkins, 1);
  });

  await t.test('nomear o ingresso para outra pessoa só antes do uso', async () => {
    const res = await call(pedidos, 'PUT /api/me/tickets/{id}', {
      claims: user(ticket.userId),
      params: { id: ticket.id },
      body: { holderName: 'Outra Pessoa', holderEmail: 'outra@exemplo.com' },
    });
    assert.equal(res.status, 409); // já foi usado no check-in
  });

  let certCode;
  await t.test('certificado só para quem fez check-in, com validação pública e PDF', async () => {
    const result = await certificados({ action: 'gerar', eventId });
    assert.equal(result.emitidos, 1);
    assert.equal((await certificados({ action: 'gerar', eventId })).emitidos, 0);
    certCode = (await get(keys.ticket(ticket.id))).certCode;
    const valid = await call(certificados, 'GET /api/certificates/{code}', { params: { code: certCode } });
    assert.equal(valid.status, 200);
    assert.equal(valid.body.certificado.holderName, ticket.holderName);
    const fake = await call(certificados, 'GET /api/certificates/{code}', { params: { code: 'ZZZZZZZZZZZZZZZZ' } });
    assert.equal(fake.status, 404);
    const pdf = await call(certificados, 'GET /api/certificates/{code}/pdf', { params: { code: certCode } });
    assert.ok(Buffer.from(pdf.body, 'base64').toString('latin1').startsWith('%PDF-1.4'));
  });

  await t.test('"meus ingressos" mostra o certificado', async () => {
    const mine = await call(pedidos, 'GET /api/me/tickets', { claims: user(ticket.userId) });
    assert.equal(mine.body.ingressos[0].certCode, certCode);
  });

  await t.test('lembrete e e-mails: um aviso por participante, sem duplicar', async () => {
    const aviso = await avisos({ action: 'lembrete', eventId });
    assert.equal(aviso.participantes, 0); // o único ingresso emitido já foi usado
    const message = {
      messageId: 'm1',
      body: JSON.stringify({ id: 'evt-1', 'detail-type': 'PedidoEmitido', detail: { orderId: orders[0].id } }),
    };
    assert.deepEqual(await notificacoes({ Records: [message] }), { batchItemFailures: [] });
    assert.ok(await get(keys.notification(`PedidoEmitido#${orders[0].id}`)));
    assert.deepEqual(await notificacoes({ Records: [message] }), { batchItemFailures: [] });
  });

  await t.test('ingresso gratuito não passa pelo pagamento: entra aprovado na fila', async () => {
    assert.equal(sqs.commandCalls(SendMessageCommand).length, 0, 'pedido pago não usa este atalho');
    const option = await call(eventos, 'POST /api/org/events/{id}/options', {
      claims: org,
      params: { id: eventId },
      body: { name: 'Convidado', priceCents: 0, capacity: 10 },
    });
    assert.equal(option.status, 201);
    const pedido = await buy('convidado1', eventId, option.body.opcao.id);
    assert.equal(pedido.status, 201);
    assert.equal(pedido.body.pedido.totalCents, 0);

    const sent = sqs.commandCalls(SendMessageCommand);
    assert.equal(sent.length, 1);
    const message = JSON.parse(sent[0].args[0].input.MessageBody);
    assert.equal(message.orderId, pedido.body.pedido.id);
    assert.equal(message.status, 'approved');
    assert.equal(message.amountCents, 0);

    // O worker confirma ao Step Functions como qualquer pagamento aprovado.
    await fluxo({ action: 'registrarToken', orderId: message.orderId, taskToken: 'token-gratuito' });
    const result = await pagamentosWorker({ Records: [{ messageId: 'g1', body: JSON.stringify(message) }] });
    assert.deepEqual(result, { batchItemFailures: [] });
    const success = sfn.commandCalls(SendTaskSuccessCommand).at(-1).args[0].input;
    assert.equal(success.taskToken, 'token-gratuito');
    assert.equal(JSON.parse(success.output).amountCents, 0);
  });
});
