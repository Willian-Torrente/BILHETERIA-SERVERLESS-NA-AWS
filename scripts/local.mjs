// Modo local: roda o sistema inteiro no seu computador, sem conta na AWS.
//  - As Lambdas são as mesmas do deploy, chamadas por um servidor HTTP que imita o API Gateway.
//  - O banco é o DynamoDB Local (docker run -d -p 8000:8000 amazon/dynamodb-local).
//  - Step Functions, SQS, EventBridge, Scheduler e SES são simulados aqui, em memória.
//  - Login simplificado: você escolhe nome, e-mail e grupos (sem senha). Só existe neste modo.
//
// Uso: npm run local   ->   http://localhost:5173
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 5173);
const RESERVATION_MINUTES = Number(process.env.RESERVATION_MINUTES || 15);

Object.assign(process.env, {
  AWS_REGION: 'sa-east-1',
  AWS_ACCESS_KEY_ID: 'local',
  AWS_SECRET_ACCESS_KEY: 'local',
  DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000',
  TABLE_NAME: 'bilheteria-local',
  APP_SECRETS_JSON: JSON.stringify({ ticketSigningKey: 'chave-local-de-desenvolvimento', webhookSecret: 'segredo-local' }),
  PAYMENT_MODE: 'simulado',
  EMAIL_MODE: 'log',
  SITE_URL: `http://localhost:${PORT}`,
  RESERVATION_MINUTES: String(RESERVATION_MINUTES),
  CERT_DELAY_MINUTES: process.env.CERT_DELAY_MINUTES || '1',
  CHECKIN_OPENS_HOURS: process.env.CHECKIN_OPENS_HOURS || '720',
  AVISOS_FN_ARN: 'local:avisos',
  CERTIFICADOS_FN_ARN: 'local:certificados',
  SCHEDULE_GROUP: 'local',
  SCHEDULER_ROLE_ARN: 'local',
  STATE_MACHINE_ARN: 'local:pedido',
  PAYMENTS_QUEUE_URL: 'local:pagamentos',
  EVENT_BUS_NAME: 'local',
});

const { mockClient } = await import('aws-sdk-client-mock');
const { DynamoDBClient, CreateTableCommand, DescribeTableCommand } = await import('@aws-sdk/client-dynamodb');
const sfnLib = await import('@aws-sdk/client-sfn');
const sqsLib = await import('@aws-sdk/client-sqs');
const ebLib = await import('@aws-sdk/client-eventbridge');
const schLib = await import('@aws-sdk/client-scheduler');
const sesLib = await import('@aws-sdk/client-sesv2');

const handlers = {};
for (const name of ['eventos', 'pedidos', 'pagamentos-api', 'pagamentos-worker', 'fluxo-pedido', 'checkin', 'avisos', 'certificados', 'notificacoes']) {
  handlers[name] = (await import(`../services/handlers/${name}.js`)).handler;
}
const routes = JSON.parse(await readFile(path.join(root, 'services', 'routes.json'), 'utf8'));
const say = (...args) => console.log(new Date().toLocaleTimeString('pt-BR'), ...args);
const later = (fn, ms = 0) => setTimeout(() => fn().catch((err) => say('erro:', err.message)), ms);

// ---------------------------------------------------------------- tabela no DynamoDB Local
const ddb = new DynamoDBClient({ endpoint: process.env.DYNAMODB_ENDPOINT });
try {
  await ddb.send(new DescribeTableCommand({ TableName: process.env.TABLE_NAME }));
} catch (err) {
  if (err.name === 'ResourceNotFoundException') {
    const gsi = (n) => ({
      IndexName: n,
      KeySchema: [{ AttributeName: `${n}pk`, KeyType: 'HASH' }, { AttributeName: `${n}sk`, KeyType: 'RANGE' }],
      Projection: { ProjectionType: 'ALL' },
    });
    await ddb.send(
      new CreateTableCommand({
        TableName: process.env.TABLE_NAME,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk'].map((a) => ({ AttributeName: a, AttributeType: 'S' })),
        KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
        GlobalSecondaryIndexes: [gsi('gsi1'), gsi('gsi2')],
      }),
    );
    say('Tabela criada no DynamoDB Local.');
  } else {
    console.error(`\nNão consegui falar com o DynamoDB Local em ${process.env.DYNAMODB_ENDPOINT}.`);
    console.error('Suba ele com:  docker run -d -p 8000:8000 amazon/dynamodb-local\n');
    process.exit(1);
  }
}

// ---------------------------------------------------------------- EventBridge -> fila de notificações
mockClient(ebLib.EventBridgeClient).on(ebLib.PutEventsCommand).callsFake(async ({ Entries }) => {
  for (const e of Entries) {
    const event = { id: randomUUID(), source: e.Source, 'detail-type': e.DetailType, detail: JSON.parse(e.Detail) };
    say(`evento ${e.DetailType}`);
    later(() => handlers.notificacoes({ Records: [{ messageId: event.id, body: JSON.stringify(event) }] }));
  }
  return { FailedEntryCount: 0, Entries: Entries.map(() => ({ EventId: randomUUID() })) };
});
mockClient(sesLib.SESv2Client).on(sesLib.SendEmailCommand).resolves({ MessageId: 'local' });

// ---------------------------------------------------------------- Step Functions (fluxo do pedido)
const executions = new Map();
const byToken = (token) => [...executions.values()].find((x) => x.token === token);
const tokenGone = () => Object.assign(new Error('Task Timed Out'), { name: 'TaskTimedOut' });

async function closeExecution(exec, erro) {
  exec.done = true;
  clearTimeout(exec.timer);
  await handlers['fluxo-pedido']({ action: 'liberarReserva', orderId: exec.orderId, erro });
  say(`pedido ${exec.orderId}: reserva encerrada (${erro.Error})`);
}

const sfn = mockClient(sfnLib.SFNClient);
sfn.on(sfnLib.StartExecutionCommand).callsFake(async ({ input }) => {
  const { orderId } = JSON.parse(input);
  if (executions.has(orderId)) return { executionArn: `local:${orderId}` };
  const exec = { orderId, token: `token-${randomUUID()}`, done: false };
  executions.set(orderId, exec);
  later(async () => {
    try {
      await handlers['fluxo-pedido']({ action: 'registrarToken', orderId, taskToken: exec.token });
    } catch (err) {
      return closeExecution(exec, { Error: err.name, Cause: err.message });
    }
    exec.timer = setTimeout(() => closeExecution(exec, { Error: 'States.Timeout' }).catch(() => {}), RESERVATION_MINUTES * 60_000);
    say(`pedido ${orderId}: aguardando pagamento (${RESERVATION_MINUTES} min)`);
  });
  return { executionArn: `local:${orderId}` };
});
sfn.on(sfnLib.SendTaskSuccessCommand).callsFake(async ({ taskToken, output }) => {
  const exec = byToken(taskToken);
  if (!exec || exec.done) throw tokenGone();
  exec.done = true;
  clearTimeout(exec.timer);
  later(async () => {
    const result = await handlers['fluxo-pedido']({ action: 'emitirIngressos', orderId: exec.orderId, pagamento: JSON.parse(output) });
    say(`pedido ${exec.orderId}: ${result.ticketIds.length} ingresso(s) emitido(s)`);
    const { publish } = await import('../services/lib/bus.js');
    await publish([{ source: 'bilheteria.pedidos', type: 'PedidoEmitido', detail: { orderId: exec.orderId, eventId: result.eventId } }]);
  });
  return {};
});
sfn.on(sfnLib.SendTaskFailureCommand).callsFake(async ({ taskToken, error, cause }) => {
  const exec = byToken(taskToken);
  if (!exec || exec.done) throw tokenGone();
  later(() => closeExecution(exec, { Error: error, Cause: cause }));
  return {};
});

// ---------------------------------------------------------------- SQS (fila de pagamentos, com novas tentativas)
mockClient(sqsLib.SQSClient).on(sqsLib.SendMessageCommand).callsFake(async ({ MessageBody }) => {
  const messageId = randomUUID();
  const deliver = async (attempt) => {
    const { batchItemFailures } = await handlers['pagamentos-worker']({ Records: [{ messageId, body: MessageBody }] });
    if (batchItemFailures.length && attempt < 5) later(() => deliver(attempt + 1), 2000);
    else if (batchItemFailures.length) say('mensagem de pagamento foi para a DLQ (simulada)');
  };
  later(() => deliver(1), 300);
  return { MessageId: messageId };
});

// ---------------------------------------------------------------- EventBridge Scheduler
const schedules = new Map();
const scheduler = mockClient(schLib.SchedulerClient);
const parseAt = (expr) => new Date(`${/^at\((.+)\)$/.exec(expr)[1]}Z`);
scheduler.on(schLib.UpdateScheduleCommand).callsFake(async (p) => {
  if (!schedules.has(p.Name)) throw Object.assign(new Error('não existe'), { name: 'ResourceNotFoundException' });
  schedules.set(p.Name, { at: parseAt(p.ScheduleExpression), target: p.Target });
  return {};
});
scheduler.on(schLib.CreateScheduleCommand).callsFake(async (p) => {
  schedules.set(p.Name, { at: parseAt(p.ScheduleExpression), target: p.Target });
  say(`agendado ${p.Name} para ${parseAt(p.ScheduleExpression).toLocaleString('pt-BR')}`);
  return {};
});
scheduler.on(schLib.DeleteScheduleCommand).callsFake(async (p) => {
  if (!schedules.delete(p.Name)) throw Object.assign(new Error('não existe'), { name: 'ResourceNotFoundException' });
  return {};
});
setInterval(() => {
  for (const [name, s] of schedules) {
    if (s.at > new Date()) continue;
    schedules.delete(name);
    const fn = s.target.Arn.replace('local:', '');
    say(`disparando ${name}`);
    later(async () => say(`${name}:`, JSON.stringify(await handlers[fn](JSON.parse(s.target.Input)))));
  }
}, 10_000);

// ---------------------------------------------------------------- "API Gateway" local
const routeList = Object.entries(routes).map(([key, def]) => {
  const [method, template] = key.split(' ');
  const names = [];
  const re = new RegExp(`^${template.replace(/\{(\w+)\}/g, (_, n) => (names.push(n), '([^/]+)'))}$`);
  return { key, method, re, names, ...def };
});

function claimsFrom(req) {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!token) return null;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return { ...payload, 'cognito:groups': `[${(payload['cognito:groups'] ?? []).join(' ')}]` };
  } catch {
    return null;
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      const route = routeList.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) return send(res, 404, { 'content-type': 'application/json' }, '{"message":"Not Found"}');
      const claims = claimsFrom(req);
      if (route.auth && !claims) return send(res, 401, { 'content-type': 'application/json' }, '{"message":"Unauthorized"}');
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const match = route.re.exec(url.pathname);
      const result = await handlers[route.fn]({
        routeKey: route.key,
        rawPath: url.pathname,
        pathParameters: Object.fromEntries(route.names.map((n, i) => [n, decodeURIComponent(match[i + 1])])),
        queryStringParameters: Object.fromEntries(url.searchParams),
        headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), String(v)])),
        body: chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined,
        isBase64Encoded: false,
        requestContext: {
          http: { method: req.method, path: url.pathname, sourceIp: req.socket.remoteAddress },
          authorizer: route.auth && claims ? { jwt: { claims } } : undefined,
        },
      });
      const body = result.isBase64Encoded ? Buffer.from(result.body, 'base64') : result.body;
      return send(res, result.statusCode, result.headers ?? {}, body);
    }
    if (url.pathname === '/config.js') {
      return send(res, 200, { 'content-type': MIME['.js'] }, `window.BILHETERIA_CONFIG = ${JSON.stringify({ apiBase: '', localAuth: true, paymentMode: 'simulado' })};`);
    }
    const file = path.join(root, 'dist', 'site', url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
    if (!file.startsWith(path.join(root, 'dist', 'site'))) return send(res, 403, {}, '');
    const content = await readFile(file).catch(() => null);
    if (!content) return send(res, 404, {}, 'Não encontrado');
    return send(res, 200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' }, content);
  } catch (err) {
    say('erro:', err.stack);
    return send(res, 500, { 'content-type': 'application/json' }, '{"erro":"Erro interno"}');
  }
});

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

server.listen(PORT, '127.0.0.1', () => {
  say(`Bilheteria local em http://localhost:${PORT}`);
  say(`Reserva: ${RESERVATION_MINUTES} min · certificados ${process.env.CERT_DELAY_MINUTES} min após o fim do evento · e-mails só no log`);
});
