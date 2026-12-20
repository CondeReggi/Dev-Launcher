'use strict';

/**
 * Utilidades de UI del modulo Entrenamiento (window.__caliUi): iconos Lucide
 * inline (ISC; se ven igual en los tres temas y no dependen de la fuente de
 * iconos), formato de tiempos, modales apilables y graficos sin dependencias
 * (barras con divs, anillo y sparkline en SVG inline; la CSP permite estilos
 * inline pero no scripts).
 */
(function () {
  const ICONS = {
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
    timer: '<line x1="10" x2="14" y1="2" y2="2"/><line x1="12" x2="15" y1="14" y2="11"/><circle cx="12" cy="14" r="8"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    up: '<path d="m18 15-6-6-6 6"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
    grip: '<circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/>',
    skip: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
    prev: '<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/>',
    undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>',
    reset: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
    minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    mute: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
    dumbbell: '<path d="M14.4 14.4 9.6 9.6"/><path d="M18.657 21.485a2 2 0 1 1-2.829-2.828l-1.767 1.768a2 2 0 1 1-2.829-2.829l6.364-6.364a2 2 0 1 1 2.829 2.829l-1.768 1.767a2 2 0 1 1 2.828 2.829z"/><path d="m21.5 21.5-1.4-1.4"/><path d="M3.9 3.9 2.5 2.5"/><path d="M6.404 12.768a2 2 0 1 1-2.829-2.829l1.768-1.767a2 2 0 1 1-2.828-2.829l2.828-2.828a2 2 0 1 1 2.829 2.828l1.767-1.768a2 2 0 1 1 2.829 2.829z"/>',
    list: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
    layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
    chart: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    plan: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>',
    video: '<path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2" ry="2"/>',
    sliders: '<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/>',
    trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
    save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>'
  };

  function ic(name, cls) {
    const body = ICONS[name] || ICONS.info;
    return `<svg class="tr-ic${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  /** ms -> "mm:ss" o "h:mm:ss" (sin limite de horas). */
  function clock(ms, opts) {
    const neg = ms < 0;
    let t = Math.max(0, Math.abs(ms));
    t = opts && opts.ceil ? Math.ceil(t / 1000) : Math.floor(t / 1000);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const out = h ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
    return neg ? '-' + out : out;
  }
  /** cronometro con centesimas: { main:"mm:ss", cs:".cc" } */
  function clockCs(ms) {
    const t = Math.max(0, ms);
    return { main: clock(t), cs: '.' + pad2(Math.floor((t % 1000) / 10)) };
  }
  const secs = (s) => clock((Number(s) || 0) * 1000);
  function durLabel(sec) {
    sec = Math.round(Number(sec) || 0);
    if (sec < 60) return sec + ' s';
    const m = Math.round(sec / 60);
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h ' + (m % 60 ? pad2(m % 60) : '');
  }
  function shortSec(sec) {
    sec = Math.round(Number(sec) || 0);
    if (sec < 60) return sec + ' s';
    if (sec % 60 === 0) return (sec / 60) + ' min';
    return Math.floor(sec / 60) + ':' + pad2(sec % 60);
  }
  function timeAgo(ts) {
    if (!ts) return 'nunca';
    const days = Math.floor((Date.now() - ts) / 86400000);
    if (days <= 0) return 'hoy';
    if (days === 1) return 'ayer';
    if (days < 7) return `hace ${days} dias`;
    if (days < 30) return `hace ${Math.floor(days / 7)} sem`;
    if (days < 365) return `hace ${Math.floor(days / 30)} meses`;
    return `hace ${Math.floor(days / 365)} años`;
  }
  function isoDate(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function fmtDate(iso, opts) {
    if (!iso) return '';
    const d = new Date(iso + 'T00:00:00');
    return isNaN(d) ? iso : d.toLocaleDateString('es-UY', opts || { weekday: 'long', day: 'numeric', month: 'long' });
  }
  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return isNaN(d) ? '' : d.toLocaleTimeString('es-UY', { hour: '2-digit', minute: '2-digit' });
  }
  const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  const num = (v, def) => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(n) ? n : def; };
  const int = (v, def) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : def; };

  /* ---------- Modales apilables ---------- */
  let host = null;
  const stack = [];
  function setHost(el) { host = el; }

  /**
   * openModal({ title, body, foot, size:'sm'|'md'|'lg'|'xl', cls, onClose, dismiss })
   * Devuelve { el, body, close, setBody }. Cerrar con Escape/backdrop si dismiss !== false.
   */
  function openModal(o) {
    const el = document.createElement('div');
    el.className = 'modal tr-modal' + (o.cls ? ' ' + o.cls : '');
    el.innerHTML = `
      <div class="modal-backdrop" data-modal-dismiss="1"></div>
      <div class="modal-dialog tr-modal-dialog tr-modal-${o.size || 'md'}" role="dialog" aria-modal="true">
        <header class="modal-head tr-modal-head"><h3>${o.title || ''}</h3>
          <button class="tr-iconbtn" type="button" data-modal-close="1" title="Cerrar">${ic('x')}</button></header>
        <div class="modal-body tr-modal-body"></div>
        ${o.foot != null ? '<footer class="modal-foot tr-modal-foot"></footer>' : ''}
      </div>`;
    const bodyEl = el.querySelector('.tr-modal-body');
    bodyEl.innerHTML = o.body || '';
    if (o.foot != null) el.querySelector('.tr-modal-foot').innerHTML = o.foot;
    (host || document.body).appendChild(el);
    const api = {
      el, body: bodyEl, closed: false,
      close(reason) {
        if (api.closed) return;
        api.closed = true;
        el.remove();
        const i = stack.indexOf(api); if (i >= 0) stack.splice(i, 1);
        if (o.onClose) o.onClose(reason);
      },
      setBody(html) { bodyEl.innerHTML = html; },
      setFoot(html) { const f = el.querySelector('.tr-modal-foot'); if (f) f.innerHTML = html; }
    };
    el.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-modal-close]')) api.close('x');
      else if (ev.target.matches('[data-modal-dismiss]') && o.dismiss !== false) api.close('backdrop');
    });
    stack.push(api);
    const first = el.querySelector('[autofocus]');
    if (first) setTimeout(() => first.focus(), 30);
    return api;
  }
  function topModal() { return stack[stack.length - 1] || null; }
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const m = topModal();
    if (m) { ev.stopPropagation(); m.close('esc'); }
  }, true);

  /** Confirmacion con estilo de la app. Devuelve Promise<boolean>. */
  function confirmBox(message, opts) {
    opts = opts || {};
    return new Promise(resolve => {
      let answered = false;
      const m = openModal({
        title: opts.title || 'Confirmar', size: 'sm',
        body: `<p class="tr-confirm-msg">${message}</p>`,
        foot: `<div class="modal-actions"><button class="btn" type="button" data-modal-close="1">${esc(opts.cancel || 'Cancelar')}</button>
          <button class="btn ${opts.danger ? 'danger' : 'primary'}" type="button" data-confirm-ok="1">${esc(opts.ok || 'Aceptar')}</button></div>`,
        onClose: () => { if (!answered) resolve(false); }
      });
      m.el.querySelector('[data-confirm-ok]').addEventListener('click', () => { answered = true; m.close('ok'); resolve(true); });
    });
  }

  /** Eleccion entre varias acciones. options: [{ key, label, kind }]. Promise<key|null>. */
  function chooseBox(message, options, opts) {
    opts = opts || {};
    return new Promise(resolve => {
      let answered = false;
      const m = openModal({
        title: opts.title || 'Elegir', size: 'sm',
        body: `<p class="tr-confirm-msg">${message}</p>`,
        foot: `<div class="modal-actions tr-choose">${options.map(o => `<button class="btn ${o.kind || ''}" type="button" data-choose="${esc(o.key)}">${esc(o.label)}</button>`).join('')}</div>`,
        onClose: () => { if (!answered) resolve(null); }
      });
      m.el.querySelectorAll('[data-choose]').forEach(b => b.addEventListener('click', () => { answered = true; m.close('ok'); resolve(b.dataset.choose); }));
    });
  }

  /* ---------- Graficos ---------- */

  /** Barras verticales. items: [{ label, value, hint, active }] */
  function bars(items, opts) {
    opts = opts || {};
    const max = Math.max(1, ...items.map(i => i.value || 0));
    return `<div class="tr-bars${opts.cls ? ' ' + opts.cls : ''}">` + items.map(i => {
      const h = i.value ? Math.max(4, Math.round((i.value / max) * 100)) : 0;
      return `<div class="tr-bar${i.active ? ' is-active' : ''}" title="${esc(i.hint || (i.label + ': ' + (i.value || 0)))}">
        <span class="tr-bar-val">${i.value ? esc(opts.fmt ? opts.fmt(i.value) : i.value) : ''}</span>
        <div class="tr-bar-track"><div class="tr-bar-fill" style="height:${h}%"></div></div>
        <span class="tr-bar-lbl">${esc(i.label)}</span></div>`;
    }).join('') + '</div>';
  }

  /** Anillo de progreso (0..1). */
  function ring(frac, center, sub, size) {
    size = size || 96;
    const r = 42, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, frac || 0));
    return `<svg class="tr-ring" viewBox="0 0 100 100" width="${size}" height="${size}">
      <circle cx="50" cy="50" r="${r}" class="tr-ring-bg"/>
      <circle cx="50" cy="50" r="${r}" class="tr-ring-fg" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - f)).toFixed(1)}" transform="rotate(-90 50 50)"/>
      <text x="50" y="${sub ? 49 : 56}" class="tr-ring-txt">${esc(center)}</text>
      ${sub ? `<text x="50" y="66" class="tr-ring-sub">${esc(sub)}</text>` : ''}</svg>`;
  }

  /** Sparkline de una serie de numeros. */
  function spark(values, opts) {
    opts = opts || {};
    const w = opts.w || 160, h = opts.h || 40, pad = 3;
    const vals = values.filter(v => Number.isFinite(v));
    if (vals.length < 2) return `<svg class="tr-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"></svg>`;
    const max = Math.max(...vals), min = Math.min(...vals);
    const span = max - min || 1;
    const pts = vals.map((v, i) => [pad + (i / (vals.length - 1)) * (w - pad * 2), h - pad - ((v - min) / span) * (h - pad * 2)]);
    const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
    const last = pts[pts.length - 1];
    return `<svg class="tr-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="none">
      <path d="${d}" class="tr-spark-line"/><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.5" class="tr-spark-dot"/></svg>`;
  }

  /** Barra apilada horizontal. parts: [{ key, label, value, color }] */
  function stack100(parts) {
    const total = parts.reduce((n, p) => n + (p.value || 0), 0);
    if (!total) return '<div class="tr-stack tr-stack-empty"></div>';
    return '<div class="tr-stack">' + parts.filter(p => p.value).map(p =>
      `<span class="tr-stack-seg tr-cat-bg-${esc(p.key)}" style="width:${((p.value / total) * 100).toFixed(2)}%" title="${esc(p.label)}: ${Math.round((p.value / total) * 100)}%"></span>`).join('') + '</div>';
  }

  window.__caliUi = {
    ic, esc, clock, clockCs, secs, durLabel, shortSec, timeAgo, isoDate, fmtDate, fmtTime, cap, num, int, pad2,
    setHost, openModal, topModal, confirmBox, chooseBox,
    bars, ring, spark, stack100
  };
})();
