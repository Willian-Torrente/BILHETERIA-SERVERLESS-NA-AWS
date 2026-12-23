import { HttpError } from './http.js';

export const MAX_TICKETS_PER_ORDER = 10;

export function text(value, field, { min = 1, max = 200, optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined;
    throw new HttpError(400, `Campo obrigatório: ${field}`);
  }
  if (typeof value !== 'string') throw new HttpError(400, `${field} deve ser texto`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new HttpError(400, `${field} deve ter entre ${min} e ${max} caracteres`);
  }
  return trimmed;
}

export function integer(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, `${field} deve ser um número inteiro entre ${min} e ${max}`);
  }
  return n;
}

export function isoDate(value, field) {
  if (typeof value !== 'string' || !value) throw new HttpError(400, `Campo obrigatório: ${field}`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `${field} não é uma data válida`);
  return date.toISOString();
}

export function email(value, field) {
  const v = text(value, field, { min: 5, max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new HttpError(400, `${field} não é um e-mail válido`);
  return v;
}

/** Dados mínimos de cobrança exigidos pela emissão direta de boleto da Wakeup. */
export function billingCustomer(value, fallback = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Informe os dados de cobrança do comprador');
  }
  const tipoPessoa = text(value.tipo_pessoa, 'tipo_pessoa', { max: 2 }).toLowerCase();
  if (!['pf', 'pj'].includes(tipoPessoa)) throw new HttpError(400, 'tipo_pessoa deve ser pf ou pj');

  const documento = text(value.documento, 'documento', { max: 24 })
    .replace(/[.\-/\s]/g, '')
    .toUpperCase();
  const documentLength = tipoPessoa === 'pf' ? 11 : 14;
  if (documento.length !== documentLength || !/^[0-9A-Z]+$/.test(documento)) {
    throw new HttpError(400, `documento deve ter ${documentLength} caracteres válidos`);
  }

  const cep = text(value.cep, 'cep', { max: 12 }).replace(/\D/g, '');
  if (!/^\d{8}$/.test(cep)) throw new HttpError(400, 'cep deve conter 8 dígitos');

  const uf = text(value.uf, 'uf', { max: 2 }).toUpperCase();
  if (!/^[A-Z]{2}$/.test(uf)) throw new HttpError(400, 'uf deve conter a sigla de 2 letras');

  let telefone;
  if (value.telefone) {
    telefone = text(value.telefone, 'telefone', { max: 24 }).replace(/\D/g, '');
    if (telefone.length < 8 || telefone.length > 15) throw new HttpError(400, 'telefone inválido');
  }
  const emailValue = typeof value.email === 'string' && value.email.trim() ? value.email : fallback.email;

  return {
    tipo_pessoa: tipoPessoa,
    documento,
    nome: text(value.nome ?? fallback.name, 'nome', { max: 120 }),
    logradouro: text(value.logradouro, 'logradouro', { max: 120 }),
    numero: text(value.numero, 'numero', { max: 20 }),
    bairro: text(value.bairro, 'bairro', { max: 80 }),
    cep,
    cidade: text(value.cidade, 'cidade', { max: 80 }),
    uf,
    ...(telefone ? { telefone } : {}),
    ...(emailValue ? { email: email(emailValue, 'email') } : {}),
  };
}

/** Itens de um pedido: [{ optionId, qty }], sem repetir opção e com teto de ingressos. */
export function orderItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 5) {
    throw new HttpError(400, 'Escolha de 1 a 5 opções de ingresso');
  }
  const seen = new Set();
  let total = 0;
  const result = items.map((item) => {
    const optionId = text(item?.optionId, 'optionId', { max: 20 });
    if (seen.has(optionId)) throw new HttpError(400, 'A mesma opção aparece duas vezes no pedido');
    seen.add(optionId);
    const qty = integer(item?.qty, 'qty', { min: 1, max: MAX_TICKETS_PER_ORDER });
    total += qty;
    return { optionId, qty };
  });
  if (total > MAX_TICKETS_PER_ORDER) {
    throw new HttpError(400, `No máximo ${MAX_TICKETS_PER_ORDER} ingressos por pedido`);
  }
  return result;
}
