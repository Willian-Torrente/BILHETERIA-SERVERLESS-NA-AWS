import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient, SendTaskSuccessCommand, SendTaskFailureCommand } from '@aws-sdk/client-sfn';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { signPayload } from '../../services/lib/webhook.js';

process.env.LOG_SILENT = '1';
process.env.AWS_REGION = 'sa-east-1';
process.env.TABLE_NAME = 'teste';
process.env.PAYMENTS_QUEUE_URL = 'https://sqs.exemplo/fila';
process.env.APP_SECRETS_JSON = JSON.stringify({ ticketSigningKey: 'k', webhookSecret: 'segredo-webhook' });

const ddb = mockClient(DynamoDBDocumentClient);
const sfn = mockClient(SFNClient);
const sqs = mockClient(SQSClient);

const worker = await import('../../services/handlers/pagamentos-worker.js');
const api = await import('../../services/handlers/pagamentos-api.js');

const order = (extra = {}) => ({
  id: 'ABCDEFGHJK12',
  status: 'RESERVADO',
  totalCents: 5000,
  taskToken: 'token-123',
  userId: 'u1',
  ...extra,
});
const payment = (extra = {}) => ({
  paymentId: 'pay-1',
  orderId: 'ABCDEFGHJK12',
  status: 'approved',
  amountCents: 5000,
  paidAt: '2026-12-21T12:00:00Z',
  provider: 'teste',
  ...extra,
});

beforeEach(() => {
  ddb.reset();
  sfn.reset();
  sqs.reset();
});

test('pagamento aprovado com o valor certo destrava o fluxo', async () => {
  ddb.on(GetCommand).resolves({ Item: order() });
  sfn.on(SendTaskSuccessCommand).resolves({});
  assert.equal(await worker.processPayment(payment()), 'CONFIRMADO');
  const call = sfn.commandCalls(SendTaskSuccessCommand)[0];
  assert.equal(call.args[0].input.taskToken, 'token-123');
  assert.equal(JSON.parse(call.args[0].input.output).paymentId, 'pay-1');
});

test('valor diferente do pedido não emite ingresso', async () => {
  ddb.on(GetCommand).resolves({ Item: order() });
  sfn.on(SendTaskFailureCommand).resolves({});
  assert.equal(await worker.processPayment(payment({ amountCents: 100 })), 'DIVERGENTE');
  assert.equal(sfn.commandCalls(SendTaskFailureCommand)[0].args[0].input.error, 'ValorDivergente');
});

test('pagamento recusado avisa o fluxo', async () => {
  ddb.on(GetCommand).resolves({ Item: order() });
  sfn.on(SendTaskFailureCommand).resolves({});
  assert.equal(await worker.processPayment(payment({ status: 'rejected' })), 'RECUSADO');
});

test('pagou depois de expirar: marca estorno pendente', async () => {
  ddb.on(GetCommand).resolves({ Item: order({ status: 'EXPIRADO', taskToken: undefined }) });
  ddb.on(UpdateCommand).resolves({});
  assert.equal(await worker.processPayment(payment()), 'ESTORNO');
  const update = ddb.commandCalls(UpdateCommand)[0].args[0].input;
  assert.equal(update.ExpressionAttributeValues[':pend'], 'PENDENTE');
});

test('token vencido no Step Functions também vira estorno', async () => {
  ddb.on(GetCommand).resolves({ Item: order() });
  ddb.on(UpdateCommand).resolves({});
  sfn.on(SendTaskSuccessCommand).rejects(Object.assign(new Error('expirou'), { name: 'TaskTimedOut' }));
  assert.equal(await worker.processPayment(payment()), 'ESTORNO');
});

test('mensagem repetida não faz nada', async () => {
  ddb.on(GetCommand).resolves({ Item: order({ status: 'EMITIDO', paymentId: 'pay-1' }) });
  assert.equal(await worker.processPayment(payment()), 'DUPLICADO');
  assert.equal(sfn.calls().length, 0);
});

test('sem token ainda: a mensagem volta para a fila (falha parcial do lote)', async () => {
  ddb.on(GetCommand).resolves({ Item: order({ taskToken: undefined }) });
  const result = await worker.handler({
    Records: [{ messageId: 'm1', body: JSON.stringify(payment()) }],
  });
  assert.deepEqual(result, { batchItemFailures: [{ itemIdentifier: 'm1' }] });
});

const webhookEvent = (body, signature) => ({
  routeKey: 'POST /api/payments/webhook',
  headers: { 'x-signature': signature },
  body,
  requestContext: { http: { sourceIp: '1.2.3.4' } },
});

test('webhook com assinatura inválida é recusado e não entra na fila', async () => {
  const body = JSON.stringify(payment());
  const res = await api.handler(webhookEvent(body, signPayload(body, 'segredo-errado')));
  assert.equal(res.statusCode, 401);
  assert.equal(sqs.commandCalls(SendMessageCommand).length, 0);
});

test('webhook assinado entra na fila', async () => {
  sqs.on(SendMessageCommand).resolves({ MessageId: 'x' });
  const body = JSON.stringify(payment());
  const res = await api.handler(webhookEvent(body, signPayload(body, 'segredo-webhook')));
  assert.equal(res.statusCode, 200);
  const sent = JSON.parse(sqs.commandCalls(SendMessageCommand)[0].args[0].input.MessageBody);
  assert.equal(sent.orderId, 'ABCDEFGHJK12');
});

test('simulador some quando o modo de pagamento não é "simulado"', async () => {
  process.env.PAYMENT_MODE = 'gateway';
  const res = await api.handler({
    routeKey: 'POST /api/payments/simulate',
    body: '{"orderId":"ABCDEFGHJK12"}',
    requestContext: { authorizer: { jwt: { claims: { sub: 'u1' } } } },
  });
  assert.equal(res.statusCode, 404);
});
