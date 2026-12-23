// Horários dos agendamentos de cada evento (EventBridge Scheduler).
const MINUTE = 60_000;
const MIN_LEAD = 2 * MINUTE; // o Scheduler não aceita horário no passado

/** Lembrete 24 h antes do início. Evento muito próximo: avisa em 2 minutos. Já começou: nada. */
export function reminderAt(startsAt, now = new Date()) {
  const start = new Date(startsAt).getTime();
  const earliest = now.getTime() + MIN_LEAD;
  if (start <= earliest) return null;
  return new Date(Math.max(start - 24 * 60 * MINUTE, earliest));
}

/** Certificados algum tempo depois do fim, para dar margem a check-ins atrasados. */
export function certificatesAt(endsAt, now = new Date(), delayMinutes = 60) {
  const target = new Date(endsAt).getTime() + delayMinutes * MINUTE;
  return new Date(Math.max(target, now.getTime() + MIN_LEAD));
}

/** Expressão do Scheduler para execução única, em UTC: at(2026-12-21T10:00:00). */
export function atExpression(date) {
  return `at(${date.toISOString().slice(0, 19)})`;
}
