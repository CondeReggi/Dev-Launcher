'use strict';

/**
 * Vista "Codigos TuPase (Outlook)". Conecta la cuenta de Outlook via Device Code
 * Flow (todo el OAuth + Graph corre en el proceso main) y lista los codigos
 * extraidos de los correos de TuPase recibidos desde una fecha. Solo habla con
 * el backend via window.api.outlook. Carga perezosa: recien al activar la vista.
 */
(function () {
  const $gate       = document.getElementById('ol-config-gate');
  const $openSett   = document.getElementById('ol-open-settings');
  const $main       = document.getElementById('ol-main');

  const $connDot    = document.getElementById('ol-conn-dot');
  const $accountTxt = document.getElementById('ol-account-text');
  const $connect    = document.getElementById('ol-connect');
  const $signout    = document.getElementById('ol-signout');

  const $dc         = document.getElementById('ol-devicecode');
  const $dcLink     = document.getElementById('ol-dc-link');
  const $dcCode     = document.getElementById('ol-dc-code');
  const $dcCopy     = document.getElementById('ol-dc-copy');

  const $since      = document.getElementById('ol-since');
  const $claseField = document.getElementById('ol-clase-field');
  const $claseDate  = document.getElementById('ol-clase-date');
  const $claseTime  = document.getElementById('ol-clase-time');
  const $claseClear = document.getElementById('ol-clase-clear');
  const $sender     = document.getElementById('ol-sender');
  const $search     = document.getElementById('ol-search');
  const $count      = document.getElementById('ol-count');
  const $copyAll    = document.getElementById('ol-copy-all');
  const $spinner    = document.getElementById('ol-spinner');
  const $envSum     = document.getElementById('ol-env-summary');
  const $status     = document.getElementById('ol-status');
  const $tbody      = document.getElementById('ol-tbody');
  const $log        = document.getElementById('ol-log');

  if (!$main) return;

  let loaded    = false;
  let connected = false;
  let cfg       = null;   // public config (sin secretos)
  let verificationUri = 'https://microsoft.com/devicelogin';
  let lastRows  = [];     // filas de la ultima busqueda (para "Copiar codigos y fechas")

  // Estado de "Asignar mis cupos" (ver bloque TuPase mas abajo).
  const tp = {
    status: null,       // tupase:status -> { connected, email, expiresAt, remembered, ... }
    manualToken: '',    // plan B: token pegado a mano (solo memoria)
    documento: '',
    byCode: new Map(),  // CODIGO -> { match, motivo, accion, reserva, status, error }
    busy: false,
    cancel: false
  };

  /* ---------- Helpers ---------- */

  const setStatus = (kind, msg) => { $status.className = `status show ${kind}`; $status.textContent = msg; };
  const clearStatus = () => { $status.className = 'status'; $status.textContent = ''; };

  function appendLog(kind, message, ts) {
    // El evento 'code' trae el JSON del device code; lo maneja showDeviceCode, no el log.
    if (kind === 'code') { try { showDeviceCode(JSON.parse(message)); } catch (_) {} return; }
    const line = document.createElement('div');
    line.className = `log-line log-${kind}`;
    const time = new Date(ts || Date.now()).toLocaleTimeString();
    const tag = document.createElement('span');
    tag.className = 'log-tag';
    tag.textContent = `[${time}] ${kind.toUpperCase()}`;
    const msg = document.createElement('span');
    msg.className = 'log-msg';
    msg.textContent = ' ' + message;
    line.appendChild(tag);
    line.appendChild(msg);
    $log.appendChild(line);
    $log.scrollTop = $log.scrollHeight;
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? iso : d.toLocaleString();
  }

  function todayIso() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  async function copyText(text, btn) {
    const orig = btn ? btn.textContent : '';
    try {
      await navigator.clipboard.writeText(text || '');
      if (btn) { btn.textContent = 'Copiado'; setTimeout(() => { btn.textContent = orig; }, 1200); }
    } catch (_) { /* ignore */ }
  }

  /* ---------- Estado de conexion ---------- */

  // Gmail (IMAP + contrasena de aplicacion) no tiene login interactivo ni sesion:
  // "Conectar" solo prueba las credenciales y no hay "Desconectar".
  const isGmail = () => Boolean(cfg && cfg.provider === 'gmail');

  function renderConnection() {
    $connDot.classList.toggle('ol-conn-on', connected);
    $accountTxt.textContent = connected
      ? (cfg && cfg.account ? cfg.account : 'Conectado')
      : 'Sin conectar';
    if (isGmail()) {
      $connect.textContent = 'Probar conexion Gmail';
      $signout.hidden = true;
    } else {
      $connect.textContent = connected ? 'Reconectar' : 'Conectar Outlook';
      $signout.hidden = !connected;
    }
    $search.disabled = !connected;
  }

  function renderEnvSummary() {
    if (!cfg) { $envSum.textContent = ''; return; }
    if (isGmail()) {
      $envSum.textContent = [
        'proveedor: Gmail (IMAP)',
        `cuenta: ${cfg.gmailUser || '(falta)'}`,
        `remitente: ${cfg.senderTuPase || '(configurable abajo)'}`
      ].join(' · ');
      $envSum.classList.toggle('gu-env-summary-missing', !cfg.configured);
      return;
    }
    const parts = [
      `tenant: ${cfg.tenantId || 'common'}`,
      `clientId: ${cfg.clientId ? cfg.clientId : '(falta)'}`,
      `remitente: ${cfg.senderTuPase || '(configurable abajo)'}`
    ];
    $envSum.textContent = parts.join(' · ');
    $envSum.classList.toggle('gu-env-summary-missing', !cfg.configured);
  }

  function showDeviceCode(info) {
    verificationUri = info.verificationUri || verificationUri;
    $dcCode.textContent = info.userCode || '------';
    $dcLink.textContent = (verificationUri || '').replace(/^https?:\/\//, '');
    $dc.classList.remove('hidden');
  }
  function hideDeviceCode() { $dc.classList.add('hidden'); }

  /* ---------- Bootstrap / config gate ---------- */

  async function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    await bootstrap();
  }

  async function bootstrap() {
    try {
      const r = await window.api.outlook.status();
      if (!r.ok) throw new Error(r.error);
      cfg = r.data;
      connected = Boolean(r.data.connected);
    } catch (e) {
      loaded = false; // permitir reintento
      setStatus('error', 'Error leyendo estado de Outlook: ' + e.message);
      return;
    }

    if (!cfg.configured) {
      $gate.classList.remove('hidden');
      $main.classList.add('hidden');
      return;
    }
    $gate.classList.add('hidden');
    $main.classList.remove('hidden');

    if (!$since.value) $since.value = todayIso();
    syncClaseFilterEnabled();
    if (!$sender.value && cfg.senderTuPase) $sender.value = cfg.senderTuPase;
    renderConnection();
    renderEnvSummary();
    tpRefreshStatus();
  }

  /* ---------- Conectar / desconectar ---------- */

  async function connect() {
    clearStatus();
    $log.innerHTML = '';
    $connect.disabled = true;
    setStatus('loading', isGmail() ? 'Probando login IMAP con Gmail...' : 'Iniciando login. Segui los pasos que aparecen abajo...');
    const off = window.api.outlook.onLog(p => appendLog(p.kind, p.message, p.ts));
    try {
      const r = await window.api.outlook.connect();
      if (!r.ok) throw new Error(r.error);
      connected = true;
      cfg.account = r.data.account || cfg.account;
      hideDeviceCode();
      renderConnection();
      setStatus('success', `Cuenta conectada: ${cfg.account || ''}.`);
    } catch (e) {
      hideDeviceCode();
      setStatus('error', e.message);
    } finally {
      off && off();
      $connect.disabled = false;
    }
  }

  async function signOut() {
    try {
      const r = await window.api.outlook.signOut();
      if (!r.ok) throw new Error(r.error);
      connected = false;
      cfg.account = null;
      renderConnection();
      setStatus('info', 'Cuenta desconectada.');
    } catch (e) {
      setStatus('error', e.message);
    }
  }

  /* ---------- Buscar codigos ---------- */

  async function search() {
    const sinceDate = $since.value;
    if (!sinceDate) { setStatus('error', 'Elegi una fecha desde la cual buscar.'); return; }
    const sender = ($sender.value || '').trim();

    clearStatus();
    $log.innerHTML = '';
    $search.disabled = true;
    $spinner.classList.remove('hidden');
    setStatus('loading', isGmail() ? 'Consultando correos en Gmail (IMAP)...' : 'Consultando correos en Microsoft Graph...');

    const off = window.api.outlook.onLog(p => appendLog(p.kind, p.message, p.ts));
    try {
      const r = await window.api.outlook.fetchCodes({ sinceDate, sender: sender || undefined });
      if (!r.ok) throw new Error(r.error);
      renderResults(r.data);
      if (!r.data.totalCodes) {
        setStatus('info', r.data.totalEmails
          ? `Se encontraron ${r.data.totalEmails} correo(s) pero ninguno con codigos (revisa el patron en Configuracion).`
          : 'No se encontraron correos de TuPase desde esa fecha.');
      } else {
        setStatus('success', `Codigos: ${r.data.totalCodes} en ${r.data.totalEmails} correo(s).`);
      }
    } catch (e) {
      renderResults({ results: [], totalCodes: 0 });
      setStatus('error', e.message);
    } finally {
      off && off();
      $search.disabled = !connected;
      $spinner.classList.add('hidden');
    }
  }

  /* ---------- Filtro "Fecha / hora clase" (client-side) ---------- */

  // Solo se habilita con una fecha "Desde" cargada. Filtra clases desde fecha/hora hasta hoy;
  // la hora es opcional (sin hora = desde las 00:00).
  function syncClaseFilterEnabled() {
    const enabled = Boolean($since.value);
    $claseField.classList.toggle('is-disabled', !enabled);
    $claseField.title = enabled ? 'Muestra las clases desde esta fecha (y hora, opcional) hasta hoy' : 'Elegi primero la fecha "Desde"';
    $claseDate.disabled = !enabled;
    $claseTime.disabled = !enabled;
    if (!enabled && ($claseDate.value || $claseTime.value)) {
      $claseDate.value = '';
      $claseTime.value = '';
    }
    syncClaseClear();
  }

  function syncClaseClear() {
    const active = Boolean($claseDate.value || $claseTime.value);
    $claseClear.disabled = !active || $claseDate.disabled;
    $claseField.classList.toggle('is-active', claseFilterActive());
  }

  const claseFilterActive = () => Boolean(!$claseDate.disabled && $claseDate.value);

  // Rango: desde la fecha (+ hora opcional, sino 00:00) elegida hasta el final de hoy.
  // fechaActividadIso se arma con la hora de Montevideo en el huso de la PC, asi
  // que se compara en hora local.
  function visibleRows() {
    if (!claseFilterActive()) return lastRows;
    const from = new Date(`${$claseDate.value}T${$claseTime.value || '00:00'}:00`).getTime();
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    const to = end.getTime();
    return lastRows.filter(r => {
      if (!r.fechaActividadIso) return false;
      const t = new Date(r.fechaActividadIso).getTime();
      return !isNaN(t) && t >= from && t <= to;
    });
  }

  function renderResults(data) {
    lastRows = Array.isArray(data.results) ? data.results : [];
    renderRows();
  }

  function renderRows() {
    const rows = visibleRows();
    const filtered = claseFilterActive();
    $copyAll.disabled = !rows.length;
    $count.textContent = filtered ? `${rows.length} de ${lastRows.length}` : String(rows.length);
    $count.title = filtered ? 'Codigos que pasan el filtro de clase / total' : '';
    $tbody.innerHTML = '';

    if (!rows.length) {
      const tr = document.createElement('tr');
      tr.className = 'os-empty';
      const td = document.createElement('td');
      td.colSpan = 8;
      td.textContent = filtered && lastRows.length
        ? 'Ninguna clase entre la fecha / hora elegida y hoy.'
        : 'Sin codigos para mostrar.';
      tr.appendChild(td);
      $tbody.appendChild(tr);
      return;
    }

    rows.forEach(row => {
      const tr = document.createElement('tr');

      const tdCode = document.createElement('td');
      const code = document.createElement('code');
      code.className = 'ol-code ol-code-click';
      code.textContent = row.codigo;
      code.title = 'Click para asignar solo este cupo';
      code.style.cursor = 'pointer';
      code.addEventListener('click', () => openOne(row));
      tdCode.appendChild(code);
      tr.appendChild(tdCode);

      // Fecha/hora de la clase tal como viene en el correo ("30-octubre-2026 18:30").
      const tdClase = document.createElement('td');
      tdClase.textContent = row.fechaActividad || '—';
      tdClase.style.whiteSpace = 'nowrap';
      tr.appendChild(tdClase);

      // Asignar mis cupos: reserva cruzada + estado del cupo.
      const info = tp.byCode.get(String(row.codigo).toUpperCase());
      tr.appendChild(tpReservaCell(info));
      const est = tpEstado(row, info);
      const tdEst = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = `tp-badge ${est.cls}`;
      badge.textContent = est.text;
      if (est.title) badge.title = est.title;
      tdEst.appendChild(badge);
      tr.appendChild(tdEst);
      if (est.row) tr.classList.add(est.row);

      const tdDate = document.createElement('td');
      tdDate.textContent = fmtDate(row.fecha);
      tr.appendChild(tdDate);

      const tdSubject = document.createElement('td');
      tdSubject.textContent = row.asunto || '';
      tr.appendChild(tdSubject);

      const tdFrom = document.createElement('td');
      tdFrom.className = 'mono';
      tdFrom.textContent = row.remitente || '';
      tr.appendChild(tdFrom);

      const tdRef = document.createElement('td');
      if (row.webLink) {
        const a = document.createElement('button');
        a.className = 'btn mini';
        a.type = 'button';
        a.textContent = isGmail() ? 'Abrir en Gmail ↗' : 'Abrir en Outlook ↗';
        a.title = row.referencia || '';
        a.addEventListener('click', () => window.api.openExternal(row.webLink));
        tdRef.appendChild(a);
      } else {
        tdRef.className = 'mono';
        tdRef.textContent = (row.referencia || '').slice(0, 16) + '…';
      }
      tr.appendChild(tdRef);

      $tbody.appendChild(tr);
    });
  }

  /* ---------- Asignar mis cupos (TuPase backoffice) ---------- */
  //
  // 1) Popup: token (solo memoria) + documento (localStorage).
  // 2) Main valida token, lista entidades y reservas y cruza con los codigos de
  //    la grilla -> cada paso se pinta en el stepper (#tp-steps) via tupase:step.
  // 3) El usuario ve el plan en la grilla (columnas "Reserva TuPase" / "Estado
  //    cupo") y recien al apretar "Confirmar N cupos" se hace el POST, uno por
  //    uno, con barra de progreso. 4) Se relee TuPase para verificar el estado.

  const TP_DOC_KEY  = 'devlauncher.tupase.documento';
  const TP_DONE_KEY = 'devlauncher.tupase.confirmed';

  const $assign     = document.getElementById('ol-assign');
  const $tpModal    = document.getElementById('tp-token-modal');
  const $tpToken    = document.getElementById('tp-token');
  const $tpDoc      = document.getElementById('tp-doc');
  const $tpTokErr   = document.getElementById('tp-token-err');
  const $tpTokOk    = document.getElementById('tp-token-ok');
  const $tpPanel    = document.getElementById('tp-panel');
  const $tpDocLbl   = document.getElementById('tp-doc-label');
  const $tpClose    = document.getElementById('tp-close');
  const $tpSteps    = document.getElementById('tp-steps');
  const $tpRun      = document.getElementById('tp-run');
  const $tpCancel   = document.getElementById('tp-cancel');
  const $tpHint     = document.getElementById('tp-hint');
  const $tpProg     = document.getElementById('tp-progress');
  const $tpProgBar  = document.getElementById('tp-progress-bar');
  const $tpProgTxt  = document.getElementById('tp-progress-txt');
  const $tpOrphans  = document.getElementById('tp-orphans');
  const $tpOrphCnt  = document.getElementById('tp-orphans-count');
  const $tpOrphList = document.getElementById('tp-orphans-list');

  const lsGet = (k, def) => { try { const v = localStorage.getItem(k); return v == null ? def : v; } catch (_) { return def; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } };
  function doneMap() { try { return JSON.parse(lsGet(TP_DONE_KEY, '{}')) || {}; } catch (_) { return {}; } }
  function markDone(code, data) {
    const m = doneMap();
    m[String(code).toUpperCase()] = { ...data, at: new Date().toISOString() };
    lsSet(TP_DONE_KEY, JSON.stringify(m));
  }

  // Hora de la reserva (UTC) mostrada en hora de Montevideo.
  function fmtUy(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso || '';
    return d.toLocaleString('es-UY', { timeZone: 'America/Montevideo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function tpReservaCell(info) {
    const td = document.createElement('td');
    if (!info || !info.reserva) {
      td.textContent = info ? '—' : '';
      if (info && info.motivo) td.title = info.motivo;
      return td;
    }
    const r = info.reserva;
    const box = document.createElement('div');
    box.className = 'tp-res';
    const a = document.createElement('strong');
    a.textContent = r.actividad || '(sin nombre)';
    const sm = document.createElement('small');
    sm.textContent = `${fmtUy(r.fechaActividad)} · ${r.centro || ''} · ${r.estado || ''}`;
    box.appendChild(a);
    box.appendChild(sm);
    td.appendChild(box);
    td.title = `UTC ${r.fechaActividad}${info.motivo ? '\n' + info.motivo : ''}`;
    return td;
  }

  // Badge de la columna "Estado cupo".
  function tpEstado(row, info) {
    const done = doneMap()[String(row.codigo).toUpperCase()];
    if (info) {
      if (info.status === 'working')   return { cls: 'tp-b-work', text: '⏳ Confirmando...', row: 'tp-row-work' };
      if (info.status === 'confirmed') {
        return {
          cls: 'tp-b-ok', row: 'tp-row-ok',
          text: info.verified === false ? '✔ Confirmado (TuPase aun dice Pendiente)' : '✔ Confirmado',
          title: info.verifiedEstado ? `Estado en TuPase: ${info.verifiedEstado}` : ''
        };
      }
      if (info.status === 'error')     return { cls: 'tp-b-err', text: '✖ Error', row: 'tp-row-err', title: info.error || '' };
      if (info.accion === 'confirmar') return { cls: 'tp-b-pending', text: '● Pendiente → se confirma', title: info.motivo || '' };
      if (info.accion === 'ya-confirmada') return { cls: 'tp-b-ok', text: '✔ Ya confirmada', row: 'tp-row-ok', title: info.reserva && info.reserva.estado };
      if (info.accion === 'otro-estado')   return { cls: 'tp-b-warn', text: (info.reserva && info.reserva.estado) || 'Otro estado', title: 'No esta pendiente: no se toca.' };
      if (info.match === 'duplicado')  return { cls: 'tp-b-none', text: 'Duplicado', title: info.motivo };
      return { cls: 'tp-b-none', text: 'Sin reserva', title: info.motivo || '' };
    }
    if (done) return { cls: 'tp-b-ok', text: '✔ Confirmado', row: 'tp-row-ok', title: `Confirmado desde esta app el ${new Date(done.at).toLocaleString()}` };
    return { cls: 'tp-b-none', text: '—' };
  }

  const rerender = () => renderRows();

  /* --- stepper --- */
  function setStep(id, state, detail) {
    const li = $tpSteps.querySelector(`li[data-step="${id}"]`);
    if (!li) return;
    li.classList.remove('tp-run', 'tp-ok', 'tp-error', 'tp-warn');
    if (state) li.classList.add(`tp-${state}`);
    li.querySelector('.tp-det').textContent = detail || '';
  }
  function resetSteps() {
    ['token', 'entities', 'reservations', 'match', 'confirm', 'verify'].forEach(id => setStep(id, null, ''));
  }
  function setProgress(done, total, txt) {
    $tpProg.classList.remove('hidden');
    $tpProgBar.style.width = total ? `${Math.round((done / total) * 100)}%` : '0%';
    $tpProgTxt.textContent = txt || `${done} / ${total}`;
  }
  const toConfirm = () => [...tp.byCode.values()].filter(i => i.accion === 'confirmar' && i.status !== 'confirmed');

  function refreshRunButton() {
    const n = toConfirm().length;
    $tpRun.textContent = `Confirmar ${n} cupo${n === 1 ? '' : 's'}`;
    $tpRun.disabled = tp.busy || !n;
  }

  /* --- conexion al backoffice de TuPase (login Auth0 en main) --- */
  const $tpConn       = document.getElementById('tp-conn');
  const $tpConnText   = document.getElementById('tp-conn-text');
  const $tpConnExp    = document.getElementById('tp-conn-exp');
  const $tpConnect    = document.getElementById('tp-connect');
  const $tpSignout    = document.getElementById('tp-signout');
  const $tpLoginSteps = document.getElementById('tp-login-steps');
  const $tpLoginModal = document.getElementById('tp-login-modal');
  const $tpUser       = document.getElementById('tp-user');
  const $tpPass       = document.getElementById('tp-pass');
  const $tpPassTog    = document.getElementById('tp-pass-toggle');
  const $tpRemember   = document.getElementById('tp-remember');
  const $tpLoginSaved = document.getElementById('tp-login-saved');
  const $tpLoginErr   = document.getElementById('tp-login-err');
  const $tpLoginOk    = document.getElementById('tp-login-ok');
  const $tpSessLine   = document.getElementById('tp-token-session');
  const $tpManual     = document.getElementById('tp-manual');

  function fmtLeft(ms) {
    if (ms <= 0) return 'vencido';
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : (h ? `${h} h ${m} min` : `${m} min`);
  }

  function renderTpConn(busyText) {
    const s = tp.status || {};
    const expired = !s.connected && s.email && s.expiresAt;
    $tpConn.classList.toggle('tp-conn-on', Boolean(s.connected) && !busyText);
    $tpConn.classList.toggle('tp-conn-expired', Boolean(expired) && !busyText);
    $tpConn.classList.toggle('tp-conn-busy', Boolean(busyText));
    document.getElementById('tp-conn-dot').classList.toggle('ol-conn-on', Boolean(s.connected) && !busyText);
    if (busyText) {
      $tpConnText.textContent = busyText;
    } else if (s.connected) {
      $tpConnText.textContent = `Conectado como ${s.email || '(token manual)'}`;
    } else if (s.remembered) {
      $tpConnText.textContent = `Sin conectar · credenciales recordadas de ${s.rememberedUser} (reconecta solo)`;
    } else {
      $tpConnText.textContent = expired ? `Sesion vencida (${s.email})` : 'Sin conectar';
    }
    $tpConnExp.textContent = s.connected && s.expiresAt
      ? `token vence en ${fmtLeft(s.expiresAt - Date.now())} (${new Date(s.expiresAt).toLocaleString()})`
      : '';
    $tpConnect.textContent = s.connected ? '↻ Reconectar' : '🔑 Conectarme a TuPase';
    $tpConnect.disabled = Boolean(busyText);
    $tpSignout.hidden = !(s.connected || s.remembered);
  }

  async function tpRefreshStatus() {
    try {
      const r = await window.api.tupase.status();
      if (r.ok) tp.status = r.data;
    } catch (_) { /* ignore */ }
    renderTpConn();
  }
  // El indicador de vencimiento se actualiza solo.
  setInterval(() => { if (tp.status && tp.status.connected) { if (tp.status.expiresAt <= Date.now()) tpRefreshStatus(); else renderTpConn(); } }, 60000);

  let loginResolve = null;
  function askLogin(reason) {
    const s = tp.status || {};
    $tpUser.value = s.rememberedUser || s.email || $tpUser.value || '';
    $tpPass.value = '';
    $tpPass.type = 'password';
    $tpPass.placeholder = s.remembered ? '(dejala vacia para usar la recordada)' : '';
    $tpLoginSaved.textContent = s.remembered ? `Hay una contrasena recordada para ${s.rememberedUser}.` : '';
    $tpLoginErr.textContent = reason || '';
    $tpLoginModal.classList.remove('hidden');
    $tpLoginModal.setAttribute('aria-hidden', 'false');
    setTimeout(() => ($tpUser.value ? $tpPass : $tpUser).focus(), 30);
    return new Promise(resolve => { loginResolve = resolve; });
  }
  function closeLogin(result) {
    $tpLoginModal.classList.add('hidden');
    $tpLoginModal.setAttribute('aria-hidden', 'true');
    if (loginResolve) { const r = loginResolve; loginResolve = null; r(result); }
  }
  function submitLogin() {
    const username = $tpUser.value.trim();
    const password = $tpPass.value;
    const s = tp.status || {};
    const canUseSaved = s.remembered && username.toLowerCase() === String(s.rememberedUser || '').toLowerCase();
    if (!username) { $tpLoginErr.textContent = 'Ingresa el usuario.'; $tpUser.focus(); return; }
    if (!password && !canUseSaved) { $tpLoginErr.textContent = 'Ingresa la contrasena.'; $tpPass.focus(); return; }
    closeLogin({ username, password, remember: $tpRemember.checked });
  }
  $tpLoginOk.addEventListener('click', submitLogin);
  $tpPass.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') submitLogin(); });
  $tpPassTog.addEventListener('click', () => { $tpPass.type = $tpPass.type === 'password' ? 'text' : 'password'; });
  $tpLoginModal.addEventListener('click', (ev) => { if (ev.target.closest('[data-tp-login-close]')) closeLogin(null); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$tpLoginModal.classList.contains('hidden')) closeLogin(null); });

  function setLoginStep(id, state, detail) {
    const li = $tpLoginSteps.querySelector(`li[data-step="${id}"]`);
    if (!li) return false;
    li.classList.remove('tp-run', 'tp-ok', 'tp-error', 'tp-warn');
    if (state) li.classList.add(`tp-${state}`);
    li.querySelector('.tp-det').textContent = detail || '';
    return true;
  }

  // Devuelve true si quedo conectado.
  async function tpConnect(reason) {
    const creds = await askLogin(reason);
    if (!creds) return false;
    $tpLoginSteps.querySelectorAll('li').forEach(li => setLoginStep(li.dataset.step, null, ''));
    $tpLoginSteps.classList.remove('hidden');
    renderTpConn('Conectando...');
    $log.innerHTML = '';
    setStatus('loading', `Conectando a TuPase como ${creds.username}...`);
    const offLog = window.api.tupase.onLog(p => appendLog(p.kind, p.message, p.ts));
    const offStep = window.api.tupase.onStep(p => setLoginStep(p.id, p.state, p.detail));
    try {
      const r = await window.api.tupase.connect(creds);
      if (!r.ok) throw new Error(r.error);
      tp.status = r.data;
      setStatus('success', `Conectado a TuPase como ${r.data.email}. Token valido hasta ${new Date(r.data.expiresAt).toLocaleString()}.`);
      // Exito: los pasos quedan visibles un rato y se pliegan.
      setTimeout(() => { if (tp.status && tp.status.connected) $tpLoginSteps.classList.add('hidden'); }, 6000);
      return true;
    } catch (e) {
      setStatus('error', `No se pudo conectar a TuPase: ${e.message}`);
      return false;
    } finally {
      offLog && offLog();
      offStep && offStep();
      await tpRefreshStatus();
    }
  }

  $tpConnect.addEventListener('click', () => tpConnect());
  $tpSignout.addEventListener('click', async () => {
    const forget = Boolean(tp.status && tp.status.remembered) &&
      window.confirm('¿Olvidar tambien el usuario y la contrasena recordados en esta PC?');
    const r = await window.api.tupase.signOut({ forget });
    if (r.ok) tp.status = r.data;
    $tpLoginSteps.classList.add('hidden');
    renderTpConn();
    setStatus('info', forget ? 'Desconectado de TuPase y credenciales olvidadas.' : 'Desconectado de TuPase.');
  });

  /* --- popup de "Asignar mis cupos" (documento + token manual opcional) --- */
  let tokResolve = null;
  function askToken() {
    const s = tp.status || {};
    $tpToken.value = '';
    $tpManual.open = !s.connected && !s.remembered;
    $tpSessLine.className = `tp-session-line ${s.connected ? 'tp-ok-line' : 'tp-bad-line'}`;
    $tpSessLine.textContent = s.connected
      ? `✔ Usando la sesion de TuPase de ${s.email} (vence en ${fmtLeft(s.expiresAt - Date.now())}).`
      : (s.remembered ? `Se reconecta solo con las credenciales de ${s.rememberedUser}.` : 'No estas conectado a TuPase: pega un token abajo.');
    $tpDoc.value = tp.documento || lsGet(TP_DOC_KEY, '');
    $tpTokErr.textContent = '';
    $tpModal.classList.remove('hidden');
    $tpModal.setAttribute('aria-hidden', 'false');
    setTimeout(() => $tpDoc.focus(), 30);
    return new Promise(resolve => { tokResolve = resolve; });
  }
  function closeTok(result) {
    $tpModal.classList.add('hidden');
    $tpModal.setAttribute('aria-hidden', 'true');
    if (tokResolve) { const r = tokResolve; tokResolve = null; r(result); }
  }
  function submitTok() {
    const token = $tpToken.value.trim();
    const documento = $tpDoc.value.replace(/\D/g, '');
    const s = tp.status || {};
    if (!documento) { $tpTokErr.textContent = 'Ingresa tu documento (solo numeros).'; $tpDoc.focus(); return; }
    if (!token && !s.connected && !s.remembered) { $tpTokErr.textContent = 'Conectate a TuPase o pega un token.'; $tpManual.open = true; $tpToken.focus(); return; }
    closeTok({ token, documento });
  }
  $tpTokOk.addEventListener('click', submitTok);
  $tpDoc.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') submitTok(); });
  $tpModal.addEventListener('click', (ev) => { if (ev.target.closest('[data-tp-close]')) closeTok(null); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$tpModal.classList.contains('hidden')) closeTok(null); });

  /* --- pasos 1-4: consultar TuPase y cruzar con los codigos --- */
  async function assign() {
    if (tp.busy) return;
    if (!lastRows.length) {
      if (!connected) { setStatus('error', 'Primero conecta el correo y busca los codigos: sin codigos no hay nada que asignar.'); return; }
      setStatus('loading', 'No hay codigos en la grilla: buscandolos primero...');
      await search();
      if (!lastRows.length) { setStatus('error', 'No hay codigos en los correos para asignar (revisa la fecha "Desde").'); return; }
    }

    // Sin sesion ni credenciales recordadas: primero el login.
    await tpRefreshStatus();
    if (!tp.status || (!tp.status.connected && !tp.status.remembered)) {
      const okConn = await tpConnect('Para asignar los cupos primero hay que conectarse a TuPase.');
      if (!okConn) return;
    }

    const creds = await askToken();
    if (!creds) return;
    tp.manualToken = creds.token;
    tp.documento = creds.documento;
    lsSet(TP_DOC_KEY, creds.documento);

    tp.busy = true;
    tp.byCode = new Map();
    $assign.disabled = true;
    $tpPanel.classList.remove('hidden');
    $tpDocLbl.textContent = `documento ${tp.documento}`;
    resetSteps();
    $tpProg.classList.add('hidden');
    $tpOrphans.classList.add('hidden');
    $tpCancel.hidden = true;
    $tpHint.textContent = '';
    refreshRunButton();
    rerender();
    $log.innerHTML = '';
    setStatus('loading', 'Consultando tus reservas en TuPase...');
    $tpPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    const offLog = window.api.tupase.onLog(p => appendLog(p.kind, p.message, p.ts));
    const offStep = window.api.tupase.onStep(p => setStep(p.id, p.state, p.detail));
    try {
      const codes = lastRows.map(r => ({
        codigo: r.codigo, fechaActividad: r.fechaActividad, fechaActividadUtc: r.fechaActividadUtc,
        asunto: r.asunto, texto: r.texto, referencia: r.referencia
      }));
      const res = await window.api.tupase.prepare({ token: tp.manualToken || undefined, documento: tp.documento, codes });
      if (!res.ok) throw new Error(res.error);
      const d = res.data;
      d.rows.forEach(r => tp.byCode.set(String(r.codigo).toUpperCase(), { ...r, status: r.accion === 'confirmar' ? 'pending' : null }));
      rerender();

      // Reservas pendientes que no tienen codigo en los correos.
      $tpOrphList.innerHTML = '';
      d.sinCodigo.forEach(o => {
        const li = document.createElement('li');
        li.textContent = `${fmtUy(o.fechaActividad)} — ${o.actividad} (${o.centro})`;
        $tpOrphList.appendChild(li);
      });
      $tpOrphCnt.textContent = String(d.sinCodigo.length);
      $tpOrphans.classList.toggle('hidden', !d.sinCodigo.length);

      const n = toConfirm().length;
      if (n) {
        setStep('confirm', 'warn', `Listo para confirmar ${n} cupo(s). Revisa la grilla y apreta "Confirmar".`);
        $tpHint.textContent = 'Las filas con badge amarillo ("Pendiente → se confirma") son las que se van a confirmar.';
        setStatus('info', `Cruce listo: ${n} cupo(s) para confirmar. Revisa la grilla y apreta "Confirmar ${n} cupo(s)".`);
      } else {
        setStep('confirm', 'ok', 'No hay cupos pendientes con codigo: nada que confirmar.');
        setStatus('success', 'No hay cupos pendientes para confirmar (o ya estaban confirmados).');
      }
    } catch (e) {
      setStatus('error', e.message);
      tpRefreshStatus();
    } finally {
      offLog && offLog();
      offStep && offStep();
      tp.busy = false;
      $assign.disabled = false;
      refreshRunButton();
    }
  }

  /* --- pasos 5-6: confirmar (POST) + verificar --- */
  async function runConfirm() {
    const items = toConfirm();
    if (!items.length || tp.busy) return;
    tp.busy = true;
    tp.cancel = false;
    $assign.disabled = true;
    $tpCancel.hidden = false;
    $tpCancel.disabled = false;
    refreshRunButton();
    setStep('confirm', 'run', `0 / ${items.length}`);
    setStep('verify', null, '');
    setProgress(0, items.length);
    setStatus('loading', `Confirmando ${items.length} cupo(s) en TuPase...`);

    const offLog = window.api.tupase.onLog(p => appendLog(p.kind, p.message, p.ts));
    let ok = 0, err = 0, stoppedBy = '';
    try {
      for (let i = 0; i < items.length; i++) {
        if (tp.cancel) { stoppedBy = 'Detenido por el usuario.'; break; }
        const info = items[i];
        info.status = 'working';
        rerender();
        setProgress(i, items.length, `${i} / ${items.length} — confirmando ${info.codigo} (${info.reserva.actividad})`);
        const r = await window.api.tupase.confirm({ codigo: info.codigo, documento: tp.documento, fechaActividad: info.reserva.fechaActividad });
        if (r.ok) {
          ok++;
          info.status = 'confirmed';
          info.idActividad = r.data.idActividad;
          markDone(info.codigo, { idActividad: r.data.idActividad, actividad: info.reserva.actividad, fechaActividad: info.reserva.fechaActividad });
        } else {
          err++;
          info.status = 'error';
          info.error = r.error;
          // Token vencido: no tiene sentido seguir pegandole a la API.
          if (/token|conectado/i.test(r.error || '')) { stoppedBy = r.error; tpRefreshStatus(); rerender(); break; }
        }
        rerender();
        setStep('confirm', 'run', `${ok + err} / ${items.length} · ${ok} ok · ${err} con error`);
        setProgress(i + 1, items.length);
      }
      setProgress(ok + err, items.length, `${ok} confirmados · ${err} con error${stoppedBy ? ' · detenido' : ''}`);
      setStep('confirm', (err || stoppedBy) ? (ok ? 'warn' : 'error') : 'ok',
        `${ok} confirmados · ${err} con error${stoppedBy ? ` · ${stoppedBy}` : ''}`);

      // 6) Verificacion: releer TuPase y ver si el estado cambio.
      if (ok && !stoppedBy) {
        setStep('verify', 'run', 'Releyendo reservas...');
        const v = await window.api.tupase.verify(tp.documento);
        if (!v.ok) {
          setStep('verify', 'error', v.error);
        } else {
          const byId = new Map(v.data.map(x => [x.id, x]));
          let still = 0;
          for (const info of tp.byCode.values()) {
            if (!info.reserva) continue;
            const now = byId.get(info.reserva.id);
            if (!now) continue;
            info.reserva.estado = now.estado;
            if (info.status === 'confirmed') {
              info.verifiedEstado = now.estado;
              info.verified = !/pendiente/i.test(now.estado || '');
              if (!info.verified) still++;
            }
          }
          rerender();
          setStep('verify', still ? 'warn' : 'ok', still
            ? `${still} todavia figuran como Pendiente en TuPase (puede tardar en reflejarse).`
            : `Las ${ok} reservas confirmadas ya figuran con el estado nuevo en TuPase.`);
        }
      } else if (!ok) {
        setStep('verify', null, 'Sin confirmaciones: no hay nada que verificar.');
      }

      setStatus((err || stoppedBy) ? (ok ? 'warn' : 'error') : 'success',
        `Asignacion terminada: ${ok} cupo(s) confirmado(s)${err ? `, ${err} con error (pasa el mouse por el badge rojo para ver el motivo)` : ''}.${stoppedBy ? ' ' + stoppedBy : ''}`);
    } catch (e) {
      setStep('confirm', 'error', e.message);
      setStatus('error', e.message);
    } finally {
      offLog && offLog();
      tp.busy = false;
      $assign.disabled = false;
      $tpCancel.hidden = true;
      $tpHint.textContent = '';
      refreshRunButton();
    }
  }

  /* --- Asignar UN cupo: modal propio con el mismo paso a paso --- */
  //
  // Para el cruce (paso 4) se mandan TODOS los codigos de la grilla y se toma
  // solo la fila del codigo elegido: asi la reserva elegida es la misma que
  // daria la asignacion masiva (dos codigos a la misma hora no pisan la misma).

  const $one        = document.getElementById('tp-one-modal');
  const $oneCode    = document.getElementById('tp-one-code');
  const $oneCopy    = document.getElementById('tp-one-copy');
  const $oneBadge   = document.getElementById('tp-one-badge');
  const $oneClase   = document.getElementById('tp-one-clase');
  const $oneAsunto  = document.getElementById('tp-one-asunto');
  const $oneSess    = document.getElementById('tp-one-session');
  const $oneDoc     = document.getElementById('tp-one-doc');
  const $oneSteps   = document.getElementById('tp-one-steps');
  const $oneRes     = document.getElementById('tp-one-res');
  const $oneResAct  = document.getElementById('tp-one-res-act');
  const $oneResSub  = document.getElementById('tp-one-res-sub');
  const $oneResWhy  = document.getElementById('tp-one-res-why');
  const $oneLog     = document.getElementById('tp-one-log');
  const $oneErr     = document.getElementById('tp-one-err');
  const $oneCheck   = document.getElementById('tp-one-check');
  const $oneConfirm = document.getElementById('tp-one-confirm');
  const $oneCancel  = document.getElementById('tp-one-cancel');

  const one = { row: null, info: null, busy: false };

  function setOneStep(id, state, detail) {
    const li = $oneSteps.querySelector(`li[data-step="${id}"]`);
    if (!li) return;
    li.classList.remove('tp-run', 'tp-ok', 'tp-error', 'tp-warn');
    if (state) li.classList.add(`tp-${state}`);
    li.querySelector('.tp-det').textContent = detail || '';
  }

  function oneLog(kind, message, ts) {
    const line = document.createElement('div');
    line.className = `log-line log-${kind}`;
    const tag = document.createElement('span');
    tag.className = 'log-tag';
    tag.textContent = `[${new Date(ts || Date.now()).toLocaleTimeString()}] ${String(kind).toUpperCase()}`;
    const msg = document.createElement('span');
    msg.className = 'log-msg';
    msg.textContent = ' ' + message;
    line.appendChild(tag);
    line.appendChild(msg);
    $oneLog.appendChild(line);
    $oneLog.scrollTop = $oneLog.scrollHeight;
  }

  function renderOneSession() {
    const s = tp.status || {};
    $oneSess.className = `tp-session-line ${s.connected || s.remembered || tp.manualToken ? 'tp-ok-line' : 'tp-bad-line'}`;
    $oneSess.textContent = s.connected
      ? `✔ Sesion de TuPase de ${s.email || '(token manual)'} (vence en ${fmtLeft(s.expiresAt - Date.now())}).`
      : (s.remembered ? `Se reconecta solo con las credenciales de ${s.rememberedUser}.`
        : (tp.manualToken ? '✔ Usando el token pegado a mano.' : 'No estas conectado a TuPase: al consultar te va a pedir el login.'));
  }

  function renderOne() {
    const row = one.row;
    if (!row) return;
    const info = one.info || tp.byCode.get(String(row.codigo).toUpperCase());
    const est = tpEstado(row, info);
    $oneBadge.className = `tp-badge ${est.cls}`;
    $oneBadge.textContent = est.text;
    $oneBadge.title = est.title || '';

    if (info) {
      $oneRes.classList.remove('hidden', 'tp-one-res-ok', 'tp-one-res-pending', 'tp-one-res-bad');
      if (info.reserva) {
        const r = info.reserva;
        $oneResAct.textContent = r.actividad || '(sin nombre)';
        $oneResSub.textContent = `${fmtUy(r.fechaActividad)} · ${r.centro || ''} · ${r.estado || ''}`;
        const okState = info.status === 'confirmed' || info.accion === 'ya-confirmada';
        $oneRes.classList.add(info.status === 'error' ? 'tp-one-res-bad' : (okState ? 'tp-one-res-ok' : (info.accion === 'confirmar' ? 'tp-one-res-pending' : 'tp-one-res-bad')));
      } else {
        $oneResAct.textContent = 'Sin reserva para este codigo';
        $oneResSub.textContent = '';
        $oneRes.classList.add('tp-one-res-bad');
      }
      $oneResWhy.textContent = info.status === 'error' ? (info.error || '') : (info.motivo || '');
    } else {
      $oneRes.classList.add('hidden');
    }

    const canConfirm = Boolean(info && info.accion === 'confirmar' && info.status !== 'confirmed');
    $oneConfirm.disabled = one.busy || !canConfirm;
    $oneConfirm.textContent = info && info.status === 'error' ? 'Reintentar confirmar' : 'Confirmar este cupo';
    $oneCheck.disabled = one.busy;
    $oneCheck.textContent = info ? 'Volver a consultar' : 'Consultar reserva';
    $oneCancel.disabled = one.busy;
    $oneDoc.disabled = one.busy;
  }

  function openOne(row) {
    if (tp.busy) { setStatus('info', 'Hay una asignacion masiva en curso: espera a que termine.'); return; }
    one.row = row;
    one.info = null;
    one.busy = false;
    $oneCode.textContent = row.codigo;
    $oneClase.textContent = row.fechaActividad || '(el correo no trae la fecha de la clase)';
    $oneAsunto.textContent = row.asunto || '';
    $oneAsunto.title = row.asunto || '';
    $oneDoc.value = tp.documento || lsGet(TP_DOC_KEY, '');
    $oneErr.textContent = '';
    $oneLog.innerHTML = '';
    ['token', 'entities', 'reservations', 'match', 'confirm', 'verify'].forEach(id => setOneStep(id, null, ''));
    renderOneSession();
    renderOne();
    $one.classList.remove('hidden');
    $one.setAttribute('aria-hidden', 'false');
    tpRefreshStatus().then(renderOneSession);

    // Con documento y sesion ya disponibles, se consulta solo (no confirma nada).
    const s = tp.status || {};
    if ($oneDoc.value && (s.connected || s.remembered || tp.manualToken)) oneCheck();
    else setTimeout(() => $oneDoc.focus(), 30);
  }

  function closeOne() {
    if (one.busy) return;
    $one.classList.add('hidden');
    $one.setAttribute('aria-hidden', 'true');
    one.row = null;
    one.info = null;
  }

  // Pasos 1-4 para un solo codigo.
  async function oneCheck() {
    if (one.busy || !one.row) return;
    const documento = $oneDoc.value.replace(/\D/g, '');
    if (!documento) { $oneErr.textContent = 'Ingresa tu documento (solo numeros).'; $oneDoc.focus(); return; }
    $oneErr.textContent = '';

    await tpRefreshStatus();
    renderOneSession();
    if (!tp.manualToken && (!tp.status || (!tp.status.connected && !tp.status.remembered))) {
      const okConn = await tpConnect('Para asignar el cupo primero hay que conectarse a TuPase.');
      renderOneSession();
      if (!okConn) { $oneErr.textContent = 'Sin conexion a TuPase.'; return; }
    }

    tp.documento = documento;
    lsSet(TP_DOC_KEY, documento);
    one.busy = true;
    one.info = null;
    ['token', 'entities', 'reservations', 'match', 'confirm', 'verify'].forEach(id => setOneStep(id, null, ''));
    renderOne();

    const key = String(one.row.codigo).toUpperCase();
    const offLog = window.api.tupase.onLog(p => oneLog(p.kind, p.message, p.ts));
    // El paso 4 del backend resume TODOS los codigos: aca se pisa con el de este codigo.
    const offStep = window.api.tupase.onStep(p => { if (p.id !== 'match' || p.state !== 'ok') setOneStep(p.id, p.state, p.detail); });
    try {
      const rows = lastRows.some(r => String(r.codigo).toUpperCase() === key) ? lastRows : [one.row];
      const codes = rows.map(r => ({
        codigo: r.codigo, fechaActividad: r.fechaActividad, fechaActividadUtc: r.fechaActividadUtc,
        asunto: r.asunto, texto: r.texto, referencia: r.referencia
      }));
      const res = await window.api.tupase.prepare({ token: tp.manualToken || undefined, documento, codes });
      if (!res.ok) throw new Error(res.error);
      const mine = res.data.rows.find(r => String(r.codigo).toUpperCase() === key);
      if (!mine) throw new Error('El cruce no devolvio este codigo.');
      const info = { ...mine, status: mine.accion === 'confirmar' ? 'pending' : null };
      one.info = info;
      tp.byCode.set(key, info);
      rerender();
      refreshRunButton();

      if (info.accion === 'confirmar') {
        setOneStep('match', 'ok', `${info.reserva.actividad} · ${fmtUy(info.reserva.fechaActividad)} · Pendiente`);
        setOneStep('confirm', 'warn', 'Listo: apreta "Confirmar este cupo".');
      } else if (info.accion === 'ya-confirmada') {
        setOneStep('match', 'ok', `${info.reserva.actividad} · ya confirmada`);
        setOneStep('confirm', 'ok', 'Esta reserva ya estaba confirmada: nada que hacer.');
      } else if (info.reserva) {
        setOneStep('match', 'warn', `${info.reserva.actividad} · estado "${info.reserva.estado}"`);
        setOneStep('confirm', 'warn', 'La reserva no esta pendiente: no se toca.');
      } else {
        setOneStep('match', 'error', info.motivo || 'Sin reserva para este codigo.');
      }
    } catch (e) {
      $oneErr.textContent = e.message;
      tpRefreshStatus().then(renderOneSession);
    } finally {
      offLog && offLog();
      offStep && offStep();
      one.busy = false;
      renderOne();
    }
  }

  // Pasos 5-6 para un solo codigo.
  async function oneConfirm() {
    const info = one.info;
    if (one.busy || !info || info.accion !== 'confirmar' || info.status === 'confirmed') return;
    one.busy = true;
    $oneErr.textContent = '';
    info.status = 'working';
    info.error = '';
    setOneStep('confirm', 'run', `POST ${info.codigo} → ${info.reserva.actividad}`);
    setOneStep('verify', null, '');
    rerender();
    renderOne();

    const offLog = window.api.tupase.onLog(p => oneLog(p.kind, p.message, p.ts));
    try {
      const r = await window.api.tupase.confirm({ codigo: info.codigo, documento: tp.documento, fechaActividad: info.reserva.fechaActividad });
      if (!r.ok) {
        info.status = 'error';
        info.error = r.error;
        setOneStep('confirm', 'error', r.error);
        $oneErr.textContent = r.error;
        if (/token|conectado/i.test(r.error || '')) tpRefreshStatus().then(renderOneSession);
        return;
      }
      info.status = 'confirmed';
      info.idActividad = r.data.idActividad;
      markDone(info.codigo, { idActividad: r.data.idActividad, actividad: info.reserva.actividad, fechaActividad: info.reserva.fechaActividad });
      setOneStep('confirm', 'ok', `Confirmado (${r.data.confirmationStatus || 'OK'})`);
      rerender();
      renderOne();

      setOneStep('verify', 'run', 'Releyendo reservas...');
      const v = await window.api.tupase.verify(tp.documento);
      if (!v.ok) {
        setOneStep('verify', 'error', v.error);
      } else {
        const now = v.data.find(x => x.id === info.reserva.id);
        if (now) {
          info.reserva.estado = now.estado;
          info.verifiedEstado = now.estado;
          info.verified = !/pendiente/i.test(now.estado || '');
        }
        setOneStep('verify', info.verified === false ? 'warn' : 'ok', now
          ? (info.verified === false ? 'TuPase todavia dice Pendiente (puede tardar en reflejarse).' : `Estado en TuPase: ${now.estado}`)
          : 'No se encontro la reserva al releer.');
      }
      setStatus('success', `Cupo ${info.codigo} confirmado (${info.reserva.actividad}).`);
    } catch (e) {
      info.status = 'error';
      info.error = e.message;
      setOneStep('confirm', 'error', e.message);
      $oneErr.textContent = e.message;
    } finally {
      offLog && offLog();
      one.busy = false;
      rerender();
      refreshRunButton();
      renderOne();
    }
  }

  $oneCheck.addEventListener('click', oneCheck);
  $oneConfirm.addEventListener('click', oneConfirm);
  $oneCopy.addEventListener('click', () => copyText($oneCode.textContent, $oneCopy));
  $oneDoc.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') oneCheck(); });
  $one.addEventListener('click', (ev) => { if (ev.target.closest('[data-tp-one-close]')) closeOne(); });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !$one.classList.contains('hidden') && $tpLoginModal.classList.contains('hidden')) closeOne();
  });

  $assign.addEventListener('click', assign);
  $tpRun.addEventListener('click', runConfirm);
  $tpCancel.addEventListener('click', () => { tp.cancel = true; $tpCancel.disabled = true; $tpHint.textContent = 'Deteniendo despues del cupo actual...'; });
  $tpClose.addEventListener('click', () => { if (!tp.busy) $tpPanel.classList.add('hidden'); });

  /* ---------- Wire ---------- */

  $openSett.addEventListener('click', () => {
    const btn = document.getElementById('btn-settings');
    if (btn) btn.click();
  });
  $connect.addEventListener('click', connect);
  $signout.addEventListener('click', signOut);
  $search.addEventListener('click', search);
  // Primeras dos columnas de la grilla (Codigo + Clase), una fila por linea:
  // "IBNMFR → 31-octubre-2026 16:00".
  $copyAll.addEventListener('click', () => {
    const text = visibleRows().map(r => `${r.codigo} → ${r.fechaActividad || ''}`.trim()).join('\n');
    copyText(text, $copyAll);
  });
  // Click en cualquier parte del campo abre el calendario / selector de hora.
  [$since, $claseDate, $claseTime].forEach(el => el.addEventListener('click', () => {
    if (el.disabled || typeof el.showPicker !== 'function') return;
    try { el.showPicker(); } catch (_) { /* ignore */ }
  }));
  $since.addEventListener('input', () => { syncClaseFilterEnabled(); renderRows(); });
  [$claseDate, $claseTime].forEach(el => el.addEventListener('input', () => { syncClaseClear(); renderRows(); }));
  $claseClear.addEventListener('click', () => {
    $claseDate.value = '';
    $claseTime.value = '';
    syncClaseClear();
    renderRows();
  });
  $dcCopy.addEventListener('click', () => copyText($dcCode.textContent, $dcCopy));
  $dcLink.addEventListener('click', (ev) => { ev.preventDefault(); window.api.openExternal(verificationUri); });
  $sender.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && connected) search(); });

  /* ---------- Lazy-load: recien al activar la vista ---------- */

  document.addEventListener('view:change', (ev) => {
    // Ya cargada: se relee el estado en cada activacion para tomar cambios de
    // Configuracion (ej. pasar de Outlook a Gmail) sin reiniciar la app.
    if (ev.detail && ev.detail.view === 'outlook') { if (loaded) bootstrap(); else ensureLoaded(); }
  });
  if (document.getElementById('view-outlook').classList.contains('active')) ensureLoaded();
})();
