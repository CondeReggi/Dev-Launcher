'use strict';

/**
 * Vista "Entrenamiento". IIFE autocontenida: habla con el backend solo via
 * window.api.calistenia, usa el motor compartido (window.__caliEngine: secuencias,
 * sesion, cronometro, busqueda), las utilidades de UI (window.__caliUi) y el
 * sonido (window.__caliSound).
 *
 * Pantallas (`.tr-screen[data-screen]`, se pintan enteras desde aca): home,
 * start, quick, stopwatch, routines, builder, exercises, templates, history,
 * calendar, stats, plan, videos, free, player. Acciones por delegacion
 * (`data-act`, `data-in`, `data-ch`): la CSP no permite handlers inline.
 *
 * Estado local persistido (localStorage):
 *  - devlauncher.cali.session3  sesion activa (motor, serializable)
 *  - devlauncher.cali.stopwatch cronometro independiente
 *  - devlauncher.cali.draft     borrador del constructor (autoguardado)
 *  - devlauncher.cali.goal      objetivo semanal de sesiones
 *  - devlauncher.cali.prestart  ultima eleccion de calentamiento/estiramiento
 */
(function () {
  const root = document.getElementById('view-calistenia');
  const E = window.__caliEngine;
  const U = window.__caliUi;
  if (!root || !E || !U) return;
  const sound = window.__caliSound || { unlock() {}, tick() {}, bell() {}, beep() {}, setEnabled() {}, isEnabled() { return false; }, getPrefs() { return {}; }, setPrefs() {} };
  const { ic, esc } = U;
  const api = window.api.calistenia;

  const KEYS = {
    session: 'devlauncher.cali.session3', stopwatch: 'devlauncher.cali.stopwatch', draft: 'devlauncher.cali.draft',
    goal: 'devlauncher.cali.goal', prestart: 'devlauncher.cali.prestart', legacyActive: 'devlauncher.cali.active'
  };
  const lsGet = (k, def) => { try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch (_) { return def; } };
  const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* ignore */ } };

  const $loading = document.getElementById('cali-loading');
  const $status = document.getElementById('cali-status');
  const screens = {};
  root.querySelectorAll('.tr-screen').forEach(el => { screens[el.dataset.screen] = el; });
  U.setHost(document.getElementById('cali-modals'));

  /* ====================================================================== */
  /*  Estado                                                                 */
  /* ====================================================================== */

  let S = null;
  let byId = {}, modById = {}, labels = {}, catByKey = {};
  let loaded = false, loading = false;
  let screen = 'home';

  function applyState(s) {
    S = s;
    byId = {}; (s.exercises || []).forEach(e => { byId[e.id] = e; });
    modById = {}; (s.meta.modalities || []).forEach(m => { modById[m.key] = m; });
    labels = {}; catByKey = {};
    (s.meta.categories || []).forEach(c => { labels[c.key] = c.label; catByKey[c.key] = c; c.patterns.forEach(p => { labels[p.key] = p.label; }); });
  }
  const ctx = () => ({ exById: byId, modalities: S.meta.modalities, repSeconds: S.meta.repSeconds });
  const findRoutine = (id) => (S.routines || []).find(r => r.id === id) || null;

  function toast(kind, msg) {
    $status.className = `status show ${kind} tr-toast`;
    $status.textContent = msg;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { $status.className = 'status'; $status.textContent = ''; }, kind === 'error' ? 6000 : 2200);
  }

  /** Llama al backend; aplica `state` si viene. Devuelve data o null (y avisa el error). */
  async function call(fn, ...args) {
    try {
      const r = await api[fn](...args);
      if (!r || !r.ok) { toast('error', (r && r.error) || 'Error'); return null; }
      if (r.data && r.data.state) applyState(r.data.state);
      return r.data || {};
    } catch (e) { toast('error', e.message); return null; }
  }

  /* ---------- etiquetas / chips ---------- */
  const catLabel = (k) => labels[k] || 'Otros';
  const dot = (cat) => `<span class="tr-dot tr-cat-bg-${esc(cat || 'other')}" title="${esc(catLabel(cat))}"></span>`;
  const modLabel = (k) => (modById[k] && modById[k].label) || k;
  const levelPill = (l) => `<span class="tr-pill tr-level-${esc(l)}">${esc(l)}</span>`;
  function routineModalities(blocks) {
    const seen = [];
    (blocks || []).forEach(b => { if ((b.phase || 'main') === 'main' && !seen.includes(b.modality)) seen.push(b.modality); });
    return seen;
  }
  function modChips(blocks, max) {
    const mods = routineModalities(blocks);
    const shown = mods.slice(0, max || 3).map(m => `<span class="tr-chip">${esc(modLabel(m))}</span>`).join('');
    return shown + (mods.length > (max || 3) ? `<span class="tr-chip tr-chip-ghost">+${mods.length - (max || 3)}</span>` : '');
  }
  function catDots(summary) { return (summary && summary.categories || []).slice(0, 5).map(dot).join(''); }
  function targetText(p) {
    if (p.toFailure) return 'Al fallo';
    const v = p.measure === 'time' ? U.shortSec(p.timeSec) : (p.reps + ' reps');
    return v + (p.perSide ? ' c/lado' : '');
  }

  /* ====================================================================== */
  /*  Navegacion + delegacion de eventos                                    */
  /* ====================================================================== */

  const RENDER = {};
  function go(name, arg) {
    if (!screens[name]) name = 'home';
    screen = name;
    Object.keys(screens).forEach(k => screens[k].classList.toggle('hidden', k !== name));
    root.classList.toggle('tr-in-player', name === 'player');
    if (RENDER[name]) RENDER[name](arg);
    const main = root.closest('main') || document.scrollingElement;
    if (main && main.scrollTo && name !== 'player') main.scrollTo(0, 0);
  }

  function head(title, sub, actions, backTo) {
    return `<header class="tr-head">
      <button class="tr-iconbtn tr-back" type="button" data-act="go" data-to="${esc(backTo || 'home')}" title="Volver">${ic('back')}</button>
      <div class="tr-head-txt"><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div>
      <div class="tr-head-actions">${actions || ''}</div></header>`;
  }

  const A = {};   // acciones (click)
  const IN = {};  // input
  const CH = {};  // change
  root.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el || !root.contains(el)) return;
    const fn = A[el.dataset.act];
    if (!fn) return;
    if (el.tagName === 'BUTTON' || el.tagName === 'A') ev.preventDefault();
    fn(el, ev);
  });
  root.addEventListener('input', (ev) => {
    const el = ev.target.closest('[data-in]');
    if (el && IN[el.dataset.in]) IN[el.dataset.in](el, ev);
  });
  root.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-ch]');
    if (el && CH[el.dataset.ch]) CH[el.dataset.ch](el, ev);
  });

  A.go = (el) => go(el.dataset.to);

  /* ---------- sonido ---------- */
  function soundBtn() {
    const on = sound.isEnabled();
    return `<button class="tr-iconbtn${on ? '' : ' is-off'}" type="button" data-act="sound-toggle" title="${on ? 'Sonido activado' : 'Sonido silenciado'}">${ic(on ? 'volume' : 'mute')}</button>`;
  }
  A['sound-toggle'] = (el) => {
    sound.setEnabled(!sound.isEnabled());
    if (sound.isEnabled()) sound.unlock();
    root.querySelectorAll('[data-act="sound-toggle"]').forEach(b => { b.outerHTML = soundBtn(); });
  };
  A['sound-prefs'] = () => {
    const p = sound.getPrefs();
    const m = U.openModal({
      title: 'Avisos sonoros', size: 'sm',
      body: `<div class="tr-form">
        <label class="tr-switch"><input type="checkbox" data-sp="enabled"${sound.isEnabled() ? ' checked' : ''}/><span>Sonido activado</span></label>
        <label class="tr-switch"><input type="checkbox" data-sp="countdown"${p.countdown !== false ? ' checked' : ''}/><span>Tic en los últimos 3 segundos</span></label>
        <label class="tr-switch"><input type="checkbox" data-sp="bell"${p.bell !== false ? ' checked' : ''}/><span>Campana al terminar descansos e intervalos</span></label>
        <label class="tr-switch"><input type="checkbox" data-sp="start"${p.start !== false ? ' checked' : ''}/><span>Cuenta 3-2-1 al empezar</span></label>
        <label class="tr-field"><span>Volumen</span><input type="range" min="0" max="100" value="${Math.round((p.volume == null ? 0.8 : p.volume) * 100)}" data-sp="volume"/></label>
        <button class="btn" type="button" data-sp-test="1">${ic('volume')} Probar</button></div>`
    });
    m.el.addEventListener('change', (ev) => {
      const t = ev.target.closest('[data-sp]'); if (!t) return;
      const k = t.dataset.sp;
      if (k === 'enabled') sound.setEnabled(t.checked);
      else if (k === 'volume') sound.setPrefs({ volume: Number(t.value) / 100 });
      else sound.setPrefs({ [k]: t.checked });
      root.querySelectorAll('[data-act="sound-toggle"]').forEach(b => { b.outerHTML = soundBtn(); });
    });
    m.el.querySelector('[data-sp-test]').addEventListener('click', () => { sound.unlock(); sound.tick(); setTimeout(() => sound.bell(), 400); });
  };

  /* ====================================================================== */
  /*  Carga                                                                  */
  /* ====================================================================== */

  async function ensureLoaded() {
    if (loaded || loading) return;
    loading = true;
    if ($loading) $loading.classList.remove('hidden');
    try {
      const r = await api.get();
      if (!r.ok) throw new Error(r.error);
      applyState(r.data);
      loaded = true;
      lsSet(KEYS.legacyActive, null); // snapshot v2 incompatible con el motor nuevo
      restoreSession();
      restoreStopwatch();
      go(screen || 'home');
    } catch (e) {
      toast('error', 'No se pudo cargar: ' + e.message);
    } finally {
      loading = false;
      if ($loading) $loading.classList.add('hidden');
    }
  }

  /* ====================================================================== */
  /*  HOME                                                                   */
  /* ====================================================================== */

  const getGoal = () => { const v = parseInt(lsGet(KEYS.goal, 4), 10); return v > 0 ? v : 4; };
  let homeTab = 'fav';

  function activeCardHtml() {
    if (!ses) return '';
    const now = Date.now();
    const st = E.Session.current(ses);
    const bm = st ? ses.blocks[st.b] : null;
    const mainBlocks = ses.blocks.filter(b => b.phase === 'main' && b.lastStep >= b.firstStep);
    const bIdx = bm ? mainBlocks.indexOf(bm) + 1 : 0;
    const running = E.Session.isRunning(ses);
    const nowTxt = !st ? 'Terminada' : st.t === 'rest' ? 'Descanso' : esc(st.name);
    return `<section class="tr-active">
      <div class="tr-active-main">
        <span class="tr-eyebrow"><span class="tr-live${running ? '' : ' is-paused'}"></span>Sesión en curso · ${running ? 'en marcha' : 'pausada'}</span>
        <h3>${esc(ses.meta.name || 'Entrenamiento')}</h3>
        <div class="tr-active-meta"><span class="tr-mono" data-live="ses-time">${U.clock(E.Session.elapsedMs(ses, now))}</span>
          ${bm && bm.phase === 'main' ? `<span>Bloque ${bIdx}/${mainBlocks.length} · ${esc(bm.name)}</span>` : (bm ? `<span>${esc(bm.name)}</span>` : '')}
          <span>Ahora: <strong>${nowTxt}</strong></span></div>
        <div class="tr-meter"><span data-live="ses-progress" style="width:${Math.round(E.Session.progress(ses, now) * 100)}%"></span></div>
      </div>
      <div class="tr-active-actions">
        <button class="btn primary tr-btn-lg" type="button" data-act="ses-continue">${ic('play')} Continuar</button>
        <button class="btn" type="button" data-act="ses-exit">Terminar…</button>
      </div></section>`;
  }

  function weekPanelHtml() {
    const st = S.stats || {};
    const days = S.weekDays || [];
    const cal = S.calendar || {};
    const goal = getGoal();
    const dayCells = days.map(d => {
      const info = cal[d.iso];
      const cls = info ? (info.completed ? ' is-done' : (info.partial ? ' is-partial' : '')) : '';
      return `<div class="tr-wday${cls}${d.isToday ? ' is-today' : ''}" title="${esc(d.label)}: ${d.minutes || 0} min"><span>${esc(d.label.charAt(0))}</span><i></i></div>`;
    }).join('');
    return `<section class="tr-panel tr-week">
      <header class="tr-panel-head"><h3>Esta semana</h3><button class="tr-link" type="button" data-act="go" data-to="calendar">Calendario ${ic('right')}</button></header>
      <div class="tr-week-days">${dayCells}</div>
      <div class="tr-week-body">
        ${U.ring((st.sessionsThisWeek || 0) / goal, `${st.sessionsThisWeek || 0}/${goal}`, 'sesiones', 92)}
        <dl class="tr-kv">
          <div><dt>Días</dt><dd>${st.daysTrainedThisWeek || 0}</dd></div>
          <div><dt>Minutos</dt><dd>${st.minutesThisWeek || 0}</dd></div>
          <div><dt>Racha</dt><dd>${st.streak || 0} ${st.streak ? ic('flame', 'tr-ic-accent') : ''}</dd></div>
        </dl>
      </div>
      <label class="tr-goal">Objetivo semanal <input type="number" min="1" max="14" value="${goal}" data-in="goal"/> sesiones</label>
    </section>`;
  }

  function progressPanelHtml() {
    const an = S.analytics || {};
    const weeks = (an.weeks || []).slice(-8);
    const top = (an.exercises || []).slice(0, 3);
    const thisWeek = weeks.length ? weeks[weeks.length - 1] : { reps: 0, sets: 0 };
    return `<section class="tr-panel tr-progress-mini">
      <header class="tr-panel-head"><h3>Progreso</h3><button class="tr-link" type="button" data-act="go" data-to="stats">Estadísticas ${ic('right')}</button></header>
      <div class="tr-pm-row"><div><span class="tr-big-num">${thisWeek.reps || 0}</span><span class="tr-muted">reps esta semana</span></div>
        ${U.spark(weeks.map(w => w.reps), { w: 120, h: 36 })}</div>
      ${top.length ? `<ul class="tr-pm-list">${top.map(e => `<li>${dot(e.category)}<span class="tr-pm-name">${esc(e.name)}</span><strong>${e.measure === 'time' ? U.shortSec(e.bestTimeSec) : (e.bestReps + ' reps')}</strong></li>`).join('')}</ul>`
        : '<p class="tr-muted tr-small">Registrá sesiones para ver récords y tendencias.</p>'}
    </section>`;
  }

  function homeRoutinesHtml() {
    const all = (S.routines || []).filter(r => !r.archived);
    let list = homeTab === 'fav' ? all.filter(r => r.favorite) : all.filter(r => r.lastDoneAt).sort((a, b) => b.lastDoneAt - a.lastDoneAt);
    if (homeTab === 'fav' && !list.length) list = all.slice(0, 5);
    list = list.slice(0, 6);
    const rows = list.map(r => `<div class="tr-rrow">
        <button class="tr-rrow-main" type="button" data-act="routine-detail" data-id="${esc(r.id)}">
          <span class="tr-rrow-name">${r.favorite ? ic('star', 'tr-ic-star') : ''}${esc(r.name)}</span>
          <span class="tr-rrow-meta">${catDots(r.summary)}<span>~${r.estimatedMin} min</span><span>${r.summary.blocks} bloque${r.summary.blocks === 1 ? '' : 's'}</span><span>${U.timeAgo(r.lastDoneAt)}</span></span>
        </button>
        <button class="tr-play" type="button" data-act="start-routine" data-id="${esc(r.id)}" title="Iniciar">${ic('play')}</button>
      </div>`).join('');
    return `<section class="tr-panel tr-home-routines">
      <header class="tr-panel-head"><div class="tr-tabs">
          <button class="tr-tab${homeTab === 'fav' ? ' is-on' : ''}" type="button" data-act="home-tab" data-tab="fav">Favoritas</button>
          <button class="tr-tab${homeTab === 'recent' ? ' is-on' : ''}" type="button" data-act="home-tab" data-tab="recent">Recientes</button></div>
        <button class="tr-link" type="button" data-act="go" data-to="routines">Mis rutinas ${ic('right')}</button></header>
      ${rows || `<div class="tr-empty-sm">${homeTab === 'recent' ? 'Todavía no hiciste ninguna rutina.' : 'Creá tu primera rutina o arrancá desde una plantilla.'}
        <div class="tr-row-gap"><button class="btn" type="button" data-act="new-routine">${ic('plus')} Crear rutina</button><button class="btn" type="button" data-act="go" data-to="templates">${ic('layers')} Plantillas</button></div></div>`}
    </section>`;
  }

  function suggestionsHtml() {
    const list = S.suggestions || [];
    if (!list.length) return '';
    return `<details class="tr-panel tr-sugs"><summary><span>${ic('info')} Sugerencias de progresión</span><span class="tr-badge">${list.length}</span></summary>
      ${list.map(s => `<div class="tr-sug tr-sug-${esc(s.severity)}">
        <div><strong>${esc(s.title)}</strong><p>${esc(s.message)}</p><p class="tr-muted tr-small">${esc(s.detail || '')}</p></div>
        <div class="tr-sug-actions"><button class="btn mini" type="button" data-act="sug" data-key="${esc(s.key)}" data-dec="accepted">Anotar</button>
          <button class="tr-iconbtn" type="button" data-act="sug" data-key="${esc(s.key)}" data-dec="rejected" title="Descartar">${ic('x')}</button></div></div>`).join('')}
    </details>`;
  }

  RENDER.home = () => {
    if (!S) return;
    const sw = swRunningLabel();
    screens.home.innerHTML = `<div class="tr-home">
      <header class="tr-home-top">
        <div><span class="tr-eyebrow">${esc(U.cap(U.fmtDate(U.isoDate(new Date()))))}</span><h2 class="tr-title">Entrenamiento</h2></div>
        <div class="tr-head-actions">${soundBtn()}<button class="tr-iconbtn" type="button" data-act="sound-prefs" title="Avisos sonoros">${ic('sliders')}</button></div>
      </header>
      ${activeCardHtml()}
      <div class="tr-primary">
        <button class="tr-cta tr-cta-main" type="button" data-act="go" data-to="start">${ic('play')}<span><strong>Iniciar entrenamiento</strong><small>Rutina, plantilla o entrenamiento rápido</small></span></button>
        <button class="tr-cta" type="button" data-act="go" data-to="stopwatch">${ic('timer')}<span><strong>Cronómetro</strong><small data-live="sw-home">${sw || 'Libre, sin rutina ni límite'}</small></span></button>
        <button class="tr-cta" type="button" data-act="new-routine">${ic('plus')}<span><strong>Crear rutina</strong><small>Constructor por bloques</small></span></button>
      </div>
      <nav class="tr-subnav" aria-label="Secciones">
        ${[['routines', 'list', 'Mis rutinas'], ['exercises', 'dumbbell', 'Ejercicios'], ['templates', 'layers', 'Plantillas'], ['history', 'history', 'Historial'],
          ['calendar', 'calendar', 'Calendario'], ['stats', 'chart', 'Estadísticas'], ['plan', 'plan', 'Plan semanal'], ['videos', 'video', 'Videos']]
          .map(([k, i, l]) => `<button class="tr-subnav-item" type="button" data-act="go" data-to="${k}">${ic(i)}<span>${l}</span></button>`).join('')}
      </nav>
      <div class="tr-home-grid">
        ${homeRoutinesHtml()}
        <div class="tr-home-side">${weekPanelHtml()}${progressPanelHtml()}</div>
      </div>
      ${suggestionsHtml()}
    </div>`;
  };

  A['home-tab'] = (el) => { homeTab = el.dataset.tab; RENDER.home(); };
  IN.goal = (el) => { const v = parseInt(el.value, 10); if (v > 0) { lsSet(KEYS.goal, v); const w = root.querySelector('.tr-week .tr-ring'); if (w) w.outerHTML = U.ring((S.stats.sessionsThisWeek || 0) / v, `${S.stats.sessionsThisWeek || 0}/${v}`, 'sesiones', 92); } };
  A.sug = async (el) => {
    const d = await call('setSuggestionDecision', el.dataset.key, el.dataset.dec);
    if (d) { RENDER.home(); toast('success', el.dataset.dec === 'accepted' ? 'Anotada. Ajustá tu rutina cuando quieras.' : 'Sugerencia descartada.'); }
  };

  /* ====================================================================== */
  /*  INICIAR (selector)                                                     */
  /* ====================================================================== */

  const QUICK_MODES = [
    { key: 'emom', icon: 'repeat', label: 'EMOM', desc: 'Trabajo cada minuto' },
    { key: 'amrap', icon: 'flame', label: 'AMRAP', desc: 'Máximas rondas en un tiempo' },
    { key: 'tabata', icon: 'zap', label: 'Tabata', desc: '20 s / 10 s × 8' },
    { key: 'intervals', icon: 'timer', label: 'Intervalos', desc: 'Trabajo y descanso a medida' },
    { key: 'fortime', icon: 'flag', label: 'For Time', desc: 'Rondas lo más rápido posible' },
    { key: 'bytime', icon: 'clock', label: 'Por duración', desc: 'Generada para 10–60 min' }
  ];
  let startQuery = '';

  RENDER.start = () => {
    const routines = (S.routines || []).filter(r => !r.archived);
    const q = E.norm(startQuery);
    const filtered = routines.filter(r => !q || E.norm(r.name + ' ' + (r.description || '') + ' ' + (r.tags || []).join(' ')).includes(q));
    const featured = (S.library || []).filter(t => t.source === 'blocks').slice(0, 4);
    screens.start.innerHTML = head('Iniciar entrenamiento', 'Elegí una rutina o un formato rápido') + `
      <div class="tr-start">
        <section>
          <h3 class="tr-h3">Entrenamiento rápido</h3>
          <div class="tr-quick-grid">
            ${QUICK_MODES.map(m => `<button class="tr-qtile" type="button" data-act="open-quick" data-mode="${m.key}">${ic(m.icon)}<strong>${m.label}</strong><small>${m.desc}</small></button>`).join('')}
            <button class="tr-qtile" type="button" data-act="go" data-to="free">${ic('edit')}<strong>Ejercicio libre</strong><small>Anotá series sueltas</small></button>
            <button class="tr-qtile" type="button" data-act="go" data-to="videos">${ic('video')}<strong>Rutina en video</strong><small>Seguí un video y registralo</small></button>
          </div>
        </section>
        <section>
          <div class="tr-sec-head"><h3 class="tr-h3">Tus rutinas</h3>
            <label class="tr-search">${ic('search')}<input type="search" placeholder="Buscar rutina" value="${esc(startQuery)}" data-in="start-q"/></label></div>
          <div class="tr-list" id="tr-start-list">${filtered.map(r => `<div class="tr-rrow">
              <button class="tr-rrow-main" type="button" data-act="routine-detail" data-id="${esc(r.id)}">
                <span class="tr-rrow-name">${r.favorite ? ic('star', 'tr-ic-star') : ''}${esc(r.name)}</span>
                <span class="tr-rrow-meta">${catDots(r.summary)}${modChips(r.blocks, 2)}<span>~${r.estimatedMin} min</span><span>${U.timeAgo(r.lastDoneAt)}</span></span></button>
              <button class="tr-play" type="button" data-act="start-routine" data-id="${esc(r.id)}" title="Iniciar">${ic('play')}</button></div>`).join('')
              || `<div class="tr-empty-sm">${routines.length ? 'Sin resultados.' : 'Todavía no tenés rutinas.'} <button class="btn mini" type="button" data-act="new-routine">${ic('plus')} Crear</button></div>`}</div>
        </section>
        ${featured.length ? `<section><div class="tr-sec-head"><h3 class="tr-h3">Plantillas por bloques</h3><button class="tr-link" type="button" data-act="go" data-to="templates">Ver todas ${ic('right')}</button></div>
          <div class="tr-tpl-mini">${featured.map(t => `<button class="tr-tpl-tile" type="button" data-act="tpl-detail" data-id="${esc(t.id)}"><strong>${esc(t.name)}</strong><span>${modChips(t.blocks, 3)}</span><small>~${t.estimatedMin} min · ${esc(t.level)}</small></button>`).join('')}</div></section>` : ''}
      </div>`;
  };
  IN['start-q'] = (el) => { startQuery = el.value; const pos = el.selectionStart; RENDER.start(); const i = screens.start.querySelector('[data-in="start-q"]'); i.focus(); i.setSelectionRange(pos, pos); };
  A['start-routine'] = (el) => { const r = findRoutine(el.dataset.id); if (r) prestart(r, { kind: 'standard', routineId: r.id }); };

  /* ---------- detalle de rutina (vista previa por bloques) ---------- */
  function blockPreviewLines(block, defaults) {
    const seq = E.buildSequence({ blocks: [block], defaults: defaults || {} }, ctx());
    const bm = seq.blocks[0];
    const mod = modById[block.modality] || {};
    const work = seq.steps.filter(s => s.t === 'work');
    if (!work.length) return { lines: ['Sin ejercicios.'], meta: '' };
    const rest = (kind) => { const r = seq.steps.find(s => s.t === 'rest' && s.kind === kind); return r ? r.sec : 0; };
    const name = (s) => esc(s.name);
    const val = (s) => s.toFailure ? 'máx' : (s.measure === 'time' ? U.shortSec(s.target) : s.target) + (s.perSide ? ' c/l' : '');
    const lines = [];
    const exNames = [...new Set(work.map(s => s.pid || s.name))].map(pid => work.find(s => (s.pid || s.name) === pid));
    switch (mod.exec) {
      case 'sets': case 'custom':
        exNames.forEach(f => {
          const sets = work.filter(s => (s.pid || s.name) === (f.pid || f.name));
          lines.push(`<b>${name(f)}</b> ${sets.map(val).join(' · ')}`);
        });
        if (rest('set')) lines.push(`<span class="tr-muted">Descanso entre series ${U.shortSec(rest('set'))}${rest('exercise') ? ` · entre ejercicios ${U.shortSec(rest('exercise'))}` : ''}</span>`);
        break;
      case 'rounds': case 'fortime': case 'amrap': {
        const first = work.filter(s => s.round === 1);
        const rounds = mod.exec === 'amrap' ? null : bm.roundsPlanned;
        lines.push(`${rounds ? `<b>${rounds} ×</b> ` : '<b>Cada ronda:</b> '}(${first.map(s => `${name(s)} ${val(s)}`).join(' + ')})`);
        const extra = [];
        if (rest('exercise')) extra.push(`entre ejercicios ${U.shortSec(rest('exercise'))}`);
        if (rest('round')) extra.push(`al cerrar la ronda ${U.shortSec(rest('round'))}`);
        if (mod.exec === 'amrap') extra.push(`durante ${U.shortSec(bm.capSec)}`);
        if (mod.exec === 'fortime') extra.push(bm.capSec ? `tope ${U.shortSec(bm.capSec)}` : 'sin tope');
        if (extra.length) lines.push(`<span class="tr-muted">${extra.join(' · ')}</span>`);
        break;
      }
      case 'progression': {
        exNames.forEach(f => {
          const vals = work.filter(s => (s.pid || s.name) === (f.pid || f.name) && (s.cycle || 1) === 1).map(val);
          lines.push(`<b>${name(f)}</b> ${vals.join(' → ')}`);
        });
        const cyc = work[0].cycles || 1;
        lines.push(`<span class="tr-muted">${bm.roundsPlanned / cyc} escalones${cyc > 1 ? ` × ${cyc} vueltas` : ''}${rest('step') ? ` · descanso ${U.shortSec(rest('step'))} entre escalones` : ''}</span>`);
        break;
      }
      case 'interval': {
        const ws = work[0].windowSec;
        const cfg = Object.assign({}, mod.defaults.config, block.config);
        const n = bm.open ? '∞' : bm.roundsPlanned;
        if (cfg.pattern === 'all') lines.push(`<b>${n} × ${U.shortSec(ws)}:</b> ${exNames.map(s => `${name(s)} ${val(s)}`).join(' + ')}`);
        else lines.push(`<b>${n} × ${U.shortSec(ws)}</b>, rota: ${exNames.map(s => `${name(s)} ${val(s)}`).join(' → ')}`);
        lines.push('<span class="tr-muted">Lo que sobra de cada intervalo es descanso.</span>');
        break;
      }
      case 'timed': {
        const cfg = Object.assign({}, mod.defaults.config, block.config);
        lines.push(`<b>${bm.roundsPlanned} × ${cfg.workSec} s</b> trabajo / ${cfg.restSec} s descanso`);
        lines.push(`${cfg.pattern === 'all' ? 'Todos en cada intervalo' : 'Rota'}: ${exNames.map(name).join(' → ')}`);
        break;
      }
      default: break;
    }
    const sum = E.summarizeRoutine({ blocks: [block], defaults: defaults || {} }, ctx());
    const meta = [sum.durationKnown ? '~' + U.durLabel(sum.durationSec) : 'sin fin', work.length && !bm.unbounded ? `${work.length} series` : '', sum.reps ? `${sum.reps} reps` : ''].filter(Boolean).join(' · ');
    return { lines, meta };
  }

  function routinePreviewHtml(r) {
    return (r.blocks || []).map((b, i) => {
      const pv = blockPreviewLines(b, r.defaults);
      return `<div class="tr-pv-block"><div class="tr-pv-head"><span class="tr-block-idx">${i + 1}</span><strong>${esc(b.name || modLabel(b.modality))}</strong><span class="tr-chip">${esc(modLabel(b.modality))}</span><span class="tr-muted tr-small">${esc(pv.meta)}</span></div>
        <div class="tr-pv-lines">${pv.lines.map(l => `<div>${l}</div>`).join('')}</div>${b.notes ? `<p class="tr-muted tr-small">${esc(b.notes)}</p>` : ''}</div>`;
    }).join('');
  }

  A['routine-detail'] = (el) => {
    const r = findRoutine(el.dataset.id);
    if (!r) return;
    const s = r.summary;
    const m = U.openModal({
      title: esc(r.name), size: 'lg',
      body: `${r.description ? `<p>${esc(r.description)}</p>` : ''}
        <div class="tr-sumline">${summaryChips(s)}</div>
        ${r.missingExercises.length ? `<div class="status show warn">Hay ejercicios que ya no existen en el catálogo; editá la rutina.</div>` : ''}
        <div class="tr-pv">${routinePreviewHtml(r)}</div>
        ${r.notes ? `<p class="tr-muted">${esc(r.notes)}</p>` : ''}`,
      foot: `<div class="modal-actions"><button class="btn" type="button" data-rd="edit">${ic('edit')} Editar</button>
        <button class="btn primary" type="button" data-rd="start">${ic('play')} Iniciar</button></div>`
    });
    m.el.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-rd]'); if (!b) return;
      m.close();
      if (b.dataset.rd === 'start') prestart(r, { kind: 'standard', routineId: r.id });
      else openBuilder(r);
    });
  };

  function summaryChips(s) {
    return [
      `${ic('clock')} ${s.durationKnown ? '~' + U.durLabel(s.durationSec) : 'abierta'}`,
      `${ic('layers')} ${s.blocks} bloque${s.blocks === 1 ? '' : 's'}`,
      `${ic('dumbbell')} ${s.exercises} ejercicio${s.exercises === 1 ? '' : 's'}`,
      s.rounds ? `${ic('repeat')} ${s.rounds} rondas/series` : '',
      s.reps ? `${ic('target')} ${s.repsKnown ? '' : '≥'}${s.reps} reps` : ''
    ].filter(Boolean).map(x => `<span class="tr-stat">${x}</span>`).join('');
  }

  /* ====================================================================== */
  /*  ENTRENAMIENTO RAPIDO                                                   */
  /* ====================================================================== */

  let qk = null;
  function quickDefaults(mode) {
    const mod = modById[mode] || {};
    const d = mod.defaults || {};
    return { mode, exercises: qk && qk.exercises ? qk.exercises : [], rounds: d.rounds || 8, config: Object.assign({}, d.config || {}), bytime: { dur: 20, focus: 'Full body', level: 0 }, generated: null };
  }
  A['open-quick'] = (el) => { qk = quickDefaults(el.dataset.mode); go('quick'); };

  function quickRoutine() {
    if (qk.mode === 'bytime') return qk.generated;
    const mod = modById[qk.mode];
    return {
      name: `${mod.label} ${qk.mode === 'amrap' ? U.shortSec(qk.config.capSec) : qk.mode === 'emom' && qk.config.open ? 'abierto' : ''}`.trim(),
      defaults: {},
      blocks: [{ id: E.uid('b-'), name: mod.label, modality: qk.mode, phase: 'main', rounds: qk.rounds, restBetweenExercisesSec: null, restBetweenRoundsSec: null, restAfterSec: null, config: qk.config, notes: '', exercises: qk.exercises }]
    };
  }

  function quickConfigHtml() {
    const c = qk.config;
    const num = (label, key, val, min, max, suffix, isCfg) => `<label class="tr-field"><span>${label}</span><span class="tr-input-unit"><input type="number" min="${min}" max="${max}" value="${val}" data-in="qk" data-k="${key}"${isCfg ? ' data-cfg="1"' : ''}/>${suffix ? `<em>${suffix}</em>` : ''}</span></label>`;
    switch (qk.mode) {
      case 'emom': case 'emom-custom':
        return `<div class="tr-form-row">${c.open ? '' : num('Intervalos', 'rounds', qk.rounds, 1, 240)}
          ${num('Cada', 'intervalSec', c.intervalSec, 10, 3600, 's', true)}
          <label class="tr-field"><span>Ejercicios por intervalo</span><select data-ch="qk-pattern"><option value="rotate"${c.pattern !== 'all' ? ' selected' : ''}>Uno, rotando</option><option value="all"${c.pattern === 'all' ? ' selected' : ''}>Todos</option></select></label>
          <label class="tr-switch"><input type="checkbox" data-ch="qk-open"${c.open ? ' checked' : ''}/><span>Abierto (hasta que pares)</span></label></div>`;
      case 'amrap':
        return `<div class="tr-form-row">${num('Duración', 'capMin', Math.round(c.capSec / 60), 1, 240, 'min', true)}</div>`;
      case 'tabata': case 'intervals':
        return `<div class="tr-form-row">${num('Intervalos', 'rounds', qk.rounds, 1, 99)}${num('Trabajo', 'workSec', c.workSec, 1, 3600, 's', true)}${num('Descanso', 'restSec', c.restSec, 0, 3600, 's', true)}
          <label class="tr-field"><span>Ejercicios</span><select data-ch="qk-pattern"><option value="rotate"${c.pattern !== 'all' ? ' selected' : ''}>Uno por intervalo, rotando</option><option value="all"${c.pattern === 'all' ? ' selected' : ''}>Todos en cada intervalo</option></select></label></div>`;
      case 'fortime':
        return `<div class="tr-form-row">${num('Rondas', 'rounds', qk.rounds, 1, 99)}${num('Tope', 'capMin', Math.round((c.capSec || 0) / 60), 0, 240, 'min (0 = sin tope)', true)}</div>`;
      default: return '';
    }
  }

  function presRowsHtml(list, prefix) {
    if (!list.length) return '<div class="tr-empty-sm">Sin ejercicios todavía.</div>';
    return list.map((p, i) => {
      const ex = byId[p.exerciseId] || {};
      return `<div class="tr-qrow">${dot(ex.category)}<span class="tr-qrow-name">${esc(ex.name || p.exerciseId)}</span>
        <div class="tr-seg"><button type="button" class="${p.measure !== 'time' ? 'is-on' : ''}" data-act="${prefix}-measure" data-i="${i}" data-m="reps">Reps</button><button type="button" class="${p.measure === 'time' ? 'is-on' : ''}" data-act="${prefix}-measure" data-i="${i}" data-m="time">Seg</button></div>
        <input type="number" min="0" class="tr-num" value="${p.measure === 'time' ? p.timeSec : p.reps}" data-in="${prefix}-val" data-i="${i}"/>
        <button class="tr-iconbtn" type="button" data-act="${prefix}-del" data-i="${i}" title="Quitar">${ic('x')}</button></div>`;
    }).join('');
  }

  RENDER.quick = () => {
    if (!qk) qk = quickDefaults('emom');
    const tabs = QUICK_MODES.map(m => `<button class="tr-tab${qk.mode === m.key ? ' is-on' : ''}" type="button" data-act="qk-mode" data-mode="${m.key}">${m.label}</button>`).join('');
    let body;
    if (qk.mode === 'bytime') {
      const durs = (S.meta.quickDurations || [10, 20, 30, 40, 60]);
      const focuses = ['Full body', 'Empuje', 'Tiron', 'Piernas', 'Core', 'Movilidad', 'Random'];
      body = `<div class="tr-panel"><div class="tr-form-row">
          <div class="tr-field"><span>Duración</span><div class="tr-seg">${durs.map(d => `<button type="button" class="${qk.bytime.dur === d ? 'is-on' : ''}" data-act="qk-dur" data-d="${d}">${d}′</button>`).join('')}</div></div>
          <label class="tr-field"><span>Foco</span><select data-ch="qk-focus">${focuses.map(f => `<option${qk.bytime.focus === f ? ' selected' : ''}>${f}</option>`).join('')}</select></label>
          <label class="tr-field"><span>Nivel</span><select data-ch="qk-level">${S.meta.levels.map((l, i) => `<option value="${i * 2}"${qk.bytime.level === i * 2 ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          <button class="btn" type="button" data-act="qk-generate">${ic('reset')} ${qk.generated ? 'Otra combinación' : 'Generar'}</button></div></div>
        ${qk.generated ? `<div class="tr-panel"><div class="tr-sumline">${summaryChips(E.summarizeRoutine(qk.generated, ctx()))}</div><div class="tr-pv">${routinePreviewHtml(qk.generated)}</div></div>` : ''}`;
    } else {
      const mod = modById[qk.mode];
      const r = quickRoutine();
      const ok = qk.exercises.length > 0;
      body = `<div class="tr-panel"><p class="tr-muted">${esc(mod.desc)}</p>${quickConfigHtml()}</div>
        <div class="tr-panel"><div class="tr-sec-head"><h3 class="tr-h3">Ejercicios</h3><button class="btn" type="button" data-act="qk-add">${ic('plus')} Agregar</button></div>
          <div class="tr-qlist">${presRowsHtml(qk.exercises, 'qk')}</div></div>
        ${ok ? `<div class="tr-panel"><h3 class="tr-h3">Vista previa</h3><div class="tr-pv">${routinePreviewHtml(r)}</div></div>` : ''}`;
    }
    const can = qk.mode === 'bytime' ? !!qk.generated : qk.exercises.length > 0;
    screens.quick.innerHTML = head('Entrenamiento rápido', 'Configurá y arrancá', '', 'start') + `
      <div class="tr-tabs tr-tabs-lg">${tabs}</div>
      <div class="tr-quick">${body}</div>
      <div class="tr-actionbar"><button class="btn" type="button" data-act="qk-save"${can ? '' : ' disabled'}>${ic('save')} Guardar como rutina</button>
        <button class="btn primary tr-btn-lg" type="button" data-act="qk-start"${can ? '' : ' disabled'}>${ic('play')} Empezar</button></div>`;
  };

  A['qk-mode'] = (el) => { const ex = qk.exercises; qk = quickDefaults(el.dataset.mode); qk.exercises = ex; RENDER.quick(); };
  IN.qk = (el) => {
    const v = parseInt(el.value, 10); if (!Number.isFinite(v)) return;
    const k = el.dataset.k;
    if (k === 'rounds') qk.rounds = Math.max(1, v);
    else if (k === 'capMin') qk.config.capSec = Math.max(0, v) * 60;
    else qk.config[k] = Math.max(0, v);
    refreshQuickPreview();
  };
  function refreshQuickPreview() {
    const pv = screens.quick.querySelectorAll('.tr-pv');
    if (pv.length && qk.exercises.length && qk.mode !== 'bytime') pv[pv.length - 1].innerHTML = routinePreviewHtml(quickRoutine());
  }
  CH['qk-pattern'] = (el) => { qk.config.pattern = el.value; refreshQuickPreview(); };
  CH['qk-open'] = (el) => { qk.config.open = el.checked; RENDER.quick(); };
  A['qk-add'] = () => openPicker({ multi: true, onPick: (ids) => {
    ids.forEach(id => qk.exercises.push(newPresc(id, qk.mode)));
    RENDER.quick();
  } });
  A['qk-measure'] = (el) => { const p = qk.exercises[+el.dataset.i]; setMeasure(p, el.dataset.m); RENDER.quick(); };
  IN['qk-val'] = (el) => { const p = qk.exercises[+el.dataset.i]; const v = Math.max(0, parseInt(el.value, 10) || 0); if (p.measure === 'time') p.timeSec = v; else p.reps = v; refreshQuickPreview(); };
  A['qk-del'] = (el) => { qk.exercises.splice(+el.dataset.i, 1); RENDER.quick(); };
  A['qk-dur'] = (el) => { qk.bytime.dur = +el.dataset.d; if (qk.generated) generateByTime(); RENDER.quick(); };
  CH['qk-focus'] = (el) => { qk.bytime.focus = el.value; };
  CH['qk-level'] = (el) => { qk.bytime.level = +el.value; };
  A['qk-generate'] = () => { generateByTime(); RENDER.quick(); };
  A['qk-start'] = () => {
    const r = quickRoutine(); if (!r) return;
    prestart(r, { kind: qk.mode === 'emom' && qk.config.open ? 'emom-random' : 'quick', routineId: null });
  };
  A['qk-save'] = () => { const r = quickRoutine(); if (r) openBuilder({ ...r, id: null, name: r.name || 'Rutina rápida' }); };

  const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const QUICK_DUR = { 10: { n: 3, sets: 2, rest: 30 }, 20: { n: 4, sets: 3, rest: 40 }, 30: { n: 5, sets: 3, rest: 45 }, 40: { n: 6, sets: 4, rest: 50 }, 60: { n: 7, sets: 4, rest: 60 } };
  function generateByTime() {
    const { dur, focus, level } = qk.bytime;
    const p = QUICK_DUR[dur] || QUICK_DUR[20];
    const pools = S.meta.quickPools || {};
    const active = (S.activeExercises || []);
    let ids = focus === 'Random' ? shuffle(active.map(e => e.id)) : (pools[focus] || []);
    ids = ids.filter(id => byId[id] && byId[id].active);
    if (!ids.length) ids = active.filter(e => e.muscle === focus).map(e => e.id);
    if (!ids.length) ids = active.map(e => e.id);
    if (!ids.length) { toast('error', 'No hay ejercicios disponibles.'); return; }
    const n = Math.min(p.n, ids.length);
    const maxStart = Math.max(0, ids.length - n);
    const lvl = Math.max(0, Math.min(maxStart, level - 1));
    const lo = Math.max(0, lvl - 1), hi = Math.min(maxStart, lvl + 1);
    const off = focus === 'Random' ? Math.floor(Math.random() * (maxStart + 1)) : lo + Math.floor(Math.random() * (hi - lo + 1));
    const reps = 8 + level * 2, timeSec = 20 + level * 5;
    const items = ids.slice(off, off + n).map(id => {
      const isTime = byId[id].type === 'time';
      return { exerciseId: id, sets: p.sets, reps: isTime ? 0 : reps, timeSec: isTime ? timeSec : 0, restSetSec: p.rest, restExerciseSec: p.rest + 15 };
    });
    let routine = { name: `Rápida ${dur}′ · ${focus}`, defaults: {}, blocks: E.legacyToBlocks({ items }) };
    let guard = 40;
    while (E.summarizeRoutine(routine, ctx()).durationSec > dur * 60 && guard-- > 0) {
      const b = routine.blocks[0]; const last = b.exercises[b.exercises.length - 1];
      if (last.sets > 2) last.sets--; else if (b.exercises.length > 2) b.exercises.pop(); else break;
    }
    qk.generated = routine;
  }

  /* ====================================================================== */
  /*  CRONOMETRO INDEPENDIENTE                                               */
  /* ====================================================================== */

  let sw = null;
  let swTimer = null;
  function restoreStopwatch() {
    const saved = lsGet(KEYS.stopwatch, null);
    sw = saved && typeof saved.accum === 'number' ? saved : E.Stopwatch.create();
    if (E.Stopwatch.running(sw)) startSwLoop();
  }
  const saveSw = () => lsSet(KEYS.stopwatch, sw);
  function swRunningLabel() {
    if (!sw || (!sw.accum && !E.Stopwatch.running(sw))) return '';
    return (E.Stopwatch.running(sw) ? 'En marcha · ' : 'Pausado · ') + U.clock(E.Stopwatch.elapsedMs(sw, Date.now()));
  }
  function startSwLoop() {
    if (swTimer) return;
    swTimer = setInterval(swPaint, 47);
  }
  function stopSwLoop() { if (swTimer) { clearInterval(swTimer); swTimer = null; } }
  function swPaint() {
    const now = Date.now();
    const t = U.clockCs(E.Stopwatch.elapsedMs(sw, now));
    const main = root.querySelector('[data-live="sw-main"]');
    if (main) { main.textContent = t.main; root.querySelector('[data-live="sw-cs"]').textContent = t.cs; }
    const cur = root.querySelector('[data-live="sw-lap"]');
    if (cur) { const prev = sw.laps.length ? sw.laps[sw.laps.length - 1].total : 0; cur.textContent = U.clock(E.Stopwatch.elapsedMs(sw, now) - prev); }
    const home = root.querySelector('[data-live="sw-home"]');
    if (home) home.textContent = swRunningLabel() || 'Libre, sin rutina ni límite';
    if (!E.Stopwatch.running(sw)) stopSwLoop();
  }

  RENDER.stopwatch = () => {
    const running = E.Stopwatch.running(sw);
    const el = E.Stopwatch.elapsedMs(sw, Date.now());
    const t = U.clockCs(el);
    const laps = sw.laps.slice().reverse();
    const splits = sw.laps.map(l => l.split);
    const best = splits.length > 1 ? Math.min(...splits) : null, worst = splits.length > 1 ? Math.max(...splits) : null;
    const started = el > 0 || running;
    screens.stopwatch.innerHTML = head('Cronómetro', 'Independiente de las rutinas · sin límite de tiempo',
      `<button class="tr-iconbtn" type="button" data-act="fullscreen" title="Pantalla completa (F)">${ic('maximize')}</button>`) + `
      <div class="tr-sw">
        <div class="tr-sw-face${running ? ' is-running' : ''}">
          <div class="tr-sw-time"><span data-live="sw-main">${t.main}</span><small data-live="sw-cs">${t.cs}</small></div>
          ${sw.laps.length ? `<div class="tr-sw-lapnow">Vuelta ${sw.laps.length + 1} · <span data-live="sw-lap">${U.clock(el - sw.laps[sw.laps.length - 1].total)}</span></div>` : '<div class="tr-sw-lapnow tr-muted">Espacio: iniciar/pausar · L: vuelta</div>'}
        </div>
        <div class="tr-sw-controls">
          <button class="tr-round-btn" type="button" data-act="sw-reset"${started && !running ? '' : ' disabled'} title="Reiniciar">${ic('reset')}</button>
          <button class="tr-round-btn tr-round-main${running ? ' is-pause' : ''}" type="button" data-act="sw-toggle">${ic(running ? 'pause' : 'play')}<span>${running ? 'Pausar' : (started ? 'Reanudar' : 'Iniciar')}</span></button>
          <button class="tr-round-btn" type="button" data-act="sw-lap"${running ? '' : ' disabled'} title="Vuelta">${ic('flag')}</button>
        </div>
        ${laps.length ? `<table class="tr-table tr-laps"><thead><tr><th>Vuelta</th><th>Parcial</th><th>Acumulado</th></tr></thead><tbody>
          ${laps.map(l => `<tr class="${l.split === best ? 'is-best' : ''}${l.split === worst ? ' is-worst' : ''}"><td>${l.n}</td><td class="tr-mono">${U.clock(l.split)}.${U.pad2(Math.floor((l.split % 1000) / 10))}</td><td class="tr-mono">${U.clock(l.total)}</td></tr>`).join('')}
          </tbody></table>` : ''}
        ${started && !running ? `<div class="tr-actionbar"><button class="btn primary" type="button" data-act="sw-save">${ic('save')} Guardar como sesión</button></div>` : ''}
      </div>`;
    if (running) startSwLoop();
  };
  A['sw-toggle'] = () => {
    const now = Date.now();
    if (E.Stopwatch.running(sw)) E.Stopwatch.pause(sw, now); else { E.Stopwatch.start(sw, now); sound.unlock(); }
    saveSw(); RENDER.stopwatch();
  };
  A['sw-lap'] = () => { if (!E.Stopwatch.running(sw)) return; E.Stopwatch.lap(sw, Date.now()); saveSw(); RENDER.stopwatch(); };
  A['sw-reset'] = async () => {
    if (E.Stopwatch.running(sw)) return;
    if (sw.accum > 60000 && !(await U.confirmBox('¿Reiniciar el cronómetro? Se pierde el tiempo y las vueltas sin guardar.', { ok: 'Reiniciar', danger: true }))) return;
    E.Stopwatch.reset(sw); saveSw(); RENDER.stopwatch();
  };
  A['sw-save'] = () => {
    const total = E.Stopwatch.elapsedMs(sw, Date.now());
    const m = U.openModal({
      title: 'Guardar sesión de cronómetro', size: 'sm',
      body: `<div class="tr-form"><label class="tr-field"><span>Nombre</span><input type="text" maxlength="80" value="Cronómetro" data-swf="name" autofocus/></label>
        <label class="tr-field"><span>Nota</span><input type="text" maxlength="200" placeholder="Ej: trote, movilidad, práctica de handstand" data-swf="note"/></label>
        <p class="tr-muted">Duración ${U.clock(total)} · ${sw.laps.length} vuelta(s)</p></div>`,
      foot: `<div class="modal-actions"><button class="btn" type="button" data-modal-close="1">Cancelar</button><button class="btn primary" type="button" data-swf-ok="1">Guardar</button></div>`
    });
    m.el.querySelector('[data-swf-ok]').addEventListener('click', async () => {
      const name = m.el.querySelector('[data-swf="name"]').value.trim() || 'Cronómetro';
      const d = await call('recordSession', {
        clientId: 'sw-' + (sw.startedAt || Date.now()), kind: 'stopwatch', status: 'completada', routineName: name,
        startedAt: sw.startedAt || (Date.now() - total), endedAt: Date.now(), actualSec: Math.round(total / 1000),
        laps: sw.laps, note: m.el.querySelector('[data-swf="note"]').value
      });
      if (!d) return;
      m.close();
      E.Stopwatch.reset(sw); saveSw();
      toast('success', 'Sesión guardada en el historial.');
      RENDER.stopwatch();
    });
  };

  /* ====================================================================== */
  /*  MIS RUTINAS                                                            */
  /* ====================================================================== */

  const rf = { q: '', view: 'all', cat: '', dur: '' };
  const DUR_BUCKETS = { '': [0, Infinity], s: [0, 15 * 60], m: [15 * 60, 30 * 60], l: [30 * 60, 45 * 60], xl: [45 * 60, Infinity] };

  function routineCardHtml(r) {
    const s = r.summary;
    const catParts = (S.meta.categories || []).map(c => ({ key: c.key, label: c.label, value: 0 }));
    (r.blocks || []).forEach(b => (b.exercises || []).forEach(p => { const ex = byId[p.exerciseId]; const part = ex && catParts.find(c => c.key === ex.category); if (part && (b.phase || 'main') === 'main') part.value++; }));
    return `<article class="tr-rcard${r.archived ? ' is-archived' : ''}">
      <header><button class="tr-rcard-title" type="button" data-act="routine-detail" data-id="${esc(r.id)}"><h3>${esc(r.name)}</h3></button>
        <button class="tr-iconbtn${r.favorite ? ' is-fav' : ''}" type="button" data-act="r-fav" data-id="${esc(r.id)}" title="Favorita">${ic('star')}</button></header>
      <div class="tr-rcard-mods">${modChips(r.blocks, 4)}${r.weeklyGenerated ? '<span class="tr-chip tr-chip-ghost">plan semanal</span>' : ''}${r.archived ? '<span class="tr-chip tr-chip-ghost">archivada</span>' : ''}</div>
      ${r.description ? `<p class="tr-rcard-desc">${esc(r.description)}</p>` : ''}
      <div class="tr-rcard-stats">${summaryChips(s)}</div>
      ${U.stack100(catParts)}
      ${r.missingExercises.length ? '<p class="tr-warn-line">Tiene ejercicios borrados del catálogo.</p>' : ''}
      <footer><span class="tr-muted tr-small">${r.timesDone ? `${r.timesDone}× · ${U.timeAgo(r.lastDoneAt)}${r.avgCompletion != null ? ` · ${r.avgCompletion}% cumplido` : ''}` : 'Sin usar'}</span>
        <div class="tr-rcard-actions">
          <button class="tr-iconbtn" type="button" data-act="r-edit" data-id="${esc(r.id)}" title="Editar">${ic('edit')}</button>
          <button class="tr-iconbtn" type="button" data-act="r-dup" data-id="${esc(r.id)}" title="Duplicar">${ic('copy')}</button>
          <button class="tr-iconbtn" type="button" data-act="r-export" data-id="${esc(r.id)}" title="Exportar">${ic('download')}</button>
          <button class="tr-iconbtn" type="button" data-act="r-archive" data-id="${esc(r.id)}" title="${r.archived ? 'Desarchivar' : 'Archivar'}">${ic('archive')}</button>
          <button class="tr-iconbtn tr-danger" type="button" data-act="r-del" data-id="${esc(r.id)}" title="Eliminar">${ic('trash')}</button>
          <button class="btn primary" type="button" data-act="start-routine" data-id="${esc(r.id)}">${ic('play')} Iniciar</button>
        </div></footer></article>`;
  }

  function filteredRoutines() {
    const q = E.norm(rf.q);
    const [dmin, dmax] = DUR_BUCKETS[rf.dur] || DUR_BUCKETS[''];
    return (S.routines || []).filter(r => {
      if (rf.view === 'archived' ? !r.archived : r.archived) return false;
      if (rf.view === 'fav' && !r.favorite) return false;
      if (rf.cat && !(r.summary.categories || []).includes(rf.cat)) return false;
      if (rf.dur && !(r.estimatedSec >= dmin && r.estimatedSec < dmax)) return false;
      if (q && !E.norm([r.name, r.description, (r.tags || []).join(' '), routineModalities(r.blocks).map(modLabel).join(' '),
        (r.blocks || []).map(b => (b.exercises || []).map(p => (byId[p.exerciseId] || {}).name || p.name).join(' ')).join(' ')].join(' ')).includes(q)) return false;
      return true;
    });
  }

  RENDER.routines = () => {
    const list = filteredRoutines();
    screens.routines.innerHTML = head('Mis rutinas', `${(S.routines || []).filter(r => !r.archived).length} rutinas`,
      `<button class="btn" type="button" data-act="r-import">${ic('upload')} Importar</button>
       <button class="btn" type="button" data-act="r-export-all">${ic('download')} Exportar</button>
       <button class="btn primary" type="button" data-act="new-routine">${ic('plus')} Nueva rutina</button>`) + `
      <div class="tr-toolbar">
        <label class="tr-search">${ic('search')}<input type="search" placeholder="Buscar por nombre, ejercicio o modalidad" value="${esc(rf.q)}" data-in="rf-q"/></label>
        <div class="tr-seg">${[['all', 'Todas'], ['fav', 'Favoritas'], ['archived', 'Archivadas']].map(([k, l]) => `<button type="button" class="${rf.view === k ? 'is-on' : ''}" data-act="rf-view" data-v="${k}">${l}</button>`).join('')}</div>
        <select data-ch="rf-cat"><option value="">Todas las categorías</option>${S.meta.categories.map(c => `<option value="${c.key}"${rf.cat === c.key ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}</select>
        <select data-ch="rf-dur"><option value="">Cualquier duración</option><option value="s"${rf.dur === 's' ? ' selected' : ''}>Hasta 15 min</option><option value="m"${rf.dur === 'm' ? ' selected' : ''}>15–30 min</option><option value="l"${rf.dur === 'l' ? ' selected' : ''}>30–45 min</option><option value="xl"${rf.dur === 'xl' ? ' selected' : ''}>Más de 45 min</option></select>
      </div>
      <div class="tr-rgrid" id="tr-rgrid">${list.map(routineCardHtml).join('') || `<div class="tr-empty">${rf.view === 'archived' ? 'No hay rutinas archivadas.' : 'No hay rutinas con esos filtros.'}</div>`}</div>`;
  };
  IN['rf-q'] = (el) => { rf.q = el.value; const g = document.getElementById('tr-rgrid'); if (g) g.innerHTML = filteredRoutines().map(routineCardHtml).join('') || '<div class="tr-empty">No hay rutinas con esos filtros.</div>'; };
  A['rf-view'] = (el) => { rf.view = el.dataset.v; RENDER.routines(); };
  CH['rf-cat'] = (el) => { rf.cat = el.value; RENDER.routines(); };
  CH['rf-dur'] = (el) => { rf.dur = el.value; RENDER.routines(); };
  const rerender = () => { if (RENDER[screen]) RENDER[screen](); };
  A['r-fav'] = async (el) => { if (await call('toggleRoutineFavorite', el.dataset.id)) rerender(); };
  A['r-edit'] = (el) => openBuilder(findRoutine(el.dataset.id));
  A['r-dup'] = async (el) => { if (await call('duplicateRoutine', el.dataset.id)) { rerender(); toast('success', 'Rutina duplicada.'); } };
  A['r-archive'] = async (el) => { const r = findRoutine(el.dataset.id); if (await call('setRoutineArchived', el.dataset.id, !r.archived)) { rerender(); toast('success', r.archived ? 'Rutina restaurada.' : 'Rutina archivada.'); } };
  A['r-del'] = async (el) => {
    const r = findRoutine(el.dataset.id);
    if (!r || !(await U.confirmBox(`¿Eliminar la rutina <b>${esc(r.name)}</b>? El historial de sesiones se conserva. Si solo querés ocultarla, archivala.`, { ok: 'Eliminar', danger: true }))) return;
    if (await call('removeRoutine', r.id)) { rerender(); toast('success', 'Rutina eliminada.'); }
  };
  A['r-export'] = async (el) => { const d = await call('exportRoutines', [el.dataset.id]); if (d && d.file) toast('success', 'Exportada.'); };
  A['r-export-all'] = async () => { const ids = filteredRoutines().map(r => r.id); const d = await call('exportRoutines', ids); if (d && d.file) toast('success', `${d.count} rutina(s) exportada(s).`); };
  A['r-import'] = async () => {
    const d = await call('importRoutines');
    if (!d || !d.added) return;
    rerender();
    toast('success', `${d.added} rutina(s) importada(s)${d.addedExercises ? `, ${d.addedExercises} ejercicio(s) nuevo(s)` : ''}.` + (d.errors && d.errors.length ? ' Algunas fallaron.' : ''));
  };

  /* ====================================================================== */
  /*  CONSTRUCTOR DE RUTINAS (bloques)                                       */
  /* ====================================================================== */

  let bd = null;           // { routine, key, collapsed:{}, open:{}, savedAt, offer }
  let draftTimer = null;
  let sumTimer = null;

  function newPresc(exerciseId, modality) {
    const ex = byId[exerciseId] || {};
    const mod = modById[modality] || {};
    const time = mod.measure === 'time' || ex.type === 'time';
    return { id: E.uid('p-'), exerciseId, measure: time ? 'time' : 'reps', reps: time ? 0 : 10, timeSec: time ? 30 : 0,
      perSide: false, toFailure: false, weightKg: null, rir: null, rpe: null, tempo: '', notes: '',
      sets: null, restBetweenSetsSec: null, restAfterSec: null, values: null, prog: null };
  }
  function setMeasure(p, m) {
    p.measure = m;
    if (m === 'time' && !p.timeSec) p.timeSec = 30;
    if (m === 'reps' && !p.reps) p.reps = 10;
  }
  function newBlock(modality) {
    const mod = modById[modality] || modById.straight;
    return { id: E.uid('b-'), name: mod.label, modality: mod.key, phase: 'main', rounds: (mod.defaults && mod.defaults.rounds) || 1,
      restBetweenExercisesSec: null, restBetweenRoundsSec: null, restAfterSec: null, config: {}, notes: '', exercises: [] };
  }
  function blankRoutine() {
    return { id: null, name: '', description: '', notes: '', tags: [], defaults: { restBetweenExercisesSec: null, restBetweenRoundsSec: null, restBetweenBlocksSec: 90 }, blocks: [] };
  }
  function toEditable(r) {
    const out = blankRoutine();
    if (r) {
      out.id = r.id || null; out.name = r.name || ''; out.description = r.description || ''; out.notes = r.notes || '';
      out.tags = (r.tags || []).slice(); out.defaults = Object.assign(out.defaults, r.defaults || {});
      out.blocks = E.clone(r.blocks || []).map(b => ({ ...newBlock(b.modality), ...b, id: b.id || E.uid('b-'),
        exercises: (b.exercises || []).map(p => ({ ...newPresc(p.exerciseId, b.modality), ...p, id: p.id || E.uid('p-') })) }));
    }
    return out;
  }

  A['new-routine'] = () => openBuilder(null);
  function openBuilder(routine) {
    const rt = toEditable(routine);
    const key = rt.id || 'new';
    const draft = lsGet(KEYS.draft, null);
    const offer = draft && draft.key === key && draft.savedAt > ((routine && routine.updatedAt) || 0) && draft.routine ? draft : null;
    bd = { routine: rt, key, collapsed: {}, open: {}, savedAt: null, offer, fresh: !routine };
    if (!rt.blocks.length && !offer) rt.blocks.push(newBlock('straight'));
    go('builder');
  }

  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      if (!bd) return;
      bd.savedAt = Date.now();
      lsSet(KEYS.draft, { key: bd.key, routine: bd.routine, savedAt: bd.savedAt });
      const s = root.querySelector('[data-live="draft"]');
      if (s) s.textContent = 'Borrador guardado ' + U.fmtTime(bd.savedAt);
    }, 500);
  }
  function changed(opts) {
    scheduleDraft();
    clearTimeout(sumTimer);
    sumTimer = setTimeout(() => {
      const side = document.getElementById('tr-bsummary');
      if (side) side.innerHTML = builderSummaryHtml();
      (opts && opts.blocks ? opts.blocks : []).forEach(refreshBlockLive);
    }, 120);
  }

  const findBlock = (bid) => bd.routine.blocks.find(b => b.id === bid);
  const findPresc = (bid, pid) => { const b = findBlock(bid); return b ? b.exercises.find(p => p.id === pid) : null; };

  function effective(b) { return E.resolveBlock(b, bd.routine, modById[b.modality] || modById.straight); }

  function numField(label, b, f, opts) {
    opts = opts || {};
    const val = b[f] == null ? '' : b[f];
    return `<label class="tr-field tr-field-sm"><span>${label}</span><span class="tr-input-unit"><input type="number" min="${opts.min != null ? opts.min : 0}" max="${opts.max || 3600}" value="${esc(val)}" placeholder="${esc(opts.ph != null ? opts.ph : '')}" data-in="bk" data-bid="${esc(b.id)}" data-f="${f}"/>${opts.unit ? `<em>${opts.unit}</em>` : ''}</span></label>`;
  }
  function cfgField(label, b, k, val, opts) {
    opts = opts || {};
    return `<label class="tr-field tr-field-sm"><span>${label}</span><span class="tr-input-unit"><input type="number" min="${opts.min != null ? opts.min : 0}" max="${opts.max || 9999}" value="${esc(val)}" data-in="bk-cfg" data-bid="${esc(b.id)}" data-k="${k}"${opts.mul ? ` data-mul="${opts.mul}"` : ''}/>${opts.unit ? `<em>${opts.unit}</em>` : ''}</span></label>`;
  }

  function blockConfigHtml(b) {
    const mod = modById[b.modality] || modById.straight;
    const eff = effective(b);
    const cfg = eff.config;
    const f = mod.fields || [];
    const out = [];
    const restRoundLabel = mod.exec === 'sets' ? 'Descanso entre series' : mod.exec === 'progression' ? 'Descanso entre escalones' : 'Descanso entre rondas';
    const inh = (field, v) => (b[field] == null ? `${v} (heredado)` : '');
    if (f.includes('rounds')) out.push(numField(mod.exec === 'sets' ? 'Series' : 'Rondas', b, 'rounds', { min: 1, max: 999 }));
    if (f.includes('repeat')) out.push(numField('Vueltas', b, 'rounds', { min: 1, max: 20 }));
    if (f.includes('intervals') && !cfg.open) out.push(numField('Intervalos', b, 'rounds', { min: 1, max: 240 }));
    if (f.includes('intervalSec')) out.push(cfgField('Duración del intervalo', b, 'intervalSec', cfg.intervalSec, { min: 10, max: 3600, unit: 's' }));
    if (f.includes('timed')) {
      out.push(numField('Intervalos', b, 'rounds', { min: 1, max: 99 }));
      out.push(cfgField('Trabajo', b, 'workSec', cfg.workSec, { min: 1, unit: 's' }));
      out.push(cfgField('Descanso', b, 'restSec', cfg.restSec, { unit: 's' }));
    }
    if (f.includes('pattern')) out.push(`<label class="tr-field tr-field-sm"><span>Ejercicios por intervalo</span><select data-ch="bk-pattern" data-bid="${esc(b.id)}"><option value="rotate"${cfg.pattern !== 'all' ? ' selected' : ''}>Uno, rotando</option><option value="all"${cfg.pattern === 'all' ? ' selected' : ''}>Todos</option></select></label>`);
    if (f.includes('intervals')) out.push(`<label class="tr-switch tr-field-sm"><input type="checkbox" data-ch="bk-open" data-bid="${esc(b.id)}"${cfg.open ? ' checked' : ''}/><span>Abierto (sin fin)</span></label>`);
    if (f.includes('cap')) out.push(cfgField(mod.exec === 'amrap' ? 'Duración' : 'Tope (0 = sin tope)', b, 'capSec', Math.round((cfg.capSec || 0) / 60), { min: mod.exec === 'amrap' ? 1 : 0, max: 240, unit: 'min', mul: 60 }));
    if (f.includes('progression')) {
      out.push(`<label class="tr-field tr-field-sm"><span>Forma</span><select data-ch="bk-shape" data-bid="${esc(b.id)}">${[['up', 'Ascendente'], ['down', 'Descendente'], ['pyramid', 'Pirámide'], ['inverse', 'Pirámide invertida']].map(([k, l]) => `<option value="${k}"${cfg.shape === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`);
      const isPyr = cfg.shape === 'pyramid' || cfg.shape === 'inverse';
      out.push(cfgField('Inicial', b, 'start', cfg.start, { max: 999 }));
      out.push(cfgField(isPyr ? (cfg.shape === 'pyramid' ? 'Pico' : 'Mínimo') : 'Final', b, 'end', cfg.end, { max: 999 }));
      out.push(cfgField(cfg.shape === 'down' || cfg.shape === 'inverse' ? 'Decremento' : 'Incremento', b, 'step', cfg.step, { min: 1, max: 999 }));
    }
    if (f.includes('restEx')) out.push(numField('Descanso entre ejercicios', b, 'restBetweenExercisesSec', { unit: 's', ph: inh('restBetweenExercisesSec', eff.restEx) }));
    if (f.includes('restRound')) out.push(numField(restRoundLabel, b, 'restBetweenRoundsSec', { unit: 's', ph: inh('restBetweenRoundsSec', eff.restRound) }));
    out.push(numField('Descanso al terminar el bloque', b, 'restAfterSec', { unit: 's', ph: inh('restAfterSec', eff.restAfter) }));
    return out.join('');
  }

  function presValuesHtml(b, p) {
    const mod = modById[b.modality] || {};
    if (mod.exec === 'progression') {
      const vals = E.presValues(p, { ...b, config: effective(b).config }, mod) || [];
      return `<div class="tr-pvals" data-pvals="${esc(p.id)}"><span class="tr-muted tr-small">${p.values ? 'Valores a mano' : (p.prog ? 'Progresión propia' : 'Según el bloque')}:</span>
        ${vals.map((v, k) => `<input type="number" min="0" class="tr-num tr-num-xs" value="${v}" data-in="pv" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}" data-k="${k}" title="Escalón ${k + 1}"/>`).join('')}
        <button class="tr-iconbtn tr-xs" type="button" data-act="pv-add" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}" title="Agregar escalón">${ic('plus')}</button>
        ${p.values || p.prog ? `<button class="tr-link tr-small" type="button" data-act="pv-reset" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}">Volver a la del bloque</button>` : `<button class="tr-link tr-small" type="button" data-act="pv-own" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}">Progresión propia</button>`}
        ${p.prog ? `<span class="tr-pown">ini <input type="number" class="tr-num tr-num-xs" value="${p.prog.start}" data-in="pprog" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}" data-k="start"/> fin <input type="number" class="tr-num tr-num-xs" value="${p.prog.end}" data-in="pprog" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}" data-k="end"/> paso <input type="number" class="tr-num tr-num-xs" min="1" value="${p.prog.step}" data-in="pprog" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}" data-k="step"/></span>` : ''}
      </div>`;
    }
    if (mod.exec === 'custom') {
      const vals = E.presValues(p, b, mod) || [];
      return `<div class="tr-pvals" data-pvals="${esc(p.id)}"><span class="tr-muted tr-small">Series (0 = máx):</span>
        ${vals.map((v, k) => `<input type="number" min="0" class="tr-num tr-num-xs" value="${v}" data-in="pv" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}" data-k="${k}" title="Serie ${k + 1}"/>`).join('')}
        <button class="tr-iconbtn tr-xs" type="button" data-act="pv-add" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}" title="Agregar serie">${ic('plus')}</button>
        ${vals.length > 1 ? `<button class="tr-iconbtn tr-xs" type="button" data-act="pv-pop" data-bid="${esc(b.id)}" data-pid="${esc(p.id)}" title="Quitar serie">${ic('minus')}</button>` : ''}</div>`;
    }
    return '';
  }

  function exRowHtml(b, p, i) {
    const mod = modById[b.modality] || {};
    const ex = byId[p.exerciseId];
    const name = ex ? ex.name : (p.name || p.exerciseId || 'Ejercicio');
    const generated = mod.exec === 'progression' || mod.exec === 'timed';
    const open = !!bd.open[p.id];
    const ds = `data-bid="${esc(b.id)}" data-pid="${esc(p.id)}"`;
    const pin = (f, ph, w) => `<input type="number" class="tr-num${w ? ' ' + w : ''}" value="${p[f] == null ? '' : esc(p[f])}" placeholder="${esc(ph || '')}" data-in="px" ${ds} data-f="${f}"/>`;
    return `<div class="tr-exrow${ex || p.name ? '' : ' is-missing'}" ${ds}>
      <span class="tr-grip" draggable="true" data-drag="ex" ${ds} title="Arrastrar para reordenar">${ic('grip')}</span>
      ${dot(ex && ex.category)}
      <div class="tr-exrow-name"><strong>${esc(name)}</strong><small>${ex ? esc(labels[ex.pattern] || '') : (p.name ? 'por nombre' : 'no existe en el catálogo')}</small></div>
      <div class="tr-exrow-target">
        <div class="tr-seg tr-seg-sm"><button type="button" class="${p.measure !== 'time' ? 'is-on' : ''}" data-act="px-measure" ${ds} data-m="reps">Reps</button><button type="button" class="${p.measure === 'time' ? 'is-on' : ''}" data-act="px-measure" ${ds} data-m="time">Seg</button></div>
        ${generated || mod.exec === 'custom' ? `<span class="tr-muted tr-small">${mod.exec === 'timed' ? 'según intervalo' : mod.exec === 'custom' ? 'ver series' : 'según progresión'}</span>`
          : (p.measure === 'time' ? pin('timeSec', 's') : pin('reps', 'reps'))}
        ${mod.exec === 'sets' ? `<label class="tr-mini-lbl">series ${pin('sets', String(b.rounds || ''), 'tr-num-xs')}</label>` : ''}
      </div>
      <div class="tr-exrow-flags">
        <button type="button" class="tr-flag${p.perSide ? ' is-on' : ''}" data-act="px-flag" ${ds} data-f="perSide" title="Repeticiones o tiempo por lado">c/lado</button>
        <button type="button" class="tr-flag${p.toFailure ? ' is-on' : ''}" data-act="px-flag" ${ds} data-f="toFailure" title="Objetivo: máximo de repeticiones">máx</button>
      </div>
      <div class="tr-exrow-actions">
        <button class="tr-iconbtn tr-xs${open ? ' is-on' : ''}" type="button" data-act="px-adv" ${ds} title="Más opciones (peso, RIR, tempo…)">${ic('sliders')}</button>
        <button class="tr-iconbtn tr-xs" type="button" data-act="px-move" ${ds} data-d="-1" title="Subir"${i === 0 ? ' disabled' : ''}>${ic('up')}</button>
        <button class="tr-iconbtn tr-xs" type="button" data-act="px-move" ${ds} data-d="1" title="Bajar"${i === b.exercises.length - 1 ? ' disabled' : ''}>${ic('down')}</button>
        <button class="tr-iconbtn tr-xs tr-danger" type="button" data-act="px-del" ${ds} title="Quitar">${ic('x')}</button>
      </div>
      ${presValuesHtml(b, p)}
      ${open ? `<div class="tr-exrow-adv">
        <label class="tr-mini-lbl">Peso extra ${pin('weightKg', 'kg', 'tr-num-sm')}</label>
        <label class="tr-mini-lbl">RIR ${pin('rir', '—', 'tr-num-xs')}</label>
        <label class="tr-mini-lbl">RPE ${pin('rpe', '—', 'tr-num-xs')}</label>
        <label class="tr-mini-lbl">Tempo <input type="text" class="tr-num tr-num-sm" maxlength="12" value="${esc(p.tempo || '')}" placeholder="3-1-1-0" data-in="px-text" ${ds} data-f="tempo"/></label>
        ${mod.exec === 'sets' ? `<label class="tr-mini-lbl">Desc. entre series ${pin('restBetweenSetsSec', String(effective(b).restRound), 'tr-num-sm')} s</label>` : ''}
        <label class="tr-mini-lbl">Desc. después ${pin('restAfterSec', String(effective(b).restEx), 'tr-num-sm')} s</label>
        <label class="tr-mini-lbl tr-grow">Nota <input type="text" maxlength="200" value="${esc(p.notes || '')}" placeholder="Técnica, variante, agarre…" data-in="px-text" ${ds} data-f="notes"/></label>
      </div>` : ''}
    </div>`;
  }

  function modalityOptions(sel) {
    const groups = {};
    S.meta.modalities.forEach(m => { (groups[m.group] || (groups[m.group] = [])).push(m); });
    return Object.keys(groups).map(g => `<optgroup label="${esc(g)}">${groups[g].map(m => `<option value="${m.key}"${m.key === sel ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</optgroup>`).join('');
  }

  function blockCardHtml(b, i) {
    const mod = modById[b.modality] || modById.straight;
    const collapsed = !!bd.collapsed[b.id];
    const pv = b.exercises.length ? blockPreviewLines(b, bd.routine.defaults) : null;
    const issue = b.exercises.length < (mod.minEx || 1) ? `Necesita al menos ${mod.minEx} ejercicio${mod.minEx > 1 ? 's' : ''}.`
      : (mod.maxEx && b.exercises.length > mod.maxEx ? `${mod.label}: lo habitual son ${mod.maxEx} ejercicios.` : '');
    return `<article class="tr-block${collapsed ? ' is-collapsed' : ''}${b.phase !== 'main' ? ' is-phase' : ''}" data-bid="${esc(b.id)}">
      <header class="tr-block-head">
        <span class="tr-grip" draggable="true" data-drag="block" data-bid="${esc(b.id)}" title="Arrastrar para reordenar">${ic('grip')}</span>
        <span class="tr-block-idx">${i + 1}</span>
        <input class="tr-block-name" type="text" maxlength="80" value="${esc(b.name)}" placeholder="${esc(mod.label)}" data-in="bk" data-bid="${esc(b.id)}" data-f="name"/>
        <select class="tr-block-mod" data-ch="bk-mod" data-bid="${esc(b.id)}" title="Modalidad">${modalityOptions(b.modality)}</select>
        <span class="tr-block-meta" data-bmeta="${esc(b.id)}">${pv ? esc(pv.meta) : ''}</span>
        <div class="tr-block-actions">
          <button class="tr-iconbtn tr-xs" type="button" data-act="bk-move" data-bid="${esc(b.id)}" data-d="-1" title="Subir"${i === 0 ? ' disabled' : ''}>${ic('up')}</button>
          <button class="tr-iconbtn tr-xs" type="button" data-act="bk-move" data-bid="${esc(b.id)}" data-d="1" title="Bajar"${i === bd.routine.blocks.length - 1 ? ' disabled' : ''}>${ic('down')}</button>
          <button class="tr-iconbtn tr-xs" type="button" data-act="bk-dup" data-bid="${esc(b.id)}" title="Duplicar bloque">${ic('copy')}</button>
          <button class="tr-iconbtn tr-xs" type="button" data-act="bk-lib" data-bid="${esc(b.id)}" title="Guardar en mis bloques">${ic('save')}</button>
          <button class="tr-iconbtn tr-xs tr-danger" type="button" data-act="bk-del" data-bid="${esc(b.id)}" title="Eliminar bloque">${ic('trash')}</button>
          <button class="tr-iconbtn tr-xs" type="button" data-act="bk-collapse" data-bid="${esc(b.id)}" title="${collapsed ? 'Expandir' : 'Contraer'}">${ic(collapsed ? 'down' : 'up')}</button>
        </div>
      </header>
      ${collapsed ? `<div class="tr-block-collapsed">${b.exercises.map(p => esc((byId[p.exerciseId] || {}).name || p.name || '?')).join(' · ') || '<span class="tr-muted">sin ejercicios</span>'}</div>` : `
      <div class="tr-block-body">
        <p class="tr-mod-desc">${ic('info')} ${esc(mod.desc)}</p>
        <div class="tr-block-config" data-bcfg="${esc(b.id)}">${blockConfigHtml(b)}</div>
        <div class="tr-exlist" data-exlist="${esc(b.id)}">${b.exercises.map((p, k) => exRowHtml(b, p, k)).join('') || '<div class="tr-empty-sm">Agregá ejercicios a este bloque.</div>'}</div>
        <div class="tr-block-foot">
          <button class="btn" type="button" data-act="bk-add-ex" data-bid="${esc(b.id)}">${ic('plus')} Agregar ejercicio</button>
          ${issue ? `<span class="tr-warn-line">${esc(issue)}</span>` : ''}
        </div>
        <textarea class="tr-notes" rows="1" maxlength="400" placeholder="Notas o instrucciones del bloque" data-in="bk" data-bid="${esc(b.id)}" data-f="notes">${esc(b.notes || '')}</textarea>
        <div class="tr-preview" data-bprev="${esc(b.id)}">${pv ? `<span class="tr-eyebrow">Vista previa</span>${pv.lines.map(l => `<div>${l}</div>`).join('')}` : ''}</div>
      </div>`}
    </article>`;
  }

  function refreshBlockLive(bid) {
    const b = findBlock(bid); if (!b) return;
    const pv = b.exercises.length ? blockPreviewLines(b, bd.routine.defaults) : null;
    const meta = root.querySelector(`[data-bmeta="${CSS.escape(bid)}"]`);
    if (meta) meta.textContent = pv ? pv.meta : '';
    const prev = root.querySelector(`[data-bprev="${CSS.escape(bid)}"]`);
    if (prev) prev.innerHTML = pv ? `<span class="tr-eyebrow">Vista previa</span>${pv.lines.map(l => `<div>${l}</div>`).join('')}` : '';
    // valores generados (escaleras/piramides) sin pisar el input con foco
    b.exercises.forEach(p => {
      const box = root.querySelector(`[data-pvals="${CSS.escape(p.id)}"]`);
      if (box && !box.contains(document.activeElement)) box.outerHTML = presValuesHtml(b, p);
    });
  }

  function builderIssues() {
    const out = [];
    if (!bd.routine.name.trim()) out.push('Falta el nombre de la rutina.');
    if (!bd.routine.blocks.length) out.push('Agregá al menos un bloque.');
    bd.routine.blocks.forEach((b, i) => {
      const mod = modById[b.modality] || {};
      if (!b.exercises.length) out.push(`Bloque ${i + 1}: sin ejercicios.`);
      b.exercises.forEach(p => {
        const gen = mod.exec === 'progression' || mod.exec === 'timed' || mod.exec === 'custom';
        if (!gen && !p.toFailure && !(p.measure === 'time' ? p.timeSec : p.reps)) out.push(`Bloque ${i + 1}: "${(byId[p.exerciseId] || {}).name || p.name}" sin objetivo.`);
        if (p.exerciseId && !byId[p.exerciseId]) out.push(`Bloque ${i + 1}: ejercicio borrado del catálogo.`);
      });
    });
    return out;
  }

  function builderSummaryHtml() {
    const s = E.summarizeRoutine(bd.routine, ctx());
    const issues = builderIssues();
    const catParts = (S.meta.categories || []).map(c => ({ key: c.key, label: c.label, value: 0 }));
    bd.routine.blocks.forEach(b => b.exercises.forEach(p => { const ex = byId[p.exerciseId]; const part = ex && catParts.find(c => c.key === ex.category); if (part) part.value++; }));
    return `<h3 class="tr-h3">Resumen</h3>
      <div class="tr-sumgrid">
        <div><b>${s.blocks}</b><span>bloques</span></div>
        <div><b>${s.exercises}</b><span>ejercicios</span></div>
        <div><b>${s.rounds || '—'}</b><span>rondas/series</span></div>
        <div><b>${s.reps == null ? '—' : (s.repsKnown ? '' : '≥') + s.reps}</b><span>reps</span></div>
        <div class="tr-sum-wide"><b>${s.durationKnown ? '~' + U.durLabel(s.durationSec) : 'abierta'}</b><span>duración estimada</span></div>
      </div>
      ${U.stack100(catParts)}
      <div class="tr-legend">${catParts.filter(c => c.value).map(c => `<span>${dot(c.key)}${esc(c.label)}</span>`).join('')}</div>
      ${s.patterns.length ? `<div class="tr-sum-patterns"><span class="tr-eyebrow">Patrones</span>${s.patterns.slice(0, 8).map(k => `<span class="tr-chip">${esc(labels[k] || k)}</span>`).join('')}</div>` : ''}
      ${s.modalities.length ? `<div class="tr-sum-patterns"><span class="tr-eyebrow">Modalidades</span>${s.modalities.map(k => `<span class="tr-chip">${esc(modLabel(k))}</span>`).join('')}</div>` : ''}
      ${issues.length ? `<ul class="tr-issues">${issues.slice(0, 6).map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="tr-ok-line">' + ic('check') + ' Lista para guardar</p>'}`;
  }

  RENDER.builder = () => {
    if (!bd) { go('routines'); return; }
    const r = bd.routine;
    const g = r.defaults;
    screens.builder.innerHTML = `
      <header class="tr-bhead">
        <button class="tr-iconbtn tr-back" type="button" data-act="bd-close" title="Volver">${ic('back')}</button>
        <input class="tr-title-input" type="text" maxlength="100" value="${esc(r.name)}" placeholder="Nombre de la rutina" data-in="bd-name"${bd.fresh ? ' autofocus' : ''}/>
        <span class="tr-muted tr-small" data-live="draft">${bd.savedAt ? 'Borrador guardado ' + U.fmtTime(bd.savedAt) : ''}</span>
        <div class="tr-head-actions">
          ${r.blocks.length ? `<button class="btn" type="button" data-act="bd-try">${ic('play')} Probar</button>` : ''}
          <button class="btn primary" type="button" data-act="bd-save">${ic('save')} Guardar</button></div>
      </header>
      ${bd.offer ? `<div class="tr-banner">${ic('info')} Hay un borrador sin guardar de ${U.fmtTime(bd.offer.savedAt)} (${esc(U.timeAgo(bd.offer.savedAt))}).
        <button class="btn mini" type="button" data-act="bd-restore">Recuperar</button><button class="btn mini" type="button" data-act="bd-drop-draft">Descartar</button></div>` : ''}
      <div class="tr-bgrid">
        <div class="tr-bmain">
          <details class="tr-panel tr-bmeta">
            <summary>${ic('sliders')} Detalles y valores globales</summary>
            <div class="tr-form">
              <label class="tr-field"><span>Descripción</span><input type="text" maxlength="400" value="${esc(r.description)}" placeholder="Objetivo o enfoque" data-in="bd-f" data-f="description"/></label>
              <label class="tr-field"><span>Etiquetas</span><input type="text" maxlength="200" value="${esc((r.tags || []).join(', '))}" placeholder="fuerza, casa, barra" data-in="bd-f" data-f="tags"/></label>
              <div class="tr-form-row">
                <label class="tr-field tr-field-sm"><span>Descanso entre ejercicios</span><span class="tr-input-unit"><input type="number" min="0" max="3600" value="${g.restBetweenExercisesSec == null ? '' : g.restBetweenExercisesSec}" placeholder="según modalidad" data-in="bd-g" data-f="restBetweenExercisesSec"/><em>s</em></span></label>
                <label class="tr-field tr-field-sm"><span>Descanso entre rondas/series</span><span class="tr-input-unit"><input type="number" min="0" max="3600" value="${g.restBetweenRoundsSec == null ? '' : g.restBetweenRoundsSec}" placeholder="según modalidad" data-in="bd-g" data-f="restBetweenRoundsSec"/><em>s</em></span></label>
                <label class="tr-field tr-field-sm"><span>Descanso entre bloques</span><span class="tr-input-unit"><input type="number" min="0" max="3600" value="${g.restBetweenBlocksSec == null ? 90 : g.restBetweenBlocksSec}" data-in="bd-g" data-f="restBetweenBlocksSec"/><em>s</em></span></label>
              </div>
              <p class="tr-muted tr-small">Los valores globales aplican a los bloques que dejan su descanso vacío. Superseries, escaleras y formatos por tiempo usan su descanso propio.</p>
              <label class="tr-field"><span>Notas</span><textarea rows="2" maxlength="1000" data-in="bd-f" data-f="notes">${esc(r.notes)}</textarea></label>
            </div>
          </details>
          <div class="tr-blocks" id="tr-blocks">${r.blocks.map(blockCardHtml).join('')}</div>
          <div class="tr-addblock">
            <button class="tr-addblock-btn" type="button" data-act="bd-add-block">${ic('plus')} Agregar bloque</button>
            ${(S.blockLibrary || []).length ? `<button class="btn" type="button" data-act="bd-from-lib">${ic('layers')} Desde mis bloques (${S.blockLibrary.length})</button>` : ''}
          </div>
        </div>
        <aside class="tr-bside"><div class="tr-panel tr-sticky" id="tr-bsummary">${builderSummaryHtml()}</div></aside>
      </div>`;
    const auto = screens.builder.querySelector('[autofocus]'); if (auto && !r.name) auto.focus();
  };

  // --- edicion del constructor ---
  IN['bd-name'] = (el) => { bd.routine.name = el.value; changed(); };
  IN['bd-f'] = (el) => { const f = el.dataset.f; bd.routine[f] = f === 'tags' ? el.value.split(',').map(x => x.trim()).filter(Boolean) : el.value; changed(); };
  IN['bd-g'] = (el) => { const v = el.value === '' ? null : Math.max(0, parseInt(el.value, 10) || 0); bd.routine.defaults[el.dataset.f] = v; changed({ blocks: bd.routine.blocks.map(b => b.id) }); };
  IN.bk = (el) => {
    const b = findBlock(el.dataset.bid); if (!b) return;
    const f = el.dataset.f;
    if (f === 'name' || f === 'notes') b[f] = el.value;
    else b[f] = el.value === '' ? (f === 'rounds' ? b[f] : null) : Math.max(0, parseInt(el.value, 10) || 0);
    changed({ blocks: [b.id] });
  };
  IN['bk-cfg'] = (el) => {
    const b = findBlock(el.dataset.bid); if (!b) return;
    const v = Math.max(0, parseInt(el.value, 10) || 0) * (parseInt(el.dataset.mul, 10) || 1);
    b.config = Object.assign({}, effective(b).config, b.config || {}, { [el.dataset.k]: v });
    changed({ blocks: [b.id] });
  };
  CH['bk-pattern'] = (el) => { const b = findBlock(el.dataset.bid); b.config = Object.assign({}, effective(b).config, { pattern: el.value }); changed({ blocks: [b.id] }); };
  CH['bk-open'] = (el) => { const b = findBlock(el.dataset.bid); b.config = Object.assign({}, effective(b).config, { open: el.checked }); RENDER.builder(); changed(); };
  CH['bk-shape'] = (el) => {
    const b = findBlock(el.dataset.bid);
    const c = Object.assign({}, effective(b).config, { shape: el.value });
    // mantener coherencia: ascendente/piramide => inicio < fin; descendente/invertida => inicio > fin
    const lo = Math.min(c.start, c.end), hi = Math.max(c.start, c.end);
    if (el.value === 'up' || el.value === 'pyramid') { c.start = lo; c.end = hi; } else { c.start = hi; c.end = lo; }
    b.config = c;
    RENDER.builder(); changed();
  };
  CH['bk-mod'] = (el) => {
    const b = findBlock(el.dataset.bid);
    const prev = modById[b.modality], next = modById[el.value];
    if (!next) return;
    if (!b.name || b.name === (prev && prev.label)) b.name = next.label;
    b.modality = next.key;
    b.rounds = (next.defaults && next.defaults.rounds) || 1;
    b.config = {};
    b.restBetweenExercisesSec = null; b.restBetweenRoundsSec = null;
    if (next.measure === 'time') b.exercises.forEach(p => { if ((byId[p.exerciseId] || {}).type !== 'reps') setMeasure(p, 'time'); });
    RENDER.builder(); changed();
  };
  A['bk-collapse'] = (el) => { bd.collapsed[el.dataset.bid] = !bd.collapsed[el.dataset.bid]; RENDER.builder(); };
  A['bk-move'] = (el) => {
    const list = bd.routine.blocks, i = list.findIndex(b => b.id === el.dataset.bid), j = i + (+el.dataset.d);
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    RENDER.builder(); changed();
  };
  A['bk-dup'] = (el) => {
    const list = bd.routine.blocks, i = list.findIndex(b => b.id === el.dataset.bid);
    const copy = E.clone(list[i]); copy.id = E.uid('b-'); copy.name = (copy.name || '') + ' (copia)';
    copy.exercises.forEach(p => { p.id = E.uid('p-'); });
    list.splice(i + 1, 0, copy);
    RENDER.builder(); changed();
  };
  A['bk-del'] = async (el) => {
    const b = findBlock(el.dataset.bid);
    if (b.exercises.length && !(await U.confirmBox(`¿Eliminar el bloque <b>${esc(b.name)}</b> y sus ${b.exercises.length} ejercicio(s)?`, { ok: 'Eliminar', danger: true }))) return;
    bd.routine.blocks = bd.routine.blocks.filter(x => x.id !== b.id);
    RENDER.builder(); changed();
  };
  A['bk-lib'] = async (el) => {
    const b = findBlock(el.dataset.bid);
    if (!b.exercises.length) { toast('error', 'El bloque no tiene ejercicios.'); return; }
    const d = await call('saveLibraryBlock', { name: b.name, block: b });
    if (d) { toast('success', `"${b.name}" guardado en tus bloques.`); }
  };
  A['bd-add-block'] = () => {
    const groups = {};
    S.meta.modalities.forEach(m => { (groups[m.group] || (groups[m.group] = [])).push(m); });
    const m = U.openModal({
      title: 'Nuevo bloque', size: 'lg',
      body: Object.keys(groups).map(g => `<h4 class="tr-h4">${esc(g)}</h4><div class="tr-modgrid">${groups[g].map(x =>
        `<button class="tr-modtile" type="button" data-pick-mod="${x.key}"><strong>${esc(x.label)}</strong><small>${esc(x.desc)}</small></button>`).join('')}</div>`).join('')
    });
    m.el.addEventListener('click', (ev) => {
      const t = ev.target.closest('[data-pick-mod]'); if (!t) return;
      m.close();
      const b = newBlock(t.dataset.pickMod);
      bd.routine.blocks.push(b);
      RENDER.builder(); changed();
      openPicker({ multi: true, title: `Ejercicios para "${b.name}"`, onPick: (ids) => {
        ids.forEach(id => b.exercises.push(newPresc(id, b.modality)));
        RENDER.builder(); changed();
        const card = root.querySelector(`.tr-block[data-bid="${CSS.escape(b.id)}"]`); if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } });
    });
  };
  A['bd-from-lib'] = () => {
    const lib = S.blockLibrary || [];
    const m = U.openModal({
      title: 'Mis bloques', size: 'md',
      body: `<div class="tr-list">${lib.map(item => `<div class="tr-librow"><div><strong>${esc(item.name)}</strong>
        <small class="tr-muted">${esc(modLabel(item.block.modality))} · ${item.block.exercises.map(p => esc((byId[p.exerciseId] || {}).name || p.name || '?')).join(', ')}</small></div>
        <button class="btn mini primary" type="button" data-lib-add="${esc(item.id)}">Insertar</button>
        <button class="tr-iconbtn tr-danger" type="button" data-lib-del="${esc(item.id)}" title="Borrar">${ic('trash')}</button></div>`).join('')}</div>`
    });
    m.el.addEventListener('click', async (ev) => {
      const add = ev.target.closest('[data-lib-add]'), del = ev.target.closest('[data-lib-del]');
      if (add) {
        const item = lib.find(x => x.id === add.dataset.libAdd);
        const b = E.clone(item.block); b.id = E.uid('b-'); b.exercises.forEach(p => { p.id = E.uid('p-'); });
        bd.routine.blocks.push(b); m.close(); RENDER.builder(); changed();
      } else if (del) {
        if (await call('removeLibraryBlock', del.dataset.libDel)) { m.close(); RENDER.builder(); }
      }
    });
  };
  A['bk-add-ex'] = (el) => {
    const b = findBlock(el.dataset.bid);
    openPicker({ multi: true, title: `Agregar a "${b.name}"`, onPick: (ids) => { ids.forEach(id => b.exercises.push(newPresc(id, b.modality))); RENDER.builder(); changed(); } });
  };
  IN.px = (el) => {
    const p = findPresc(el.dataset.bid, el.dataset.pid); if (!p) return;
    const f = el.dataset.f;
    const raw = el.value.trim();
    if (raw === '') p[f] = (f === 'reps' || f === 'timeSec') ? 0 : null;
    else p[f] = (f === 'weightKg' || f === 'rpe') ? (parseFloat(raw.replace(',', '.')) || 0) : Math.max(0, parseInt(raw, 10) || 0);
    changed({ blocks: [el.dataset.bid] });
  };
  IN['px-text'] = (el) => { const p = findPresc(el.dataset.bid, el.dataset.pid); if (p) { p[el.dataset.f] = el.value; changed(); } };
  A['px-measure'] = (el) => { const p = findPresc(el.dataset.bid, el.dataset.pid); setMeasure(p, el.dataset.m); RENDER.builder(); changed(); };
  A['px-flag'] = (el) => { const p = findPresc(el.dataset.bid, el.dataset.pid); p[el.dataset.f] = !p[el.dataset.f]; el.classList.toggle('is-on', p[el.dataset.f]); changed({ blocks: [el.dataset.bid] }); };
  A['px-adv'] = (el) => { bd.open[el.dataset.pid] = !bd.open[el.dataset.pid]; RENDER.builder(); };
  A['px-move'] = (el) => {
    const b = findBlock(el.dataset.bid), i = b.exercises.findIndex(p => p.id === el.dataset.pid), j = i + (+el.dataset.d);
    if (j < 0 || j >= b.exercises.length) return;
    [b.exercises[i], b.exercises[j]] = [b.exercises[j], b.exercises[i]];
    RENDER.builder(); changed();
  };
  A['px-del'] = (el) => { const b = findBlock(el.dataset.bid); b.exercises = b.exercises.filter(p => p.id !== el.dataset.pid); RENDER.builder(); changed(); };
  function currentValues(b, p) { return (E.presValues(p, { ...b, config: effective(b).config }, modById[b.modality]) || []).slice(); }
  IN.pv = (el) => {
    const b = findBlock(el.dataset.bid), p = findPresc(el.dataset.bid, el.dataset.pid);
    const vals = currentValues(b, p);
    vals[+el.dataset.k] = Math.max(0, parseInt(el.value, 10) || 0);
    p.values = vals;
    changed({ blocks: [b.id] });
  };
  A['pv-add'] = (el) => { const b = findBlock(el.dataset.bid), p = findPresc(el.dataset.bid, el.dataset.pid); const v = currentValues(b, p); v.push(v.length ? v[v.length - 1] : 10); p.values = v; RENDER.builder(); changed(); };
  A['pv-pop'] = (el) => { const b = findBlock(el.dataset.bid), p = findPresc(el.dataset.bid, el.dataset.pid); const v = currentValues(b, p); v.pop(); p.values = v; RENDER.builder(); changed(); };
  A['pv-reset'] = (el) => { const p = findPresc(el.dataset.bid, el.dataset.pid); p.values = null; p.prog = null; RENDER.builder(); changed(); };
  A['pv-own'] = (el) => { const b = findBlock(el.dataset.bid), p = findPresc(el.dataset.bid, el.dataset.pid); const c = effective(b).config; p.prog = { start: c.start, end: c.end, step: c.step }; RENDER.builder(); changed(); };
  IN.pprog = (el) => { const p = findPresc(el.dataset.bid, el.dataset.pid); p.prog[el.dataset.k] = Math.max(el.dataset.k === 'step' ? 1 : 0, parseInt(el.value, 10) || 0); p.values = null; changed({ blocks: [el.dataset.bid] }); };

  A['bd-restore'] = () => { bd.routine = toEditable(bd.offer.routine); bd.routine.id = bd.key === 'new' ? null : bd.key; bd.offer = null; RENDER.builder(); toast('success', 'Borrador recuperado.'); };
  A['bd-drop-draft'] = () => { lsSet(KEYS.draft, null); bd.offer = null; RENDER.builder(); };
  A['bd-close'] = async () => {
    // El borrador queda guardado: se puede volver y recuperarlo.
    clearTimeout(draftTimer);
    if (bd && bd.savedAt) lsSet(KEYS.draft, { key: bd.key, routine: bd.routine, savedAt: bd.savedAt });
    go(bd && bd.key !== 'new' ? 'routines' : 'home');
  };
  A['bd-try'] = () => {
    const issues = builderIssues().filter(x => !x.startsWith('Falta el nombre'));
    if (issues.length) { toast('error', issues[0]); return; }
    prestart({ ...bd.routine, name: bd.routine.name || 'Prueba' }, { kind: 'standard', routineId: bd.routine.id || null, back: 'builder' });
  };
  A['bd-save'] = async () => {
    const issues = builderIssues();
    if (issues.length) { toast('error', issues[0]); const side = document.getElementById('tr-bsummary'); if (side) side.innerHTML = builderSummaryHtml(); return; }
    const d = await call('saveRoutine', bd.routine);
    if (!d) return;
    clearTimeout(draftTimer);
    lsSet(KEYS.draft, null);
    bd = null;
    toast('success', 'Rutina guardada.');
    go('routines');
  };

  /* ---------- drag & drop (bloques y ejercicios) ---------- */
  let drag = null;
  root.addEventListener('dragstart', (ev) => {
    const g = ev.target.closest && ev.target.closest('[data-drag]');
    if (!g) return;
    drag = { kind: g.dataset.drag, bid: g.dataset.bid, pid: g.dataset.pid };
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', drag.kind);
    const card = g.closest(drag.kind === 'block' ? '.tr-block' : '.tr-exrow');
    if (card) { card.classList.add('is-dragging'); try { ev.dataTransfer.setDragImage(card, 24, 18); } catch (_) { /* ignore */ } }
  });
  function clearDropMarks() { root.querySelectorAll('.drop-before,.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after')); }
  root.addEventListener('dragover', (ev) => {
    if (!drag) return;
    const target = ev.target.closest(drag.kind === 'block' ? '.tr-block' : '.tr-exrow');
    if (!target) return;
    ev.preventDefault();
    clearDropMarks();
    const r = target.getBoundingClientRect();
    target.classList.add(ev.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
  });
  root.addEventListener('drop', (ev) => {
    if (!drag || !bd) return;
    const target = ev.target.closest(drag.kind === 'block' ? '.tr-block' : '.tr-exrow');
    if (!target) return;
    ev.preventDefault();
    const after = target.classList.contains('drop-after');
    if (drag.kind === 'block') {
      const list = bd.routine.blocks;
      const from = list.findIndex(b => b.id === drag.bid);
      const moved = list.splice(from, 1)[0];
      let to = list.findIndex(b => b.id === target.dataset.bid);
      if (to < 0) to = list.length; else if (after) to++;
      list.splice(to, 0, moved);
    } else {
      const src = findBlock(drag.bid), dst = findBlock(target.dataset.bid);
      if (src && dst) {
        const moved = src.exercises.splice(src.exercises.findIndex(p => p.id === drag.pid), 1)[0];
        let to = dst.exercises.findIndex(p => p.id === target.dataset.pid);
        if (to < 0) to = dst.exercises.length; else if (after) to++;
        dst.exercises.splice(to, 0, moved);
      }
    }
    drag = null;
    RENDER.builder(); changed();
  });
  root.addEventListener('dragend', () => { drag = null; clearDropMarks(); root.querySelectorAll('.is-dragging').forEach(x => x.classList.remove('is-dragging')); });

  /* ====================================================================== */
  /*  SELECTOR DE EJERCICIOS (modal con buscador y filtros)                 */
  /* ====================================================================== */

  function exerciseMatches(e, f) {
    if (!f.archived && !e.active) return false;
    if (f.archived && e.active) return false;
    if (f.cat && e.category !== f.cat && !(e.secondaryPatterns || []).some(k => (S.meta.patternIndex[k] || {}).category === f.cat)) return false;
    if (f.pattern && e.pattern !== f.pattern && !(e.secondaryPatterns || []).includes(f.pattern)) return false;
    if (f.equipment && !(e.equipment || []).includes(f.equipment)) return false;
    if (f.level && e.level !== f.level) return false;
    if (f.measure && !(e.type === f.measure || e.type === 'both')) return false;
    if (f.fav && !e.favorite) return false;
    if (f.q && !E.matchQuery(E.exerciseHaystack(e, labels), f.q)) return false;
    return true;
  }

  function filterBarHtml(f, prefix) {
    const cats = S.meta.categories;
    const pats = f.cat ? (catByKey[f.cat] || { patterns: [] }).patterns : [];
    return `<div class="tr-filterbar">
      <label class="tr-search tr-search-lg">${ic('search')}<input type="search" placeholder="Buscar en español o inglés (ej: dominadas, pull up, plank)" value="${esc(f.q)}" data-in="${prefix}-q" autofocus/></label>
      <div class="tr-cattabs">
        <button type="button" class="tr-cattab${!f.cat ? ' is-on' : ''}" data-act="${prefix}-cat" data-cat="">Todos</button>
        ${cats.map(c => `<button type="button" class="tr-cattab tr-cat-${c.key}${f.cat === c.key ? ' is-on' : ''}" data-act="${prefix}-cat" data-cat="${c.key}">${dot(c.key)}${esc(c.label)}</button>`).join('')}
      </div>
      ${pats.length ? `<div class="tr-chips">${pats.map(p => `<button type="button" class="tr-chip tr-chip-btn${f.pattern === p.key ? ' is-on' : ''}" data-act="${prefix}-pat" data-pat="${p.key}">${esc(p.label)}</button>`).join('')}</div>` : ''}
      <div class="tr-filter-row">
        <select data-ch="${prefix}-eq"><option value="">Cualquier equipamiento</option>${S.meta.equipment.map(e => `<option value="${e.key}"${f.equipment === e.key ? ' selected' : ''}>${esc(e.label)}</option>`).join('')}</select>
        <select data-ch="${prefix}-lvl"><option value="">Cualquier nivel</option>${S.meta.levels.map(l => `<option${f.level === l ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <select data-ch="${prefix}-ms"><option value="">Reps o tiempo</option><option value="reps"${f.measure === 'reps' ? ' selected' : ''}>Por repeticiones</option><option value="time"${f.measure === 'time' ? ' selected' : ''}>Por tiempo</option></select>
        <label class="tr-switch"><input type="checkbox" data-ch="${prefix}-fav"${f.fav ? ' checked' : ''}/><span>Favoritos</span></label>
        ${prefix === 'ef' ? `<label class="tr-switch"><input type="checkbox" data-ch="ef-arch"${f.archived ? ' checked' : ''}/><span>Archivados</span></label>` : ''}
      </div></div>`;
  }

  function equipLabel(k) { const e = (S.meta.equipment || []).find(x => x.key === k); return e ? e.label : k; }

  let pk = null;  // estado del selector
  function openPicker(o) {
    pk = { q: '', cat: '', pattern: '', equipment: '', level: '', measure: '', fav: false, archived: false, sel: [], multi: o.multi !== false, onPick: o.onPick };
    pk.modal = U.openModal({
      title: o.title || 'Elegir ejercicios', size: 'xl', cls: 'tr-picker',
      body: '<div data-pk-bar></div><div class="tr-pk-list" data-pk-list></div>',
      foot: `<div class="tr-pk-foot"><button class="btn" type="button" data-act="pk-create">${ic('plus')} Crear ejercicio</button>
        <span class="tr-muted" data-pk-count></span>
        <div class="modal-actions"><button class="btn" type="button" data-modal-close="1">Cancelar</button>
        <button class="btn primary" type="button" data-act="pk-ok" disabled>Agregar</button></div></div>`,
      onClose: () => { pk = null; }
    });
    renderPicker(true);
  }
  function renderPicker(full) {
    if (!pk) return;
    const m = pk.modal.el;
    if (full) m.querySelector('[data-pk-bar]').innerHTML = filterBarHtml(pk, 'pk');
    const list = (S.exercises || []).filter(e => exerciseMatches(e, pk));
    list.sort((a, b) => (b.favorite - a.favorite) || (b.timesUsed || 0) - (a.timesUsed || 0) || a.name.localeCompare(b.name));
    m.querySelector('[data-pk-list]').innerHTML = list.slice(0, 250).map(e => {
      const n = pk.sel.indexOf(e.id) + 1;
      return `<button type="button" class="tr-pk-item${n ? ' is-on' : ''}" data-act="pk-toggle" data-id="${esc(e.id)}">
        <span class="tr-pk-check">${n ? (pk.multi ? n : ic('check')) : ''}</span>${dot(e.category)}
        <span class="tr-pk-name"><strong>${esc(e.name)}</strong><small>${esc(labels[e.pattern] || '')}${(e.equipment || []).filter(k => k !== 'none').length ? ' · ' + e.equipment.filter(k => k !== 'none').map(equipLabel).join(', ') : ''}</small></span>
        ${e.favorite ? ic('star', 'tr-ic-star') : ''}${levelPill(e.level)}<span class="tr-muted tr-small">${e.type === 'time' ? 'tiempo' : e.type === 'both' ? 'reps/tiempo' : 'reps'}</span></button>`;
    }).join('') || '<div class="tr-empty-sm">Sin resultados. Probá otro término o creá el ejercicio.</div>';
    m.querySelector('[data-pk-count]').textContent = pk.sel.length ? `${pk.sel.length} seleccionado(s)` : `${list.length} ejercicio(s)`;
    const okBtn = m.querySelector('[data-act="pk-ok"]');
    okBtn.disabled = !pk.sel.length;
    okBtn.textContent = pk.sel.length > 1 ? `Agregar ${pk.sel.length}` : 'Agregar';
  }
  IN['pk-q'] = (el) => { pk.q = el.value; renderPicker(false); };
  A['pk-cat'] = (el) => { pk.cat = el.dataset.cat; pk.pattern = ''; renderPicker(true); pk.modal.el.querySelector('[data-in="pk-q"]').focus(); };
  A['pk-pat'] = (el) => { pk.pattern = pk.pattern === el.dataset.pat ? '' : el.dataset.pat; renderPicker(true); };
  CH['pk-eq'] = (el) => { pk.equipment = el.value; renderPicker(false); };
  CH['pk-lvl'] = (el) => { pk.level = el.value; renderPicker(false); };
  CH['pk-ms'] = (el) => { pk.measure = el.value; renderPicker(false); };
  CH['pk-fav'] = (el) => { pk.fav = el.checked; renderPicker(false); };
  A['pk-toggle'] = (el) => {
    const id = el.dataset.id;
    const i = pk.sel.indexOf(id);
    if (!pk.multi) { pk.sel = [id]; A['pk-ok'](); return; }
    if (i >= 0) pk.sel.splice(i, 1); else pk.sel.push(id);
    renderPicker(false);
  };
  A['pk-ok'] = () => { if (!pk || !pk.sel.length) return; const cb = pk.onPick, ids = pk.sel.slice(); pk.modal.close(); cb(ids); };
  A['pk-create'] = () => openExerciseEditor(null, (id) => { if (pk) { pk.sel.push(id); renderPicker(true); } }, { name: pk ? pk.q : '' });

  /* ====================================================================== */
  /*  CATALOGO DE EJERCICIOS                                                 */
  /* ====================================================================== */

  const ef = { q: '', cat: '', pattern: '', equipment: '', level: '', measure: '', fav: false, archived: false };

  function exCatalogListHtml() {
    const list = (S.exercises || []).filter(e => exerciseMatches(e, ef));
    if (!list.length) return '<div class="tr-empty">Sin ejercicios para esos filtros.</div>';
    const groups = {};
    list.forEach(e => { (groups[e.category] || (groups[e.category] = [])).push(e); });
    return S.meta.categories.filter(c => groups[c.key]).map(c => `<section class="tr-exgroup">
      <h3 class="tr-exgroup-title">${dot(c.key)}${esc(c.label)} <span class="tr-muted">${groups[c.key].length}</span></h3>
      ${groups[c.key].map(e => `<div class="tr-exitem${e.active ? '' : ' is-archived'}">
        <button class="tr-iconbtn${e.favorite ? ' is-fav' : ''}" type="button" data-act="ex-fav" data-id="${esc(e.id)}" title="Favorito">${ic('star')}</button>
        <button class="tr-exitem-main" type="button" data-act="ex-edit" data-id="${esc(e.id)}">
          <strong>${esc(e.name)}${e.baseName ? ` <small class="tr-muted">variante de ${esc(e.baseName)}</small>` : ''}</strong>
          <small>${esc(labels[e.pattern] || '')}${(e.secondaryPatterns || []).length ? ' · ' + e.secondaryPatterns.map(k => esc(labels[k] || k)).join(', ') : ''}
            ${(e.musclesPrimary || []).length ? ' · ' + esc(e.musclesPrimary.join(', ')) : ''}${(e.aliases || []).length ? ` · <i>${esc(e.aliases.slice(0, 3).join(', '))}</i>` : ''}</small>
        </button>
        <span class="tr-exitem-tags">${(e.equipment || []).filter(k => k !== 'none').slice(0, 2).map(k => `<span class="tr-chip">${esc(equipLabel(k))}</span>`).join('')}${levelPill(e.level)}</span>
        <span class="tr-muted tr-small tr-exitem-use">${e.timesUsed ? `${e.timesUsed} ses. · ${U.timeAgo(e.lastUsedAt)}` : 'sin uso'}</span>
        <span class="tr-exitem-actions">
          ${e.videoUrl ? `<button class="tr-iconbtn" type="button" data-act="ex-video" data-id="${esc(e.id)}" title="Ver video">${ic('video')}</button>` : ''}
          <button class="tr-iconbtn" type="button" data-act="ex-dup" data-id="${esc(e.id)}" title="Duplicar">${ic('copy')}</button>
          <button class="tr-iconbtn" type="button" data-act="ex-arch" data-id="${esc(e.id)}" title="${e.active ? 'Archivar' : 'Restaurar'}">${ic('archive')}</button>
          ${e.custom ? `<button class="tr-iconbtn tr-danger" type="button" data-act="ex-del" data-id="${esc(e.id)}" title="Eliminar">${ic('trash')}</button>` : ''}
        </span></div>`).join('')}</section>`).join('');
  }

  RENDER.exercises = () => {
    screens.exercises.innerHTML = head('Ejercicios', `${(S.exercises || []).filter(e => e.active).length} activos · buscá en español o inglés`,
      `<button class="btn primary" type="button" data-act="ex-new">${ic('plus')} Nuevo ejercicio</button>`) +
      filterBarHtml(ef, 'ef') + `<div class="tr-excatalog" id="tr-excatalog">${exCatalogListHtml()}</div>`;
  };
  const refreshCatalog = () => { const c = document.getElementById('tr-excatalog'); if (c) c.innerHTML = exCatalogListHtml(); };
  IN['ef-q'] = (el) => { ef.q = el.value; refreshCatalog(); };
  A['ef-cat'] = (el) => { ef.cat = el.dataset.cat; ef.pattern = ''; RENDER.exercises(); };
  A['ef-pat'] = (el) => { ef.pattern = ef.pattern === el.dataset.pat ? '' : el.dataset.pat; RENDER.exercises(); };
  CH['ef-eq'] = (el) => { ef.equipment = el.value; refreshCatalog(); };
  CH['ef-lvl'] = (el) => { ef.level = el.value; refreshCatalog(); };
  CH['ef-ms'] = (el) => { ef.measure = el.value; refreshCatalog(); };
  CH['ef-fav'] = (el) => { ef.fav = el.checked; refreshCatalog(); };
  CH['ef-arch'] = (el) => { ef.archived = el.checked; refreshCatalog(); };
  A['ex-new'] = () => openExerciseEditor(null, () => refreshCatalog());
  A['ex-edit'] = (el) => openExerciseEditor(byId[el.dataset.id], () => refreshCatalog());
  A['ex-fav'] = async (el) => { if (await call('toggleExerciseFavorite', el.dataset.id)) { if (pk) renderPicker(false); else refreshCatalog(); } };
  A['ex-dup'] = async (el) => { const d = await call('duplicateExercise', el.dataset.id); if (d) { refreshCatalog(); openExerciseEditor(byId[d.exerciseId], () => refreshCatalog()); } };
  A['ex-arch'] = async (el) => { const e = byId[el.dataset.id]; if (await call('setExerciseActive', e.id, !e.active)) { refreshCatalog(); toast('success', e.active ? 'Ejercicio archivado.' : 'Ejercicio restaurado.'); } };
  A['ex-del'] = async (el) => {
    const e = byId[el.dataset.id];
    if (!(await U.confirmBox(`¿Eliminar <b>${esc(e.name)}</b>? Si alguna rutina lo usa, se archiva en lugar de borrarse. El historial no se pierde.`, { ok: 'Eliminar', danger: true }))) return;
    const d = await call('removeExercise', e.id);
    if (d) { refreshCatalog(); toast('success', d.archived ? 'Está en uso: quedó archivado.' : 'Ejercicio eliminado.'); }
  };
  A['ex-video'] = (el) => { const e = byId[el.dataset.id]; if (e && e.videoUrl && window.api.openExternal) window.api.openExternal(e.videoUrl); };

  /* ----- editor de ejercicio ----- */
  function openExerciseEditor(ex, onSaved, preset) {
    const e = ex ? E.clone(ex) : { name: (preset && preset.name) || '', aliases: [], category: 'push', pattern: 'push-h', secondaryPatterns: [], musclesPrimary: [], musclesSecondary: [], equipment: ['none'], type: 'reps', level: 'principiante', difficulty: 2, baseId: null, description: '', videoUrl: '', tags: [], favorite: false, lowImpact: false, active: true };
    const chipSet = (name, options, selected) => `<div class="tr-chips" data-set="${name}">${options.map(o => {
      const key = typeof o === 'string' ? o : o.key, label = typeof o === 'string' ? o : o.label;
      return `<button type="button" class="tr-chip tr-chip-btn${selected.includes(key) ? ' is-on' : ''}" data-val="${esc(key)}">${esc(label)}</button>`;
    }).join('')}</div>`;
    const allPatterns = [];
    S.meta.categories.forEach(c => c.patterns.forEach(p => allPatterns.push({ key: p.key, label: p.label })));
    const bases = (S.exercises || []).filter(x => !x.baseId && x.id !== e.id);
    const catSelect = () => S.meta.categories.map(c => `<option value="${c.key}"${e.category === c.key ? ' selected' : ''}>${esc(c.label)}</option>`).join('');
    const patSelect = () => (catByKey[e.category] || { patterns: [] }).patterns.map(p => `<option value="${p.key}"${e.pattern === p.key ? ' selected' : ''}>${esc(p.label)}</option>`).join('');
    const m = U.openModal({
      title: ex ? 'Editar ejercicio' : 'Nuevo ejercicio', size: 'lg',
      body: `<div class="tr-form tr-exform">
        <div class="tr-form-row">
          <label class="tr-field tr-grow"><span>Nombre</span><input type="text" maxlength="80" value="${esc(e.name)}" data-x="name" autofocus/></label>
          <label class="tr-field tr-grow"><span>Nombres alternativos</span><input type="text" maxlength="300" value="${esc((e.aliases || []).join(', '))}" placeholder="pull up, dominada prona" data-x="aliases"/></label>
        </div>
        <div class="tr-form-row">
          <label class="tr-field"><span>Categoría principal</span><select data-x="category">${catSelect()}</select></label>
          <label class="tr-field"><span>Patrón</span><select data-x="pattern">${patSelect()}</select></label>
          <label class="tr-field"><span>Medición</span><select data-x="type"><option value="reps"${e.type === 'reps' ? ' selected' : ''}>Repeticiones</option><option value="time"${e.type === 'time' ? ' selected' : ''}>Tiempo</option><option value="both"${e.type === 'both' ? ' selected' : ''}>Ambas</option></select></label>
          <label class="tr-field"><span>Nivel</span><select data-x="level">${S.meta.levels.map(l => `<option${e.level === l ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="tr-field tr-field-sm"><span>Dificultad</span><input type="number" min="1" max="99" value="${e.difficulty}" data-x="difficulty"/></label>
        </div>
        <div class="tr-field"><span>Patrones secundarios</span>${chipSet('secondaryPatterns', allPatterns, e.secondaryPatterns || [])}</div>
        <div class="tr-field"><span>Músculos principales</span>${chipSet('musclesPrimary', S.meta.muscles, e.musclesPrimary || [])}</div>
        <div class="tr-field"><span>Músculos secundarios</span>${chipSet('musclesSecondary', S.meta.muscles, e.musclesSecondary || [])}</div>
        <div class="tr-field"><span>Equipamiento</span>${chipSet('equipment', S.meta.equipment, e.equipment || [])}</div>
        <div class="tr-form-row">
          <label class="tr-field tr-grow"><span>Variante / progresión de</span><select data-x="baseId"><option value="">— Ejercicio base —</option>${S.meta.categories.map(c => `<optgroup label="${esc(c.label)}">${bases.filter(b => b.category === c.key).map(b => `<option value="${esc(b.id)}"${e.baseId === b.id ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}</optgroup>`).join('')}</select></label>
          <label class="tr-field tr-grow"><span>Video de referencia</span><input type="url" maxlength="400" value="${esc(e.videoUrl || '')}" placeholder="https://…" data-x="videoUrl"/></label>
        </div>
        <label class="tr-field"><span>Descripción</span><textarea rows="2" maxlength="400" data-x="description">${esc(e.description || '')}</textarea></label>
        <div class="tr-form-row">
          <label class="tr-field tr-grow"><span>Etiquetas</span><input type="text" maxlength="200" value="${esc((e.tags || []).join(', '))}" placeholder="casa, barra, explosivo" data-x="tags"/></label>
          <label class="tr-switch"><input type="checkbox" data-x="favorite"${e.favorite ? ' checked' : ''}/><span>Favorito</span></label>
          <label class="tr-switch"><input type="checkbox" data-x="lowImpact"${e.lowImpact ? ' checked' : ''}/><span>Bajo impacto</span></label>
        </div>
        <div class="status" data-x-status></div></div>`,
      foot: `<div class="modal-actions"><button class="btn" type="button" data-modal-close="1">Cancelar</button><button class="btn primary" type="button" data-x-save="1">Guardar</button></div>`
    });
    const q = (k) => m.el.querySelector(`[data-x="${k}"]`);
    m.el.addEventListener('click', (ev) => {
      const chip = ev.target.closest('[data-set] [data-val]');
      if (chip) chip.classList.toggle('is-on');
    });
    q('category').addEventListener('change', () => { e.category = q('category').value; e.pattern = catByKey[e.category].patterns[0].key; q('pattern').innerHTML = patSelect(); });
    m.el.querySelector('[data-x-save]').addEventListener('click', async () => {
      const set = (name) => Array.from(m.el.querySelectorAll(`[data-set="${name}"] .is-on`)).map(x => x.dataset.val);
      const payload = {
        id: ex ? ex.id : undefined,
        name: q('name').value, aliases: q('aliases').value, category: q('category').value, pattern: q('pattern').value,
        type: q('type').value, level: q('level').value, difficulty: parseInt(q('difficulty').value, 10) || 2,
        secondaryPatterns: set('secondaryPatterns'), musclesPrimary: set('musclesPrimary'), musclesSecondary: set('musclesSecondary'),
        equipment: set('equipment'), baseId: q('baseId').value || null, videoUrl: q('videoUrl').value,
        description: q('description').value, tags: q('tags').value, favorite: q('favorite').checked, lowImpact: q('lowImpact').checked
      };
      const st = m.el.querySelector('[data-x-status]');
      if (!payload.name.trim()) { st.className = 'status show error'; st.textContent = 'El nombre es obligatorio.'; return; }
      try {
        const r = await api.saveExercise(payload);
        if (!r.ok) { st.className = 'status show error'; st.textContent = r.error; return; }
        applyState(r.data.state);
        m.close();
        toast('success', 'Ejercicio guardado.');
        if (onSaved) onSaved(r.data.exerciseId);
      } catch (err) { st.className = 'status show error'; st.textContent = err.message; }
    });
  }

  /* ====================================================================== */
  /*  SESION ACTIVA: inicio, bucle, persistencia                             */
  /* ====================================================================== */

  let ses = null;
  let sesLoop = null;
  let lastBeep = null;
  let lastCursor = -1;
  let lastSaveAt = 0;
  let finishing = false;

  function saveSes() {
    if (!ses) { lsSet(KEYS.session, null); return; }
    lastSaveAt = Date.now();
    lsSet(KEYS.session, { ses, savedAt: lastSaveAt });
  }
  function restoreSession() {
    const saved = lsGet(KEYS.session, null);
    if (!saved || !saved.ses || !Array.isArray(saved.ses.steps)) return;
    ses = saved.ses;
    // Si la app se cerro con la sesion corriendo, se reanuda PAUSADA en el
    // instante del ultimo guardado (no se cuenta el tiempo con la app cerrada).
    if (ses.clock.since != null) { ses.clock.accum = E.Session.elapsedMs(ses, saved.savedAt || Date.now()); ses.clock.since = null; }
    if (ses.finished) finishing = false;
    saveSes();
    startSesLoop();
  }
  function startSesLoop() { if (!sesLoop) sesLoop = setInterval(sesTick, 200); }
  function stopSesLoop() { if (sesLoop) { clearInterval(sesLoop); sesLoop = null; } }
  function clearSession() { ses = null; stopSesLoop(); saveSes(); lastCursor = -1; }

  function sesTick() {
    if (!ses) { stopSesLoop(); return; }
    const now = Date.now();
    if (E.Session.isRunning(ses)) {
      const events = E.Session.tick(ses, now);
      if (events.length) {
        if (events.some(e => e.type !== 'cap')) sound.bell();
        if (events.some(e => e.type === 'cap')) { sound.bell(); toast('info', 'Se cumplió el tiempo del bloque.'); }
        saveSes();
      }
      // tic de los ultimos 3 segundos de cualquier cuenta regresiva
      const rem = [E.Session.remainingMs(ses, now), E.Session.windowRemainingMs(ses, now), E.Session.capRemainingMs(ses, now)].filter(v => v != null && v > 0);
      if (rem.length) {
        const sec = Math.ceil(Math.min(...rem) / 1000);
        const key = ses.cursor + ':' + sec;
        if (sec >= 1 && sec <= 3 && lastBeep !== key) { lastBeep = key; sound.tick(); }
      }
      if (now - lastSaveAt > 4000) saveSes();
    }
    if (ses.finished && !finishing) { finishing = true; openFinish(); return; }
    if (screen === 'player') {
      if (ses.cursor !== lastCursor) RENDER.player(); else paintPlayer(now);
    } else if (screen === 'home') {
      const t = root.querySelector('[data-live="ses-time"]'); if (t) t.textContent = U.clock(E.Session.elapsedMs(ses, now));
      const p = root.querySelector('[data-live="ses-progress"]'); if (p) p.style.width = Math.round(E.Session.progress(ses, now) * 100) + '%';
    }
  }

  /** Pantalla previa: calentamiento/estiramiento + sonido, y arranque con 3-2-1. */
  async function prestart(routine, meta) {
    if (ses) {
      const ch = await U.chooseBox(`Tenés una sesión en curso (<b>${esc(ses.meta.name)}</b>).`, [
        { key: 'resume', label: 'Volver a esa sesión', kind: 'primary' }, { key: 'discard', label: 'Descartarla y empezar esta', kind: 'danger' }], { title: 'Sesión en curso' });
      if (ch === 'resume') { go('player'); return; }
      if (ch !== 'discard') return;
      clearSession();
    }
    const pref = lsGet(KEYS.prestart, { warm: false, cool: false });
    const sum = E.summarizeRoutine(routine, ctx());
    const m = U.openModal({
      title: esc(routine.name || 'Entrenamiento'), size: 'sm',
      body: `<div class="tr-sumline">${summaryChips(sum)}</div>
        <div class="tr-form">
          <label class="tr-switch"><input type="checkbox" data-ps="warm"${pref.warm ? ' checked' : ''}/><span>Calentamiento guiado (~4 min)</span></label>
          <label class="tr-switch"><input type="checkbox" data-ps="cool"${pref.cool ? ' checked' : ''}/><span>Estiramiento al final (~4 min)</span></label>
          <label class="tr-switch"><input type="checkbox" data-ps="sound"${sound.isEnabled() ? ' checked' : ''}/><span>Avisos sonoros</span></label>
        </div>`,
      foot: `<div class="modal-actions"><button class="btn" type="button" data-modal-close="1">Cancelar</button><button class="btn primary tr-btn-lg" type="button" data-ps-go="1">${ic('play')} Empezar</button></div>`
    });
    m.el.querySelector('[data-ps-go]').addEventListener('click', () => {
      const warm = m.el.querySelector('[data-ps="warm"]').checked;
      const cool = m.el.querySelector('[data-ps="cool"]').checked;
      sound.setEnabled(m.el.querySelector('[data-ps="sound"]').checked);
      lsSet(KEYS.prestart, { warm, cool });
      m.close();
      launch(routine, meta, warm, cool);
    });
  }

  function launch(routine, meta, warm, cool) {
    const blocks = [];
    if (warm) blocks.push(E.namedBlock(S.meta.warmupBlock, 'warmup', 'Calentamiento'));
    (routine.blocks || []).forEach(b => blocks.push(E.clone(b)));
    if (cool) blocks.push(E.namedBlock(S.meta.cooldownBlock, 'cooldown', 'Estiramiento'));
    const run = { name: routine.name, defaults: routine.defaults || {}, blocks };
    const seq = E.buildSequence(run, ctx());
    if (!seq.steps.some(s => s.t === 'work')) { toast('error', 'La rutina no tiene ejercicios para ejecutar.'); return; }
    sound.unlock();
    const plannedSec = E.summarizeRoutine({ ...run, blocks: routine.blocks || [] }, ctx()).durationSec;
    const metaFull = { name: routine.name || 'Entrenamiento', kind: meta.kind || 'standard', routineId: meta.routineId || null, back: meta.back || 'home', plannedSec, blocks: { warmup: !!warm, cooldown: !!cool } };
    go('player');
    countdown(() => {
      ses = E.Session.create({ sequence: seq, routine: run, meta: metaFull, now: Date.now() });
      finishing = false; lastCursor = -1;
      saveSes();
      startSesLoop();
      RENDER.player();
    });
    RENDER.player();
  }

  function countdown(cb) {
    const ov = document.getElementById('cali-countdown');
    const numEl = document.getElementById('cali-countdown-num');
    if (sound.getPrefs().start === false) { cb(); return; }
    let n = 3;
    ov.classList.remove('hidden');
    numEl.textContent = n; sound.beep(false);
    const iv = setInterval(() => {
      n--;
      if (n > 0) { numEl.textContent = n; sound.beep(false); }
      else if (n === 0) { numEl.textContent = '¡YA!'; sound.beep(true); }
      else { clearInterval(iv); ov.classList.add('hidden'); cb(); }
    }, 1000);
  }

  A['ses-continue'] = () => go('player');
  A['ses-exit'] = () => exitSession();

  async function exitSession() {
    if (!ses) return;
    const done = Object.values(ses.log).filter(e => e.status === 'done').length;
    const ch = await U.chooseBox(done ? `Llevás ${done} serie(s) registradas. ¿Qué querés hacer?` : 'Todavía no registraste ninguna serie.', [
      { key: 'save', label: 'Terminar y guardar', kind: 'primary' },
      { key: 'discard', label: 'Descartar sesión', kind: 'danger' },
      { key: 'keep', label: 'Seguir entrenando' }], { title: 'Terminar sesión' });
    if (ch === 'save') { E.Session.finish(ses, Date.now()); saveSes(); finishing = true; openFinish(); }
    else if (ch === 'discard') {
      if (!(await U.confirmBox('Se descarta la sesión sin guardar nada en el historial.', { ok: 'Descartar', danger: true }))) return;
      const back = ses.meta.back;
      clearSession(); toast('success', 'Sesión descartada.'); go(back === 'builder' && bd ? 'builder' : 'home');
    }
  }

  /* ====================================================================== */
  /*  REPRODUCTOR (pantalla de entrenamiento activo)                         */
  /* ====================================================================== */

  let plLogOpen = false;
  let plReps = null;   // reps elegidas para el paso actual (antes de completar)

  function phaseLabel(st, bm) {
    if (!st) return '';
    if (st.phase === 'warmup') return 'Calentamiento';
    if (st.phase === 'cooldown') return 'Estiramiento';
    if (st.t === 'rest') return st.kind === 'block' ? 'Descanso entre bloques' : (st.label || 'Descanso');
    return bm ? bm.label : 'Ejercicio';
  }
  function roundText(st) {
    if (!st || st.t !== 'work' || st.phase !== 'main') return '';
    const lbl = st.roundLabel || 'Ronda';
    let txt = st.roundsTotal ? `${lbl} ${st.round}/${st.roundsTotal}` : `${lbl} ${st.round}`;
    if (st.cycles > 1) txt += ` · vuelta ${st.cycle}/${st.cycles}`;
    return txt;
  }
  function stepTarget(st) {
    if (st.toFailure) return 'Máximo';
    return st.measure === 'time' ? U.shortSec(st.target) : `${st.target} reps`;
  }

  RENDER.player = () => {
    const el = screens.player;
    if (!ses) {
      el.innerHTML = `<div class="tr-pl-wait"><span class="tr-muted">Preparando…</span></div>`;
      return;
    }
    const now = Date.now();
    lastCursor = ses.cursor;
    plReps = null;
    const st = E.Session.current(ses);
    const bm = st ? ses.blocks[st.b] : null;
    const mainBlocks = ses.blocks.filter(b => b.phase === 'main' && b.lastStep >= b.firstStep);
    const bIdx = bm && bm.phase === 'main' ? mainBlocks.indexOf(bm) + 1 : 0;
    const running = E.Session.isRunning(ses);
    const next = E.Session.nextWork(ses);
    const isRest = st && st.t === 'rest';
    const isWork = st && st.t === 'work';
    const ex = isWork ? byId[st.exerciseId] : null;
    const logged = Object.keys(ses.log).filter(i => ses.steps[i] && ses.steps[i].phase === 'main').length;
    const cap = E.Session.capRemainingMs(ses, now);
    const inWindow = isWork && st.windowId != null;
    const repsMode = isWork && (st.measure === 'reps' || st.repsMeasure);
    const timedAuto = isWork && st.auto && st.measure === 'time';
    const defaultReps = isWork ? (st.toFailure ? '' : (st.repsMeasure ? '' : st.target)) : '';

    el.innerHTML = `<div class="tr-pl${isRest ? ' is-rest' : ''}${st && st.phase !== 'main' ? ' is-phase' : ''}${running ? '' : ' is-paused'}">
      <header class="tr-pl-top">
        <button class="tr-iconbtn" type="button" data-act="pl-exit" title="Terminar sesión">${ic('x')}</button>
        <div class="tr-pl-title"><strong>${esc(ses.meta.name)}</strong>
          <span>${bm ? (bm.phase === 'main' ? `Bloque ${bIdx}/${mainBlocks.length} · ${esc(bm.name)}` : esc(bm.name)) : ''}${cap != null ? ` · <span class="tr-mono" data-live="pl-cap">${U.clock(cap, { ceil: true })}</span> ${bm.exec === 'amrap' ? 'restante' : 'de tope'}` : ''}</span></div>
        <div class="tr-pl-clock"><span class="tr-muted tr-small">Total</span><span class="tr-mono" data-live="pl-total">${U.clock(E.Session.elapsedMs(ses, now))}</span></div>
        <div class="tr-head-actions">${soundBtn()}
          <button class="tr-iconbtn" type="button" data-act="fullscreen" title="Pantalla completa (F)">${ic(document.fullscreenElement ? 'minimize' : 'maximize')}</button></div>
      </header>
      <div class="tr-pl-progress"><span data-live="pl-progress" style="width:${Math.round(E.Session.progress(ses, now) * 100)}%"></span></div>

      <main class="tr-pl-stage">
        ${!running ? `<div class="tr-pl-paused">${ic('pause')} En pausa</div>` : ''}
        <div class="tr-pl-phase">${esc(phaseLabel(st, bm))}${roundText(st) ? ` · <b>${esc(roundText(st))}</b>` : ''}</div>
        ${isWork ? `
          <h1 class="tr-pl-name">${ex ? dot(ex.category) : ''}${esc(st.name)}</h1>
          <div class="tr-pl-target">${esc(stepTarget(st))}${st.perSide ? ' <span class="tr-chip">por lado</span>' : ''}${st.weightKg ? ` <span class="tr-chip">+${st.weightKg} kg</span>` : ''}${st.tempo ? ` <span class="tr-chip">tempo ${esc(st.tempo)}</span>` : ''}${st.rir != null ? ` <span class="tr-chip">RIR ${st.rir}</span>` : ''}${st.rpe != null ? ` <span class="tr-chip">RPE ${st.rpe}</span>` : ''}</div>
          ${st.notes ? `<p class="tr-pl-note">${esc(st.notes)}</p>` : ''}
          <div class="tr-pl-timer${timedAuto || inWindow ? ' is-count' : ''}" data-live="pl-timer">--:--</div>
          <div class="tr-pl-timer-sub" data-live="pl-timer-sub">${timedAuto ? 'sostené' : inWindow ? 'quedan en el intervalo' : 'en esta serie'}</div>
          ${repsMode ? `<div class="tr-stepper"><button type="button" data-act="pl-reps" data-d="-1">${ic('minus')}</button>
            <input type="number" min="0" value="${esc(defaultReps)}" placeholder="${st.toFailure || st.repsMeasure ? 'reps' : ''}" data-in="pl-reps" aria-label="Repeticiones hechas"/>
            <button type="button" data-act="pl-reps" data-d="1">${ic('plus')}</button><span class="tr-muted">reps hechas</span></div>` : ''}
          <div class="tr-pl-main-actions">
            <button class="tr-pl-done" type="button" data-act="pl-complete">${ic('check')} ${timedAuto ? 'Terminé antes' : inWindow ? 'Hecho' : 'Completar'}<kbd>Espacio</kbd></button>
            <button class="btn" type="button" data-act="pl-skip">${ic('skip')} Saltar</button>
          </div>` : ''}
        ${isRest ? `
          <div class="tr-pl-timer is-count is-rest" data-live="pl-timer">--:--</div>
          <div class="tr-rest-adjust">
            <button class="btn" type="button" data-act="pl-rest" data-d="-15">−15 s</button>
            <button class="btn" type="button" data-act="pl-rest" data-d="15">+15 s</button>
            <button class="btn" type="button" data-act="pl-rest" data-d="30">+30 s</button>
            <button class="btn primary" type="button" data-act="pl-skip">${ic('skip')} Saltar descanso<kbd>Espacio</kbd></button>
          </div>` : ''}
        ${!st ? `<h1 class="tr-pl-name">¡Terminado!</h1>` : ''}
      </main>

      ${next ? `<section class="tr-pl-next${isRest ? ' is-big' : ''}"><span class="tr-eyebrow">${isRest ? 'Prepárate' : 'Sigue'}</span>
        <div>${dot((byId[next.step.exerciseId] || {}).category)}<strong>${esc(next.step.name)}</strong> <span>${esc(stepTarget(next.step))}</span>
        ${next.step.b !== (st && st.b) ? `<span class="tr-chip">${esc(ses.blocks[next.step.b].name)}</span>` : (roundText(next.step) ? `<span class="tr-muted">${esc(roundText(next.step))}</span>` : '')}</div></section>` : ''}

      <footer class="tr-pl-controls">
        <button class="btn" type="button" data-act="pl-back"${Object.keys(ses.log).length || ses.cursor > 0 ? '' : ' disabled'} title="Volver al ejercicio anterior (←)">${ic('prev')} Anterior</button>
        <button class="btn" type="button" data-act="pl-undo"${ses.undo.length ? '' : ' disabled'} title="Deshacer (Ctrl+Z)">${ic('undo')} Deshacer</button>
        <button class="tr-pl-pause" type="button" data-act="pl-pause" title="Pausar / reanudar (P)">${ic(running ? 'pause' : 'play')}<span>${running ? 'Pausar' : 'Reanudar'}</span></button>
        <button class="btn" type="button" data-act="pl-log">${ic('list')} Registro (${logged})</button>
        <button class="btn" type="button" data-act="pl-finish">${ic('flag')} Finalizar</button>
      </footer>
      ${plLogOpen ? `<aside class="tr-pl-log">${playerLogHtml()}</aside>` : ''}
    </div>`;
    paintPlayer(now);
  };

  function paintPlayer(now) {
    if (!ses) return;
    const st = E.Session.current(ses);
    const q = (k) => screens.player.querySelector(`[data-live="${k}"]`);
    const total = q('pl-total'); if (total) total.textContent = U.clock(E.Session.elapsedMs(ses, now));
    const prog = q('pl-progress'); if (prog) prog.style.width = Math.round(E.Session.progress(ses, now) * 100) + '%';
    const capEl = q('pl-cap'); if (capEl) { const c = E.Session.capRemainingMs(ses, now); capEl.textContent = U.clock(c || 0, { ceil: true }); }
    const timer = q('pl-timer');
    if (!timer || !st) return;
    let txt;
    const rem = E.Session.remainingMs(ses, now);
    const win = E.Session.windowRemainingMs(ses, now);
    if (st.t === 'rest' || (st.auto && st.measure === 'time')) txt = U.clock(rem == null ? 0 : rem, { ceil: true });
    else if (win != null) txt = U.clock(win, { ceil: true });
    else txt = U.clock(E.Session.stepElapsedMs(ses, now));
    timer.textContent = txt;
    const low = (rem != null && rem <= 3500 && (st.t === 'rest' || st.auto)) || (win != null && win <= 3500);
    timer.classList.toggle('is-low', !!low);
  }

  function playerLogHtml() {
    const rows = Object.keys(ses.log).map(Number).sort((a, b) => b - a).filter(i => ses.steps[i] && ses.steps[i].phase === 'main');
    return `<header><h3>Registro de la sesión</h3><button class="tr-iconbtn" type="button" data-act="pl-log">${ic('x')}</button></header>
      <p class="tr-muted tr-small">Corregí lo que hiciste. No cambia la rutina original. El calentamiento y el estiramiento no se registran.</p>
      <div class="tr-loglist">${rows.map(i => {
        const st = ses.steps[i], e = ses.log[i];
        return `<div class="tr-logrow${e.status === 'skipped' ? ' is-skipped' : ''}"><span class="tr-muted tr-small">${esc(ses.blocks[st.b].name)} · ${esc(roundText(st) || '')}</span>
          <strong>${esc(st.name)}</strong>
          ${e.status === 'skipped' ? '<span class="tr-muted">salteado</span>' : (st.measure === 'time' && !st.repsMeasure
            ? `<input type="number" min="0" class="tr-num tr-num-sm" value="${e.timeSec == null ? '' : e.timeSec}" data-in="pl-edit" data-i="${i}" data-f="timeSec"/><span class="tr-muted">s</span>`
            : `<input type="number" min="0" class="tr-num tr-num-sm" value="${e.reps == null ? '' : e.reps}" data-in="pl-edit" data-i="${i}" data-f="reps"/><span class="tr-muted">reps</span>`)}
          <button class="tr-iconbtn tr-xs" type="button" data-act="pl-logtoggle" data-i="${i}" title="${e.status === 'skipped' ? 'Marcar hecho' : 'Marcar salteado'}">${ic(e.status === 'skipped' ? 'check' : 'x')}</button></div>`;
      }).join('') || '<div class="tr-empty-sm">Todavía nada registrado.</div>'}</div>`;
  }

  function readReps() {
    const inp = screens.player.querySelector('[data-in="pl-reps"]');
    if (!inp || inp.value === '') return undefined;
    const v = parseInt(inp.value, 10);
    return Number.isFinite(v) ? Math.max(0, v) : undefined;
  }
  A['pl-reps'] = (el) => {
    const inp = screens.player.querySelector('[data-in="pl-reps"]');
    const st = E.Session.current(ses);
    const base = inp.value === '' ? (st && !st.toFailure && !st.repsMeasure ? st.target : 0) : parseInt(inp.value, 10) || 0;
    inp.value = Math.max(0, base + (+el.dataset.d));
  };
  IN['pl-reps'] = () => {};
  A['pl-complete'] = () => {
    if (!ses || ses.finished) return;
    const st = E.Session.current(ses);
    const now = Date.now();
    if (!E.Session.isRunning(ses)) E.Session.resume(ses, now);
    const actual = {};
    const r = readReps();
    if (r !== undefined) actual.reps = r;
    if (st && st.auto && st.measure === 'time') actual.timeSec = Math.round(E.Session.stepElapsedMs(ses, now) / 1000);
    E.Session.complete(ses, now, actual);
    saveSes(); RENDER.player();
  };
  A['pl-skip'] = () => { if (!ses || ses.finished) return; E.Session.skip(ses, Date.now()); saveSes(); RENDER.player(); };
  A['pl-back'] = () => { if (!ses) return; E.Session.back(ses, Date.now()); finishing = false; saveSes(); RENDER.player(); };
  A['pl-undo'] = () => { if (!ses) return; if (E.Session.undo(ses, Date.now())) { finishing = false; saveSes(); RENDER.player(); toast('info', 'Acción deshecha.'); } };
  A['pl-pause'] = () => {
    if (!ses) return;
    const now = Date.now();
    if (E.Session.isRunning(ses)) E.Session.pause(ses, now); else { E.Session.resume(ses, now); sound.unlock(); }
    saveSes(); RENDER.player();
  };
  A['pl-rest'] = (el) => { if (!ses) return; E.Session.addRest(ses, +el.dataset.d); saveSes(); paintPlayer(Date.now()); };
  A['pl-log'] = () => { plLogOpen = !plLogOpen; RENDER.player(); };
  IN['pl-edit'] = (el) => {
    const v = parseInt(el.value, 10);
    if (!Number.isFinite(v)) return;
    E.Session.editLog(ses, +el.dataset.i, { [el.dataset.f]: v });
    saveSes();
  };
  A['pl-logtoggle'] = (el) => {
    const i = +el.dataset.i, e = ses.log[i], st = ses.steps[i];
    if (e.status === 'skipped') E.Session.editLog(ses, i, { reps: st.measure === 'reps' ? st.target : undefined, timeSec: st.measure === 'time' ? st.target : undefined });
    else E.Session.editLog(ses, i, { status: 'skipped' });
    saveSes(); RENDER.player();
  };
  A['pl-finish'] = () => exitSession();
  A['pl-exit'] = () => exitSession();

  /* ---------- pantalla completa + atajos ---------- */
  A.fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else root.requestFullscreen().catch(() => toast('error', 'No se pudo activar la pantalla completa.'));
  };
  document.addEventListener('fullscreenchange', () => {
    root.classList.toggle('tr-fs', document.fullscreenElement === root);
    if (screen === 'player' || screen === 'stopwatch') rerender();
  });
  document.addEventListener('keydown', (ev) => {
    if (!root.classList.contains('active') && !root.classList.contains('tr-fs') && root.offsetParent === null) return;
    if (U.topModal()) return;
    const tag = (ev.target && ev.target.tagName) || '';
    const typing = (tag === 'INPUT' && !['checkbox', 'radio', 'range'].includes(ev.target.type)) || tag === 'TEXTAREA' || tag === 'SELECT';
    if (screen === 'player' && ses) {
      if (ev.key === ' ' && (!typing || ev.target.dataset.in === 'pl-reps')) { ev.preventDefault(); const st = E.Session.current(ses); if (st && st.t === 'rest') A['pl-skip'](); else A['pl-complete'](); }
      else if (typing) return;
      else if (ev.key === 'p' || ev.key === 'P') A['pl-pause']();
      else if (ev.key === 'ArrowLeft') A['pl-back']();
      else if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'z' || ev.key === 'Z')) { ev.preventDefault(); A['pl-undo'](); }
      else if (ev.key === 'f' || ev.key === 'F') A.fullscreen();
    } else if (screen === 'stopwatch' && !typing) {
      if (ev.key === ' ') { ev.preventDefault(); A['sw-toggle'](); }
      else if (ev.key === 'l' || ev.key === 'L') A['sw-lap']();
      else if (ev.key === 'f' || ev.key === 'F') A.fullscreen();
    }
  });

  /* ====================================================================== */
  /*  CIERRE DE SESION (planificado vs ejecutado)                            */
  /* ====================================================================== */

  function openFinish() {
    if (!ses) return;
    const now = Date.now();
    if (E.Session.isRunning(ses)) E.Session.pause(ses, now);
    const sum = E.summarizeSession(ses, ctx());
    openFinishModal({
      clientId: ses.id, routineId: ses.meta.routineId, routineName: ses.meta.name, kind: ses.meta.kind,
      plannedSec: ses.meta.plannedSec || 0, actualSec: sum.totalSec, restSec: sum.restSec, workSec: sum.workSec,
      startedAt: ses.createdAt, endedAt: now,
      exercisesCompleted: sum.doneWork, exercisesTotal: sum.plannedWork, completion: sum.completion, totalReps: sum.totalReps,
      results: sum.results, entries: sum.entries, blockResults: sum.blocks, blocks: ses.meta.blocks,
      status: sum.status, reachedEnd: sum.reachedEnd, canResume: !ses.reachedEnd
    }, {
      onSaved: () => { const back = ses && ses.meta.back; clearSession(); finishing = false; go(back === 'builder' && bd ? 'builder' : 'home'); },
      onResume: () => { ses.finished = false; E.Session.resume(ses, Date.now()); finishing = false; saveSes(); go('player'); },
      onDiscard: () => { clearSession(); finishing = false; go('home'); }
    });
  }

  function openFinishModal(d, cbs) {
    let condition = null;
    const discomforts = [];
    const statusOpts = (S.meta.sessionStatus || []).map(k => `<option value="${k}"${d.status === k ? ' selected' : ''}>${esc(S.meta.statusLabels[k] || k)}</option>`).join('');
    const blocksTable = (d.blockResults || []).length ? `<table class="tr-table tr-table-sm"><thead><tr><th>Bloque</th><th>Rondas</th><th>Series</th></tr></thead><tbody>
      ${d.blockResults.map(b => `<tr><td>${esc(b.name)} <span class="tr-muted tr-small">${esc(modLabel(b.modality))}</span></td><td>${b.roundsPlanned ? `${b.roundsCompleted}/${b.roundsPlanned}` : b.roundsCompleted}</td><td>${b.workDone}/${b.workPlanned}</td></tr>`).join('')}</tbody></table>` : '';
    const m = U.openModal({
      title: 'Resumen de la sesión', size: 'lg', dismiss: false,
      body: `<div class="tr-finish">
        <div class="tr-finish-hero"><strong>${esc(d.routineName)}</strong>
          <div class="tr-finish-kpis">
            <div><b>${U.secs(d.actualSec)}</b><span>tiempo total</span></div>
            ${d.workSec || d.restSec ? `<div><b>${U.secs(d.workSec)}</b><span>trabajo</span></div><div><b>${U.secs(d.restSec)}</b><span>descanso</span></div>` : ''}
            <div><b>${d.exercisesCompleted}/${d.exercisesTotal}</b><span>series hechas</span></div>
            <div><b>${d.completion != null ? d.completion + '%' : '—'}</b><span>cumplimiento</span></div>
            ${d.totalReps ? `<div><b>${d.totalReps}</b><span>reps</span></div>` : ''}
          </div></div>
        ${blocksTable}
        <div class="tr-form">
          <div class="tr-form-row">
            <label class="tr-field"><span>Estado</span><select data-f="status">${statusOpts}</select></label>
            <label class="tr-field tr-grow"><span>Esfuerzo percibido: <b data-f="effort-val">6</b>/10</span><input type="range" min="1" max="10" value="6" data-f="effort"/></label>
          </div>
          <div class="tr-field"><span>¿Cómo te sentiste?</span><div class="tr-seg" data-f="cond">${(S.meta.conditions || []).map(c => `<button type="button" data-cond="${c.key}">${esc(c.label)}</button>`).join('')}</div></div>
          <div class="tr-field"><span>Molestias <button class="tr-link" type="button" data-f="add-disc">+ agregar</button></span><div data-f="disc"></div></div>
          <label class="tr-field"><span>Notas</span><input type="text" maxlength="200" placeholder="Ej: las dominadas salieron más fáciles" data-f="note"/></label>
        </div></div>`,
      foot: `<div class="tr-finish-foot">
        <button class="btn tr-danger-text" type="button" data-f="discard">Descartar</button>
        ${d.canResume && cbs.onResume ? `<button class="btn" type="button" data-f="resume">${ic('play')} Seguir entrenando</button>` : ''}
        <button class="btn primary tr-btn-lg" type="button" data-f="save">${ic('save')} Guardar en el historial</button></div>`
    });
    const q = (k) => m.el.querySelector(`[data-f="${k}"]`);
    const paintDisc = () => {
      const zones = S.meta.discomfortZones || [];
      q('disc').innerHTML = discomforts.map((x, i) => `<div class="tr-disc" data-i="${i}">
        <select data-d="zone">${zones.map(z => `<option${z === x.zone ? ' selected' : ''}>${esc(z)}</option>`).join('')}</select>
        <label class="tr-mini-lbl">intensidad <input type="number" min="1" max="10" class="tr-num tr-num-xs" value="${x.intensity}" data-d="intensity"/></label>
        <input type="text" maxlength="120" placeholder="nota" value="${esc(x.note)}" data-d="note"/>
        <button class="tr-iconbtn tr-xs" type="button" data-d-rm="${i}">${ic('x')}</button></div>`).join('');
    };
    q('effort').addEventListener('input', () => { q('effort-val').textContent = q('effort').value; });
    q('cond').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-cond]'); if (!b) return;
      condition = condition === b.dataset.cond ? null : b.dataset.cond;
      q('cond').querySelectorAll('[data-cond]').forEach(x => x.classList.toggle('is-on', x.dataset.cond === condition));
    });
    q('add-disc').addEventListener('click', () => { discomforts.push({ zone: (S.meta.discomfortZones || ['Otra'])[0], intensity: 5, note: '' }); paintDisc(); });
    q('disc').addEventListener('input', (ev) => {
      const f = ev.target.closest('[data-d]'); if (!f) return;
      const i = +f.closest('.tr-disc').dataset.i;
      discomforts[i][f.dataset.d] = f.dataset.d === 'intensity' ? (parseInt(f.value, 10) || 1) : f.value;
    });
    q('disc').addEventListener('change', (ev) => { const f = ev.target.closest('select[data-d]'); if (f) discomforts[+f.closest('.tr-disc').dataset.i].zone = f.value; });
    q('disc').addEventListener('click', (ev) => { const b = ev.target.closest('[data-d-rm]'); if (b) { discomforts.splice(+b.dataset.dRm, 1); paintDisc(); } });
    q('discard').addEventListener('click', async () => {
      if (!(await U.confirmBox('¿Descartar la sesión? No se guarda nada en el historial.', { ok: 'Descartar', danger: true }))) return;
      m.close(); if (cbs.onDiscard) cbs.onDiscard(); toast('success', 'Sesión descartada.');
    });
    const resumeBtn = q('resume');
    if (resumeBtn) resumeBtn.addEventListener('click', () => { m.close(); cbs.onResume(); });
    q('save').addEventListener('click', async () => {
      q('save').disabled = true;
      const payload = { ...d, status: q('status').value, effort: parseInt(q('effort').value, 10) || null, condition, discomforts, note: q('note').value };
      delete payload.canResume; delete payload.reachedEnd;
      const res = await call('recordSession', payload);
      q('save').disabled = false;
      if (!res) return;
      m.close();
      toast('success', res.updated ? 'Sesión actualizada.' : 'Sesión guardada. ¡Bien ahí!');
      if (cbs.onSaved) cbs.onSaved();
    });
  }

  /* ====================================================================== */
  /*  EJERCICIO LIBRE                                                        */
  /* ====================================================================== */

  let free = { sets: [], startedAt: 0, exerciseId: null };
  RENDER.free = () => {
    if (!free.startedAt) free.startedAt = Date.now();
    const ex = byId[free.exerciseId];
    screens.free.innerHTML = head('Ejercicio libre', 'Anotá series sueltas sin rutina', '', 'start') + `
      <div class="tr-panel tr-free">
        <div class="tr-form-row">
          <button class="btn tr-grow tr-pick-btn" type="button" data-act="free-pick">${ex ? `${dot(ex.category)} ${esc(ex.name)}` : `${ic('search')} Elegir ejercicio`}</button>
          <label class="tr-field tr-field-sm"><span>Reps</span><input type="number" min="0" class="tr-num" data-fr="reps" value="${ex && ex.type === 'time' ? '' : 10}"/></label>
          <label class="tr-field tr-field-sm"><span>Segundos</span><input type="number" min="0" class="tr-num" data-fr="time" value="${ex && ex.type === 'time' ? 30 : ''}"/></label>
          <button class="btn primary" type="button" data-act="free-add"${ex ? '' : ' disabled'}>${ic('plus')} Anotar serie</button>
        </div>
        ${free.sets.length ? `<table class="tr-table"><thead><tr><th>#</th><th>Ejercicio</th><th>Reps</th><th>Tiempo</th><th></th></tr></thead><tbody>
          ${free.sets.map((s, i) => `<tr><td>${i + 1}</td><td>${esc((byId[s.exerciseId] || {}).name || s.exerciseId)}</td><td>${s.reps || '—'}</td><td>${s.timeSec ? U.shortSec(s.timeSec) : '—'}</td><td><button class="tr-iconbtn tr-xs" type="button" data-act="free-del" data-i="${i}">${ic('x')}</button></td></tr>`).join('')}</tbody></table>` : '<div class="tr-empty-sm">Sin series anotadas.</div>'}
      </div>
      <div class="tr-actionbar"><button class="btn primary tr-btn-lg" type="button" data-act="free-finish"${free.sets.length ? '' : ' disabled'}>${ic('flag')} Terminar y guardar</button></div>`;
  };
  A['free-pick'] = () => openPicker({ multi: false, title: 'Elegir ejercicio', onPick: (ids) => { free.exerciseId = ids[0]; RENDER.free(); } });
  A['free-add'] = () => {
    const reps = parseInt(screens.free.querySelector('[data-fr="reps"]').value, 10) || 0;
    const timeSec = parseInt(screens.free.querySelector('[data-fr="time"]').value, 10) || 0;
    if (!reps && !timeSec) { toast('error', 'Cargá reps o tiempo.'); return; }
    free.sets.push({ exerciseId: free.exerciseId, reps, timeSec });
    RENDER.free();
  };
  A['free-del'] = (el) => { free.sets.splice(+el.dataset.i, 1); RENDER.free(); };
  A['free-finish'] = () => {
    if (!free.sets.length) return;
    const entries = free.sets.map((s, i) => {
      const ex = byId[s.exerciseId] || {};
      const measure = s.timeSec && !s.reps ? 'time' : 'reps';
      return { blockId: 'free', blockName: 'Libre', modality: 'straight', round: i + 1, exerciseId: s.exerciseId, exerciseName: ex.name, category: ex.category,
        measure, perSide: false, planned: { reps: s.reps || null, timeSec: s.timeSec || null }, actual: { reps: s.reps || null, timeSec: s.timeSec || null }, status: 'done' };
    });
    const agg = {};
    entries.forEach(e => {
      const a = agg[e.exerciseId] || (agg[e.exerciseId] = { exerciseId: e.exerciseId, exerciseName: e.exerciseName, type: e.measure, setsPlanned: 0, setsCompleted: 0, reps: 0, timeSec: 0, bestReps: 0, bestTimeSec: 0, totalReps: 0, totalTimeSec: 0 });
      a.setsPlanned++; a.setsCompleted++;
      a.bestReps = Math.max(a.bestReps, e.actual.reps || 0); a.bestTimeSec = Math.max(a.bestTimeSec, e.actual.timeSec || 0);
      a.totalReps += e.actual.reps || 0; a.totalTimeSec += e.actual.timeSec || 0; a.reps = a.bestReps; a.timeSec = a.bestTimeSec;
    });
    const names = Object.values(agg).map(a => a.exerciseName);
    const now = Date.now();
    openFinishModal({
      clientId: 'free-' + free.startedAt, routineId: null, routineName: names.length === 1 ? names[0] : 'Ejercicio libre', kind: 'free',
      plannedSec: 0, actualSec: Math.round((now - free.startedAt) / 1000), startedAt: free.startedAt, endedAt: now,
      exercisesCompleted: entries.length, exercisesTotal: entries.length, completion: 100, totalReps: entries.reduce((n, e) => n + (e.actual.reps || 0), 0),
      results: Object.values(agg), entries, blockResults: [], status: 'completada'
    }, { onSaved: () => { free = { sets: [], startedAt: 0, exerciseId: null }; go('home'); }, onDiscard: () => { free = { sets: [], startedAt: 0, exerciseId: null }; go('home'); } });
  };

  /* ====================================================================== */
  /*  PLANTILLAS                                                             */
  /* ====================================================================== */

  const tf = { focus: '', level: '', style: '', q: '' };
  const findTpl = (id) => (S.library || []).find(t => t.id === id);
  RENDER.templates = () => {
    const q = E.norm(tf.q);
    const list = (S.library || []).filter(t => (!tf.focus || t.focus === tf.focus) && (!tf.level || t.level === tf.level) && (!tf.style || t.style === tf.style)
      && (!q || E.norm(t.name + ' ' + t.goal + ' ' + t.focus).includes(q)));
    screens.templates.innerHTML = head('Plantillas', `${list.length} de ${(S.library || []).length} plantillas`) + `
      <div class="tr-toolbar">
        <label class="tr-search">${ic('search')}<input type="search" placeholder="Buscar plantilla" value="${esc(tf.q)}" data-in="tf-q"/></label>
        <select data-ch="tf" data-k="focus"><option value="">Todos los focos</option>${S.meta.focusList.map(f => `<option${tf.focus === f ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select>
        <select data-ch="tf" data-k="level"><option value="">Todos los niveles</option>${S.meta.levels.map(l => `<option${tf.level === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <select data-ch="tf" data-k="style"><option value="">Todos los estilos</option>${S.meta.templateStyles.map(s => `<option value="${s.key}"${tf.style === s.key ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}</select>
      </div>
      <div class="tr-rgrid" id="tr-tplgrid">${tplCards(list)}</div>`;
  };
  function tplCards(list) {
    return list.slice(0, 150).map(t => `<article class="tr-rcard tr-tplcard">
      <header><button class="tr-rcard-title" type="button" data-act="tpl-detail" data-id="${esc(t.id)}"><h3>${esc(t.name)}</h3></button>${levelPill(t.level)}</header>
      <div class="tr-rcard-mods">${modChips(t.blocks, 4)}<span class="tr-chip tr-chip-ghost">${esc(t.focus)}</span>${t.styleLabel ? `<span class="tr-chip tr-chip-ghost">${esc(t.styleLabel)}</span>` : ''}</div>
      <p class="tr-rcard-desc">${esc(t.goal)}</p>
      <div class="tr-rcard-stats">${summaryChips(t.summary)}</div>
      <footer><span></span><div class="tr-rcard-actions">
        <button class="tr-iconbtn" type="button" data-act="tpl-edit" data-id="${esc(t.id)}" title="Editar antes de guardar">${ic('edit')}</button>
        <button class="tr-iconbtn" type="button" data-act="tpl-save" data-id="${esc(t.id)}" title="Guardar en mis rutinas">${ic('save')}</button>
        <button class="btn primary" type="button" data-act="tpl-run" data-id="${esc(t.id)}">${ic('play')} Iniciar</button></div></footer></article>`).join('')
      || '<div class="tr-empty">No hay plantillas con esos filtros.</div>';
  }
  IN['tf-q'] = (el) => { tf.q = el.value; const q = E.norm(tf.q); const g = document.getElementById('tr-tplgrid'); if (g) g.innerHTML = tplCards((S.library || []).filter(t => (!tf.focus || t.focus === tf.focus) && (!tf.level || t.level === tf.level) && (!tf.style || t.style === tf.style) && (!q || E.norm(t.name + ' ' + t.goal + ' ' + t.focus).includes(q)))); };
  CH.tf = (el) => { tf[el.dataset.k] = el.value; RENDER.templates(); };
  A['tpl-run'] = (el) => { const t = findTpl(el.dataset.id); if (!t) return; lsSet(KEYS.prestart, { warm: t.warmup, cool: t.cooldown }); prestart(t, { kind: 'template', routineId: null, back: screen }); };
  A['tpl-save'] = async (el) => { const d = await call('createFromTemplate', el.dataset.id); if (d) toast('success', 'Guardada en tus rutinas.'); };
  A['tpl-edit'] = (el) => { const t = findTpl(el.dataset.id); if (t) openBuilder({ id: null, name: t.name, description: t.goal, notes: t.notes, blocks: t.blocks, defaults: {} }); };
  A['tpl-detail'] = (el) => {
    const t = findTpl(el.dataset.id); if (!t) return;
    const alts = Object.keys(t.alternatives || {}).map(id => { const a = t.alternatives[id]; return `<li><b>${esc((byId[id] || {}).name || id)}</b>: ${[a.easier ? `más fácil → ${esc(a.easier)}` : '', a.lowImpact ? `bajo impacto → ${esc(a.lowImpact)}` : ''].filter(Boolean).join(' · ')}</li>`; }).join('');
    const m = U.openModal({
      title: esc(t.name), size: 'lg',
      body: `<p>${esc(t.goal)}</p><div class="tr-sumline">${summaryChips(t.summary)}</div>${t.notes ? `<p class="tr-muted">${esc(t.notes)}</p>` : ''}
        <div class="tr-pv">${routinePreviewHtml(t)}</div>${alts ? `<h4 class="tr-h4">Alternativas</h4><ul class="tr-alts">${alts}</ul>` : ''}`,
      foot: `<div class="modal-actions"><button class="btn" type="button" data-td="edit">${ic('edit')} Editar</button><button class="btn" type="button" data-td="save">${ic('save')} Guardar</button><button class="btn primary" type="button" data-td="run">${ic('play')} Iniciar</button></div>`
    });
    m.el.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-td]'); if (!b) return;
      m.close();
      const fake = { dataset: { id: t.id } };
      ({ run: A['tpl-run'], save: A['tpl-save'], edit: A['tpl-edit'] })[b.dataset.td](fake);
    });
  };

  /* ====================================================================== */
  /*  HISTORIAL                                                              */
  /* ====================================================================== */

  const hf = { status: '', kind: '' };
  const hOpen = {};
  function statusPill(s) { return `<span class="tr-status tr-status-${esc(s)}">${esc((S.meta.statusLabels || {})[s] || s)}</span>`; }
  function sessionItemHtml(s) {
    const kinds = S.meta.sessionKinds || {};
    const open = !!hOpen[s.id];
    const comp = s.completion != null ? s.completion : (s.exercisesTotal ? Math.round((s.exercisesCompleted / s.exercisesTotal) * 100) : null);
    const entries = s.entries || [];
    const detail = open ? (entries.length ? (() => {
      const byBlock = {};
      entries.forEach(e => { (byBlock[e.blockName || '—'] || (byBlock[e.blockName || '—'] = [])).push(e); });
      return Object.keys(byBlock).map(bn => `<div class="tr-hdet-block"><span class="tr-eyebrow">${esc(bn)}</span>${byBlock[bn].map(e => {
        const planned = e.measure === 'time' ? U.shortSec(e.planned.timeSec || 0) : (e.planned.reps != null ? e.planned.reps : 'máx');
        const actual = e.status === 'skipped' ? 'salteado' : (e.measure === 'time' ? U.shortSec(e.actual.timeSec || 0) : (e.actual.reps != null ? e.actual.reps : '—'));
        return `<div class="tr-hdet-row${e.status === 'skipped' ? ' is-skipped' : ''}">${dot(e.category)}<span>${esc(e.exerciseName)}</span><span class="tr-muted">R${e.round}</span><span class="tr-mono">${esc(String(actual))}<small class="tr-muted"> / ${esc(String(planned))}</small></span></div>`;
      }).join('')}</div>`).join('');
    })() : (s.results || []).map(r => `<div class="tr-hdet-row">${dot((byId[r.exerciseId] || {}).category)}<span>${esc(r.exerciseName)}</span><span class="tr-mono">${r.setsCompleted}/${r.setsPlanned} × ${r.type === 'time' ? U.shortSec(r.bestTimeSec || r.timeSec) : (r.bestReps || r.reps) + ' reps'}</span></div>`).join('')
      + ((s.laps || []).length ? `<div class="tr-hdet-row"><span>${s.laps.length} vueltas</span><span class="tr-mono">mejor ${U.clock(Math.min(...s.laps.map(l => l.split)))}</span></div>` : '')) : '';
    return `<div class="tr-hitem">
      <button class="tr-hitem-main" type="button" data-act="h-toggle" data-id="${esc(s.id)}">
        <span class="tr-hitem-time">${U.fmtTime(s.startedAt || s.ts)}</span>
        <span class="tr-hitem-name"><strong>${esc(s.routineName)}</strong><small>${esc(kinds[s.kind] || 'Rutina')} · ${U.secs(s.actualSec)}${comp != null && s.kind !== 'video' && s.kind !== 'stopwatch' ? ` · ${comp}% cumplido` : ''}${s.totalReps ? ` · ${s.totalReps} reps` : ''}${s.effort ? ` · esfuerzo ${s.effort}/10` : ''}</small></span>
        ${statusPill(s.status)}${ic(open ? 'up' : 'down', 'tr-ic-muted')}
      </button>
      ${open ? `<div class="tr-hdet">${detail || '<span class="tr-muted">Sin detalle.</span>'}${s.note ? `<p class="tr-muted">“${esc(s.note)}”</p>` : ''}
        <div class="tr-hdet-actions"><button class="btn mini tr-danger-text" type="button" data-act="h-del" data-id="${esc(s.id)}">${ic('trash')} Borrar sesión</button></div></div>` : ''}
    </div>`;
  }
  RENDER.history = () => {
    const sessions = (S.sessions || []).filter(s => (!hf.status || s.status === hf.status) && (!hf.kind || s.kind === hf.kind));
    const groups = [], by = {};
    sessions.forEach(s => { const d = s.date || ''; if (!by[d]) { by[d] = []; groups.push(d); } by[d].push(s); });
    const st = S.stats || {};
    const sc = (S.analytics || {}).statusCount || {};
    screens.history.innerHTML = head('Historial', `${(S.sessions || []).length} sesiones · racha ${st.streak || 0} día(s)`,
      (S.sessions || []).length ? `<button class="btn tr-danger-text" type="button" data-act="h-clear">${ic('trash')} Vaciar</button>` : '') + `
      <div class="tr-toolbar">
        <div class="tr-seg">${[['', 'Todas'], ['completada', `Completadas ${sc.completada || 0}`], ['incompleta', `Parciales ${sc.incompleta || 0}`], ['iniciada', `Iniciadas ${sc.iniciada || 0}`], ['cancelada', 'Canceladas']].map(([k, l]) => `<button type="button" class="${hf.status === k ? 'is-on' : ''}" data-act="hf-status" data-v="${k}">${l}</button>`).join('')}</div>
        <select data-ch="hf-kind"><option value="">Todos los tipos</option>${Object.keys(S.meta.sessionKinds).map(k => `<option value="${k}"${hf.kind === k ? ' selected' : ''}>${esc(S.meta.sessionKinds[k])}</option>`).join('')}</select>
      </div>
      <div class="tr-hist">${groups.map(d => `<section class="tr-hgroup"><h3 class="tr-hdate">${esc(U.cap(U.fmtDate(d)))}</h3>${by[d].map(sessionItemHtml).join('')}</section>`).join('') || '<div class="tr-empty">Sin sesiones registradas.</div>'}</div>`;
  };
  A['hf-status'] = (el) => { hf.status = el.dataset.v; RENDER.history(); };
  CH['hf-kind'] = (el) => { hf.kind = el.value; RENDER.history(); };
  A['h-toggle'] = (el) => { hOpen[el.dataset.id] = !hOpen[el.dataset.id]; if (screen === 'history') RENDER.history(); else { const m = U.topModal(); if (m && m.refresh) m.refresh(); } };
  A['h-del'] = async (el) => {
    if (!(await U.confirmBox('¿Borrar esta sesión del historial?', { ok: 'Borrar', danger: true }))) return;
    if (await call('removeSession', el.dataset.id)) { const m = U.topModal(); if (m && m.refresh) m.refresh(); rerender(); }
  };
  A['h-clear'] = async () => {
    if (!(await U.confirmBox('¿Vaciar <b>todo</b> el historial de entrenamientos? No se puede deshacer.', { ok: 'Vaciar', danger: true }))) return;
    if (await call('clearSessions')) RENDER.history();
  };

  /* ====================================================================== */
  /*  CALENDARIO                                                             */
  /* ====================================================================== */

  let calY = null, calM = null;
  RENDER.calendar = () => {
    if (calY == null) { const n = new Date(); calY = n.getFullYear(); calM = n.getMonth(); }
    const cal = S.calendar || {};
    const label = U.cap(new Date(calY, calM, 1).toLocaleDateString('es-UY', { month: 'long', year: 'numeric' }));
    const first = new Date(calY, calM, 1);
    const startDow = (first.getDay() + 6) % 7;
    const days = new Date(calY, calM + 1, 0).getDate();
    const today = U.isoDate(new Date());
    let cells = '';
    for (let i = 0; i < startDow; i++) cells += '<div class="tr-cal-cell is-empty"></div>';
    let monthCount = 0, monthDays = 0;
    for (let d = 1; d <= days; d++) {
      const iso = `${calY}-${U.pad2(calM + 1)}-${U.pad2(d)}`;
      const info = cal[iso];
      let cls = '';
      if (info) { monthCount += info.total; monthDays++; cls = info.completed ? ' is-done' : (info.partial ? ' is-partial' : ' is-cancel'); }
      cells += `<button type="button" class="tr-cal-cell${cls}${iso === today ? ' is-today' : ''}" data-act="cal-day" data-d="${iso}"><span>${d}</span>${info ? `<i>${info.total}</i>` : ''}</button>`;
    }
    screens.calendar.innerHTML = head('Calendario', `${monthDays} día(s) entrenados · ${monthCount} sesión(es) en el mes`) + `
      <div class="tr-panel tr-cal">
        <header class="tr-cal-head"><button class="tr-iconbtn" type="button" data-act="cal-nav" data-d="-1">${ic('left')}</button><h3>${esc(label)}</h3><button class="tr-iconbtn" type="button" data-act="cal-nav" data-d="1">${ic('right')}</button></header>
        <div class="tr-cal-dow">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(x => `<span>${x}</span>`).join('')}</div>
        <div class="tr-cal-grid">${cells}</div>
        <div class="tr-legend"><span><i class="tr-lg is-done"></i>Completada</span><span><i class="tr-lg is-partial"></i>Parcial / iniciada</span><span><i class="tr-lg is-cancel"></i>Cancelada</span></div>
      </div>`;
  };
  A['cal-nav'] = (el) => { calM += +el.dataset.d; if (calM < 0) { calM = 11; calY--; } if (calM > 11) { calM = 0; calY++; } RENDER.calendar(); };
  A['cal-day'] = (el) => {
    const date = el.dataset.d;
    const body = () => {
      const list = (S.sessions || []).filter(s => s.date === date).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
      return list.length ? `<div class="tr-hist">${list.map(sessionItemHtml).join('')}</div>` : '<div class="tr-empty-sm">Sin sesiones este día.</div>';
    };
    const m = U.openModal({ title: esc(U.cap(U.fmtDate(date))), size: 'md', body: body() });
    m.refresh = () => { m.setBody(body()); if (screen === 'calendar') RENDER.calendar(); };
  };

  /* ====================================================================== */
  /*  ESTADISTICAS                                                           */
  /* ====================================================================== */

  let statMetric = 'sessions';
  let statEx = null;
  RENDER.stats = () => {
    const an = S.analytics || {};
    const st = S.stats || {};
    const metricFmt = { sessions: (v) => v, minutes: (v) => v, reps: (v) => v };
    const weeks = (an.weeks || []).map((w, i, a) => ({ label: w.label, value: w[statMetric], active: i === a.length - 1 }));
    const months = (an.months || []).map((w, i, a) => ({ label: w.label, value: w[statMetric], active: i === a.length - 1 }));
    const cats = (an.categories || []);
    const catTotal = cats.reduce((n, c) => n + c.sets, 0);
    const exList = (an.exercises || []);
    if (!statEx && exList.length) statEx = exList[0].exerciseId || exList[0].name;
    const sel = exList.find(e => (e.exerciseId || e.name) === statEx);
    const sc = an.statusCount || {};
    const dowLabels = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
    const recs = an.records || {};
    screens.stats.innerHTML = head('Estadísticas', 'Solo cuenta lo que realmente hiciste') + `
      <div class="tr-kpis">
        <div class="tr-kpi"><b>${st.sessionsThisWeek || 0}</b><span>sesiones esta semana</span></div>
        <div class="tr-kpi"><b>${an.frequencyPerWeek != null ? an.frequencyPerWeek : '—'}</b><span>por semana (prom. 8 sem)</span></div>
        <div class="tr-kpi"><b>${an.avgCompletion != null ? an.avgCompletion + '%' : '—'}</b><span>cumplimiento promedio</span></div>
        <div class="tr-kpi"><b>${st.streak || 0}</b><span>días de racha</span></div>
        <div class="tr-kpi"><b>${an.restShare != null ? an.restShare + '%' : '—'}</b><span>del tiempo en descanso</span></div>
        <div class="tr-kpi"><b>${(sc.completada || 0)}<small>/${(sc.incompleta || 0)}/${(sc.iniciada || 0)}</small></b><span>completas / parciales / iniciadas</span></div>
      </div>
      <div class="tr-stats-grid">
        <section class="tr-panel tr-span2">
          <header class="tr-panel-head"><h3>Evolución</h3><div class="tr-seg">${[['sessions', 'Sesiones'], ['minutes', 'Minutos'], ['reps', 'Repeticiones']].map(([k, l]) => `<button type="button" class="${statMetric === k ? 'is-on' : ''}" data-act="st-metric" data-m="${k}">${l}</button>`).join('')}</div></header>
          <div class="tr-two"><div><span class="tr-eyebrow">Semanal (12 semanas)</span>${U.bars(weeks, { fmt: metricFmt[statMetric] })}</div>
            <div><span class="tr-eyebrow">Mensual (12 meses)</span>${U.bars(months)}</div></div>
        </section>
        <section class="tr-panel">
          <header class="tr-panel-head"><h3>Distribución por patrón</h3></header>
          ${U.stack100(cats.map(c => ({ key: c.key, label: c.label, value: c.sets })))}
          <table class="tr-table tr-table-sm"><thead><tr><th>Categoría</th><th>Series</th><th>Reps</th><th>Tiempo</th><th>%</th></tr></thead><tbody>
            ${cats.map(c => `<tr><td>${dot(c.key)} ${esc(c.label)}</td><td>${c.sets}</td><td>${c.reps}</td><td>${c.timeSec ? U.durLabel(c.timeSec) : '—'}</td><td>${catTotal ? Math.round((c.sets / catTotal) * 100) : 0}%</td></tr>`).join('')}</tbody></table>
        </section>
        <section class="tr-panel">
          <header class="tr-panel-head"><h3>Frecuencia por día</h3></header>
          ${U.bars((an.dayOfWeek || []).map((v, i) => ({ label: dowLabels[i], value: v })))}
          <dl class="tr-kv tr-kv-col">
            <div><dt>Sesión con más reps</dt><dd>${recs.bestSessionReps ? `${recs.bestSessionReps.value} · ${esc(recs.bestSessionReps.name)} (${esc(U.fmtDate(recs.bestSessionReps.date, { day: 'numeric', month: 'short' }))})` : '—'}</dd></div>
            <div><dt>Sesión más larga</dt><dd>${recs.longestSession ? `${U.secs(recs.longestSession.value)} · ${esc(recs.longestSession.name)}` : '—'}</dd></div>
          </dl>
        </section>
        <section class="tr-panel tr-span2">
          <header class="tr-panel-head"><h3>Récords y evolución por ejercicio</h3>
            <select data-ch="st-ex">${exList.map(e => `<option value="${esc(e.exerciseId || e.name)}"${(e.exerciseId || e.name) === statEx ? ' selected' : ''}>${esc(e.name)}</option>`).join('')}</select></header>
          ${sel ? `<div class="tr-exstat">
              <div class="tr-exstat-kpis">
                <div><b>${sel.measure === 'time' ? U.shortSec(sel.bestTimeSec) : sel.bestReps}</b><span>${sel.measure === 'time' ? 'mejor tiempo' : 'mejor serie (reps)'}</span><small class="tr-muted">${esc(U.fmtDate(sel.measure === 'time' ? sel.bestTimeDate : sel.bestRepsDate, { day: 'numeric', month: 'short' }) || '')}</small></div>
                <div><b>${sel.measure === 'time' ? U.durLabel(sel.timeSec) : sel.reps}</b><span>${sel.measure === 'time' ? 'tiempo total' : 'reps totales'}</span></div>
                <div><b>${sel.sets}</b><span>series hechas</span></div>
                <div><b>${sel.sessions}</b><span>sesiones</span></div>
              </div>
              <div class="tr-exstat-chart"><span class="tr-eyebrow">${sel.measure === 'time' ? 'Tiempo' : 'Repeticiones'} por sesión</span>${U.spark(sel.history.map(h => sel.measure === 'time' ? h.timeSec : h.reps), { w: 420, h: 80 })}
                <span class="tr-eyebrow">Mejor serie por sesión</span>${U.spark(sel.history.map(h => h.best), { w: 420, h: 50 })}</div>
            </div>` : '<div class="tr-empty-sm">Registrá sesiones para ver tu evolución.</div>'}
          <table class="tr-table tr-table-sm tr-records"><thead><tr><th>Ejercicio</th><th>Mejor</th><th>Total</th><th>Series</th><th>Última vez</th></tr></thead><tbody>
            ${exList.slice(0, 25).map(e => `<tr data-act="st-pick" data-id="${esc(e.exerciseId || e.name)}" class="tr-clickrow"><td>${dot(e.category)} ${esc(e.name)}</td><td>${e.measure === 'time' ? U.shortSec(e.bestTimeSec) : e.bestReps + ' reps'}</td><td>${e.measure === 'time' ? U.durLabel(e.timeSec) : e.reps}</td><td>${e.sets}</td><td>${U.timeAgo(e.lastAt)}</td></tr>`).join('')}</tbody></table>
        </section>
      </div>`;
  };
  A['st-metric'] = (el) => { statMetric = el.dataset.m; RENDER.stats(); };
  CH['st-ex'] = (el) => { statEx = el.value; RENDER.stats(); };
  A['st-pick'] = (el) => { statEx = el.dataset.id; RENDER.stats(); };

  /* ====================================================================== */
  /*  PLAN SEMANAL                                                           */
  /* ====================================================================== */

  RENDER.plan = () => {
    const plan = S.weeklyPlan;
    const opts = (sel) => (S.routines || []).filter(r => !r.archived || r.id === sel).map(r => `<option value="${esc(r.id)}"${r.id === sel ? ' selected' : ''}>${esc(r.name)}</option>`).join('');
    screens.plan.innerHTML = head('Plan semanal', plan ? 'Asigná una rutina a cada día' : 'Generá una semana base y ajustala',
      `<button class="btn" type="button" data-act="plan-gen">${ic('reset')} ${plan ? 'Regenerar' : 'Generar plan'}</button>${plan ? `<button class="btn tr-danger-text" type="button" data-act="plan-del">${ic('trash')} Quitar</button>` : ''}`) +
      (plan ? `<div class="tr-plan">${plan.days.map((d, i) => `<div class="tr-panel tr-plan-day${d.rest ? ' is-rest' : ''}">
          <header><strong>${esc(d.day)}</strong><span class="tr-muted">${esc(d.focus)}</span></header>
          <div class="tr-plan-body">${d.routineId ? `<b>${esc(d.routineName)}</b><span class="tr-muted">~${d.estimatedMin} min</span>` : '<span class="tr-muted">Descanso / liviano</span>'}</div>
          <select data-ch="plan-day" data-i="${i}"><option value="">— Descanso —</option>${opts(d.routineId)}</select>
          ${d.routineId ? `<div class="tr-row-gap"><button class="btn mini primary" type="button" data-act="start-routine" data-id="${esc(d.routineId)}">${ic('play')} Iniciar</button><button class="btn mini" type="button" data-act="r-edit" data-id="${esc(d.routineId)}">${ic('edit')} Editar</button></div>` : ''}
        </div>`).join('')}</div>`
        : `<div class="tr-empty">Un plan base de 5 días (empuje, piernas, tirón, movilidad, full body) que podés editar día por día.</div>`);
  };
  A['plan-gen'] = async () => {
    if (S.weeklyPlan && !(await U.confirmBox('Regenerar reemplaza las rutinas creadas por el plan anterior.', { ok: 'Regenerar' }))) return;
    if (await call('generateWeeklyPlan')) { RENDER.plan(); toast('success', 'Plan semanal generado.'); }
  };
  A['plan-del'] = async () => { if (await U.confirmBox('¿Quitar el plan semanal? Las rutinas quedan en "Mis rutinas".', { ok: 'Quitar' })) { if (await call('removeWeeklyPlan')) RENDER.plan(); } };
  CH['plan-day'] = async (el) => { if (await call('setWeeklyPlanDay', +el.dataset.i, el.value || null)) RENDER.plan(); };

  /* ====================================================================== */
  /*  RUTINAS EN VIDEO                                                       */
  /* ====================================================================== */

  let vidEdit = null;
  RENDER.videos = () => {
    const v = vidEdit ? (S.videoRoutines || []).find(x => x.id === vidEdit) : null;
    screens.videos.innerHTML = head('Rutinas en video', 'Seguí un video y registralo con un click', '', 'start') + `
      <form class="tr-panel tr-form-row tr-vidform" data-vidform="1">
        <label class="tr-field tr-grow"><span>Título</span><input type="text" maxlength="120" required value="${esc(v ? v.title : '')}" data-v="title"/></label>
        <label class="tr-field tr-grow"><span>Link</span><input type="url" maxlength="400" required placeholder="https://youtube.com/…" value="${esc(v ? v.url : '')}" data-v="url"/></label>
        <label class="tr-field tr-grow"><span>Nota</span><input type="text" maxlength="200" value="${esc(v ? v.note : '')}" data-v="note"/></label>
        <button class="btn primary" type="submit">${v ? 'Guardar cambios' : ic('plus') + ' Agregar'}</button>${v ? '<button class="btn" type="button" data-act="vid-cancel">Cancelar</button>' : ''}
      </form>
      <div class="tr-list">${(S.videoRoutines || []).map(x => `<div class="tr-rrow tr-vidrow">
        <div class="tr-rrow-main"><span class="tr-rrow-name">${esc(x.title)}</span><span class="tr-rrow-meta">${x.timesDone ? `${x.timesDone}× · ${U.timeAgo(x.lastDoneAt)}` : 'sin hacer'}${x.note ? ' · ' + esc(x.note) : ''}</span></div>
        <button class="btn" type="button" data-act="vid-open" data-id="${esc(x.id)}">${ic('external')} Ver</button>
        <button class="btn primary" type="button" data-act="vid-done" data-id="${esc(x.id)}">${ic('check')} La hice</button>
        <button class="tr-iconbtn" type="button" data-act="vid-edit" data-id="${esc(x.id)}">${ic('edit')}</button>
        <button class="tr-iconbtn tr-danger" type="button" data-act="vid-del" data-id="${esc(x.id)}">${ic('trash')}</button></div>`).join('') || '<div class="tr-empty-sm">Guardá links a rutinas que te gusten.</div>'}</div>`;
  };
  root.addEventListener('submit', async (ev) => {
    const f = ev.target.closest('[data-vidform]'); if (!f) return;
    ev.preventDefault();
    const g = (k) => f.querySelector(`[data-v="${k}"]`).value;
    if (await call('saveVideoRoutine', { id: vidEdit || undefined, title: g('title'), url: g('url'), note: g('note') })) { vidEdit = null; RENDER.videos(); toast('success', 'Guardada.'); }
  });
  A['vid-cancel'] = () => { vidEdit = null; RENDER.videos(); };
  A['vid-edit'] = (el) => { vidEdit = el.dataset.id; RENDER.videos(); };
  A['vid-open'] = (el) => { const v = (S.videoRoutines || []).find(x => x.id === el.dataset.id); if (v && window.api.openExternal) window.api.openExternal(v.url); };
  A['vid-done'] = async (el) => { if (await call('markVideoRoutineDone', el.dataset.id)) { RENDER.videos(); toast('success', '¡Registrada! Suma a tu racha e historial.'); } };
  A['vid-del'] = async (el) => {
    const v = (S.videoRoutines || []).find(x => x.id === el.dataset.id);
    if (!(await U.confirmBox(`¿Eliminar <b>${esc(v.title)}</b>? Las sesiones registradas se conservan.`, { ok: 'Eliminar', danger: true }))) return;
    if (await call('removeVideoRoutine', el.dataset.id)) RENDER.videos();
  };

  /* ====================================================================== */
  /*  Lazy load                                                              */
  /* ====================================================================== */

  document.addEventListener('view:change', (ev) => {
    const view = ev.detail && ev.detail.view;
    if (view === 'calistenia') {
      if (!loaded) ensureLoaded();
      else if (screen === 'home') RENDER.home();
    }
    // La sesion y el cronometro siguen corriendo al cambiar de seccion: el
    // tiempo se calcula con marcas de tiempo, no se pierde nada.
  });
})();
