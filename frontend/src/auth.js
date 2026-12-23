// Login com o Cognito (página de login hospedada), fluxo "authorization code" com PKCE.
// O site é estático e público: não guarda segredo nenhum, só o id do cliente do Cognito.

export const config = () => window.BILHETERIA_CONFIG ?? {};
const SESSION = 'bilheteria.sessao';
const PKCE = 'bilheteria.pkce';
const redirectUri = () => `${location.origin}/`;

function base64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(size = 48) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

// Modo local (npm run local): sem Cognito, a pessoa escolhe nome, e-mail e grupos.
const localMode = () => Boolean(config().localAuth);

export function localLogin({ name, email, groups }) {
  const enc = (obj) => base64url(new TextEncoder().encode(JSON.stringify(obj)));
  const sub = `local-${email.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const token = `${enc({ alg: 'none' })}.${enc({ sub, name, email, 'cognito:groups': groups })}.local`;
  localStorage.setItem(SESSION, JSON.stringify({ idToken: token, expiresAt: Date.now() + 30 * 24 * 3600 * 1000 }));
}

export async function login(returnTo = location.hash || '#/') {
  if (localMode()) {
    location.hash = `#/entrar?volta=${encodeURIComponent(returnTo)}`;
    return;
  }
  const verifier = randomString();
  const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = randomString(16);
  sessionStorage.setItem(PKCE, JSON.stringify({ verifier, state, returnTo }));
  const url = new URL(`${config().cognitoDomain}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: config().clientId,
    redirect_uri: redirectUri(),
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    lang: 'pt-BR', // tela de login do Cognito em português
  });
  location.assign(url);
}

async function tokenRequest(body) {
  const res = await fetch(`${config().cognitoDomain}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config().clientId, ...body }),
  });
  if (!res.ok) throw new Error('Sua sessão expirou. Entre de novo.');
  return res.json();
}

function save(tokens, previous = {}) {
  localStorage.setItem(
    SESSION,
    JSON.stringify({
      idToken: tokens.id_token,
      refreshToken: tokens.refresh_token ?? previous.refreshToken,
      expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
    }),
  );
}

function session() {
  try {
    return JSON.parse(localStorage.getItem(SESSION) || 'null');
  } catch {
    return null;
  }
}

const clear = () => localStorage.removeItem(SESSION);

/** Volta do Cognito com ?code=...: troca o código pelos tokens. */
export async function completeLogin() {
  const params = new URLSearchParams(location.search);
  if (!params.has('code') && !params.has('error')) return false;
  const saved = JSON.parse(sessionStorage.getItem(PKCE) || 'null');
  sessionStorage.removeItem(PKCE);
  history.replaceState(null, '', `${location.pathname}${saved?.returnTo ?? '#/'}`);
  if (!params.get('code') || !saved || saved.state !== params.get('state')) {
    throw new Error('Não foi possível concluir o login. Tente de novo.');
  }
  save(
    await tokenRequest({
      grant_type: 'authorization_code',
      code: params.get('code'),
      redirect_uri: redirectUri(),
      code_verifier: saved.verifier,
    }),
  );
  return true;
}

/** Token válido para chamar a API (renova sozinho perto de expirar). */
export async function idToken() {
  const s = session();
  if (!s) return null;
  if (Date.now() < s.expiresAt - 60_000) return s.idToken;
  if (!s.refreshToken) {
    clear();
    return null;
  }
  try {
    save(await tokenRequest({ grant_type: 'refresh_token', refresh_token: s.refreshToken }), s);
    return session().idToken;
  } catch {
    clear();
    return null;
  }
}

export function currentUser() {
  const s = session();
  if (!s?.idToken) return null;
  try {
    const b64 = s.idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
    return {
      sub: payload.sub,
      name: payload.name || payload.email,
      email: payload.email,
      groups: payload['cognito:groups'] ?? [],
    };
  } catch {
    return null;
  }
}

export const inGroup = (user, ...groups) => Boolean(user && groups.some((g) => user.groups.includes(g)));

export function logout() {
  clear();
  if (localMode()) {
    location.hash = '#/';
    location.reload();
    return;
  }
  const url = new URL(`${config().cognitoDomain}/logout`);
  url.search = new URLSearchParams({ client_id: config().clientId, logout_uri: redirectUri() });
  location.assign(url);
}
