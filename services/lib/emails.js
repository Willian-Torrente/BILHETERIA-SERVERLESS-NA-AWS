import { escapeHtml as esc, formatDateTime, formatMoney, formatPeriod } from './format.js';

// Modelos dos e-mails. Funções puras: recebem os dados e devolvem { to, subject, text, html }.

function layout(title, bodyHtml) {
  return `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f4f6fb">
<div style="font-family:Arial,Helvetica,sans-serif;color:#1f2937;max-width:560px;margin:0 auto;padding:24px">
<h2 style="color:#1d4ed8;margin-top:0">${esc(title)}</h2>
${bodyHtml}
<p style="color:#6b7280;font-size:12px;margin-top:32px">Você recebeu este e-mail porque comprou ou recebeu um ingresso na Bilheteria.</p>
</div></body></html>`;
}

const button = (href, label) =>
  `<p><a href="${esc(href)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${esc(label)}</a></p>`;

const ticketRows = (tickets) =>
  tickets
    .map(
      (t) =>
        `<li style="margin-bottom:6px"><strong>${esc(t.optionName)}</strong> · ${esc(t.holderName)}<br><code style="font-size:15px">${esc(t.code)}</code></li>`,
    )
    .join('');

export function orderEmail({ order, tickets, siteUrl }) {
  const link = `${siteUrl}/#/ingressos`;
  const when = formatDateTime(order.eventStartsAt);
  const text = [
    `Olá, ${order.buyerName}!`,
    '',
    `Pagamento confirmado (${formatMoney(order.totalCents)}). Seus ingressos para "${order.eventTitle}" estão prontos.`,
    `Quando: ${when}`,
    '',
    ...tickets.map((t) => `- ${t.optionName} (${t.holderName}): ${t.code}`),
    '',
    `Na portaria, mostre o QR code que está em: ${link}`,
  ].join('\n');
  const html = layout(
    'Seus ingressos estão prontos',
    `<p>Olá, ${esc(order.buyerName)}! Pagamento confirmado (${esc(formatMoney(order.totalCents))}).</p>
<p><strong>${esc(order.eventTitle)}</strong><br>${esc(when)}</p>
<ul style="padding-left:18px">${ticketRows(tickets)}</ul>
<p>Na portaria, mostre o QR code de cada ingresso.</p>${button(link, 'Ver meus ingressos')}`,
  );
  return { to: order.buyerEmail, subject: `Seus ingressos: ${order.eventTitle}`, text, html };
}

export function reminderEmail({ event, tickets, siteUrl }) {
  const link = `${siteUrl}/#/ingressos`;
  const when = formatDateTime(event.startsAt);
  const holder = tickets[0];
  const text = [
    `Olá, ${holder.holderName}!`,
    '',
    `Lembrete: "${event.title}" acontece ${when}.`,
    `Local: ${event.venue}`,
    '',
    ...tickets.map((t) => `- ${t.optionName}: ${t.code}`),
    '',
    `Leve o QR code do ingresso: ${link}`,
    tickets.some((t) => t.halfPrice) ? 'Meia-entrada: leve o documento que comprova o direito.' : '',
  ].join('\n');
  const html = layout(
    `Falta pouco: ${event.title}`,
    `<p>Olá, ${esc(holder.holderName)}! O evento acontece <strong>${esc(when)}</strong>.</p>
<p>Local: ${esc(event.venue)}</p>
<ul style="padding-left:18px">${ticketRows(tickets)}</ul>
${tickets.some((t) => t.halfPrice) ? '<p><strong>Meia-entrada:</strong> leve o documento que comprova o direito.</p>' : ''}
${button(link, 'Abrir meus ingressos')}`,
  );
  return { to: holder.holderEmail, subject: `Lembrete: ${event.title}`, text, html };
}

export function certificateEmail({ cert, to, siteUrl }) {
  const page = `${siteUrl}/#/certificado/${cert.code}`;
  const pdf = `${siteUrl}/api/certificates/${cert.code}/pdf`;
  const period = formatPeriod(cert.eventStartsAt, cert.eventEndsAt);
  const text = [
    `Olá, ${cert.holderName}!`,
    '',
    `Seu certificado de participação em "${cert.eventTitle}" (${period}) está disponível.`,
    `PDF: ${pdf}`,
    `Código de validação: ${cert.code} (qualquer pessoa pode conferir em ${page})`,
  ].join('\n');
  const html = layout(
    'Seu certificado chegou',
    `<p>Olá, ${esc(cert.holderName)}! Obrigado por participar de <strong>${esc(cert.eventTitle)}</strong>.</p>
${button(pdf, 'Baixar o certificado (PDF)')}
<p>Código de validação: <code>${esc(cert.code)}</code><br>Qualquer pessoa pode conferir a autenticidade em <a href="${esc(page)}">${esc(page)}</a>.</p>`,
  );
  return { to, subject: `Certificado: ${cert.eventTitle}`, text, html };
}
