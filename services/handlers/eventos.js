// Cadastro de evento e opções de ingresso (organizador) + vitrine pública.
import { PutCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  SchedulerClient,
  CreateScheduleCommand,
  UpdateScheduleCommand,
  DeleteScheduleCommand,
} from '@aws-sdk/client-scheduler';
import { ddb, table, keys, queryAll, isConditionalFailure, cancellationCodes } from '../lib/db.js';
import { router, json, HttpError, requireGroup } from '../lib/http.js';
import { text, integer, isoDate } from '../lib/validate.js';
import { newId } from '../lib/ids.js';
import { loadEvent, publicEvent, publicOption } from '../lib/catalog.js';
import { reminderAt, certificatesAt, atExpression } from '../lib/schedule.js';
import { log } from '../lib/log.js';

const scheduler = new SchedulerClient({});
const ORGANIZERS = 'organizadores';
const STATUSES = ['RASCUNHO', 'PUBLICADO', 'CANCELADO'];
const MAX_OPTIONS = 10;

async function ownEvent(req) {
  const user = requireGroup(req, ORGANIZERS);
  const data = await loadEvent(req.params.id);
  if (!data || data.event.organizerId !== user.sub) throw new HttpError(404, 'Evento não encontrado');
  return { user, ...data };
}

function eventFields(body, current = {}) {
  const pick = (field) => (body[field] !== undefined ? body[field] : current[field]);
  const fields = {
    title: text(pick('title'), 'title', { min: 3, max: 120 }),
    description: text(pick('description'), 'description', { max: 2000, optional: true }) ?? '',
    venue: text(pick('venue'), 'venue', { min: 3, max: 200 }),
    startsAt: isoDate(pick('startsAt'), 'startsAt'),
    endsAt: isoDate(pick('endsAt'), 'endsAt'),
    workloadHours: integer(pick('workloadHours') ?? 0, 'workloadHours', { min: 0, max: 500 }),
  };
  if (new Date(fields.endsAt) <= new Date(fields.startsAt)) {
    throw new HttpError(400, 'O fim do evento precisa ser depois do início');
  }
  return fields;
}

// ---------- Agendamentos do evento: lembrete (24 h antes) e certificados (depois do fim) ----------

async function upsertSchedule(name, at, targetArn, input) {
  if (!at) return deleteSchedule(name);
  const params = {
    Name: name,
    GroupName: process.env.SCHEDULE_GROUP,
    ScheduleExpression: atExpression(at),
    ScheduleExpressionTimezone: 'UTC',
    FlexibleTimeWindow: { Mode: 'OFF' },
    ActionAfterCompletion: 'DELETE',
    Target: {
      Arn: targetArn,
      RoleArn: process.env.SCHEDULER_ROLE_ARN,
      Input: JSON.stringify(input),
      RetryPolicy: { MaximumRetryAttempts: 5, MaximumEventAgeInSeconds: 3600 },
    },
  };
  try {
    await scheduler.send(new UpdateScheduleCommand(params));
  } catch (err) {
    if (err.name !== 'ResourceNotFoundException') throw err;
    await scheduler.send(new CreateScheduleCommand(params));
  }
}

async function deleteSchedule(name) {
  try {
    await scheduler.send(new DeleteScheduleCommand({ Name: name, GroupName: process.env.SCHEDULE_GROUP }));
  } catch (err) {
    if (err.name !== 'ResourceNotFoundException') throw err;
  }
}

async function syncSchedules(event) {
  const reminder = `lembrete-${event.id}`;
  const certificates = `certificados-${event.id}`;
  if (event.status !== 'PUBLICADO') {
    await Promise.all([deleteSchedule(reminder), deleteSchedule(certificates)]);
    return;
  }
  const now = new Date();
  const delay = Number(process.env.CERT_DELAY_MINUTES || 60);
  await Promise.all([
    event.reminderSentAt
      ? Promise.resolve()
      : upsertSchedule(reminder, reminderAt(event.startsAt, now), process.env.AVISOS_FN_ARN, {
          action: 'lembrete',
          eventId: event.id,
        }),
    event.certificatesIssuedAt
      ? Promise.resolve()
      : upsertSchedule(
          certificates,
          certificatesAt(event.endsAt, now, delay),
          process.env.CERTIFICADOS_FN_ARN,
          { action: 'gerar', eventId: event.id },
        ),
  ]);
}

// ---------- Rotas ----------

async function listPublished() {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const items = await queryAll({
    IndexName: 'gsi1',
    KeyConditionExpression: 'gsi1pk = :p AND gsi1sk >= :since',
    ExpressionAttributeValues: { ':p': 'EVENTS#PUBLICADO', ':since': since },
  });
  return json(200, { eventos: items.map(publicEvent) });
}

async function getPublished(req) {
  const data = await loadEvent(req.params.id);
  if (!data || data.event.status !== 'PUBLICADO') throw new HttpError(404, 'Evento não encontrado');
  return json(200, { evento: publicEvent(data.event), opcoes: data.options.map(publicOption) });
}

async function listMine(req) {
  const user = requireGroup(req, ORGANIZERS);
  const items = await queryAll({
    IndexName: 'gsi2',
    KeyConditionExpression: 'gsi2pk = :p',
    ExpressionAttributeValues: { ':p': `ORG#${user.sub}` },
    ScanIndexForward: false,
  });
  return json(200, { eventos: items.map((e) => ({ ...publicEvent(e), checkins: e.checkins ?? 0 })) });
}

async function getMine(req) {
  const { event, options } = await ownEvent(req);
  return json(200, {
    evento: { ...publicEvent(event), checkins: event.checkins ?? 0 },
    opcoes: options.map((o) => ({ ...publicOption(o), sold: o.capacity - o.available })),
  });
}

async function createEvent(req) {
  const user = requireGroup(req, ORGANIZERS);
  const fields = eventFields(req.body);
  const id = newId(12);
  const now = new Date().toISOString();
  const item = {
    ...keys.event(id),
    type: 'EVENT',
    id,
    ...fields,
    status: 'RASCUNHO',
    organizerId: user.sub,
    organizerName: user.name,
    checkins: 0,
    createdAt: now,
    updatedAt: now,
    gsi1pk: 'EVENTS#RASCUNHO',
    gsi1sk: fields.startsAt,
    gsi2pk: `ORG#${user.sub}`,
    gsi2sk: fields.startsAt,
  };
  await ddb.send(
    new PutCommand({ TableName: table(), Item: item, ConditionExpression: 'attribute_not_exists(pk)' }),
  );
  log.info('evento_criado', { eventId: id });
  return json(201, { evento: publicEvent(item) });
}

async function updateEvent(req) {
  const { event, options } = await ownEvent(req);
  const body = req.body;
  if (event.status === 'CANCELADO') throw new HttpError(409, 'Evento cancelado não pode ser alterado');

  const fields = eventFields(body, event);
  const status = body.status ?? event.status;
  if (!STATUSES.includes(status)) throw new HttpError(400, `status deve ser um de: ${STATUSES.join(', ')}`);
  if (event.status === 'PUBLICADO' && status === 'RASCUNHO') {
    throw new HttpError(409, 'Evento publicado não volta para rascunho. Se precisar, cancele.');
  }
  if (status === 'PUBLICADO') {
    if (options.length === 0) throw new HttpError(409, 'Cadastre ao menos uma opção de ingresso antes de publicar');
    if (new Date(fields.startsAt) <= new Date()) throw new HttpError(409, 'A data de início já passou');
  }
  if (status === 'CANCELADO' && options.some((o) => o.available < o.capacity)) {
    // Cancelar com ingresso vendido exige estorno de cada pedido: fica para um fluxo próprio.
    throw new HttpError(409, 'Este evento já tem ingressos vendidos. O cancelamento precisa de estorno e não é feito por aqui.');
  }

  const updatedAt = new Date().toISOString();
  const update = {
    TableName: table(),
    Key: keys.event(event.id),
    UpdateExpression:
      'SET #title = :title, #desc = :desc, #venue = :venue, #start = :start, #end = :end, #hours = :hours, #st = :st, #upd = :upd, gsi1pk = :g1, gsi1sk = :start, gsi2sk = :start',
    ConditionExpression: '#st = :current',
    ExpressionAttributeNames: {
      '#title': 'title',
      '#desc': 'description',
      '#venue': 'venue',
      '#start': 'startsAt',
      '#end': 'endsAt',
      '#hours': 'workloadHours',
      '#st': 'status',
      '#upd': 'updatedAt',
    },
    ExpressionAttributeValues: {
      ':title': fields.title,
      ':desc': fields.description,
      ':venue': fields.venue,
      ':start': fields.startsAt,
      ':end': fields.endsAt,
      ':hours': fields.workloadHours,
      ':st': status,
      ':upd': updatedAt,
      ':g1': `EVENTS#${status}`,
      ':current': event.status,
    },
    ReturnValues: 'ALL_NEW',
  };

  let updated;
  if (status === 'CANCELADO') {
    // Confere as vagas na mesma transação que cancela o evento. A compra também verifica
    // PUBLICADO dentro da própria transação, então compra e cancelamento ficam serializados.
    const transactionUpdate = { ...update };
    delete transactionUpdate.ReturnValues;
    const transaction = [
      { Update: transactionUpdate },
      ...options.map((option) => ({
        ConditionCheck: {
          TableName: table(),
          Key: keys.option(event.id, option.id),
          ConditionExpression: '#avail = :capacity',
          ExpressionAttributeNames: { '#avail': 'available' },
          ExpressionAttributeValues: { ':capacity': option.capacity },
        },
      })),
    ];
    try {
      await ddb.send(new TransactWriteCommand({ TransactItems: transaction }));
    } catch (err) {
      const codes = cancellationCodes(err);
      if (codes?.some((code) => code === 'ConditionalCheckFailed' || code === 'TransactionConflict')) {
        throw new HttpError(409, 'O evento recebeu uma reserva ou mudou durante o cancelamento. Recarregue e tente novamente.');
      }
      throw err;
    }
    updated = {
      ...event,
      ...fields,
      status,
      updatedAt,
      gsi1pk: `EVENTS#${status}`,
      gsi1sk: fields.startsAt,
      gsi2sk: fields.startsAt,
    };
  } else {
    const result = await ddb.send(new UpdateCommand(update)).catch((err) => {
      if (isConditionalFailure(err)) throw new HttpError(409, 'O evento mudou enquanto você editava. Recarregue a página.');
      throw err;
    });
    updated = result.Attributes;
  }

  await syncSchedules(updated);
  log.info('evento_atualizado', { eventId: event.id, status });
  return json(200, { evento: publicEvent(updated) });
}

function optionFields(body, current = {}) {
  const pick = (field, fallback) => (body[field] !== undefined ? body[field] : current[field] ?? fallback);
  return {
    name: text(pick('name'), 'name', { min: 2, max: 60 }),
    priceCents: integer(pick('priceCents'), 'priceCents', { min: 0, max: 10_000_000 }),
    capacity: integer(pick('capacity'), 'capacity', { min: 1, max: 100_000 }),
    maxPerOrder: integer(pick('maxPerOrder', 6), 'maxPerOrder', { min: 1, max: 10 }),
    halfPrice: Boolean(pick('halfPrice', false)),
  };
}

async function addOption(req) {
  const { event, options } = await ownEvent(req);
  if (event.status === 'CANCELADO') throw new HttpError(409, 'Evento cancelado');
  if (options.length >= MAX_OPTIONS) throw new HttpError(409, `No máximo ${MAX_OPTIONS} opções por evento`);
  const fields = optionFields(req.body);
  const id = newId(8);
  const item = {
    ...keys.option(event.id, id),
    type: 'OPTION',
    id,
    eventId: event.id,
    ...fields,
    available: fields.capacity,
    createdAt: new Date().toISOString(),
  };
  await ddb.send(
    new PutCommand({ TableName: table(), Item: item, ConditionExpression: 'attribute_not_exists(pk)' }),
  );
  log.info('opcao_criada', { eventId: event.id, optionId: id });
  return json(201, { opcao: publicOption(item) });
}

async function updateOption(req) {
  const { event, options } = await ownEvent(req);
  const option = options.find((o) => o.id === req.params.optionId);
  if (!option) throw new HttpError(404, 'Opção não encontrada');
  const fields = optionFields(req.body, option);
  const delta = fields.capacity - option.capacity;

  // Mudar a capacidade mexe nas vagas na mesma proporção, sem deixar ficar negativo
  // (não dá para reduzir abaixo do que já foi vendido). A condição protege contra venda simultânea.
  try {
    const result = await ddb.send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.option(event.id, option.id),
        UpdateExpression:
          'SET #name = :name, #price = :price, #cap = :cap, #avail = #avail + :delta, #max = :max, #half = :half, #upd = :upd',
        ConditionExpression: '#cap = :oldCap AND #avail >= :minAvail',
        ExpressionAttributeNames: {
          '#name': 'name',
          '#price': 'priceCents',
          '#cap': 'capacity',
          '#avail': 'available',
          '#max': 'maxPerOrder',
          '#half': 'halfPrice',
          '#upd': 'updatedAt',
        },
        ExpressionAttributeValues: {
          ':name': fields.name,
          ':price': fields.priceCents,
          ':cap': fields.capacity,
          ':delta': delta,
          ':max': fields.maxPerOrder,
          ':half': fields.halfPrice,
          ':upd': new Date().toISOString(),
          ':oldCap': option.capacity,
          ':minAvail': Math.max(0, -delta),
        },
        ReturnValues: 'ALL_NEW',
      }),
    );
    return json(200, { opcao: publicOption(result.Attributes) });
  } catch (err) {
    if (isConditionalFailure(err)) {
      throw new HttpError(409, 'Não dá para reduzir abaixo do que já foi vendido (ou houve venda agora). Recarregue e tente de novo.');
    }
    throw err;
  }
}

export const handler = router({
  'GET /api/events': listPublished,
  'GET /api/events/{id}': getPublished,
  'GET /api/org/events': listMine,
  'POST /api/org/events': createEvent,
  'GET /api/org/events/{id}': getMine,
  'PUT /api/org/events/{id}': updateEvent,
  'POST /api/org/events/{id}/options': addOption,
  'PUT /api/org/events/{id}/options/{optionId}': updateOption,
});
