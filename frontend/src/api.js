import { config, idToken, login } from './auth.js';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.erro ?? body?.message ?? `Erro ${status}`);
    this.status = status;
    this.body = body ?? {};
  }
}

export const apiUrl = (path) => `${config().apiBase ?? ''}${path}`;

export async function api(method, path, { body, auth = false, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (auth) {
    const token = await idToken();
    if (!token) {
      await login();
      throw new ApiError(401, { erro: 'Faça login para continuar' });
    }
    h.authorization = `Bearer ${token}`;
  }
  const res = await fetch(apiUrl(path), {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export async function baixarArquivo(path, { auth = false, filename = 'download' } = {}) {
  const headers = {};
  if (auth) {
    const token = await idToken();
    if (!token) {
      await login();
      throw new ApiError(401, { erro: 'Faça login para continuar' });
    }
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetch(apiUrl(path), { headers });
  if (!response.ok) {
    const body = (response.headers.get('content-type') ?? '').includes('json') ? await response.json() : null;
    throw new ApiError(response.status, body);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
