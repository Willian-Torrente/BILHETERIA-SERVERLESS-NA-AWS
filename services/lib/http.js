import { log } from './log.js';

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function json(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
    body: JSON.stringify(body),
  };
}

// O API Gateway (HTTP API) entrega listas do JWT como texto: "[organizadores portaria]".
export function parseGroups(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  const text = String(raw).trim();
  if (text.startsWith('[') && text.includes('"')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // segue para o formato sem aspas
    }
  }
  return text.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean);
}

export function userFrom(event) {
  const claims = event?.requestContext?.authorizer?.jwt?.claims;
  if (!claims?.sub) return null;
  return {
    sub: claims.sub,
    email: claims.email,
    name: claims.name || claims.email,
    groups: parseGroups(claims['cognito:groups']),
  };
}

export function rawBody(event) {
  if (!event?.body) return '';
  return event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
}

export function parseBody(event) {
  const raw = rawBody(event);
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' ? value : {};
  } catch {
    throw new HttpError(400, 'O corpo da requisição não é um JSON válido');
  }
}

export function requireUser(req) {
  if (!req.user?.sub) throw new HttpError(401, 'Faça login para continuar');
  return req.user;
}

export function requireGroup(req, ...groups) {
  const user = requireUser(req);
  if (!groups.some((g) => user.groups.includes(g))) {
    throw new HttpError(403, 'Você não tem permissão para esta ação');
  }
  return user;
}

/**
 * Roteador mínimo para o payload 2.0 do HTTP API.
 * As chaves são o routeKey configurado no API Gateway, por exemplo "GET /api/events/{id}".
 */
export function router(routes) {
  return async (event) => {
    const route = routes[event?.routeKey];
    if (!route) return json(404, { erro: 'Rota não encontrada' });
    let body;
    const req = {
      event,
      params: event.pathParameters || {},
      query: event.queryStringParameters || {},
      headers: event.headers || {},
      user: userFrom(event),
      get body() {
        if (body === undefined) body = parseBody(event);
        return body;
      },
    };
    try {
      return await route(req);
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { erro: err.message, ...err.extra });
      log.error('erro_nao_tratado', { rota: event.routeKey, erro: err.message, tipo: err.name });
      return json(500, { erro: 'Erro interno. Tente de novo em instantes.' });
    }
  };
}
