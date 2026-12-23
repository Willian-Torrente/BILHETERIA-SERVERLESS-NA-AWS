import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { sleep } from './db.js';

const events = new EventBridgeClient({});

/**
 * Publica eventos de domínio no barramento, em lotes de 10 (limite do PutEvents),
 * repetindo só as entradas que falharem.
 * entries: [{ source, type, detail }]
 */
export async function publish(entries) {
  const bus = process.env.EVENT_BUS_NAME;
  for (let i = 0; i < entries.length; i += 10) {
    let batch = entries.slice(i, i + 10).map((e) => ({
      EventBusName: bus,
      Source: e.source,
      DetailType: e.type,
      Detail: JSON.stringify(e.detail),
    }));
    for (let attempt = 0; batch.length > 0; attempt++) {
      const result = await events.send(new PutEventsCommand({ Entries: batch }));
      if (!result.FailedEntryCount) break;
      if (attempt === 3) throw new Error(`${result.FailedEntryCount} eventos não foram publicados`);
      batch = batch.filter((_, idx) => result.Entries?.[idx]?.ErrorCode);
      await sleep(100 * 2 ** attempt);
    }
  }
}
