// Datas e valores sempre exibidos no fuso de Brasília, mesmo que a Lambda rode em UTC.
export const TIME_ZONE = 'America/Sao_Paulo';

const dayFormat = new Intl.DateTimeFormat('pt-BR', {
  timeZone: TIME_ZONE,
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const dateTimeFormat = new Intl.DateTimeFormat('pt-BR', {
  timeZone: TIME_ZONE,
  dateStyle: 'full',
  timeStyle: 'short',
});
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export const formatDay = (iso) => dayFormat.format(new Date(iso));
export const formatDateTime = (iso) => dateTimeFormat.format(new Date(iso));
export const formatMoney = (cents) => money.format(cents / 100);

/** "21 de dezembro de 2026" ou "de 21 de dezembro de 2026 a 22 de dezembro de 2026". */
export function formatPeriod(startIso, endIso) {
  const start = formatDay(startIso);
  const end = formatDay(endIso ?? startIso);
  return start === end ? start : `de ${start} a ${end}`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
