'use strict';

/**
 * Login programatico al backoffice de TuPase (Auth0, tenant dev-tupase).
 *
 * Reproduce lo que hace el navegador en www.backoffice.tupaseapp.com (auth0-spa-js
 * 1.13.6 + Universal Login clasico), sin abrir la pagina:
 *
 *   1) GET  /authorize?...&code_challenge=S256(verifier)   -> 302 /login?state=<interno>
 *   2) GET  /login?state=...                                 -> HTML con _csrf (+ cookies)
 *   3) POST /usernamepassword/login {usuario, password, _csrf, state...}
 *                                                          -> HTML con form oculto (wa, wresult, wctx)
 *   4) POST /login/callback (form)                          -> 302 /authorize/resume?state=...
 *   5) GET  /authorize/resume                               -> 302 https://www.backoffice.tupaseapp.com/?code=...
 *   6) POST /oauth/token {code, code_verifier}              -> { access_token, id_token, ... }
 *
 * La API https://production.api.tupaseapp.com/sbackoffice se llama con
 * `Authorization: Bearer <id_token>` (el access_token da 401).
 *
 * Las cookies (_csrf, did, auth0...) se manejan a mano con un jar minimo porque
 * fetch de Node no tiene cookie jar. Todos los redirects se siguen a mano
 * (`redirect: 'manual'`) para poder capturar el `code` del ultimo Location.
 *
 * `step(id, state, detail)` informa cada paso para el stepper de la UI.
 */

const crypto = require('crypto');

const AUTH0 = {
  domain: 'https://dev-tupase.auth0.com',
  clientId: 'HI8fMLa4MCpo2b68c82pP0pxS7weX4pI',
  redirectUri: 'https://www.backoffice.tupaseapp.com/',
  origin: 'https://www.backoffice.tupaseapp.com',
  tenant: 'dev-tupase',
  connection: 'Username-Password-Authentication',
  scope: 'openid profile email'
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const AUTH0_CLIENT = Buffer.from(JSON.stringify({ name: 'auth0-spa-js', version: '1.13.6' })).toString('base64');

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomStr = (n = 32) => b64url(crypto.randomBytes(n));

/* ---------------- cookie jar minimo (un solo dominio) ---------------- */

function makeJar() {
  const jar = new Map();
  return {
    store(res) {
      const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      for (const c of list) {
        const [pair] = c.split(';');
        const i = pair.indexOf('=');
        if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    },
    header() { return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; '); },
    get(name) { return jar.get(name); }
  };
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// _csrf del config embebido en la pagina de login (window.atob('...')) o, si no, de cualquier aparicion literal.
function extractCsrf(html, jar) {
  const atob = /window\.atob\(\s*['"]([A-Za-z0-9+/=]+)['"]\s*\)/.exec(html);
  if (atob) {
    try {
      const cfg = JSON.parse(decodeURIComponent(escape(Buffer.from(atob[1], 'base64').toString('binary'))));
      const v = (cfg.internalOptions && cfg.internalOptions._csrf) || (cfg.extraParams && cfg.extraParams._csrf);
      if (v) return v;
    } catch (_) { /* sigue con los fallbacks */ }
  }
  const lit = /["']?_csrf["']?\s*[:=]\s*["']([^"']+)["']/.exec(html) || /name=["']_csrf["']\s+value=["']([^"']+)["']/.exec(html);
  if (lit) return lit[1];
  return jar.get('_csrf') || null; // ultimo recurso: algunos tenants aceptan el valor de la cookie
}

function hiddenInputs(html) {
  const out = {};
  const re = /<input[^>]*type=["']?hidden["']?[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const name = /name=["']([^"']+)["']/i.exec(m[0]);
    const value = /value=["']([^"']*)["']/i.exec(m[0]) || /value=([^\s>]+)/i.exec(m[0]);
    if (name) out[name[1]] = decodeEntities(value ? value[1] : '');
  }
  const action = /<form[^>]*action=["']([^"']+)["']/i.exec(html);
  return { fields: out, action: action ? decodeEntities(action[1]) : null };
}

function abs(loc) { return loc.startsWith('http') ? loc : `${AUTH0.domain}${loc}`; }

/* ---------------- flujo ---------------- */

async function login({ username, password }, log, step) {
  const st = step || (() => {});
  const L = log || (() => {});
  if (!username || !password) throw new Error('Falta usuario o contrasena de TuPase.');

  const jar = makeJar();
  const req = async (url, opts = {}) => {
    const res = await fetch(url, {
      redirect: 'manual',
      ...opts,
      headers: { 'User-Agent': UA, Cookie: jar.header(), ...(opts.headers || {}) }
    });
    jar.store(res);
    return res;
  };
  const fail = (id, msg) => { st(id, 'error', msg); throw new Error(msg); };

  const verifier = randomStr(32);
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const appState = randomStr(24);
  const nonce = randomStr(24);

  // 1) authorize -> /login
  st('auth-authorize', 'run');
  const q = new URLSearchParams({
    client_id: AUTH0.clientId, redirect_uri: AUTH0.redirectUri, scope: AUTH0.scope,
    response_type: 'code', response_mode: 'query', state: appState, nonce,
    code_challenge: challenge, code_challenge_method: 'S256', auth0Client: AUTH0_CLIENT
  });
  let res;
  try { res = await req(`${AUTH0.domain}/authorize?${q}`); }
  catch (e) { fail('auth-authorize', `No se pudo conectar con Auth0 (${e.message}).`); }
  let loc = res.headers.get('location');
  L('http', `GET /authorize <- HTTP ${res.status}${loc ? ' -> ' + loc.split('?')[0] : ''}`);
  if (!loc || !/\/login\b/.test(loc)) fail('auth-authorize', `Auth0 no redirigio a la pagina de login (HTTP ${res.status}).`);
  const loginUrl = abs(loc);
  const internalState = new URL(loginUrl).searchParams.get('state');

  res = await req(loginUrl);
  const loginHtml = await res.text();
  L('http', `GET /login <- HTTP ${res.status} (${loginHtml.length} bytes)`);
  const csrf = extractCsrf(loginHtml, jar);
  if (!internalState || !csrf) fail('auth-authorize', 'No se encontro el state/_csrf en la pagina de login de Auth0 (cambio el login de TuPase?).');
  st('auth-authorize', 'ok', 'Pagina de login de Auth0 obtenida');

  // 2) usuario + contrasena
  st('auth-credentials', 'run', username);
  res = await req(`${AUTH0.domain}/usernamepassword/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: AUTH0.domain, Referer: loginUrl, 'Auth0-Client': AUTH0_CLIENT },
    body: JSON.stringify({
      client_id: AUTH0.clientId, redirect_uri: AUTH0.redirectUri, tenant: AUTH0.tenant,
      response_type: 'code', scope: AUTH0.scope, state: internalState, nonce,
      connection: AUTH0.connection, username, password, popup_options: {}, sso: true,
      response_mode: 'query', _intstate: 'deprecated', _csrf: csrf,
      code_challenge_method: 'S256', code_challenge: challenge, auth0Client: AUTH0_CLIENT, protocol: 'oauth2'
    })
  });
  const lpBody = await res.text();
  L(res.ok ? 'http' : 'error', `POST /usernamepassword/login <- HTTP ${res.status}`);
  if (!res.ok) {
    let msg = lpBody.slice(0, 200);
    try { const j = JSON.parse(lpBody); msg = j.description || j.message || j.code || msg; } catch (_) { /* html */ }
    if (/wrong|invalid_user_password/i.test(msg)) msg = 'Usuario o contrasena incorrectos.';
    if (/too_many|blocked/i.test(msg)) msg = `Auth0 bloqueo el login: ${msg}`;
    fail('auth-credentials', msg);
  }
  const form = hiddenInputs(lpBody);
  if (!form.fields.wresult) fail('auth-credentials', 'Auth0 no devolvio el formulario de callback (wresult).');
  st('auth-credentials', 'ok', `Usuario y contrasena aceptados (${username})`);

  // 3) callback -> resume -> redirect con ?code=
  st('auth-callback', 'run');
  res = await req(form.action || `${AUTH0.domain}/login/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: AUTH0.domain, Referer: `${AUTH0.domain}/` },
    body: new URLSearchParams(form.fields).toString()
  });
  loc = res.headers.get('location');
  L('http', `POST /login/callback <- HTTP ${res.status}${loc ? ' -> ' + loc.split('?')[0] : ''}`);
  let code = null;
  for (let hop = 0; hop < 6 && loc; hop++) {
    const u = new URL(abs(loc));
    if (u.origin === AUTH0.origin) {
      if (u.searchParams.get('error')) fail('auth-callback', `Auth0: ${u.searchParams.get('error_description') || u.searchParams.get('error')}`);
      if (u.searchParams.get('state') !== appState) fail('auth-callback', 'El state devuelto no coincide (posible respuesta ajena).');
      code = u.searchParams.get('code');
      break;
    }
    res = await req(u.toString());
    loc = res.headers.get('location');
    L('http', `GET ${u.pathname} <- HTTP ${res.status}${loc ? ' -> ' + loc.split('?')[0] : ''}`);
  }
  if (!code) fail('auth-callback', 'No se obtuvo el codigo de autorizacion (el redirect no llego al backoffice).');
  st('auth-callback', 'ok', 'Codigo de autorizacion recibido');

  // 4) canje del code (PKCE)
  st('auth-token', 'run');
  res = await fetch(`${AUTH0.domain}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: AUTH0.origin, Referer: AUTH0.redirectUri, 'User-Agent': UA, 'Auth0-Client': AUTH0_CLIENT },
    body: JSON.stringify({ client_id: AUTH0.clientId, code_verifier: verifier, grant_type: 'authorization_code', code, redirect_uri: AUTH0.redirectUri })
  });
  const tokBody = await res.text();
  L(res.ok ? 'http' : 'error', `POST /oauth/token <- HTTP ${res.status}`);
  let tok = null;
  try { tok = JSON.parse(tokBody); } catch (_) { /* ignore */ }
  if (!res.ok || !tok || !tok.id_token) {
    fail('auth-token', `No se pudo canjear el token: ${(tok && (tok.error_description || tok.error)) || tokBody.slice(0, 200)}`);
  }

  // OJO: la API sbackoffice acepta el **id_token** como Bearer (verificado: con el
  // access_token, que es un JWE sin audience, responde 401). El id_token dura 7 dias.
  let claims = {};
  try { claims = JSON.parse(Buffer.from(String(tok.id_token).split('.')[1], 'base64').toString('utf8')) || {}; }
  catch (_) { /* ignore */ }
  const expiresAt = claims.exp ? claims.exp * 1000 : Date.now() + (Number(tok.expires_in) || 86400) * 1000;
  st('auth-token', 'ok', `Token obtenido · vence ${new Date(expiresAt).toLocaleString()}`);

  return { token: tok.id_token, expiresAt, email: claims.email || username };
}

module.exports = { login };
