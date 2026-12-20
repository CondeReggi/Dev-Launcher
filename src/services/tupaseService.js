'use strict';

/**
 * TuPase backoffice - "Asignar mis cupos".
 *
 * Cruza las reservas del backoffice de la entidad (gimnasio) con los codigos de
 * confirmacion extraidos de los correos de TuPase (outlookMailService.fetchCodes)
 * y confirma cada reserva pendiente con su codigo.
 *
 * Endpoints (https://production.api.tupaseapp.com/sbackoffice):
 *   GET  /entity_users/is-admin                -> true / false
 *   GET  /entity_users/roles                   -> { roles: ['USER'] }
 *   GET  /entity_users                         -> [{ entityId, entityName }]
 *   GET  /entity/reservations?_end=300&_order=DESC&_sort=fechaActividad&_start=0
 *        -> [{ actividad, centro, documentoUsuario, estado, fechaActividad (UTC),
 *              id, idActividad, nombreUsuario, subscriptionPlatform }]
 *   POST /entity/reservations  { codigoConfirmacion, documentoIdentidadCliente, fechaActividad }
 *        -> { codigoConfirmacion, idActividad, confirmationStatus: 'CONFIRMED' }
 *
 * Cruce: la fecha de la reserva viene en UTC ("2026-10-13T00:30:00Z") y la del
 * correo en hora de Montevideo ("12-octubre-2026 21:30", UTC-3 fijo, Uruguay no
 * tiene horario de verano desde 2015). outlookMailService ya convierte la del
 * correo a UTC (`fechaActividadUtc`), asi que se comparan instantes exactos. Si
 * hay mas de una reserva a la misma hora se desempata por el nombre de la
 * actividad contra el asunto/texto del correo.
 *
 * Token: "Conectarme a TuPase" hace el login de Auth0 (ver tupaseAuth.js) y usa el
 * id_token como Bearer; queda cifrado con safeStorage (ver "Sesion"). Plan B: un
 * token pegado a mano en el popup (solo memoria). Todo el HTTP corre en main.
 */

const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const auth = require('./tupaseAuth');

const BASE_URL = 'https://production.api.tupaseapp.com/sbackoffice';
const RESERVATIONS_PAGE = 300;

/* ---------------- Sesion ---------------- */
//
// "Conectarme a TuPase" hace el login de Auth0 (tupaseAuth) y guarda el id_token
// (7 dias) cifrado con safeStorage en userData/tupase.session.enc. Si el usuario
// marca "Recordar", el usuario/contrasena tambien se guardan cifrados
// (tupase.credentials.enc) y se usan para reconectar solos cuando el token vence
// o TuPase responde 401. Nunca se escribe nada en texto plano.

let session = null;       // { token, email, expiresAt, source: 'login' | 'manual' }
let sessionLoaded = false;

const encOk = () => { try { return safeStorage && safeStorage.isEncryptionAvailable(); } catch (_) { return false; } };
const file = (name) => path.join(app.getPath('userData'), name);
const SESSION_FILE = 'tupase.session.enc';
const CREDS_FILE = 'tupase.credentials.enc';

function writeEnc(name, obj) {
  if (!encOk()) return false;
  try { fs.writeFileSync(file(name), safeStorage.encryptString(JSON.stringify(obj))); return true; }
  catch (_) { return false; }
}
function readEnc(name) {
  try {
    const f = file(name);
    if (!fs.existsSync(f) || !encOk()) return null;
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(f)));
  } catch (_) { return null; }
}
function rmFile(name) { try { fs.unlinkSync(file(name)); } catch (_) { /* no existia */ } }

function ensureSession() {
  if (sessionLoaded) return;
  sessionLoaded = true;
  const s = readEnc(SESSION_FILE);
  if (s && s.token && s.expiresAt > Date.now()) session = s;
}
const sessionValid = () => Boolean(session && session.token && session.expiresAt > Date.now() + 60 * 1000);

function getStatus() {
  ensureSession();
  const creds = readEnc(CREDS_FILE);
  return {
    connected: sessionValid(),
    email: session ? session.email : null,
    expiresAt: session ? session.expiresAt : null,
    source: session ? session.source : null,
    remembered: Boolean(creds && creds.username),
    rememberedUser: creds ? creds.username : null,
    encryption: encOk()
  };
}

/**
 * Login de Auth0 + prueba del token contra la API (roles + entidades).
 * opts = { username, password, remember } ; si faltan username/password usa las guardadas.
 */
async function connect(opts, log, step) {
  const st = step || (() => {});
  let { username, password, remember } = opts || {};
  if (!password) {
    // Contrasena vacia = usar la recordada (si es del mismo usuario).
    const creds = readEnc(CREDS_FILE);
    if (!creds || (username && String(username).trim().toLowerCase() !== String(creds.username).toLowerCase())) {
      throw new Error('Ingresa usuario y contrasena del backoffice de TuPase.');
    }
    ({ username, password } = creds);
    remember = true;
  }
  const r = await auth.login({ username: String(username).trim(), password }, log, st);
  session = { token: r.token, email: r.email, expiresAt: r.expiresAt, source: 'login' };
  sessionLoaded = true;
  writeEnc(SESSION_FILE, session);
  if (remember) {
    if (!writeEnc(CREDS_FILE, { username: String(username).trim(), password })) {
      log && log('warn', 'No se pudieron recordar las credenciales (cifrado de Windows no disponible).');
    }
  } else {
    rmFile(CREDS_FILE);
  }

  // Prueba del token: si la API no lo acepta, la conexion no sirve.
  st('auth-test', 'run');
  let roles = [];
  let entities = [];
  try {
    const rr = await call('GET', '/entity_users/roles', null, log, { noRetry: true });
    roles = (rr && Array.isArray(rr.roles)) ? rr.roles : [];
    const e = await call('GET', '/entity_users', null, log, { noRetry: true });
    entities = Array.isArray(e) ? e : [];
  } catch (e) {
    session = null;
    rmFile(SESSION_FILE);
    st('auth-test', 'error', e.message);
    throw e;
  }
  st('auth-test', 'ok', `roles: ${roles.join(', ') || '-'} · ${entities.map(x => x.entityName || x.entityId).join(' · ') || 'sin entidades'}`);
  log && log('success', `Conectado a TuPase como ${r.email}.`);
  return { ...getStatus(), roles, entities };
}

function signOut({ forget } = {}) {
  session = null;
  sessionLoaded = true;
  rmFile(SESSION_FILE);
  if (forget) rmFile(CREDS_FILE);
  return getStatus();
}

// Reconexion silenciosa con las credenciales recordadas (token vencido o 401).
async function silentRelogin(log) {
  const creds = readEnc(CREDS_FILE);
  if (!creds) return false;
  log && log('info', 'Token de TuPase vencido: reconectando con las credenciales recordadas...');
  const r = await auth.login(creds, log);
  session = { token: r.token, email: r.email, expiresAt: r.expiresAt, source: 'login' };
  writeEnc(SESSION_FILE, session);
  log && log('success', `Reconectado a TuPase (vence ${new Date(r.expiresAt).toLocaleString()}).`);
  return true;
}

async function currentToken(log) {
  ensureSession();
  if (sessionValid()) return session.token;
  if (await silentRelogin(log)) return session.token;
  return null;
}

/* ---------------- HTTP ---------------- */

function authHeader(tok) {
  const t = String(tok || '').trim();
  // Si el usuario pega "Bearer xxx" (copiado del DevTools) se usa tal cual.
  return /^(bearer|basic)\s+/i.test(t) ? t : `Bearer ${t}`;
}

async function call(method, path, body, log, opt = {}) {
  const token = await currentToken(log);
  if (!token) throw new Error('No estas conectado a TuPase. Apreta "Conectarme a TuPase".');
  const url = `${BASE_URL}${path}`;
  log && log('http', `${method} ${url}${body ? '  ' + JSON.stringify(body) : ''}`);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: authHeader(token),
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    throw new Error(`No se pudo conectar con TuPase (${e.message}).`);
  }
  const raw = await res.text();
  let data = raw;
  try { data = raw ? JSON.parse(raw) : null; } catch (_) { /* texto plano */ }
  log && log(res.ok ? 'http' : 'error', `  <- HTTP ${res.status}${raw ? '  ' + raw.slice(0, 300) : ''}`);

  if (res.status === 401 || res.status === 403) {
    // Un reintento con login nuevo si hay credenciales recordadas.
    if (!opt.noRetry && session && session.source === 'login') {
      session = null;
      if (await silentRelogin(log)) return call(method, path, body, log, { noRetry: true });
    }
    session = null;
    rmFile(SESSION_FILE);
    throw new Error(`TuPase rechazo el token (HTTP ${res.status}): la sesion vencio. Volve a apretar "Conectarme a TuPase".`);
  }
  if (!res.ok) {
    const msg = (data && typeof data === 'object' && (data.message || data.error)) || raw || res.statusText;
    throw new Error(`TuPase respondio HTTP ${res.status}: ${String(msg).slice(0, 300)}`);
  }
  return data;
}

/* ---------------- Cruce ---------------- */

const norm = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Cuantas palabras (>= 3 letras) del nombre de la actividad aparecen en el texto del correo.
function activityScore(actividad, text) {
  const hay = ` ${norm(text)} `;
  return norm(actividad).split(' ').filter(w => w.length >= 3 && hay.includes(` ${w}`)).length;
}

const isPending = (r) => /pendiente/i.test(r.estado || '');
const isConfirmed = (r) => !isPending(r) && /confirm/i.test(r.estado || '');

// Devuelve, para cada fila de codigo, la reserva que le corresponde (o el motivo por el que no hay).
function matchCodes(codes, reservations) {
  const byTime = new Map();
  for (const r of reservations) {
    const t = new Date(r.fechaActividad).getTime();
    if (isNaN(t)) continue;
    if (!byTime.has(t)) byTime.set(t, []);
    byTime.get(t).push(r);
  }

  const usedReservation = new Map(); // reservation.id -> codigo que ya la tomo
  const seenCode = new Set();

  const rows = codes.map((c) => {
    const base = { codigo: c.codigo, referencia: c.referencia, fechaActividadCorreo: c.fechaActividad || '' };
    const key = String(c.codigo || '').toUpperCase();
    if (seenCode.has(key)) return { ...base, match: 'duplicado', motivo: 'Codigo repetido (mismo codigo en otro correo).' };
    seenCode.add(key);

    if (!c.fechaActividadUtc) return { ...base, match: 'sin-fecha', motivo: 'El correo no trae la fecha de la actividad.' };
    const t = new Date(c.fechaActividadUtc).getTime();
    let cands = (byTime.get(t) || []).filter(r => !usedReservation.has(r.id));
    if (!cands.length) {
      const taken = (byTime.get(t) || [])[0];
      return taken
        ? { ...base, match: 'duplicado', motivo: `La reserva de esa hora ya la tomo el codigo ${usedReservation.get(taken.id)}.` }
        : { ...base, match: 'sin-reserva', motivo: `No hay reserva en TuPase para ${c.fechaActividad || c.fechaActividadUtc}.` };
    }
    let ambiguous = false;
    if (cands.length > 1) {
      const text = `${c.asunto || ''} ${c.texto || ''}`;
      const scored = cands.map(r => ({ r, s: activityScore(r.actividad, text) })).sort((a, b) => b.s - a.s);
      ambiguous = scored[0].s === scored[1].s;
      // Ante empate, preferir una pendiente (es la que tiene sentido confirmar).
      const best = ambiguous ? (cands.find(isPending) || scored[0].r) : scored[0].r;
      cands = [best];
    }
    const r = cands[0];
    usedReservation.set(r.id, c.codigo);
    return {
      ...base,
      match: ambiguous ? 'ambigua' : 'ok',
      motivo: ambiguous ? 'Habia varias reservas a la misma hora; se eligio una por nombre/estado.' : '',
      accion: isPending(r) ? 'confirmar' : (isConfirmed(r) ? 'ya-confirmada' : 'otro-estado'),
      reserva: {
        id: r.id,
        actividad: r.actividad,
        centro: r.centro,
        estado: r.estado,
        fechaActividad: r.fechaActividad,
        idActividad: r.idActividad,
        documentoUsuario: r.documentoUsuario,
        nombreUsuario: r.nombreUsuario
      }
    };
  });

  const matchedIds = new Set(usedReservation.keys());
  const sinCodigo = reservations
    .filter(r => isPending(r) && !matchedIds.has(r.id))
    .map(r => ({ actividad: r.actividad, centro: r.centro, estado: r.estado, fechaActividad: r.fechaActividad }));

  return { rows, sinCodigo };
}

/* ---------------- Operaciones ---------------- */

/**
 * Paso 1-4: valida el token, lista entidades y reservas, y cruza con los codigos.
 * opts = { token, documento, codes: [{ codigo, fechaActividad, fechaActividadUtc, asunto, referencia }] }
 * `step(id, state, detail)` informa el avance de cada paso para el stepper de la UI.
 */
async function prepare(opts, log, step) {
  // Token pegado a mano (plan B): reemplaza la sesion solo en memoria.
  const manual = String((opts && opts.token) || '').trim();
  if (manual) {
    session = { token: manual.replace(/^bearer\s+/i, ''), email: null, expiresAt: Date.now() + 24 * 3600 * 1000, source: 'manual' };
    sessionLoaded = true;
  } else if (!(await currentToken(log))) {
    throw new Error('No estas conectado a TuPase. Apreta "Conectarme a TuPase" primero.');
  }
  const documento = String((opts && opts.documento) || '').replace(/\D/g, '');
  const codes = Array.isArray(opts && opts.codes) ? opts.codes : [];
  const st = step || (() => {});

  // 1) Token: is-admin + roles
  st('token', 'run');
  let isAdmin, roles;
  try {
    isAdmin = await call('GET', '/entity_users/is-admin', null, log);
    const r = await call('GET', '/entity_users/roles', null, log);
    roles = (r && Array.isArray(r.roles)) ? r.roles : [];
  } catch (e) { st('token', 'error', e.message); throw e; }
  st('token', 'ok', `admin: ${isAdmin === true || isAdmin === 'true' ? 'si' : 'no'} · roles: ${roles.join(', ') || '(ninguno)'}`);
  log && log('success', `Token valido. is-admin=${isAdmin}, roles=${roles.join(', ') || '-'}`);

  // 2) Entidades
  st('entities', 'run');
  let entities;
  try {
    const e = await call('GET', '/entity_users', null, log);
    entities = Array.isArray(e) ? e : [];
  } catch (e) { st('entities', 'error', e.message); throw e; }
  st('entities', 'ok', entities.map(x => x.entityName || x.entityId).join(' · ') || '(ninguna)');
  log && log('success', `Entidades: ${entities.map(x => x.entityName || x.entityId).join(', ') || '(ninguna)'}`);

  // 3) Reservas
  st('reservations', 'run');
  let all;
  try {
    const r = await call('GET', `/entity/reservations?_end=${RESERVATIONS_PAGE}&_order=DESC&_sort=fechaActividad&_start=0`, null, log);
    all = Array.isArray(r) ? r : [];
  } catch (e) { st('reservations', 'error', e.message); throw e; }
  const mine = documento ? all.filter(r => String(r.documentoUsuario || '').replace(/\D/g, '') === documento) : all;
  const pendientes = mine.filter(isPending).length;
  st('reservations', 'ok', `${all.length} en total · ${mine.length} de tu documento · ${pendientes} pendientes de confirmacion`);
  log && log('success', `Reservas: ${all.length} (de ${documento || 'todos'}: ${mine.length}, pendientes: ${pendientes}).`);
  if (documento && !mine.length && all.length) {
    log && log('warn', `Ninguna reserva tiene documentoUsuario=${documento}. Revisa el documento ingresado.`);
  }

  // 4) Cruce con los correos
  st('match', 'run');
  const { rows, sinCodigo } = matchCodes(codes, mine);
  const aConfirmar = rows.filter(r => r.accion === 'confirmar').length;
  const ya = rows.filter(r => r.accion === 'ya-confirmada').length;
  const sinReserva = rows.filter(r => r.match === 'sin-reserva' || r.match === 'sin-fecha').length;
  st('match', 'ok', `${aConfirmar} para confirmar · ${ya} ya confirmadas · ${sinReserva} codigos sin reserva · ${sinCodigo.length} reservas pendientes sin codigo`);
  log && log('success', `Cruce: ${aConfirmar} a confirmar, ${ya} ya confirmadas, ${sinReserva} sin reserva, ${sinCodigo.length} reservas pendientes sin codigo.`);

  return {
    isAdmin: isAdmin === true || isAdmin === 'true',
    roles,
    entities,
    totalReservations: all.length,
    myReservations: mine.length,
    pending: pendientes,
    documento,
    rows,
    sinCodigo
  };
}

/** Paso 5: confirma UNA reserva con su codigo. */
async function confirm(item, log) {
  const body = {
    codigoConfirmacion: String(item.codigo || '').trim(),
    documentoIdentidadCliente: String(item.documento || '').replace(/\D/g, ''),
    fechaActividad: String(item.fechaActividad || '')
  };
  if (!body.codigoConfirmacion || !body.documentoIdentidadCliente || !body.fechaActividad) {
    throw new Error('Faltan datos para confirmar (codigo, documento o fecha).');
  }
  const r = await call('POST', '/entity/reservations', body, log);
  const status = (r && r.confirmationStatus) || '';
  if (status && status.toUpperCase() !== 'CONFIRMED') {
    throw new Error(`TuPase devolvio confirmationStatus=${status}`);
  }
  log && log('success', `Confirmado ${body.codigoConfirmacion} (${body.fechaActividad}) -> ${status || 'OK'}`);
  return { codigoConfirmacion: body.codigoConfirmacion, idActividad: r && r.idActividad, confirmationStatus: status || 'CONFIRMED' };
}

/** Paso 6: relee las reservas para verificar el estado real despues de confirmar. */
async function verify(documento, log) {
  const r = await call('GET', `/entity/reservations?_end=${RESERVATIONS_PAGE}&_order=DESC&_sort=fechaActividad&_start=0`, null, log);
  const doc = String(documento || '').replace(/\D/g, '');
  const all = Array.isArray(r) ? r : [];
  return all
    .filter(x => !doc || String(x.documentoUsuario || '').replace(/\D/g, '') === doc)
    .map(x => ({ id: x.id, estado: x.estado, fechaActividad: x.fechaActividad, actividad: x.actividad }));
}

module.exports = { getStatus, connect, signOut, prepare, confirm, verify, matchCodes };
