'use strict';

/**
 * Parte de la piel visual que CSS solo no puede resolver. No tiene logica de
 * negocio ni llama a window.api:
 *  - Consolas: separa el timestamp del nivel y resalta URLs y puertos en cada
 *    `.log-line`. El texto no cambia (textContent queda identico, se copia igual).
 *  - Tooltips: muestra el `title` nativo con la estetica de la app.
 */
(function () {
  /* ---------- Consolas ---------- */

  const TAG_RE = /^(\[[^\]]+\])(\s.*)$/;
  const LINK_RE = /(https?:\/\/[^\s"'<>]+)|((?:\bpuerto |\bport |localhost:|127\.0\.0\.1:)\d{2,5}\b)/gi;

  function span(cls, text) {
    const s = document.createElement('span');
    s.className = cls;
    s.textContent = text;
    return s;
  }

  function decorateLine(line) {
    const tag = line.querySelector('.log-tag');
    const m = tag && !tag.firstElementChild && TAG_RE.exec(tag.textContent);
    if (m) tag.replaceChildren(span('log-time', m[1]), m[2]);

    const msg = line.querySelector('.log-msg');
    if (!msg || msg.firstElementChild) return;
    const text = msg.textContent;
    const parts = [];
    let last = 0;
    for (const hit of text.matchAll(LINK_RE)) {
      parts.push(text.slice(last, hit.index), span(hit[1] ? 'log-url' : 'log-port', hit[0]));
      last = hit.index + hit[0].length;
    }
    if (parts.length) msg.replaceChildren(...parts, text.slice(last));
  }

  const logObserver = new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType === 1 && n.classList.contains('log-line')) decorateLine(n);
      }
    }
  });
  // Solo hijos directos de cada consola: el resto del DOM no paga nada.
  const watchLog = (el) => { if (el) logObserver.observe(el, { childList: true }); };
  document.querySelectorAll('.dt-log').forEach(watchLog);

  /* ---------- Tooltips ---------- */

  const tip = document.createElement('div');
  tip.className = 'cc-tooltip';
  tip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tip);

  let owner = null;
  let saved = '';
  let timer = null;

  function hide() {
    clearTimeout(timer);
    tip.classList.remove('show');
    // Si la vista cambio el title durante el hover, gana el nuevo.
    if (owner && !owner.hasAttribute('title')) owner.setAttribute('title', saved);
    owner = null;
  }

  function place(el) {
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const x = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    const below = r.bottom + 8;
    const y = below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 8) : below;
    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
  }

  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[title]');
    if (!el && owner && owner.contains(e.target)) return; // sigue dentro del mismo
    if (el && el === owner) return;
    hide();
    if (!el || !el.title) return;
    if (document.documentElement.dataset.theme === 'classic') return; // ahi va el tooltip nativo
    owner = el;
    saved = el.title;
    el.removeAttribute('title'); // evita el tooltip nativo mientras dura el hover
    timer = setTimeout(() => {
      if (!owner || !owner.isConnected) { hide(); return; }
      tip.style.left = '0px'; // medir sin que el borde derecho lo comprima
      tip.textContent = owner.title || saved;
      place(owner);
      tip.classList.add('show');
    }, 400);
  });
  document.documentElement.addEventListener('mouseleave', hide);
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);

  /* ---------- Animaciones ambientales: en pausa sin foco (tema Wild West) ---------- */

  const root = document.documentElement;
  window.addEventListener('blur', () => { root.dataset.idle = ''; });
  window.addEventListener('focus', () => { delete root.dataset.idle; });

  window.__skin = { watchLog };
})();
