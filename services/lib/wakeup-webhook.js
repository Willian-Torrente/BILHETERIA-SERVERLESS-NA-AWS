import { HttpError } from './http.js';
import { normalizarBoleto } from './wakeup-api.js';

export function parseWakeupWebhook(raw) {
  let body;
  try {
    body = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new HttpError(400, 'Corpo de webhook inválido');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Corpo de webhook inválido');
  }

  const eventName = body?.evento ?? body?.event ?? body?.type;
  if (!['boleto.emitido', 'boleto.liquidado'].includes(eventName)) {
    throw new HttpError(400, 'Evento Wakeup não reconhecido');
  }

  const source = body.boleto && typeof body.boleto === 'object' ? { ...body, ...body.boleto } : body;
  const externalId = source.external_id ?? source.id_fatura ?? source.invoice_id;
  if (typeof externalId !== 'string' || !/^[0-9A-Z]{12}$/.test(externalId)) {
    throw new HttpError(400, 'Identificador externo do pedido inválido');
  }

  const boleto = normalizarBoleto({
    id: source.boleto_id ?? source.id,
    external_id: externalId,
    nosso_numero: source.nosso_numero,
    situacao: source.situacao ?? (eventName === 'boleto.liquidado' ? 'LIQUIDADO' : 'PENDENTE'),
    vencimento: source.vencimento,
    valor: source.valor_original ?? source.valor,
    valor_pago: source.valor_pago,
    paid_value: source.paid_value,
    confirm_date: source.confirm_date,
    data_pagamento: source.data_pagamento,
    data_liquidacao: source.data_liquidacao,
    codigo_barras: source.codigo_barras ?? source.barcode,
    linha_digitavel: source.linha_digitavel ?? source.linhaDigitavel ?? source.digitable_line,
    qrcode_pix: source.qrcode_pix,
    pixCode: source.pixCode,
    qrcode: source.qrcode,
    pdf_url: source.pdf_url,
    pdf: source.pdf,
  });

  if (eventName === 'boleto.liquidado' && (!Number.isInteger(boleto.paidAmountCents) || boleto.paidAmountCents < 0)) {
    throw new HttpError(400, 'Evento liquidado sem valor_pago válido');
  }

  return {
    eventName,
    eventId: typeof body.event_id === 'string' ? body.event_id : undefined,
    externalId,
    boleto,
    settled: eventName === 'boleto.liquidado' && boleto.status === 'LIQUIDADO',
  };
}
