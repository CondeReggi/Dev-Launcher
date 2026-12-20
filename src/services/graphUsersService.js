'use strict';

/**
 * Microsoft Graph - usuarios del tenant B2C (DUCSA: appcnvtst / appcnvprd).
 *
 * Flujo:
 *   1) client_credentials a https://login.microsoftonline.com/<tenantId>/oauth2/v2.0/token
 *      con scope https://graph.microsoft.com/.default => access_token.
 *   2) GET https://graph.microsoft.com/v1.0/users?$top=999&$select=<campos> (incluye
 *      las extension properties: extension_<extensionAppId>_<Prop>).
 *   3) GET https://graph.microsoft.com/v1.0/users/{id}?$select=... para detalle.
 *   4) PATCH https://graph.microsoft.com/v1.0/users/{id} con un body con SOLO los
 *      campos a modificar (Graph PATCH es partial-update por defecto).
 *
 * Tokens se cachean en memoria por ambiente hasta 60s antes del expires_in.
 */

const configService = require('./configService');

const tokenCache = new Map();

// Propiedades base de Graph que vamos a traer en listado y detalle. Pedimos un
// $select explicito para incluir las extensiones, sino Graph devuelve solo el
// "default set" y oculta las extension_ properties.
const BASE_FIELDS = [
  'id',
  'displayName',
  'userPrincipalName',
  'mailNickname',
  'userType',
  'identities',
  'accountEnabled',
  'givenName',
  'surname',
  'mail',
  'mobilePhone',
  'businessPhones',
  'createdDateTime',
  'externalUserState',
  'externalUserStateChangeDateTime'
];

// Nombres "logicos" de las extension properties que usa el dominio. El nombre real
// que viaja por Graph es `extension_<extensionAppId>_<Prop>`. Tenerlo asi nos deja
// renderizar la UI sin hardcodear el GUID por todos lados.
const EXTENSION_PROPS = [
  { logical: 'Roles',         graph: 'Roles',         kind: 'json'   },
  { logical: 'Documento',     graph: 'Documento',     kind: 'string' },
  { logical: 'TenantId',      graph: 'TenantId',      kind: 'number' },
  { logical: 'TipoDocumento', graph: 'TipoDocumento', kind: 'string' },
  { logical: 'Phone',         graph: 'Phone',         kind: 'string' }
];

function extName(extensionAppId, prop) {
  if (!extensionAppId) return null;
  return `extension_${extensionAppId}_${prop}`;
}

function getEnvCfg(env) {
  const all = configService.getEffective().graphUsers;
  if (!all) throw new Error('Falta sendQr.config.js -> graphUsers.');
  const cfg = all[env];
  if (!cfg) throw new Error(`Ambiente desconocido: ${env}. Esperado 'Testing' o 'Produccion'.`);
  return cfg;
}

function listEnvs() {
  const all = configService.getEffective().graphUsers || {};
  const envs = Object.keys(all).filter(k => k !== 'defaultEnv');
  return {
    envs,
    defaultEnv: all.defaultEnv || envs[0] || 'Produccion',
    extensionProps: EXTENSION_PROPS,
    summaries: envs.reduce((acc, e) => {
      const c = all[e] || {};
      acc[e] = {
        tenantId: c.tenantId || '',
        clientId: c.clientId || '',
        scope: c.scope || '',
        extensionAppId: c.extensionAppId || '',
        configured: Boolean(c.tenantId && c.clientId && c.clientSecret)
      };
      return acc;
    }, {})
  };
}

function selectFields(cfg) {
  const exts = (cfg.extensionAppId
    ? EXTENSION_PROPS.map(p => extName(cfg.extensionAppId, p.graph))
    : []).filter(Boolean);
  return [...BASE_FIELDS, ...exts];
}

async function getToken(env, log) {
  const cached = tokenCache.get(env);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    log && log('info', `Token cacheado reutilizado (env=${env}, vence en ${Math.round((cached.expiresAt - Date.now()) / 1000)}s).`);
    return cached.token;
  }

  const cfg = getEnvCfg(env);
  if (!cfg.tenantId || !cfg.clientId || !cfg.clientSecret) {
    throw new Error(`Credenciales incompletas para "${env}". Configura tenantId, clientId y clientSecret en Configuracion (tab "Graph Users").`);
  }

  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    scope: cfg.scope || 'https://graph.microsoft.com/.default'
  });

  log && log('info', `POST ${tokenUrl} (client_credentials, env=${env})`);

  let res;
  try {
    res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
  } catch (e) {
    throw new Error(`Token network error: ${e.message}`);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    const desc = json.error_description || json.error || `HTTP ${res.status}`;
    throw new Error(`Token fallo: ${desc}`);
  }
  const expiresIn = Number(json.expires_in || 3600);
  tokenCache.set(env, {
    token: json.access_token,
    expiresAt: Date.now() + expiresIn * 1000
  });
  log && log('success', `access_token recibido (expira en ${expiresIn}s).`);
  return json.access_token;
}

async function graphFetch(method, url, token, body, log) {
  log && log('info', `${method} ${url}`);
  const headers = { 'Authorization': `Bearer ${token}` };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new Error(`Graph network error: ${e.message}`);
  }
  // PATCH suele responder 204 No Content.
  if (res.status === 204) return { status: 204, body: null };
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  if (!res.ok) {
    const msg = (parsed && parsed.error && parsed.error.message) || text.slice(0, 300) || `HTTP ${res.status}`;
    throw new Error(`Graph ${res.status}: ${msg}`);
  }
  return { status: res.status, body: parsed };
}

async function listUsers(opts, log) {
  const env = (opts && opts.env) || listEnvs().defaultEnv;
  const cfg = getEnvCfg(env);
  const token = await getToken(env, log);

  const fields = selectFields(cfg).join(',');
  let url = `https://graph.microsoft.com/v1.0/users?$top=999&$select=${encodeURIComponent(fields)}`;

  const all = [];
  const maxPages = 20; // ~20k usuarios como techo, sobra para B2C de DUCSA
  let page = 0;
  while (url && page < maxPages) {
    page++;
    log && log('info', `Pagina ${page}: GET users...`);
    const { body } = await graphFetch('GET', url, token, undefined, null);
    const values = Array.isArray(body && body.value) ? body.value : [];
    all.push(...values);
    url = (body && body['@odata.nextLink']) || null;
  }

  log && log('success', `Usuarios recuperados: ${all.length} (paginas=${page}).`);

  return {
    env,
    total: all.length,
    users: all,
    extensionAppId: cfg.extensionAppId || '',
    extensionProps: EXTENSION_PROPS
  };
}

async function getUser(opts, log) {
  const env = opts && opts.env;
  const id  = opts && opts.id;
  if (!env) throw new Error('env requerido.');
  if (!id)  throw new Error('id requerido.');

  const cfg = getEnvCfg(env);
  const token = await getToken(env, log);

  const fields = selectFields(cfg).join(',');
  const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(id)}?$select=${encodeURIComponent(fields)}`;

  const { body } = await graphFetch('GET', url, token, undefined, log);
  log && log('success', `Usuario ${id} OK.`);
  return {
    env,
    user: body,
    extensionAppId: cfg.extensionAppId || '',
    extensionProps: EXTENSION_PROPS
  };
}

async function patchUser(opts, log) {
  const env = opts && opts.env;
  const id  = opts && opts.id;
  const updates = (opts && opts.updates) || null;
  if (!env) throw new Error('env requerido.');
  if (!id)  throw new Error('id requerido.');
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    throw new Error('updates debe ser un objeto con los campos a modificar.');
  }
  const keys = Object.keys(updates);
  if (!keys.length) throw new Error('Sin cambios para enviar.');

  const token = await getToken(env, log);
  const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(id)}`;

  log && log('info', `PATCH usuario ${id}. Campos: ${keys.join(', ')}`);
  const { status } = await graphFetch('PATCH', url, token, updates, log);
  log && log('success', `PATCH OK (HTTP ${status}).`);
  return { env, id, status, updatedKeys: keys };
}

/* ---------- Alta de usuario (port de ConcentradorConvenios POST Usuarios/Create/Azure) ----------
 *
 * Replica AzureGraphService.CrearUsuarioAsync del concentrador, pero pegandole directo a
 * Graph con las credenciales del ambiente (no pasa por la API del concentrador, que pide
 * Bearer con policy CanCreateAzureUser + header apiClientSecret):
 *   1) Arma identities: si userPrincipalName es email -> signInType emailAddress; si no ->
 *      userName (documento) + una segunda identity emailAddress con emailContacto.
 *   2) Valida que ninguna identity exista ya (GET users?$filter=identities/any(...)).
 *   3) POST /v1.0/users (LocalAccount, password sin forzar cambio).
 *   4) PATCH extensiones: Roles {"roles":[...]} (Chofer=1, Pista=2), Documento, TenantId,
 *      TipoDocumento, Phone.
 * Diferencia con el concentrador: NroConcesionario -> TenantId lo resolvia contra la DB
 * (tabla Concesionarios); aca el TenantId se ingresa directo.
 */

const ROLE_TYPES = { Chofer: 1, Pista: 2 };
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function validatePassword(pwd) {
  if (!pwd || pwd.length < 8) return 'La contrasena debe tener al menos 8 caracteres.';
  let n = 0;
  if (/[a-z]/.test(pwd)) n++;
  if (/[A-Z]/.test(pwd)) n++;
  if (/[0-9]/.test(pwd)) n++;
  if (/[\W_]/.test(pwd)) n++;
  if (n < 3) return 'La contrasena debe tener al menos tres de: mayuscula, minuscula, numero o simbolo.';
  return null;
}

// Dominio issuer de las identities (ej. appcnvtst.onmicrosoft.com). Si no esta en config,
// se deduce de las identities de un usuario existente del tenant.
async function resolveIssuer(cfg, token, log) {
  if (cfg.identityIssuer) return cfg.identityIssuer;
  const url = 'https://graph.microsoft.com/v1.0/users?$top=50&$select=identities';
  const { body } = await graphFetch('GET', url, token, undefined, null);
  for (const u of (body && body.value) || []) {
    for (const i of u.identities || []) {
      if (i.signInType !== 'userPrincipalName' && /\.onmicrosoft\.com$/i.test(i.issuer || '')) {
        log && log('info', `identityIssuer no configurado; deducido de usuarios existentes: ${i.issuer}`);
        return i.issuer;
      }
    }
  }
  throw new Error('No se pudo determinar el identityIssuer. Configuralo en Configuracion -> Graph Users -> <ambiente> -> identityIssuer.');
}

async function identityExists(issuerAssignedId, issuer, token) {
  const esc = (s) => String(s).replace(/'/g, "''");
  const filter = `identities/any(c:c/issuerAssignedId eq '${esc(issuerAssignedId)}' and c/issuer eq '${esc(issuer)}')`;
  const url = `https://graph.microsoft.com/v1.0/users?$filter=${encodeURIComponent(filter)}&$select=id`;
  const { body } = await graphFetch('GET', url, token, undefined, null);
  return Array.isArray(body && body.value) && body.value.length > 0;
}

async function createUser(opts, log) {
  const env = opts && opts.env;
  const req = (opts && opts.user) || {};
  if (!env) throw new Error('env requerido.');

  const t = (v) => (v == null ? '' : String(v).trim());
  const upnInput      = t(req.userPrincipalName);
  const password      = req.password == null ? '' : String(req.password);
  const name          = t(req.name);
  const surname       = t(req.surname);
  const emailContacto = t(req.emailContacto);
  // Si el login es por documento (UPN no-email) y no mandaron Documento, el UPN ES el documento.
  const document      = t(req.document) || (EMAIL_RE.test(t(req.userPrincipalName)) ? '' : t(req.userPrincipalName));
  const phone         = t(req.phone);
  const tenantId      = t(req.tenantId) || '9999';
  const tipoDocumento = t(req.tipoDocumento);
  const pista         = Boolean(req.pista);
  const chofer        = req.chofer === undefined ? true : Boolean(req.chofer);

  if (!upnInput) throw new Error('userPrincipalName (email o documento) es requerido.');
  const pwdErr = validatePassword(password);
  if (pwdErr) throw new Error(pwdErr);
  if (tipoDocumento && !/^[1-9]$/.test(tipoDocumento)) throw new Error('El tipo de documento debe ser un numero del 1 al 9.');

  const isEmail = EMAIL_RE.test(upnInput);
  const signInType = isEmail ? 'emailAddress' : 'userName';
  if (!isEmail && !EMAIL_RE.test(emailContacto)) {
    throw new Error('Si el usuario no es un email (login por documento/userName), emailContacto valido es requerido.');
  }

  const cfg = getEnvCfg(env);
  if (!cfg.extensionAppId) throw new Error(`Falta extensionAppId para "${env}" (Configuracion -> Graph Users).`);
  const token = await getToken(env, log);
  const issuer = await resolveIssuer(cfg, token, log);

  const mailNickname = t(req.mailNickname)
    ? t(req.mailNickname).replace(/ /g, '_').toLowerCase()
    : (isEmail ? upnInput.split('@')[0] : 'user_' + upnInput);
  const displayName = `${name} ${surname}`.trim();

  const identities = [{ signInType, issuer, issuerAssignedId: upnInput }];
  if (!isEmail) identities.push({ signInType: 'emailAddress', issuer, issuerAssignedId: emailContacto });
  // Login con documento: misma identity que arma el concentrador cuando el UPN es el
  // documento (signInType userName). Si el UPN es email y ademas viene documento, la
  // agregamos tambien para que pueda entrar con cualquiera de los dos.
  if (isEmail && document) identities.push({ signInType: 'userName', issuer, issuerAssignedId: document });

  // 1) Unicidad de identities (mismo chequeo que ValidateUniqueIdentitiesAsync).
  log && log('info', `Etapa ValidatingIdentities: ${identities.map(i => i.issuerAssignedId).join(', ')}`);
  for (const i of identities) {
    if (await identityExists(i.issuerAssignedId, i.issuer, token)) {
      throw new Error(`Ya existe un usuario con el identificador '${i.issuerAssignedId}'.`);
    }
  }

  // 2) POST usuario basico.
  const payload = {
    accountEnabled: true,
    creationType: 'LocalAccount',
    displayName: displayName || upnInput,
    mailNickname,
    identities,
    passwordProfile: { password, forceChangePasswordNextSignIn: false }
  };
  if (name)    payload.givenName = name;
  if (surname) payload.surname = surname;
  const contactMail = emailContacto || (isEmail ? upnInput : '');
  if (emailContacto) {
    payload.mail = emailContacto;
    payload.otherMails = [emailContacto];
  }
  if (!isEmail) payload.userPrincipalName = `${mailNickname}${upnInput}@${issuer}`;

  log && log('info', `Etapa CreatingUser: POST users (signInType=${signInType}, issuer=${issuer})`);
  let created;
  try {
    ({ body: created } = await graphFetch('POST', 'https://graph.microsoft.com/v1.0/users', token, payload, log));
  } catch (e) {
    throw new Error(`Error en etapa CreatingUser: ${e.message}`);
  }
  log && log('success', `Usuario creado: id=${created.id}`);

  // 3) PATCH extensiones.
  const roles = [];
  if (pista)  roles.push({ id: ROLE_TYPES.Pista,  name: 'Pista',  permissions: [] });
  if (chofer) roles.push({ id: ROLE_TYPES.Chofer, name: 'Chofer', permissions: [] });

  const ext = (p) => extName(cfg.extensionAppId.replace(/-/g, ''), p);
  const patch = {
    [ext('Roles')]: JSON.stringify({ roles }),
    [ext('TenantId')]: tenantId,
    displayName: displayName || upnInput
  };
  if (document)      patch[ext('Documento')] = document;
  if (tipoDocumento) patch[ext('TipoDocumento')] = tipoDocumento;
  if (phone)         patch[ext('Phone')] = phone;

  log && log('info', `Etapa PatchingExtensions: ${Object.keys(patch).join(', ')}`);
  try {
    await graphFetch('PATCH', `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(created.id)}`, token, patch, log);
  } catch (e) {
    // El usuario ya existe en el tenant: avisar para que se complete desde "Editar".
    throw new Error(`Usuario creado (id=${created.id}) pero fallo PatchingExtensions: ${e.message}. Completalo desde "Editar".`);
  }
  log && log('success', 'Usuario creado correctamente.');

  return {
    env,
    id: created.id,
    displayName: created.displayName,
    userPrincipalName: created.userPrincipalName,
    contactMail
  };
}

/* ---------- Asignar login con documento a un usuario existente ----------
 * Agrega la identity { signInType: 'userName', issuer, issuerAssignedId: <documento> }.
 * Graph reemplaza la coleccion entera de identities en el PATCH, asi que se manda la
 * lista actual completa + la nueva. Requiere el permiso User.ManageIdentities.All.
 */
async function addDocumentLogin(opts, log) {
  const env = opts && opts.env;
  const id  = opts && opts.id;
  const documento = opts && opts.document != null ? String(opts.document).trim() : '';
  if (!env) throw new Error('env requerido.');
  if (!id)  throw new Error('id requerido.');
  if (!documento) throw new Error('Documento requerido.');
  if (EMAIL_RE.test(documento)) throw new Error('El documento no puede ser un email.');

  const cfg = getEnvCfg(env);
  const token = await getToken(env, log);

  const { body: user } = await graphFetch('GET',
    `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(id)}?$select=id,identities`, token, undefined, log);
  const identities = Array.isArray(user && user.identities) ? user.identities : [];

  const existing = identities.find(i => i.signInType === 'userName');
  if (existing) throw new Error(`El usuario ya tiene acceso con documento/userName: ${existing.issuerAssignedId}`);

  // Issuer: el de su identity local (emailAddress); si no, el configurado/deducido.
  const local = identities.find(i => i.signInType === 'emailAddress');
  const issuer = (local && local.issuer) || await resolveIssuer(cfg, token, log);

  if (await identityExists(documento, issuer, token)) {
    throw new Error(`Ya existe otro usuario con el identificador '${documento}'.`);
  }

  const next = identities.map(i => ({ signInType: i.signInType, issuer: i.issuer, issuerAssignedId: i.issuerAssignedId }));
  next.push({ signInType: 'userName', issuer, issuerAssignedId: documento });

  const patch = { identities: next };
  // Si la extension Documento esta vacia, la completamos con el mismo valor.
  if (cfg.extensionAppId) {
    const docKey = extName(cfg.extensionAppId.replace(/-/g, ''), 'Documento');
    const { body: cur } = await graphFetch('GET',
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(id)}?$select=id,${docKey}`, token, undefined, null);
    if (!cur || cur[docKey] == null || cur[docKey] === '') patch[docKey] = documento;
  }

  log && log('info', `PATCH identities (+ userName=${documento}, issuer=${issuer})`);
  try {
    await graphFetch('PATCH', `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(id)}`, token, patch, log);
  } catch (e) {
    if (/403|Authorization_RequestDenied|Insufficient privileges/i.test(e.message)) {
      throw new Error(`${e.message} — la app registrada necesita el permiso de aplicacion User.ManageIdentities.All para modificar identities.`);
    }
    throw e;
  }
  log && log('success', `Acceso con documento ${documento} asignado.`);
  return { env, id, identities: next, updatedKeys: Object.keys(patch), patch };
}

module.exports = {
  listEnvs,
  listUsers,
  getUser,
  patchUser,
  createUser,
  addDocumentLogin,
  getToken,
  EXTENSION_PROPS,
  extName
};
