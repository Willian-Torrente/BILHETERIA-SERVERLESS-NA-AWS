import { queryAll } from './db.js';

/** Evento com as suas opções de ingresso (uma única Query na partição do evento). */
export async function loadEvent(eventId) {
  const items = await queryAll({
    KeyConditionExpression: 'pk = :pk',
    ExpressionAttributeValues: { ':pk': `EVENT#${eventId}` },
  });
  const event = items.find((i) => i.sk === 'META');
  if (!event) return null;
  const options = items
    .filter((i) => i.sk.startsWith('OPTION#'))
    .sort((a, b) => a.priceCents - b.priceCents || a.name.localeCompare(b.name));
  return { event, options };
}

export function publicEvent(e) {
  return {
    id: e.id,
    title: e.title,
    description: e.description ?? '',
    venue: e.venue,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    workloadHours: e.workloadHours ?? 0,
    status: e.status,
    organizerName: e.organizerName,
  };
}

export function publicOption(o) {
  return {
    id: o.id,
    name: o.name,
    priceCents: o.priceCents,
    capacity: o.capacity,
    available: o.available,
    maxPerOrder: o.maxPerOrder,
    halfPrice: Boolean(o.halfPrice),
  };
}
