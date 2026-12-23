// Utilidades de interface. Todo texto vindo do usuário passa por html`...`, que escapa por padrão
// (o título de um evento é digitado por um organizador: sem escapar, viraria um XSS).

class Raw {
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}

export const raw = (value) => new Raw(String(value));

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const render = (v) => {
  if (v instanceof Raw) return v.value;
  if (Array.isArray(v)) return v.map(render).join('');
  if (v === null || v === undefined || v === false) return '';
  return esc(v);
};

export function html(strings, ...values) {
  return raw(strings.reduce((out, s, i) => out + s + (i < values.length ? render(values[i]) : ''), ''));
}

export function show(el, content) {
  el.innerHTML = String(content);
}

const TZ = 'America/Sao_Paulo';
const moneyFormat = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dateTimeFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short', timeZone: TZ });
const longFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full', timeStyle: 'short', timeZone: TZ });

export const money = (cents) => moneyFormat.format((cents ?? 0) / 100);
export const dateTime = (iso) => (iso ? dateTimeFormat.format(new Date(iso)) : '');
export const longDate = (iso) => (iso ? longFormat.format(new Date(iso)) : '');

/** Valor de um <input type="datetime-local"> (hora local) para ISO, e o inverso. */
export const localToIso = (value) => new Date(value).toISOString();
export function isoToLocal(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function toast(message) {
  const box = document.getElementById('aviso');
  const item = document.createElement('div');
  item.textContent = message;
  box.append(item);
  setTimeout(() => item.remove(), 4500);
}

const STATUS = {
  RESERVADO: ['Aguardando pagamento', 'alerta'],
  EMITIDO: ['Pago', 'ok'],
  EXPIRADO: ['Reserva expirada', 'erro'],
  RECUSADO: ['Pagamento recusado', 'erro'],
  CANCELADO: ['Cancelado', 'erro'],
  VALIDO: ['Válido', 'ok'],
  USADO: ['Utilizado', ''],
  RASCUNHO: ['Rascunho', 'alerta'],
  PUBLICADO: ['Publicado', 'ok'],
};

export function badge(status) {
  const [label, kind] = STATUS[status] ?? [status, ''];
  return html`<span class="selo ${kind}">${label}</span>`;
}

/** Lê um formulário como objeto simples. */
export function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}
