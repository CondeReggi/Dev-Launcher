'use strict';

(function () {
  /* ---------- DOM refs ---------- */

  const $section = document.getElementById('view-diskClean');
  if (!$section) return;

  const $loading  = document.getElementById('dc-loading');
  const $body     = document.getElementById('dc-body');
  const $root     = document.getElementById('dc-root');
  const $pick     = document.getElementById('dc-pick');
  const $minMb    = document.getElementById('dc-min-mb');
  const $age      = document.getElementById('dc-age');
  const $scan     = document.getElementById('dc-scan');
  const $cancel   = document.getElementById('dc-cancel');

  const $progress       = document.getElementById('dc-progress');
  const $progressFill   = document.getElementById('dc-progress-fill');
  const $progressPct    = document.getElementById('dc-progress-pct');
  const $progressCounts = document.getElementById('dc-progress-counts');
  const $progressDir    = document.getElementById('dc-progress-dir');

  const $status  = document.getElementById('dc-status');
  const $empty   = document.getElementById('dc-empty');
  const $content = document.getElementById('dc-content');

  const $kpiFree       = document.getElementById('dc-kpi-free');
  const $kpiFreeSub    = document.getElementById('dc-kpi-free-sub');
  const $kpiScanned    = document.getElementById('dc-kpi-scanned');
  const $kpiScannedSub = document.getElementById('dc-kpi-scanned-sub');
  const $kpiJunk       = document.getElementById('dc-kpi-junk');
  const $kpiJunkSub    = document.getElementById('dc-kpi-junk-sub');
  const $kpiFreed      = document.getElementById('dc-kpi-freed');

  const $tabs   = Array.from($section.querySelectorAll('.dc-tab'));
  const $panels = Array.from($section.querySelectorAll('.dc-tab-panel'));

  const $selbar    = document.getElementById('dc-selbar');
  const $selInfo   = document.getElementById('dc-sel-info');
  const $selTrash  = document.getElementById('dc-sel-trash');
  const $selClear  = document.getElementById('dc-sel-clear');

  const $junkFilters = document.getElementById('dc-junk-filters');
  const $junkList    = document.getElementById('dc-junk-list');
  const $oldTbody    = document.getElementById('dc-old-tbody');
  const $oldAll      = document.getElementById('dc-old-all');
  const $oldMb       = document.getElementById('dc-old-mb');
  const $oldMonths   = document.getElementById('dc-old-months');
  const $breadcrumb  = document.getElementById('dc-breadcrumb');
  const $tree        = document.getElementById('dc-tree');
  const $topTbody    = document.getElementById('dc-top-tbody');
  const $historyTbody = document.getElementById('dc-history-tbody');
  const $historyClear = document.getElementById('dc-history-clear');
  const $exclForm    = document.getElementById('dc-excl-form');
  const $exclInput   = document.getElementById('dc-excl-input');
  const $exclList    = document.getElementById('dc-excl-list');
  const $kpis        = document.getElementById('dc-kpis');
  const $commonCards = document.getElementById('dc-common-cards');
  const $browse      = document.getElementById('dc-browse');
  const $browseCrumbs = document.getElementById('dc-browse-crumbs');
  const $browseTotal = document.getElementById('dc-browse-total');
  const $browseRefresh = document.getElementById('dc-browse-refresh');
  const $browseOpen  = document.getElementById('dc-browse-open');
  const $browseLoading = document.getElementById('dc-browse-loading');
  const $browseLoadingText = document.getElementById('dc-browse-loading-text');
  const $browseTbody = document.getElementById('dc-browse-tbody');
  const $browseAll   = document.getElementById('dc-browse-all');

  const CATEGORIES = {
    dev:   { label: 'Desarrollo (regenerable)', icon: '&#x1F6E0;' },
    temp:  { label: 'Temporales y Papelera',    icon: '&#x1F5D1;' },
    cache: { label: 'Caches de navegadores y apps', icon: '&#x1F4BE;' }
  };

  /* ---------- estado ---------- */

  let state = null;
  let loaded = false;
  let scanning = false;
  let junkFilter = 'all';
  let treeStack = [];               // nodos del arbol desde la raiz hasta el actual
  const selected = new Map();       // path -> size
  // Navegador de "Carpetas comunes": root = carpeta comun elegida, path = donde estas parado.
  const browse = { root: null, path: null, result: null, loading: false };
  const listCache = new Map();      // path -> resultado de listFolder (volver atras sin re-analizar)

  /* ---------- helpers ---------- */

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function fmtBytes(n) {
    if (n == null || !isFinite(n)) return '-';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0; let v = Number(n);
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
  }

  const fmtDate = (ms) => ms ? new Date(ms).toLocaleDateString('es-UY', { year: 'numeric', month: 'short', day: '2-digit' }) : '-';
  const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString('es-UY', { dateStyle: 'short', timeStyle: 'short' }) : '-';
  const fmtDuration = (ms) => {
    const s = Math.round((ms || 0) / 1000);
    return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
  };
  const fmtInt = (n) => Number(n || 0).toLocaleString('es-UY');

  function setStatus(msg, kind) {
    if (!msg) { $status.classList.add('hidden'); return; }
    $status.textContent = msg;
    $status.className = `dc-status ${kind || ''}`;
  }

  function apply(newState) {
    state = newState;
    // Lo seleccionado que ya no esta en el escaneo (se movio a la Papelera) se descarta.
    const visible = new Set(allVisiblePaths());
    for (const p of Array.from(selected.keys())) if (!visible.has(p)) selected.delete(p);
    render();
  }

  function allVisiblePaths() {
    const s = state && state.lastScan;
    const out = [];
    if (browse.result) browse.result.items.forEach(it => out.push(it.path));
    if (!s) return out;
    (s.candidates || []).forEach(c => out.push(c.path));
    (s.oldFiles || []).forEach(f => out.push(f.path));
    (s.topFiles || []).forEach(f => out.push(f.path));
    const walk = (n) => { out.push(n.path); (n.children || []).forEach(walk); };
    if (s.tree) walk(s.tree);
    return out;
  }

  /* ---------- render ---------- */

  function render() {
    if (!state) return;
    const s = state.settings || {};
    if (!scanning) {
      $root.value = s.root || 'C:\\';
      $minMb.value = s.minFileMB || 100;
      $age.value = s.ageMonths != null ? s.ageMonths : 6;
    }

    const scan = state.lastScan;
    $empty.classList.toggle('hidden', !!scan || scanning);
    // Las pestanas se ven siempre ("Carpetas comunes" no necesita el escaneo completo).
    $kpis.classList.toggle('hidden', !scan);
    if (scan) {
      renderKpis(scan);
      renderJunk(scan);
      renderOld(scan);
      renderHeavy(scan);
    } else {
      const need = '<div class="dd-empty">Hace un escaneo para ver esto.</div>';
      $junkFilters.innerHTML = '';
      $junkList.innerHTML = need;
      $oldTbody.innerHTML = '<tr><td colspan="5" class="dc-dim">Hace un escaneo para ver esto.</td></tr>';
      $tree.innerHTML = need;
      $breadcrumb.innerHTML = '';
      $topTbody.innerHTML = '';
    }
    renderCommon();
    renderHistory();
    renderExclusions();
    renderSelection();
  }

  function renderKpis(scan) {
    const disk = state.disk || scan.disk;
    if (disk) {
      const pct = disk.totalBytes ? Math.round((disk.freeBytes / disk.totalBytes) * 100) : 0;
      $kpiFree.textContent = fmtBytes(disk.freeBytes);
      $kpiFreeSub.textContent = `${pct}% de ${fmtBytes(disk.totalBytes)}`;
      document.getElementById('dc-kpi-free-card').classList.toggle('dd-kpi-warn', pct < 15);
    } else {
      $kpiFree.textContent = '-';
      $kpiFreeSub.textContent = '';
    }
    $kpiScanned.textContent = fmtBytes(scan.totalBytes);
    $kpiScannedSub.textContent = `${fmtInt(scan.files)} archivos · ${fmtDateTime(scan.date)}` +
      (scan.skipped ? ` · ${fmtInt(scan.skipped)} carpetas sin acceso` : '');
    const junk = (scan.candidates || []).reduce((a, c) => a + c.size, 0);
    const safe = (scan.candidates || []).filter(c => c.risk === 'safe').reduce((a, c) => a + c.size, 0);
    $kpiJunk.textContent = fmtBytes(junk);
    $kpiJunkSub.textContent = `${fmtBytes(safe)} seguro de borrar`;
    const freed = (scan.trashed || []).reduce((a, t) => a + (t.freedBytes || 0), 0);
    $kpiFreed.textContent = fmtBytes(freed);
  }

  function rowActions(p, { trash = true, exclude = true, recycle = false } = {}) {
    return `<span class="dc-actions">` +
      `<button class="btn mini" data-act="open" data-path="${esc(p)}" title="Abrir en el Explorador">&#x1F4C2;</button>` +
      (exclude ? `<button class="btn mini" data-act="exclude" data-path="${esc(p)}" title="Marcar como no tocar">&#x1F6AB;</button>` : '') +
      (recycle ? `<button class="btn mini danger" data-act="empty-bin" title="Vaciar la Papelera (definitivo)">Vaciar Papelera</button>` : '') +
      (trash ? `<button class="btn mini danger" data-act="trash" data-path="${esc(p)}" title="Mover a la Papelera">&#x1F5D1;</button>` : '') +
      (trash ? `<button class="btn mini dc-btn-perm" data-act="perm" data-path="${esc(p)}" title="Borrar permanentemente (sin Papelera)">&#x1F525;</button>` : '') +
      `</span>`;
  }

  const checkbox = (p, size, disabled) =>
    `<input type="checkbox" class="dc-check" data-path="${esc(p)}" data-size="${size}" ${selected.has(p) ? 'checked' : ''} ${disabled ? 'disabled' : ''} />`;

  function renderJunk(scan) {
    const items = scan.candidates || [];
    const totals = {};
    items.forEach(c => { totals[c.category] = (totals[c.category] || 0) + c.size; });

    const chips = [['all', 'Todas', items.reduce((a, c) => a + c.size, 0)], ['safe', 'Solo seguras', items.filter(c => c.risk === 'safe').reduce((a, c) => a + c.size, 0)]]
      .concat(Object.keys(CATEGORIES).filter(k => totals[k]).map(k => [k, CATEGORIES[k].label, totals[k]]));
    $junkFilters.innerHTML = chips.map(([k, label, size]) =>
      `<button class="dc-chip ${junkFilter === k ? 'active' : ''}" data-filter="${k}" type="button">${esc(label)} <span>${fmtBytes(size)}</span></button>`).join('');

    let shown = items;
    if (junkFilter === 'safe') shown = items.filter(c => c.risk === 'safe');
    else if (junkFilter !== 'all') shown = items.filter(c => c.category === junkFilter);

    if (!shown.length) {
      $junkList.innerHTML = '<div class="dd-empty">No se detecto basura en esta categoria.</div>';
      return;
    }

    const groups = {};
    shown.forEach(c => { (groups[c.category] = groups[c.category] || []).push(c); });
    $junkList.innerHTML = Object.keys(groups).map(cat => {
      const list = groups[cat];
      const meta = CATEGORIES[cat] || { label: cat, icon: '' };
      const total = list.reduce((a, c) => a + c.size, 0);
      const rows = list.map(c => {
        const isBin = c.mode === 'recycle';
        const badge = c.risk === 'review'
          ? '<span class="dc-badge review" title="Revisar antes de borrar">revisar</span>'
          : '<span class="dc-badge safe" title="Se regenera solo">seguro</span>';
        const mode = c.mode === 'contents' ? '<span class="dc-badge">solo contenido</span>' : '';
        return `<tr>
          <td class="dc-col-check">${checkbox(c.path, c.size, isBin)}</td>
          <td><div class="dc-path mono" title="${esc(c.path)}">${esc(c.path)}</div><div class="dc-sub">${esc(c.label)} ${badge} ${mode}</div></td>
          <td class="dc-col-num">${fmtBytes(c.size)}</td>
          <td>${rowActions(c.path, { trash: !isBin, recycle: isBin })}</td>
        </tr>`;
      }).join('');
      return `<div class="dc-group">
        <div class="dc-group-head">
          <h4>${meta.icon} ${esc(meta.label)} <span class="dc-dim">${list.length} · ${fmtBytes(total)}</span></h4>
          <button class="btn mini" data-act="select-group" data-cat="${esc(cat)}" type="button" title="Marca solo los items seguros; los de revisar se tildan a mano">Seleccionar seguros</button>
        </div>
        <div class="onesignal-table-wrap"><table class="onesignal-table dc-table"><tbody>${rows}</tbody></table></div>
      </div>`;
    }).join('');
  }

  function renderOld(scan) {
    const s = scan.settings || state.settings || {};
    $oldMb.textContent = s.minFileMB;
    $oldMonths.textContent = s.ageMonths;
    const list = scan.oldFiles || [];
    $oldAll.checked = list.length > 0 && list.every(f => selected.has(f.path));
    $oldTbody.innerHTML = list.length ? list.map(f => `<tr>
        <td class="dc-col-check">${checkbox(f.path, f.size)}</td>
        <td><div class="dc-path mono" title="${esc(f.path)}">${esc(f.path)}</div>${f.archive ? '<div class="dc-sub"><span class="dc-badge review">instalador/comprimido</span></div>' : ''}</td>
        <td class="dc-col-num">${fmtBytes(f.size)}</td>
        <td>${fmtDate(f.mtimeMs)}</td>
        <td>${rowActions(f.path)}</td>
      </tr>`).join('')
      : '<tr><td colspan="5" class="dc-dim">No hay archivos que cumplan el criterio.</td></tr>';
  }

  function currentTreeNode(scan) {
    if (!scan.tree) return null;
    if (!treeStack.length || treeStack[0].path !== scan.tree.path) treeStack = [scan.tree];
    // Re-resolver la pila contra el arbol actual (tras borrar, el arbol se refresca).
    const fresh = [scan.tree];
    for (let i = 1; i < treeStack.length; i++) {
      const next = (fresh[i - 1].children || []).find(c => c.path === treeStack[i].path);
      if (!next) break;
      fresh.push(next);
    }
    treeStack = fresh;
    return treeStack[treeStack.length - 1];
  }

  function renderHeavy(scan) {
    const node = currentTreeNode(scan);
    $breadcrumb.innerHTML = treeStack.map((n, i) =>
      `<button class="dc-crumb" data-depth="${i}" type="button">${esc(i === 0 ? n.path : n.name)}</button>`).join('<span class="dc-dim">&rsaquo;</span>');
    if (!node || !(node.children || []).length) {
      $tree.innerHTML = '<div class="dc-dim dc-pad">No hay subcarpetas de mas de 50 MB aca.</div>';
    } else {
      const max = node.children[0].size || 1;
      $tree.innerHTML = node.children.map(c => `<div class="dc-tree-row">
          <button class="dc-tree-name" data-enter="${esc(c.path)}" type="button" title="${esc(c.path)}">
            <span class="dc-tree-label">${(c.children || []).length ? '&#x1F4C1;' : '&#x1F4C2;'} ${esc(c.name)}</span>
            <span class="dc-tree-bar"><span style="width:${Math.max(2, Math.round((c.size / max) * 100))}%"></span></span>
            <span class="dc-tree-size">${fmtBytes(c.size)} <span class="dc-dim">${node.size ? Math.round((c.size / node.size) * 100) : 0}%</span></span>
          </button>
          ${rowActions(c.path)}
        </div>`).join('');
    }

    const files = scan.topFiles || [];
    $topTbody.innerHTML = files.length ? files.map(f => `<tr>
        <td class="dc-col-check">${checkbox(f.path, f.size)}</td>
        <td><div class="dc-path mono" title="${esc(f.path)}">${esc(f.path)}</div><div class="dc-sub">${fmtDate(f.mtimeMs)}</div></td>
        <td class="dc-col-num">${fmtBytes(f.size)}</td>
        <td>${rowActions(f.path)}</td>
      </tr>`).join('')
      : '<tr><td colspan="4" class="dc-dim">Sin archivos grandes.</td></tr>';
  }

  function renderHistory() {
    const h = state.history || [];
    $historyTbody.innerHTML = h.length ? h.map(x => `<tr>
        <td>${fmtDateTime(x.date)}</td>
        <td class="mono">${esc(x.root)}</td>
        <td class="dc-col-num">${fmtBytes(x.freeBytes)}</td>
        <td class="dc-col-num">${fmtBytes(x.totalBytes)}</td>
        <td class="dc-col-num">${fmtBytes(x.junkBytes)}</td>
        <td class="dc-col-num">${x.freedBytes ? fmtBytes(x.freedBytes) : '-'}</td>
        <td class="dc-col-num">${fmtDuration(x.durationMs)}</td>
      </tr>`).join('')
      : '<tr><td colspan="7" class="dc-dim">Todavia no hay escaneos.</td></tr>';
  }

  function renderExclusions() {
    const list = state.exclusions || [];
    $exclList.innerHTML = list.length ? list.map(e => `<div class="dc-excl-row">
        <span class="mono dc-path" title="${esc(e.path)}">${esc(e.path)}</span>
        <button class="btn mini" data-act="unexclude" data-path="${esc(e.path)}" type="button">Quitar</button>
      </div>`).join('')
      : '<div class="dc-dim dc-pad">No hay carpetas marcadas como "no tocar".</div>';
  }

  function renderSelection() {
    const n = selected.size;
    $selbar.classList.toggle('hidden', n === 0);
    if (!n) return;
    const total = Array.from(selected.values()).reduce((a, s) => a + s, 0);
    $selInfo.textContent = `${n} seleccionado${n === 1 ? '' : 's'} · ${fmtBytes(total)}`;
  }

  /* ---------- carpetas comunes ---------- */

  const lc = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase();
  const inside = (child, parent) => { const c = lc(child); const p = lc(parent); return c === p || c.startsWith(p + '\\'); };

  // Basura del ultimo escaneo que cae dentro de `p` (o que es `p` mismo).
  function junkInfo(p) {
    const cands = (state && state.lastScan && state.lastScan.candidates) || [];
    const self = cands.find(c => lc(c.path) === lc(p));
    const bytes = cands.filter(c => inside(c.path, p)).reduce((a, c) => a + c.size, 0);
    return { self, bytes };
  }

  function renderCommon() {
    const folders = (state && state.commonFolders) || [];
    $commonCards.innerHTML = folders.map((f) => {
      const cached = listCache.get(lc(f.path));
      const size = cached ? cached.size : f.scanSize;
      const junk = junkInfo(f.path).bytes;
      const active = browse.root && lc(browse.root) === lc(f.path);
      return `<button class="dc-common-card ${active ? 'active' : ''}" data-common="${esc(f.path)}" type="button" title="${esc(f.path)}">
          <span class="dc-common-icon">${f.icon}</span>
          <span class="dc-common-text">
            <strong>${esc(f.label)}</strong>
            <span class="dc-common-size">${size != null ? fmtBytes(size) : 'Sin analizar'}</span>
            ${junk ? `<span class="dc-badge review">${fmtBytes(junk)} basura</span>` : ''}
          </span>
        </button>`;
    }).join('') || '<div class="dc-dim dc-pad">No se encontraron carpetas de usuario.</div>';
    renderBrowse();
  }

  function renderBrowse() {
    $browse.classList.toggle('hidden', !browse.root);
    if (!browse.root) return;

    // Breadcrumb desde la carpeta comun hasta donde estas parado.
    const rel = browse.path.slice(browse.root.length).split(/[\\/]+/).filter(Boolean);
    const crumbs = [{ label: (state.commonFolders.find(f => lc(f.path) === lc(browse.root)) || {}).label || browse.root, path: browse.root }];
    let acc = browse.root;
    rel.forEach((seg) => { acc = `${acc.replace(/[\\/]+$/, '')}\\${seg}`; crumbs.push({ label: seg, path: acc }); });
    $browseCrumbs.innerHTML = crumbs.map(c => `<button class="dc-crumb" data-browse="${esc(c.path)}" type="button">${esc(c.label)}</button>`)
      .join('<span class="dc-dim">&rsaquo;</span>');

    $browseLoading.classList.toggle('hidden', !browse.loading);
    const r = browse.result;
    if (!r) {
      $browseTotal.textContent = '';
      $browseTbody.innerHTML = browse.loading ? '' : '<tr><td colspan="7" class="dc-dim">Sin datos.</td></tr>';
      return;
    }
    $browseTotal.textContent = `${fmtBytes(r.size)} · ${fmtInt(r.files)} archivos · analizado ${fmtDateTime(r.date)}`;
    $browseAll.checked = r.items.length > 0 && r.items.every(it => selected.has(it.path));
    if (!r.items.length) {
      $browseTbody.innerHTML = '<tr><td colspan="7" class="dc-dim">Carpeta vacia.</td></tr>';
      return;
    }
    const max = r.items[0].size || 1;
    $browseTbody.innerHTML = r.items.map((it) => {
      const j = it.isDir ? junkInfo(it.path) : { self: null, bytes: 0 };
      const badge = j.self
        ? `<span class="dc-badge ${j.self.risk === 'safe' ? 'safe' : 'review'}" title="${esc(j.self.label)}">basura · ${j.self.risk === 'safe' ? 'seguro' : 'revisar'}</span>`
        : (j.bytes ? `<span class="dc-badge review">incluye ${fmtBytes(j.bytes)} de basura</span>` : '');
      const name = it.isDir
        ? `<button class="dc-link" data-browse="${esc(it.path)}" type="button" title="Entrar">&#x1F4C1; ${esc(it.name)}</button>`
        : `<span title="${esc(it.path)}">&#x1F4C4; ${esc(it.name)}</span>`;
      const pct = r.size ? Math.round((it.size / r.size) * 100) : 0;
      return `<tr>
          <td class="dc-col-check">${checkbox(it.path, it.size)}</td>
          <td><div class="dc-name">${name}</div>${badge ? `<div class="dc-sub">${badge}</div>` : ''}</td>
          <td class="dc-col-bar"><span class="dc-tree-bar"><span style="width:${Math.max(1, Math.round((it.size / max) * 100))}%"></span></span></td>
          <td class="dc-col-num">${fmtBytes(it.size)} <span class="dc-dim">${pct}%</span></td>
          <td class="dc-col-num">${it.isDir ? fmtInt(it.files) : ''}</td>
          <td>${fmtDate(it.mtimeMs)}</td>
          <td>${rowActions(it.path)}</td>
        </tr>`;
    }).join('');
  }

  async function openFolder(p, { force = false, root = null } = {}) {
    if (root) browse.root = root;
    browse.path = p;
    const cached = !force && listCache.get(lc(p));
    browse.result = cached || null;
    browse.loading = !cached;
    $browseLoadingText.textContent = 'Analizando...';
    renderCommon();
    if (cached) return;

    const r = await window.api.diskClean.listFolder(p);
    if (browse.path !== p) return;        // el usuario ya navego a otra carpeta
    browse.loading = false;
    if (!r.ok) {
      if (!/cancelad/i.test(r.error)) setStatus(r.error, 'error');
      renderCommon();
      return;
    }
    listCache.set(lc(p), r.data);
    browse.result = r.data;
    renderCommon();
  }

  // Despues de mandar algo a la Papelera: invalidar la carpeta actual y sus padres.
  function invalidateBrowse() {
    if (!browse.path) return;
    for (const k of Array.from(listCache.keys())) if (inside(browse.path, k) || inside(k, browse.path)) listCache.delete(k);
    openFolder(browse.path, { force: true });
  }

  /* ---------- acciones ---------- */

  async function load() {
    $loading.classList.remove('hidden');
    $body.classList.add('hidden');
    const r = await window.api.diskClean.get();
    $loading.classList.add('hidden');
    $body.classList.remove('hidden');
    if (!r.ok) { setStatus(r.error, 'error'); return; }
    apply(r.data);
    // Sin escaneo previo, arrancar en "Carpetas comunes" (no necesita escanear todo C:).
    if (!r.data.lastScan) activateTab('common');
  }

  function activateTab(name) {
    $tabs.forEach(x => x.classList.toggle('active', x.dataset.tab === name));
    $panels.forEach(p => p.classList.toggle('active', p.dataset.panel === name));
  }

  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    load();
  }

  function setScanning(on) {
    scanning = on;
    $scan.classList.toggle('hidden', on);
    $cancel.classList.toggle('hidden', !on);
    $progress.classList.toggle('hidden', !on);
    [$root, $pick, $minMb, $age].forEach(el => { el.disabled = on; });
    if (on) {
      $progressFill.style.width = '0%';
      $progressPct.textContent = '0%';
      $progressCounts.textContent = '';
      $progressDir.textContent = '';
      $empty.classList.add('hidden');
    }
  }

  async function startScan() {
    const opts = { root: $root.value.trim(), minFileMB: Number($minMb.value), ageMonths: Number($age.value) };
    setStatus('');
    setScanning(true);
    const r = await window.api.diskClean.scan(opts);
    setScanning(false);
    if (!r.ok) {
      setStatus(/cancel/i.test(r.error) ? 'Escaneo cancelado.' : r.error, /cancel/i.test(r.error) ? '' : 'error');
      render();
      return;
    }
    selected.clear();
    treeStack = [];
    apply(r.data);
    const scan = r.data.lastScan;
    setStatus(`Listo en ${fmtDuration(scan.durationMs)}: ${fmtInt(scan.files)} archivos, ${fmtBytes(scan.totalBytes)}.` +
      (scan.skipped ? ` ${fmtInt(scan.skipped)} carpetas se saltearon por falta de permisos.` : ''), 'ok');
  }

  async function trashPaths(paths, { permanent = false, skipConfirm = false } = {}) {
    if (!paths.length) return;
    const total = paths.reduce((a, p) => a + (selected.get(p) || sizeOf(p) || 0), 0);
    const what = paths.length === 1 ? `"${paths[0]}"` : `${paths.length} elementos`;
    if (skipConfirm) {
      // Reintento desde el modal: ya se confirmo este mismo set.
    } else if (permanent) {
      const okToGo = await confirmPermanent({
        text: `Vas a borrar ${what} (${fmtBytes(total)}) de forma permanente.`,
        items: paths.map(x => `${x} · ${fmtBytes(selected.get(x) || sizeOf(x))}`),
        okLabel: `Borrar ${fmtBytes(total)} para siempre`
      });
      if (!okToGo) return;
    } else if (!confirm(`Mover ${what} (${fmtBytes(total)}) a la Papelera?\n\nSe puede recuperar desde la Papelera. El espacio se libera recien al vaciarla.`)) return;
    setStatus('');
    trashModal.open(paths.length, total, {
      permanent,
      onRetry: (retryPaths) => trashPaths(retryPaths, { permanent, skipConfirm: true })
    });
    const r = await window.api.diskClean.trash(paths, { permanent });
    if (!r.ok) { trashModal.finish({ error: r.error }); return; }
    const okCount = r.data.results.filter(x => x.ok).length;
    const fails = r.data.results.filter(x => !x.ok);
    const partial = r.data.results.filter(x => x.partial);
    r.data.results.filter(x => x.ok && !x.partial).forEach(x => selected.delete(x.path));
    apply(r.data.state);
    let msg = permanent
      ? `${okCount} borrado${okCount === 1 ? '' : 's'} permanentemente (${fmtBytes(r.data.freedBytes)} liberados).`
      : `${okCount} movido${okCount === 1 ? '' : 's'} a la Papelera (${fmtBytes(r.data.freedBytes)}).`;
    if (r.data.cancelled) msg += ` Cancelado: ${r.data.skippedCount} sin procesar.`;
    if (partial.length) msg += ` ${partial.length} con archivos en uso que no se pudieron mover.`;
    if (fails.length) msg += ` Fallaron ${fails.length}.`;
    trashModal.finish({ message: msg, kind: fails.length ? 'error' : (r.data.cancelled || partial.length ? '' : 'ok') });
    if (browse.root) invalidateBrowse();
    setStatus(msg, fails.length ? 'error' : 'ok');
  }

  /* ---------- confirmacion de borrado permanente (hay que escribir BORRAR) ---------- */

  const $permModal = document.getElementById('dc-perm-modal');
  const $permText  = document.getElementById('dc-perm-text');
  const $permList  = document.getElementById('dc-perm-list');
  const $permInput = document.getElementById('dc-perm-input');
  const $permOk    = document.getElementById('dc-perm-ok');
  let permResolve = null;

  function confirmPermanent({ text, items, okLabel }) {
    $permText.textContent = text;
    const shown = items.slice(0, 12);
    $permList.innerHTML = shown.map(x => `<li class="mono">${esc(x)}</li>`).join('') +
      (items.length > shown.length ? `<li class="dc-dim">... y ${items.length - shown.length} mas</li>` : '');
    $permInput.value = '';
    $permOk.disabled = true;
    $permOk.textContent = okLabel || 'Borrar para siempre';
    $permModal.classList.remove('hidden');
    $permModal.setAttribute('aria-hidden', 'false');
    setTimeout(() => $permInput.focus(), 30);
    return new Promise((resolve) => { permResolve = resolve; });
  }

  function closePerm(result) {
    $permModal.classList.add('hidden');
    $permModal.setAttribute('aria-hidden', 'true');
    if (permResolve) { const r = permResolve; permResolve = null; r(result); }
  }

  $permInput.addEventListener('input', () => { $permOk.disabled = $permInput.value.trim() !== 'BORRAR'; });
  $permInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !$permOk.disabled) closePerm(true); });
  $permOk.addEventListener('click', () => closePerm(true));
  $permModal.addEventListener('click', (ev) => { if (ev.target.closest('[data-dc-perm-close]')) closePerm(false); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$permModal.classList.contains('hidden')) closePerm(false); });

  /* ---------- Papeleras de todos los usuarios ---------- */

  const $binsList     = document.getElementById('dc-bins-list');
  const $binsListAdm  = document.getElementById('dc-bins-list-admin');
  const $binsLoading  = document.getElementById('dc-bins-loading');
  const $binsLoadText = document.getElementById('dc-bins-loading-text');
  const $binsErrors   = document.getElementById('dc-bins-errors');
  const $binsTbody    = document.getElementById('dc-bins-tbody');
  const $binsAll      = document.getElementById('dc-bins-all');
  const $binsSel      = document.getElementById('dc-bins-sel');
  const $binsEmpty    = document.getElementById('dc-bins-empty');
  let bins = null;
  const binsSelected = new Set();   // `${drive}|${sid}`
  const binKey = (b) => `${b.drive}|${b.sid}`;

  function binUser(b) {
    if (b.system) return 'SYSTEM';
    return b.user || `Usuario desconocido (${b.sid})`;
  }

  function renderBins() {
    if (!bins) return;
    const withData = bins.bins.filter(b => b.sizeBytes > 1024 || b.items > 0);
    const empties = bins.bins.length - withData.length;
    $binsAll.checked = withData.length > 0 && withData.every(b => binsSelected.has(binKey(b)));
    $binsTbody.innerHTML = withData.length ? withData.map(b => `<tr>
        <td class="dc-col-check"><input type="checkbox" class="dc-bin-check" data-bin="${esc(binKey(b))}" ${binsSelected.has(binKey(b)) ? 'checked' : ''} /></td>
        <td><div>${esc(binUser(b))} ${b.isCurrent ? '<span class="dc-badge safe">vos</span>' : '<span class="dc-badge review">otro usuario &middot; admin</span>'}</div><div class="dc-sub mono">${esc(b.sid)}</div></td>
        <td class="mono">${esc(b.drive)}</td>
        <td class="dc-col-num">${fmtInt(b.items)}</td>
        <td class="dc-col-num">${fmtBytes(b.sizeBytes)}</td>
      </tr>`).join('')
      : '<tr><td colspan="5" class="dc-dim">Todas las papeleras estan vacias.</td></tr>';
    if (empties) $binsTbody.insertAdjacentHTML('beforeend', `<tr><td colspan="5" class="dc-dim">${empties} papelera${empties === 1 ? '' : 's'} vacia${empties === 1 ? '' : 's'} (no se muestran).</td></tr>`);

    const errs = bins.errors || [];
    $binsErrors.classList.toggle('hidden', !errs.length);
    if (errs.length) {
      $binsErrors.textContent = `${errs.length} papelera(s) no se pudieron leer${bins.elevated ? '' : ' sin admin: proba "Analizar como admin"'}. ${errs.slice(0, 2).join(' | ')}`;
    }
    renderBinsSelection();
  }

  function renderBinsSelection() {
    const chosen = bins ? bins.bins.filter(b => binsSelected.has(binKey(b))) : [];
    const size = chosen.reduce((a, b) => a + b.sizeBytes, 0);
    const others = chosen.filter(b => !b.isCurrent).length;
    $binsSel.textContent = chosen.length
      ? `${chosen.length} seleccionada${chosen.length === 1 ? '' : 's'} · ${fmtBytes(size)}${others ? ` · ${others} de otro usuario (pide UAC)` : ''}`
      : '';
    $binsEmpty.disabled = !chosen.length;
  }

  async function loadBins(elevate) {
    $binsLoading.classList.remove('hidden');
    $binsLoadText.textContent = elevate ? 'Esperando permiso de administrador (acepta el UAC)...' : 'Analizando papeleras...';
    $binsList.disabled = true; $binsListAdm.disabled = true;
    const r = await window.api.diskClean.listRecycleBins({ elevate });
    $binsLoading.classList.add('hidden');
    $binsList.disabled = false; $binsListAdm.disabled = false;
    if (!r.ok) { setStatus(r.error, 'error'); return; }
    bins = r.data;
    // Mantener solo selecciones que siguen existiendo.
    const keys = new Set(bins.bins.map(binKey));
    for (const k of Array.from(binsSelected)) if (!keys.has(k)) binsSelected.delete(k);
    renderBins();
  }

  async function emptySelectedBins() {
    const chosen = bins.bins.filter(b => binsSelected.has(binKey(b)));
    if (!chosen.length) return;
    const size = chosen.reduce((a, b) => a + b.sizeBytes, 0);
    const others = chosen.some(b => !b.isCurrent);
    const okToGo = await confirmPermanent({
      text: `Vas a vaciar ${chosen.length} papelera${chosen.length === 1 ? '' : 's'} (${fmtBytes(size)}). Lo que hay adentro se borra para siempre.` +
        (others ? ' Incluye papeleras de otros usuarios: Windows te va a pedir permiso de administrador.' : ''),
      items: chosen.map(b => `${binUser(b)} · ${b.drive} · ${fmtInt(b.items)} elementos · ${fmtBytes(b.sizeBytes)}`),
      okLabel: `Vaciar ${fmtBytes(size)} para siempre`
    });
    if (!okToGo) return;
    $binsLoading.classList.remove('hidden');
    $binsLoadText.textContent = others ? 'Esperando permiso de administrador (acepta el UAC) y vaciando...' : 'Vaciando...';
    $binsEmpty.disabled = true;
    const sids = Array.from(new Set(chosen.map(b => b.sid)));
    const r = await window.api.diskClean.emptyRecycleBins(sids);
    $binsLoading.classList.add('hidden');
    if (!r.ok) { setStatus(r.error, 'error'); renderBinsSelection(); return; }
    binsSelected.clear();
    const errs = r.data.errors || [];
    setStatus(`Papeleras vaciadas: ${fmtBytes(r.data.freedBytes)} liberados.` +
      (errs.length ? ` ${errs.length} elemento(s) no se pudieron borrar (en uso).` : ''), errs.length ? 'error' : 'ok');
    await loadBins(r.data.elevated);
    // El espacio libre cambio: refrescar KPIs.
    const st = await window.api.diskClean.get();
    if (st.ok) apply(st.data);
  }

  $binsList.addEventListener('click', () => loadBins(false));
  $binsListAdm.addEventListener('click', () => loadBins(true));
  $binsEmpty.addEventListener('click', emptySelectedBins);
  $binsAll.addEventListener('change', () => {
    if (!bins) return;
    bins.bins.filter(b => b.sizeBytes > 1024 || b.items > 0).forEach((b) => {
      if ($binsAll.checked) binsSelected.add(binKey(b)); else binsSelected.delete(binKey(b));
    });
    renderBins();
  });
  $binsTbody.addEventListener('change', (ev) => {
    const cb = ev.target.closest('.dc-bin-check');
    if (!cb) return;
    if (cb.checked) binsSelected.add(cb.dataset.bin); else binsSelected.delete(cb.dataset.bin);
    renderBinsSelection();
  });

  /* ---------- modal de progreso de la Papelera ---------- */

  const trashModal = (() => {
    const $m        = document.getElementById('dc-trash-modal');
    const $title    = document.getElementById('dc-trash-title');
    const $elapsed  = document.getElementById('dc-trash-elapsed');
    const $count    = document.getElementById('dc-trash-count');
    const $bytes    = document.getElementById('dc-trash-bytes');
    const $fill     = document.getElementById('dc-trash-fill');
    const $current  = document.getElementById('dc-trash-current');
    const $curPath  = document.getElementById('dc-trash-current-path');
    const $curSize  = document.getElementById('dc-trash-current-size');
    const $curTime  = document.getElementById('dc-trash-current-time');
    const $curDetail = document.getElementById('dc-trash-current-detail');
    const $indet    = document.getElementById('dc-trash-indeterminate');
    const $log      = document.getElementById('dc-trash-log');
    const $result   = document.getElementById('dc-trash-result');
    const $cancelB  = document.getElementById('dc-trash-cancel');
    const $closeB   = document.getElementById('dc-trash-close');

    const $retryB    = document.getElementById('dc-trash-retry');
    const $left      = document.getElementById('dc-trash-left');
    const $leftTitle = document.getElementById('dc-trash-left-title');
    const $leftLoad  = document.getElementById('dc-trash-left-locks-loading');
    const $leftSum   = document.getElementById('dc-trash-left-summary');
    const $leftList  = document.getElementById('dc-trash-left-list');
    let retryPaths = []; let leftovers = []; let leftoverTotal = 0; let onRetry = null;
    const $inner     = document.getElementById('dc-trash-inner');
    const $innerFill = document.getElementById('dc-trash-inner-fill');
    let isPermanent = false; let itemDoneBytes = 0;
    let total = 0; let totalBytes = 0; let done = 0;
    let startedAt = 0; let itemStartedAt = 0; let timer = null; let running = false;

    const secs = (ms) => fmtDuration(Date.now() - ms);

    function tick() {
      $elapsed.textContent = `${secs(startedAt)}`;
      if (running && itemStartedAt) $curTime.textContent = `· hace ${secs(itemStartedAt)}`;
    }

    function setBar(doneBytes) {
      const pct = totalBytes ? Math.min(100, Math.round((doneBytes / totalBytes) * 100)) : Math.round((done / (total || 1)) * 100);
      $fill.style.width = `${pct}%`;
      $count.textContent = `${done} de ${total}`;
      $bytes.textContent = `${fmtBytes(doneBytes)} de ${fmtBytes(totalBytes)} (${pct}%)`;
    }

    function open(n, bytes, { permanent = false, onRetry: retryCb = null } = {}) {
      retryPaths = []; leftovers = []; leftoverTotal = 0; onRetry = retryCb;
      $retryB.classList.add('hidden');
      $left.classList.add('hidden');
      $leftList.innerHTML = ''; $leftSum.innerHTML = '';
      total = n; totalBytes = bytes; done = 0; running = true; isPermanent = permanent; itemDoneBytes = 0;
      startedAt = Date.now(); itemStartedAt = 0;
      $title.textContent = permanent ? 'Borrando permanentemente...' : 'Moviendo a la Papelera...';
      $inner.classList.add('hidden');
      $innerFill.style.width = '0%';
      $log.innerHTML = '';
      $result.classList.add('hidden');
      $current.classList.remove('hidden');
      $indet.classList.remove('hidden');
      $curPath.textContent = 'Preparando...';
      $curSize.textContent = ''; $curTime.textContent = ''; $curDetail.textContent = '';
      $cancelB.classList.remove('hidden'); $cancelB.disabled = false; $cancelB.textContent = 'Cancelar';
      $closeB.classList.add('hidden');
      setBar(0);
      $m.classList.remove('hidden');
      $m.setAttribute('aria-hidden', 'false');
      clearInterval(timer);
      timer = setInterval(tick, 500);
      tick();
    }

    function onProgress(p) {
      if (!running) return;
      if (p.phase === 'start') { totalBytes = p.totalBytes || totalBytes; total = p.total; setBar(0); }
      if (p.phase === 'item') {
        itemStartedAt = Date.now();
        itemDoneBytes = p.doneBytes || 0;
        $inner.classList.add('hidden');
        $indet.classList.remove('hidden');
        $innerFill.style.width = '0%';
        $curPath.textContent = p.path;
        $curPath.title = p.path;
        $curSize.textContent = fmtBytes(p.size);
        $curDetail.textContent = !isPermanent && p.size > 1024 * 1024 * 1024
          ? 'Carpeta grande: Windows puede tardar varios minutos en moverla. No cierres la app.'
          : '';
        tick();
      }
      if (p.phase === 'bytes') {
        // Borrado permanente: progreso REAL dentro del item (bytes borrados / tamano escaneado).
        $indet.classList.add('hidden');
        $inner.classList.remove('hidden');
        const ipct = p.size ? Math.min(100, Math.round((p.deletedBytes / p.size) * 100)) : 0;
        $innerFill.style.width = `${ipct}%`;
        $curDetail.textContent = `${fmtBytes(p.deletedBytes)} de ${fmtBytes(p.size)} (${ipct}%) · ${fmtInt(p.deletedFiles)} archivos borrados` +
          (p.failed ? ` · ${fmtInt(p.failed)} en uso o sin permisos (se saltean)` : '');
        setBar(Math.min(totalBytes, itemDoneBytes + p.deletedBytes));
      }
      if (p.phase === 'child') {
        $curDetail.textContent = `${fmtInt(p.childIndex)} de ${fmtInt(p.childTotal)} elementos · ${fmtInt(p.moved)} movidos` +
          (p.failed ? ` · ${fmtInt(p.failed)} en uso (se saltean)` : '');
      }
      if (p.phase === 'itemDone') {
        done = p.index + 1;
        setBar(p.doneBytes);
        const li = document.createElement('li');
        const icon = !p.ok ? '<span class="fail">&#x2716;</span>' : (p.partial ? '<span class="warn">&#x26A0;</span>' : '<span class="ok">&#x2714;</span>');
        li.innerHTML = `${icon}<span class="mono dc-path" title="${esc(p.path)}">${esc(p.path)}</span><span class="dc-dim">${secs(itemStartedAt || Date.now())}</span>` +
          (p.error ? `<span class="err">${esc(p.error)}</span>` : '') +
          (p.partial && p.ok && !p.error ? '<span class="err">Algunos archivos estaban en uso y quedaron.</span>' : '');
        if (p.retryable) retryPaths.push(p.path);
        if (p.leftovers && p.leftovers.length) leftovers.push(...p.leftovers);
        leftoverTotal += p.leftoverCount || 0;
        $log.appendChild(li);
        $log.scrollTop = $log.scrollHeight;
      }
    }

    function finish({ message, kind, error }) {
      running = false;
      clearInterval(timer);
      tick();
      $title.textContent = error ? 'Error' : 'Listo';
      $current.classList.add('hidden');
      $result.textContent = error || message;
      $result.className = `dc-status ${error ? 'error' : (kind || '')}`;
      $cancelB.classList.add('hidden');
      $closeB.classList.remove('hidden');
      if (retryPaths.length && onRetry) {
        $retryB.textContent = `\u21BB Reintentar (${retryPaths.length})`;
        $retryB.classList.remove('hidden');
        $retryB.focus();
      } else {
        $closeB.focus();
      }
      renderLeftovers();
      if (leftovers.some(l => !l.isDir)) findLockers();
    }

    const codeLabel = (c) => ({
      EBUSY: 'en uso', EPERM: 'sin permisos o en uso', EACCES: 'sin permisos', 'EN USO': 'en uso',
      ENOTEMPTY: 'carpeta no vacia', null: 'pendiente: otro programa lo tenia abierto'
    }[c] || c || 'pendiente: otro programa lo tenia abierto');

    function renderLeftovers(lockMap) {
      if (!leftovers.length) { $left.classList.add('hidden'); return; }
      $left.classList.remove('hidden');
      const shown = leftovers.length;
      $leftTitle.textContent = leftoverTotal > shown
        ? `Quedaron ${fmtInt(leftoverTotal)} archivos (se muestran ${fmtInt(shown)})`
        : `Quedaron ${fmtInt(leftoverTotal || shown)} archivo${(leftoverTotal || shown) === 1 ? '' : 's'}`;
      $leftList.innerHTML = leftovers.map((l) => {
        const procs = lockMap && lockMap.get(l.path.toLowerCase());
        const who = procs && procs.length
          ? `<span class="dc-lock">usado por ${procs.map(pr => esc(pr.name || pr.app || ('PID ' + pr.pid)) + ` (PID ${pr.pid})`).join(', ')}</span>`
          : '';
        return `<li>
            <span class="mono dc-path" title="${esc(l.path)}">${l.isDir ? '&#x1F4C1; ' : ''}${esc(l.path)}</span>
            <span class="dc-dim">${l.size ? fmtBytes(l.size) : ''}</span>
            <button class="btn mini" data-left-open="${esc(l.path)}" type="button" title="Abrir en el Explorador">&#x1F4C2;</button>
            <span class="dc-left-why">${esc(codeLabel(l.code))} ${who}</span>
          </li>`;
      }).join('');
    }

    async function findLockers() {
      const files = leftovers.filter(l => !l.isDir).map(l => l.path);
      $leftLoad.classList.remove('hidden');
      const r = await window.api.diskClean.whoLocks(files);
      $leftLoad.classList.add('hidden');
      if (!r.ok) { $leftSum.innerHTML = `<span class="dc-dim">No se pudo averiguar que programa los usa: ${esc(r.error)}</span>`; return; }
      const lockMap = new Map(r.data.results.map(x => [x.path.toLowerCase(), x.processes]));
      renderLeftovers(lockMap);
      const sum = r.data.summary;
      if (sum.length) {
        $leftSum.innerHTML = `<div>Los tienen abiertos: ${sum.map(pr => `<strong>${esc(pr.name || pr.app || 'proceso')}</strong> <span class="dc-dim">(PID ${pr.pid}${pr.app && pr.name ? ' · ' + esc(pr.app) : ''}) · ${fmtInt(pr.files)} archivo${pr.files === 1 ? '' : 's'}</span>`).join(' &middot; ')}</div>` +
          '<div class="dc-dim">Cerra esos programas (o la carpeta en VS Code / la terminal que este parada ahi) y apreta Reintentar.</div>';
      } else {
        $leftSum.innerHTML = '<div class="dc-dim">Ningun programa los tiene abiertos ahora: probablemente se liberaron recien (antivirus, indexador o VS Code mirando la carpeta). Apreta Reintentar.</div>';
      }
    }

    function close() {
      if (running) return;
      $m.classList.add('hidden');
      $m.setAttribute('aria-hidden', 'true');
    }

    $cancelB.addEventListener('click', async () => {
      $cancelB.disabled = true;
      $cancelB.textContent = 'Cancelando (termina el item en curso)...';
      await window.api.diskClean.cancelTrash();
    });
    $closeB.addEventListener('click', close);
    $retryB.addEventListener('click', () => {
      if (!onRetry || !retryPaths.length) return;
      const paths = retryPaths.slice();
      running = false;
      onRetry(paths);
    });
    $leftList.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-left-open]');
      if (b) window.api.showInFolder(b.dataset.leftOpen);
    });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !$m.classList.contains('hidden')) close(); });
    window.api.diskClean.onTrashProgress(onProgress);

    return { open, finish };
  })();

  function sizeOf(p) {
    const s = state && state.lastScan;
    if (!s) return 0;
    const hit = (s.candidates || []).concat(s.oldFiles || [], s.topFiles || []).find(x => x.path === p);
    if (hit) return hit.size;
    let found = 0;
    const walk = (n) => { if (n.path === p) found = n.size; else (n.children || []).forEach(walk); };
    if (s.tree) walk(s.tree);
    return found;
  }

  async function exclude(p) {
    if (!confirm(`Marcar "${p}" como "no tocar"?\n\nNo va a volver a aparecer como basura ni como archivo viejo.`)) return;
    const r = await window.api.diskClean.addExclusion(p);
    if (!r.ok) { setStatus(r.error, 'error'); return; }
    apply(r.data);
    setStatus(`"${p}" agregado a "No tocar".`, 'ok');
  }

  async function emptyBin() {
    if (!confirm('Vaciar la Papelera de reciclaje?\n\nEsto borra DEFINITIVAMENTE todo lo que haya en la Papelera (no solo lo que moviste desde aca).')) return;
    setStatus('Vaciando la Papelera...');
    const r = await window.api.diskClean.emptyRecycleBin();
    if (!r.ok) { setStatus(r.error, 'error'); return; }
    apply(r.data);
    setStatus('Papelera vaciada.', 'ok');
  }

  /* ---------- eventos ---------- */

  window.api.diskClean.onProgress((p) => {
    if (!scanning) return;
    const pct = p.usedBytes ? Math.min(99, Math.floor((p.bytes / p.usedBytes) * 100)) : 0;
    $progressFill.style.width = `${pct}%`;
    $progressPct.textContent = p.usedBytes ? `~${pct}%` : '';
    $progressCounts.textContent = `${fmtInt(p.files)} archivos · ${fmtInt(p.dirs)} carpetas · ${fmtBytes(p.bytes)}` +
      (p.skipped ? ` · ${fmtInt(p.skipped)} sin acceso` : '');
    $progressDir.textContent = p.currentDir || '';
  });

  $scan.addEventListener('click', startScan);
  $cancel.addEventListener('click', () => window.api.diskClean.cancel());

  $pick.addEventListener('click', async () => {
    const r = await window.api.diskClean.pickFolder();
    if (r.ok && r.data) $root.value = r.data;
  });

  $tabs.forEach(t => t.addEventListener('click', () => activateTab(t.dataset.tab)));

  $junkFilters.addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    junkFilter = b.dataset.filter;
    renderJunk(state.lastScan);
  });

  // Delegacion unica para checkboxes y botones de fila de todos los paneles.
  $content.addEventListener('change', (e) => {
    const cb = e.target.closest('.dc-check');
    if (!cb) return;
    if (cb.checked) selected.set(cb.dataset.path, Number(cb.dataset.size) || 0);
    else selected.delete(cb.dataset.path);
    // El mismo archivo puede estar en dos tablas (viejos + mas pesados): sincronizar.
    $content.querySelectorAll('.dc-check').forEach(x => { if (x.dataset.path === cb.dataset.path) x.checked = cb.checked; });
    renderSelection();
  });

  $content.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act], [data-enter], [data-depth], [data-browse], [data-common]');
    if (!b) return;
    if (b.dataset.common) { openFolder(b.dataset.common, { root: b.dataset.common }); return; }
    if (b.dataset.browse) { openFolder(b.dataset.browse); return; }
    if (b.dataset.enter) {
      const node = currentTreeNode(state.lastScan);
      const next = (node.children || []).find(c => c.path === b.dataset.enter);
      if (next) { treeStack.push(next); renderHeavy(state.lastScan); }
      return;
    }
    if (b.dataset.depth != null && !b.dataset.act) {
      treeStack = treeStack.slice(0, Number(b.dataset.depth) + 1);
      renderHeavy(state.lastScan);
      return;
    }
    const p = b.dataset.path;
    switch (b.dataset.act) {
      case 'open': window.api.showInFolder(p); break;
      case 'trash': trashPaths([p]); break;
      case 'perm': trashPaths([p], { permanent: true }); break;
      case 'exclude': exclude(p); break;
      case 'empty-bin': emptyBin(); break;
      case 'unexclude':
        window.api.diskClean.removeExclusion(p).then(r => { if (r.ok) apply(r.data); else setStatus(r.error, 'error'); });
        break;
      case 'select-group': {
        const cat = b.dataset.cat;
        (state.lastScan.candidates || [])
          .filter(c => c.category === cat && c.mode !== 'recycle' && c.risk === 'safe')
          .forEach(c => selected.set(c.path, c.size));
        render();
        break;
      }
      default: break;
    }
  });

  $oldAll.addEventListener('change', () => {
    ((state.lastScan && state.lastScan.oldFiles) || []).forEach(f => {
      if ($oldAll.checked) selected.set(f.path, f.size); else selected.delete(f.path);
    });
    render();
  });

  $browseAll.addEventListener('change', () => {
    ((browse.result && browse.result.items) || []).forEach((it) => {
      if ($browseAll.checked) selected.set(it.path, it.size); else selected.delete(it.path);
    });
    render();
  });
  $browseRefresh.addEventListener('click', () => { if (browse.path) openFolder(browse.path, { force: true }); });
  $browseOpen.addEventListener('click', () => { if (browse.path) window.api.openPath(browse.path); });
  window.api.diskClean.onListProgress((p) => {
    if (!browse.loading || lc(p.root) !== lc(browse.path)) return;
    $browseLoadingText.textContent = `Analizando ${p.index + 1} de ${p.total}: ${p.current}`;
  });

  $selTrash.addEventListener('click', () => trashPaths(Array.from(selected.keys())));
  document.getElementById('dc-sel-perm').addEventListener('click', () => trashPaths(Array.from(selected.keys()), { permanent: true }));
  $selClear.addEventListener('click', () => { selected.clear(); render(); });

  $historyClear.addEventListener('click', async () => {
    if (!confirm('Borrar todo el historial de escaneos?')) return;
    const r = await window.api.diskClean.clearHistory();
    if (r.ok) apply(r.data); else setStatus(r.error, 'error');
  });

  $exclForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = $exclInput.value.trim();
    if (!p) return;
    const r = await window.api.diskClean.addExclusion(p);
    if (!r.ok) { setStatus(r.error, 'error'); return; }
    $exclInput.value = '';
    apply(r.data);
  });

  document.addEventListener('view:change', (ev) => {
    if (ev.detail && ev.detail.view === 'diskClean') ensureLoaded();
  });

  if ($section.classList.contains('active')) ensureLoaded();
})();
