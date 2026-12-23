const DEFAULT_API_BASE_URL = 'https://app.wakeupsolution.com/api';
const REQUEST_TIMEOUT_MS = 10_000;

export class WakeupApiError extends Error {
  constructor(status, message, { retryable = false, response = null } = {}) {
    super(message);
    this.name = 'WakeupApiError';
    this.status = status;
    this.retryable = retryable;
    this.response = response;
  }
}

function apiBase() {
  return (process.env.WAKEUP_API_BASE_URL || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
}

function boletoFrom(response) {
  return response?.data?.boleto ?? response?.boleto ?? null;
}

async function request(method, path, token, body) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  let payload;

  try {
    response = await fetch(`${apiBase()}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type') || '';
    payload = contentType.includes('json') ? await response.json() : null;
  } catch (err) {
    throw new WakeupApiError(0, 'Não foi possível confirmar a resposta da Wakeup', { retryable: true });
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    const message = typeof payload?.message === 'string' ? payload.message.slice(0, 300) : 'A Wakeup recusou a operação';
    throw new WakeupApiError(response.status, message, { retryable, response: payload });
  }

  return { status: response.status, body: payload };
}

export async function emitirBoleto({ token, externalId, valueCents, dueDate, customer }) {
  const result = await request('POST', '/boletos', token, {
    cliente: customer,
    vencimento: dueDate,
    valor: Number((valueCents / 100).toFixed(2)),
    external_id: externalId,
  });

  if (result.status === 202) return { processing: true, boleto: null, response: result.body };
  const boleto = boletoFrom(result.body);
  if (!boleto) throw new WakeupApiError(result.status, 'Resposta da Wakeup sem dados do boleto', { retryable: true });
  return { processing: false, boleto, response: result.body };
}

export async function consultarBoleto({ token, identifier }) {
  try {
    const result = await request('GET', `/boletos/${encodeURIComponent(identifier)}`, token);
    return boletoFrom(result.body);
  } catch (err) {
    if (err instanceof WakeupApiError && err.status === 404) return null;
    throw err;
  }
}

export async function baixarPdfBoleto({ token, identifier }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${apiBase()}/boletos/${encodeURIComponent(identifier)}/pdf`, {
      method: 'GET',
      headers: { accept: 'application/pdf', authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    if (!response.ok) {
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      throw new WakeupApiError(response.status, 'A Wakeup não conseguiu fornecer o PDF do boleto', { retryable });
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/pdf')) {
      throw new WakeupApiError(response.status, 'A Wakeup retornou um arquivo que não é PDF');
    }
    return Buffer.from(await response.arrayBuffer());
  } catch (err) {
    if (err instanceof WakeupApiError) throw err;
    throw new WakeupApiError(0, 'Não foi possível baixar o PDF na Wakeup', { retryable: true });
  } finally {
    clearTimeout(timeout);
  }
}

export async function cancelarBoleto({ token, identifier }) {
  const result = await request('POST', `/boletos/${encodeURIComponent(identifier)}/cancelar`, token);
  return { status: result.status, response: result.body };
}

export function normalizarBoleto(boleto) {
  if (!boleto || typeof boleto !== 'object') return null;
  const amount = boleto.valor;
  const paidAmount = boleto.valor_pago ?? boleto.paid_value;
  return {
    provider: 'wakeup',
    boletoId: boleto.id ?? null,
    externalId: boleto.external_id ?? boleto.id_fatura ?? null,
    nossoNumero: boleto.nosso_numero ?? null,
    status: typeof (boleto.situacao ?? boleto.status) === 'string'
      ? (boleto.situacao ?? boleto.status).toUpperCase()
      : null,
    dueDate: boleto.vencimento ?? boleto.due_date ?? null,
    amountCents: amount !== undefined && amount !== null && amount !== '' && Number.isFinite(Number(amount))
      ? Math.round(Number(amount) * 100)
      : null,
    paidAmountCents: paidAmount !== undefined && paidAmount !== null && paidAmount !== '' && Number.isFinite(Number(paidAmount))
      ? Math.round(Number(paidAmount) * 100)
      : null,
    paidAt: boleto.confirm_date ?? boleto.data_pagamento ?? boleto.data_liquidacao ?? null,
    barcode: boleto.codigo_barras ?? boleto.barcode ?? null,
    digitableLine: boleto.linha_digitavel ?? boleto.linhaDigitavel ?? boleto.digitable_line ?? null,
    pixCode: boleto.qrcode ?? boleto.qrcode_pix ?? boleto.pixCode ?? boleto.pix ?? null,
    pdfUrl: boleto.pdf ?? boleto.pdf_api ?? boleto.pdf_url ?? null,
  };
}

export function dataVencimentoAposDias(days, now = new Date()) {
  if (!Number.isInteger(days) || days < 1) throw new WakeupApiError(0, 'Prazo de vencimento Wakeup não configurado');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  const date = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day) + days));
  return date.toISOString().slice(0, 10);
}
