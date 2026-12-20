'use strict';

/**
 * "Limpieza de disco" (workshop personal): escanea un disco/carpeta, rankea lo mas
 * pesado y detecta basura (desarrollo regenerable, temporales/papelera, caches,
 * archivos viejos y grandes) para mandarla a la Papelera.
 *
 * - El recorrido corre en un worker_thread (diskScanWorker.js); cancelar = terminate().
 * - Sin elevacion: lo que no se puede leer se saltea y se informa.
 * - Persistencia en userData:
 *     diskCleanup.json          -> { settings, exclusions[], history[] }
 *     diskCleanupLastScan.json  -> ultimo resultado completo (para reabrir sin re-escanear)
 * - Borrar = shell.trashItem (recuperable). Solo se aceptan rutas que salieron del
 *   ultimo escaneo y que no son carpetas protegidas del sistema/perfil.
 */
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { execFile } = require('child_process');
const os = require('os');
const { app, shell } = require('electron');
const { openAsAdmin } = require('../utils/adminLauncher');
const elevation = require('../utils/elevation');

const statePath = () => path.join(app.getPath('userData'), 'diskCleanup.json');
const lastScanPath = () => path.join(app.getPath('userData'), 'diskCleanupLastScan.json');

const MAX_HISTORY = 50;
const DEFAULT_SETTINGS = { root: 'C:\\', minFileMB: 100, ageMonths: 6 };
const TREE_MIN_BYTES = 50 * 1024 * 1024;

let worker = null;

/* ---------------- persistencia ---------------- */

function readJson(p, fallback) {
  try {
    if (!fs.existsSync(p)) return fallback;
    const raw = fs.readFileSync(p, 'utf8');
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch (_) { return fallback; }
}

function writeJson(p, data) {
  fs.writeFileSync(p, JSON.stringify(data), 'utf8');
}

function loadState() {
  const s = readJson(statePath(), {});
  return {
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
    exclusions: Array.isArray(s.exclusions) ? s.exclusions : [],
    history: Array.isArray(s.history) ? s.history : []
  };
}

function saveState(state) { writeJson(statePath(), state); }

/* ---------------- helpers ---------------- */

const norm = (p) => path.resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();
const isInside = (child, parent) => child === parent || child.startsWith(parent + '\\');

function diskInfo(root) {
  try {
    const st = fs.statfsSync(path.parse(path.resolve(root)).root);
    return { totalBytes: st.blocks * st.bsize, freeBytes: st.bavail * st.bsize };
  } catch (_) { return null; }
}

// Ubicaciones conocidas de temporales / caches. mode: 'folder' (se manda la carpeta
// entera a la Papelera), 'contents' (solo su contenido; la carpeta se queda) o
// 'recycle' (la Papelera misma: se vacia, no se mueve).
function knownPaths() {
  const env = process.env;
  const LOCAL = env.LOCALAPPDATA || '';
  const ROAMING = env.APPDATA || '';
  const HOME = env.USERPROFILE || '';
  const sysDrive = (env.SystemDrive || 'C:') + '\\';
  const winDir = env.SystemRoot || 'C:\\Windows';
  const k = (p, category, label, mode = 'folder', risk = 'safe') => ({ path: p, category, label, mode, risk });
  return [
    k(path.join(LOCAL, 'Temp'), 'temp', 'Temporales de usuario (%TEMP%)', 'contents'),
    k(path.join(winDir, 'Temp'), 'temp', 'Temporales de Windows', 'contents'),
    k(path.join(LOCAL, 'CrashDumps'), 'temp', 'Volcados de crash de apps', 'contents'),
    k(path.join(sysDrive, '$Recycle.Bin'), 'temp', 'Papelera de reciclaje (ocupa espacio hasta vaciarla)', 'recycle'),
    k(path.join(LOCAL, 'Microsoft', 'Windows', 'INetCache'), 'cache', 'Cache de Internet de Windows', 'contents'),
    k(path.join(ROAMING, 'Code', 'Cache'), 'cache', 'Cache de VS Code', 'contents'),
    k(path.join(ROAMING, 'Code', 'CachedData'), 'cache', 'Cache de VS Code (CachedData)', 'contents'),
    k(path.join(ROAMING, 'Code', 'CachedExtensionVSIXs'), 'cache', 'Instaladores de extensiones de VS Code', 'contents'),
    k(path.join(ROAMING, 'Code', 'logs'), 'cache', 'Logs de VS Code', 'contents'),
    k(path.join(LOCAL, 'npm-cache'), 'dev', 'Cache de npm (se re-descarga sola)'),
    k(path.join(LOCAL, 'Yarn', 'Cache'), 'dev', 'Cache de Yarn'),
    k(path.join(LOCAL, 'pnpm', 'store'), 'dev', 'Store de pnpm (se re-descarga en el proximo install)'),
    k(path.join(LOCAL, 'pnpm-cache'), 'dev', 'Cache de pnpm'),
    k(path.join(HOME, '.nuget', 'packages'), 'dev', 'Paquetes NuGet globales (se re-descargan en el proximo restore)'),
    k(path.join(LOCAL, 'NuGet', 'v3-cache'), 'dev', 'Cache HTTP de NuGet'),
    k(path.join(LOCAL, 'NuGet', 'plugins-cache'), 'dev', 'Cache de plugins de NuGet'),
    k(path.join(HOME, '.gradle', 'caches'), 'dev', 'Cache de Gradle'),
    k(path.join(HOME, '.gradle', 'wrapper', 'dists'), 'dev', 'Distribuciones de Gradle wrapper'),
    k(path.join(HOME, '.android', 'cache'), 'dev', 'Cache del SDK de Android'),
    k(path.join(LOCAL, 'pip', 'cache'), 'dev', 'Cache de pip')
  ].filter(x => x.path && path.isAbsolute(x.path));
}

// Carpetas que nunca se mandan a la Papelera enteras (su contenido puntual si).
function protectedRoots() {
  const env = process.env;
  const HOME = env.USERPROFILE || '';
  const list = [
    path.parse(path.resolve('C:\\')).root,
    env.SystemRoot || 'C:\\Windows',
    env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData,
    path.join(env.SystemDrive || 'C:', '\\Users'),
    HOME, env.APPDATA, env.LOCALAPPDATA,
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music', 'OneDrive', 'source', 'source\\repos']
      .map(d => path.join(HOME, d)),
    // Rutas reales de las carpetas conocidas (pueden estar redirigidas a OneDrive).
    ...commonFolders().map(f => f.path),
    env.OneDrive,
    app.getPath('userData'),
    path.resolve(__dirname, '..', '..')
  ];
  return list.filter(Boolean).map(norm);
}

/* ---------------- carpetas comunes ---------------- */

// Carpetas del usuario. app.getPath resuelve los Known Folders de Windows, asi que si
// Escritorio/Documentos estan redirigidos a OneDrive devuelve la ruta real.
function commonFolders() {
  const HOME = process.env.USERPROFILE || '';
  const safeGet = (name) => { try { return app.getPath(name); } catch (_) { return ''; } };
  const list = [
    { id: 'desktop',   label: 'Escritorio', icon: '&#x1F5A5;', path: safeGet('desktop') },
    { id: 'downloads', label: 'Descargas',  icon: '&#x2B07;',  path: safeGet('downloads') },
    { id: 'documents', label: 'Documentos', icon: '&#x1F4C4;', path: safeGet('documents') },
    { id: 'pictures',  label: 'Imagenes',   icon: '&#x1F5BC;', path: safeGet('pictures') },
    { id: 'videos',    label: 'Videos',     icon: '&#x1F3AC;', path: safeGet('videos') },
    { id: 'music',     label: 'Musica',     icon: '&#x1F3B5;', path: safeGet('music') },
    { id: 'onedrive',  label: 'OneDrive',   icon: '&#x2601;',  path: process.env.OneDrive || '' },
    { id: 'repos',     label: 'source\\repos', icon: '&#x1F4BB;', path: HOME ? path.join(HOME, 'source', 'repos') : '' },
    { id: 'home',      label: 'Mi perfil',  icon: '&#x1F464;', path: HOME }
  ];
  const seen = new Set();
  return list.filter((f) => {
    if (!f.path || !fs.existsSync(f.path)) return false;
    const n = norm(f.path);
    if (seen.has(n)) return false;
    seen.add(n);
    return true;
  });
}

// Tamano de cada carpeta comun segun el arbol del ultimo escaneo (si paso por ahi).
function commonFoldersWithSizes() {
  const scan = loadLastScan();
  const sizes = new Map();
  if (scan && scan.tree) {
    const walk = (n) => { sizes.set(norm(n.path), n.size); (n.children || []).forEach(walk); };
    walk(scan.tree);
  }
  return commonFolders().map(f => ({ ...f, scanSize: sizes.has(norm(f.path)) ? sizes.get(norm(f.path)) : null }));
}

let listWorker = null;
// Todo lo que se mostro en "Carpetas comunes": tambien se puede mandar a la Papelera.
const listedEntries = new Map();

function listFolder(p, onProgress = () => {}) {
  const root = path.resolve(String(p || ''));
  if (!path.isAbsolute(String(p || '')) || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return Promise.reject(new Error(`No existe la carpeta: ${root}`));
  }
  // Navegar rapido entre carpetas: el listado anterior se descarta.
  if (listWorker) { listWorker.terminate(); listWorker = null; }

  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'folderListWorker.js'), { workerData: { root } });
    listWorker = w;
    let finished = false;
    w.on('message', (msg) => {
      if (msg.type === 'progress') { onProgress({ ...msg, root }); return; }
      if (msg.type !== 'done') return;
      finished = true;
      if (listWorker === w) listWorker = null;
      for (const it of msg.result.items) {
        listedEntries.set(norm(it.path), { path: it.path, size: it.size, mode: it.isDir ? 'folder' : 'file' });
      }
      w.terminate();
      resolve(msg.result);
    });
    w.on('error', (e) => { if (!finished) { finished = true; if (listWorker === w) listWorker = null; reject(e); } });
    w.on('exit', () => {
      if (finished) return;
      finished = true;
      if (listWorker === w) listWorker = null;
      const e = new Error('Listado cancelado.');
      e.cancelled = true;
      reject(e);
    });
  });
}

// Arboles donde no se toca nada salvo excepciones explicitas (ej. Windows\Temp).
function forbiddenTrees() {
  const env = process.env;
  return [env.SystemRoot || 'C:\\Windows', env.ProgramFiles, env['ProgramFiles(x86)']]
    .filter(Boolean).map(norm);
}

function assertDeletable(p) {
  const n = norm(p);
  if (!path.isAbsolute(p) || path.parse(path.resolve(p)).root.toLowerCase() === n + '\\') {
    throw new Error('Ruta invalida.');
  }
  if (protectedRoots().includes(n)) throw new Error('Carpeta protegida: no se puede mandar entera a la Papelera.');
  const winTemp = norm(path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp'));
  if (forbiddenTrees().some(t => isInside(n, t)) && !isInside(n, winTemp)) {
    throw new Error('Esta dentro de una carpeta del sistema (Windows / Program Files).');
  }
}

/* ---------------- estado / vista ---------------- */

function loadLastScan() { return readJson(lastScanPath(), null); }

function getState() {
  const state = loadState();
  const lastScan = loadLastScan();
  return {
    ...state,
    lastScan,
    scanning: !!worker,
    commonFolders: commonFoldersWithSizes(),
    disk: diskInfo((lastScan && lastScan.root) || state.settings.root)
  };
}

function setSettings(patch) {
  const state = loadState();
  const s = { ...state.settings };
  if (patch && typeof patch.root === 'string' && patch.root.trim()) s.root = patch.root.trim();
  if (patch && Number(patch.minFileMB) > 0) s.minFileMB = Math.round(Number(patch.minFileMB));
  if (patch && Number(patch.ageMonths) >= 0) s.ageMonths = Math.round(Number(patch.ageMonths));
  state.settings = s;
  saveState(state);
  return getState();
}

/* ---------------- escaneo ---------------- */

function scan(opts, onProgress) {
  if (worker) return Promise.reject(new Error('Ya hay un escaneo en curso.'));
  const state = loadState();
  const settings = { ...state.settings };
  if (opts && opts.root) settings.root = String(opts.root).trim();
  if (opts && Number(opts.minFileMB) > 0) settings.minFileMB = Number(opts.minFileMB);
  if (opts && Number(opts.ageMonths) >= 0) settings.ageMonths = Number(opts.ageMonths);

  const root = path.resolve(settings.root);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return Promise.reject(new Error(`No existe la carpeta: ${root}`));
  }
  state.settings = settings;
  saveState(state);

  const disk = diskInfo(root);
  const oldBefore = new Date();
  oldBefore.setMonth(oldBefore.getMonth() - settings.ageMonths);

  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'diskScanWorker.js'), {
      workerData: {
        root,
        knownPaths: knownPaths(),
        exclusions: state.exclusions.map(e => e.path),
        minFileBytes: settings.minFileMB * 1024 * 1024,
        oldBeforeMs: oldBefore.getTime(),
        treeMinBytes: TREE_MIN_BYTES,
        homeDir: process.env.USERPROFILE || ''
      }
    });
    worker = w;
    let finished = false;
    const end = () => { finished = true; worker = null; };

    w.on('message', (msg) => {
      if (msg.type === 'progress') {
        onProgress({ ...msg, usedBytes: disk ? disk.totalBytes - disk.freeBytes : null });
        return;
      }
      if (msg.type !== 'done') return;
      end();
      const result = {
        ...msg.result,
        id: String(Date.now()),
        date: new Date().toISOString(),
        settings,
        disk,
        trashed: []
      };
      writeJson(lastScanPath(), result);
      const st = loadState();
      st.history.unshift({
        id: result.id,
        date: result.date,
        root,
        totalBytes: result.totalBytes,
        junkBytes: result.candidates.reduce((a, c) => a + c.size, 0),
        oldBytes: result.oldFiles.reduce((a, f) => a + f.size, 0),
        freeBytes: disk ? disk.freeBytes : null,
        diskTotalBytes: disk ? disk.totalBytes : null,
        files: result.files,
        skipped: result.skipped,
        durationMs: result.durationMs,
        freedBytes: 0
      });
      st.history = st.history.slice(0, MAX_HISTORY);
      saveState(st);
      w.terminate();
      resolve(getState());
    });
    w.on('error', (e) => { if (!finished) { end(); reject(e); } });
    w.on('exit', () => {
      if (finished) return;
      end();
      const e = new Error('Escaneo cancelado.');
      e.cancelled = true;
      reject(e);
    });
  });
}

function cancel() {
  if (!worker) return false;
  worker.terminate();
  return true;
}

/* ---------------- Papelera ---------------- */

// Todas las rutas que el usuario pudo ver en el ultimo escaneo (unicas que se aceptan).
function knownScanEntries(scan) {
  const map = new Map();
  const add = (p, size, mode) => { if (p && !map.has(norm(p))) map.set(norm(p), { path: p, size, mode: mode || 'folder' }); };
  for (const c of scan.candidates || []) add(c.path, c.size, c.mode);
  for (const f of scan.oldFiles || []) add(f.path, f.size, 'file');
  for (const f of scan.topFiles || []) add(f.path, f.size, 'file');
  const walkTree = (n) => { add(n.path, n.size, 'folder'); (n.children || []).forEach(walkTree); };
  if (scan.tree) walkTree(scan.tree);
  return map;
}

// gone = [{ path, size }] ya movidos a la Papelera.
function removeFromScan(scan, gone) {
  const goneN = gone.map(g => ({ n: norm(g.path), size: g.size || 0 }));
  const keep = (p) => !goneN.some(g => isInside(norm(p), g.n));
  scan.candidates = (scan.candidates || []).filter(c => keep(c.path));
  scan.oldFiles = (scan.oldFiles || []).filter(f => keep(f.path));
  scan.topFiles = (scan.topFiles || []).filter(f => keep(f.path));
  if (!scan.tree) return;

  // Arbol: cada item borrado descuenta su tamano de todas las carpetas que lo contienen
  // (sea un nodo del arbol, una carpeta chica o un archivo) y, si era un nodo, se saca.
  // Se ignoran items dentro de otro item borrado para no descontar dos veces.
  const roots = goneN.filter(g => !goneN.some(o => o !== g && o.n !== g.n && isInside(g.n, o.n)));
  for (const g of roots) {
    let node = scan.tree;
    while (node) {
      const np = norm(node.path);
      if (!isInside(g.n, np) || g.n === np) break;
      node.size = Math.max(0, node.size - g.size);
      const kids = node.children || [];
      const idx = kids.findIndex(c => norm(c.path) === g.n);
      if (idx >= 0) { kids.splice(idx, 1); break; }
      node = kids.find(c => isInside(g.n, norm(c.path)));
    }
  }
}

let trashCancelRequested = false;

// Cancela: en modo Papelera despues del item en curso (shell.trashItem de una carpeta no se
// puede cortar a mitad); en modo permanente corta en el proximo archivo.
function cancelTrash() {
  trashCancelRequested = true;
  return true;
}

const fmtCount = (n, one, many) => `${n.toLocaleString('es-UY')} ${n === 1 ? one : many}`;
const MAX_FAILURES = 1000;
const MAX_LEFTOVERS = 300;
const sleep = (ms) => new Promise(res => setTimeout(res, ms));

function addFailure(acc, p, e, isDir) {
  acc.failed++;
  if (acc.failures.length < MAX_FAILURES) acc.failures.push({ path: p, code: (e && e.code) || 'ERR', isDir: !!isDir });
}

// Windows: un archivo abierto por otro proceso (VS Code, antivirus, indexador) queda en
// "delete pending" y desaparece recien cuando el otro lo suelta, asi que el rmdir del padre
// puede dar ENOTEMPTY/EBUSY/EPERM aunque ya no quede nada. Reintentar con backoff (igual
// que fs.rm({ maxRetries })) resuelve casi todos esos falsos fallos.
async function withRetry(fn, codes, tries = 6) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (i >= tries - 1 || !codes.includes(e.code)) throw e;
      await sleep(60 * (i + 1));
    }
  }
}

/**
 * Borrado PERMANENTE de un archivo o carpeta, archivo por archivo, para poder informar
 * progreso real (bytes) y cortar al cancelar. Nunca sigue junctions/symlinks: borra el
 * link, no su destino. Lo bloqueado o sin permisos se anota en acc.failures y se sigue.
 */
async function deleteTree(p, acc, onTick) {
  if (trashCancelRequested) return;
  let st;
  try { st = await fs.promises.lstat(p); }
  catch (e) { if (e.code !== 'ENOENT') addFailure(acc, p, e, false); return; }

  if (st.isSymbolicLink()) {
    // Junction a carpeta -> rmdir; symlink a archivo -> unlink. Ninguno toca el destino.
    try { await fs.promises.unlink(p); }
    catch (_) {
      try { await fs.promises.rmdir(p); }
      catch (e) { addFailure(acc, p, e, true); }
    }
    return;
  }

  if (st.isDirectory()) {
    let names = [];
    try { names = await fs.promises.readdir(p); }
    catch (e) { addFailure(acc, p, e, true); return; }
    for (let i = 0; i < names.length; i += 16) {
      if (trashCancelRequested) return;
      await Promise.all(names.slice(i, i + 16).map(n => deleteTree(path.join(p, n), acc, onTick)));
    }
    if (trashCancelRequested) return;
    try { await withRetry(() => fs.promises.rmdir(p), ['ENOTEMPTY', 'EBUSY', 'EPERM']); }
    // ENOTEMPTY = quedo algo adentro: no es un fallo "propio" de la carpeta (el culpable
    // es el archivo de adentro, que ya se anoto o aparece en los restos).
    catch (e) { if (e.code !== 'ENOENT') addFailure(acc, p, e, true); }
    return;
  }

  try { await withRetry(() => fs.promises.unlink(p), ['EBUSY'], 3); }
  catch (e) {
    // Archivos de solo lectura (ej. .git/objects): sacar el atributo y reintentar.
    if (e.code === 'EPERM' || e.code === 'EACCES') {
      try { await fs.promises.chmod(p, 0o666); await withRetry(() => fs.promises.unlink(p), ['EBUSY', 'EPERM'], 3); }
      catch (e2) { addFailure(acc, p, e2, false); return; }
    } else if (e.code !== 'ENOENT') {
      addFailure(acc, p, e, false); return;
    } else { return; }
  }
  acc.bytes += st.size;
  acc.files++;
  onTick();
}

/**
 * Lo que REALMENTE quedo despues de un borrado parcial: los archivos que siguen existiendo
 * (no las carpetas padre que dieron ENOTEMPTY en cascada). Cada uno lleva el codigo de error
 * si lo hubo; sin codigo = estaba "delete pending" (otro proceso lo tenia abierto).
 */
async function collectLeftovers(roots, failures) {
  const codeByPath = new Map(failures.filter(f => !f.isDir).map(f => [norm(f.path), f.code]));
  const out = [];
  let total = 0;
  async function walk(p) {
    let st;
    try { st = await fs.promises.lstat(p); } catch (_) { return; }
    if (st.isDirectory() && !st.isSymbolicLink()) {
      let names = [];
      try { names = await fs.promises.readdir(p); }
      catch (e) {
        total++;
        if (out.length < MAX_LEFTOVERS) out.push({ path: p, size: 0, code: e.code || 'ERR', isDir: true });
        return;
      }
      for (const n of names) await walk(path.join(p, n));
      return;
    }
    total++;
    if (out.length < MAX_LEFTOVERS) out.push({ path: p, size: st.size, code: codeByPath.get(norm(p)) || null, isDir: false });
  }
  for (const r of roots) await walk(r);
  return { leftovers: out, leftoverCount: total };
}

/**
 * Manda `paths` a la Papelera (default) o los borra para siempre ({ permanent: true }),
 * de a uno. onProgress recibe:
 *   { phase: 'start', total, totalBytes, permanent }
 *   { phase: 'item', index, total, path, size, doneBytes }          antes de cada item
 *   { phase: 'child', index, path, childIndex, childTotal, moved, failed }  (Papelera + modo 'contents')
 *   { phase: 'bytes', index, path, size, deletedBytes, deletedFiles, failed } (permanente, throttled)
 *   { phase: 'itemDone', index, total, path, ok, error, partial, retryable, leftovers[], leftoverCount, doneBytes }
 */
async function trash(paths, onProgress = () => {}, { permanent = false } = {}) {
  const scan = loadLastScan();
  // Rutas aceptadas = las del ultimo escaneo + las listadas en "Carpetas comunes".
  const entries = scan ? knownScanEntries(scan) : new Map();
  for (const [k, v] of listedEntries) if (!entries.has(k)) entries.set(k, v);
  const list = Array.isArray(paths) ? paths : [];
  const results = [];
  const fullyGone = [];
  const totalBytes = list.reduce((a, p) => a + ((entries.get(norm(p)) || {}).size || 0), 0);
  let doneBytes = 0;
  let cancelled = false;
  trashCancelRequested = false;
  onProgress({ phase: 'start', total: list.length, totalBytes, permanent });

  for (let index = 0; index < list.length; index++) {
    if (trashCancelRequested) { cancelled = true; break; }
    const p = list[index];
    const entry = entries.get(norm(p));
    const size = (entry && entry.size) || 0;
    onProgress({ phase: 'item', index, total: list.length, path: p, size, doneBytes });
    let result;
    try {
      if (!entry) throw new Error('La ruta no salio del ultimo escaneo.');
      if (entry.mode === 'recycle') throw new Error('La Papelera se vacia con "Vaciar Papelera".');
      if (!fs.existsSync(entry.path)) { fullyGone.push({ path: entry.path, size: 0 }); throw new Error('Ya no existe.'); }
      if (entry.mode !== 'contents') assertDeletable(entry.path);

      if (permanent) {
        // Contenido (Temp/caches): se borran los hijos y la carpeta queda.
        const targets = entry.mode === 'contents'
          ? fs.readdirSync(entry.path).map(n => path.join(entry.path, n))
          : [entry.path];
        const acc = { bytes: 0, files: 0, failed: 0, failures: [] };
        let lastEmit = 0;
        const tick = (force) => {
          const now = Date.now();
          if (!force && now - lastEmit < 150) return;
          lastEmit = now;
          onProgress({ phase: 'bytes', index, path: entry.path, size, deletedBytes: acc.bytes, deletedFiles: acc.files, failed: acc.failed });
        };
        for (const t of targets) {
          if (trashCancelRequested) break;
          await deleteTree(t, acc, () => tick(false));
        }
        tick(true);
        const wasCancelled = trashCancelRequested;
        // Que quedo de verdad (archivos), en vez de contar las carpetas padre con ENOTEMPTY.
        const { leftovers, leftoverCount } = await collectLeftovers(
          entry.mode === 'contents' ? targets : [entry.path], acc.failures);
        const complete = !wasCancelled && leftoverCount === 0;
        result = {
          path: entry.path,
          ok: acc.files > 0 || complete,
          freedBytes: acc.bytes,
          partial: !complete,
          deletedFiles: acc.files,
          failed: leftoverCount,
          leftovers,
          leftoverCount,
          retryable: !complete,
          error: !complete && !wasCancelled && leftoverCount
            ? `Quedaron ${fmtCount(leftoverCount, 'archivo', 'archivos')} sin borrar (en uso o sin permisos).`
            : undefined
        };
        if (complete) fullyGone.push({ path: entry.path, size: entry.size });
      } else if (entry.mode === 'contents') {
        // Temp / caches: se mandan los hijos; lo bloqueado (en uso) se saltea.
        let moved = 0; let failed = 0; let lastEmit = 0;
        const leftovers = [];
        const children = fs.readdirSync(entry.path);
        for (let i = 0; i < children.length; i++) {
          if (trashCancelRequested) break;
          const child = path.join(entry.path, children[i]);
          try { await shell.trashItem(child); moved++; }
          catch (e) {
            failed++;
            if (leftovers.length < MAX_LEFTOVERS) {
              let isDir = false; let csize = 0;
              try { const cst = fs.lstatSync(child); isDir = cst.isDirectory(); csize = isDir ? 0 : cst.size; } catch (_) { /* ignore */ }
              leftovers.push({ path: child, size: csize, code: 'EN USO', isDir });
            }
          }
          const now = Date.now();
          if (now - lastEmit > 150 || i === children.length - 1) {
            lastEmit = now;
            onProgress({ phase: 'child', index, path: entry.path, childIndex: i + 1, childTotal: children.length, moved, failed });
          }
        }
        const complete = moved + failed === children.length;
        const freed = complete && !failed ? entry.size : 0;
        result = {
          path: entry.path, ok: moved > 0 || children.length === 0, moved, failed, freedBytes: freed,
          partial: failed > 0 || !complete, leftovers, leftoverCount: failed, retryable: failed > 0 || !complete,
          error: failed ? `Quedaron ${fmtCount(failed, 'elemento', 'elementos')} sin mover (en uso).` : undefined
        };
        // La carpeta queda vacia (< 50 MB): sale del arbol igual que si se hubiera borrado.
        if (freed) fullyGone.push({ path: entry.path, size: entry.size });
      } else {
        try { await shell.trashItem(entry.path); }
        catch (e) {
          const err = new Error(`Windows no lo pudo mover a la Papelera (${e.message || e}). Puede haber archivos en uso.`);
          err.retryable = true;
          throw err;
        }
        result = { path: entry.path, ok: true, freedBytes: entry.size };
        fullyGone.push({ path: entry.path, size: entry.size });
      }
    } catch (e) {
      result = { path: p, ok: false, error: e.message || String(e), retryable: !!e.retryable };
    }
    results.push(result);
    doneBytes += size;
    onProgress({ phase: 'itemDone', index, total: list.length, path: result.path, ok: result.ok, error: result.error, partial: !!result.partial, retryable: !!result.retryable, leftovers: result.leftovers || [], leftoverCount: result.leftoverCount || 0, doneBytes });
  }
  if (trashCancelRequested && results.length < list.length) cancelled = true;
  if (trashCancelRequested && results.some(r => r.partial)) cancelled = true;
  trashCancelRequested = false;

  const freedBytes = results.reduce((a, r) => a + (r.freedBytes || 0), 0);
  for (const g of fullyGone) {
    const n = norm(g.path);
    for (const k of Array.from(listedEntries.keys())) if (isInside(k, n)) listedEntries.delete(k);
  }
  if (scan) {
    removeFromScan(scan, fullyGone);
    scan.trashed = [...(scan.trashed || []), ...results.filter(r => r.ok).map(r => ({ path: r.path, freedBytes: r.freedBytes || 0, permanent, date: new Date().toISOString() }))];
    writeJson(lastScanPath(), scan);

    const st = loadState();
    const h = st.history.find(x => x.id === scan.id);
    if (h) {
      h.freedBytes = (h.freedBytes || 0) + freedBytes;
      if (permanent) h.deletedBytes = (h.deletedBytes || 0) + freedBytes;
    }
    saveState(st);
  }

  return { results, freedBytes, cancelled, skippedCount: list.length - results.length, state: getState() };
}

/* ---------------- quien tiene abierto un archivo ---------------- */

const WHO_LOCKS_SCRIPT = path.resolve(__dirname, '..', '..', 'scripts', 'disk', 'who-locks.ps1');
const MAX_LOCK_QUERY = 60;

/**
 * Para los archivos que quedaron sin borrar: que proceso los tiene abiertos (Restart
 * Manager, sin admin). Devuelve { results: [{ path, processes }], summary: [{ name, pid, app, files }] }.
 */
async function whoLocks(paths) {
  const list = (Array.isArray(paths) ? paths : []).map(String).filter(p => path.isAbsolute(p)).slice(0, MAX_LOCK_QUERY);
  if (!list.length) return { results: [], summary: [] };
  const stamp = Date.now();
  const inFile = path.join(os.tmpdir(), `devlauncher-wholocks-in-${stamp}.json`);
  const outFile = path.join(os.tmpdir(), `devlauncher-wholocks-out-${stamp}.json`);
  fs.writeFileSync(inFile, JSON.stringify(list), 'utf8');
  try {
    await new Promise((resolve, reject) => {
      execFile(POWERSHELL_EXE,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WHO_LOCKS_SCRIPT, '-InFile', inFile, '-OutFile', outFile],
        { windowsHide: true, timeout: 60000 },
        (err, _o, stderr) => (err && !fs.existsSync(outFile) ? reject(new Error(String(stderr || err.message).trim())) : resolve()));
    });
    const r = readResultFile(outFile);
    if (!r) throw new Error('No se pudo averiguar que proceso usa los archivos.');
    if (r.error) throw new Error(r.error);
    const results = (r.results || []).map(x => ({ path: x.path, processes: Array.isArray(x.processes) ? x.processes : (x.processes ? [x.processes] : []) }));
    const byPid = new Map();
    for (const x of results) {
      for (const pr of x.processes) {
        const k = pr.pid;
        if (!byPid.has(k)) byPid.set(k, { pid: pr.pid, name: pr.name || null, app: pr.app || null, files: 0 });
        byPid.get(k).files++;
      }
    }
    return { results, summary: Array.from(byPid.values()).sort((a, b) => b.files - a.files) };
  } finally {
    for (const f of [inFile, outFile]) { try { fs.unlinkSync(f); } catch (_) { /* ignore */ } }
  }
}

/* ---------------- Papeleras de todos los usuarios ---------------- */

const RECYCLE_SCRIPT = path.resolve(__dirname, '..', '..', 'scripts', 'disk', 'recycle-bins.ps1');
const POWERSHELL_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const SID_RE = /^S-1-[0-9-]+$/;
let currentSidCache = null;

function currentUserSid() {
  if (currentSidCache) return Promise.resolve(currentSidCache);
  return new Promise((resolve) => {
    execFile(POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-Command', '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],
      { windowsHide: true },
      (err, stdout) => {
        const sid = String(stdout || '').trim();
        currentSidCache = !err && SID_RE.test(sid) ? sid : null;
        resolve(currentSidCache);
      });
  });
}

function readResultFile(file) {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
  if (!raw) return null;
  try { const j = JSON.parse(raw); return j && j.done ? j : null; }
  catch (_) { return null; } // todavia escribiendo
}

/**
 * Corre scripts/disk/recycle-bins.ps1. Con elevate=true (y la app sin admin) pasa por
 * openAsAdmin (UAC, fire-and-forget) y espera el JSON de salida haciendo polling.
 */
async function runRecycleScript(action, { sids = [], elevate = false } = {}) {
  const outFile = path.join(os.tmpdir(), `devlauncher-recyclebins-${Date.now()}.json`);
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', RECYCLE_SCRIPT, '-Action', action, '-OutFile', outFile];
  if (sids.length) args.push('-Sids', sids.join(','));

  const alreadyAdmin = await elevation.isElevated();
  try {
    if (!elevate || alreadyAdmin) {
      await new Promise((resolve, reject) => {
        execFile(POWERSHELL_EXE, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
          (err, _o, stderr) => (err && !fs.existsSync(outFile) ? reject(new Error(String(stderr || err.message).trim())) : resolve()));
      });
      const r = readResultFile(outFile);
      if (!r) throw new Error('El script no devolvio resultado.');
      return { ...r, elevated: alreadyAdmin };
    }

    await openAsAdmin(POWERSHELL_EXE, args); // throws "UAC cancelado por el usuario."
    const deadline = Date.now() + 15 * 60 * 1000;
    while (Date.now() < deadline) {
      await new Promise(res => setTimeout(res, 500));
      const r = readResultFile(outFile);
      if (r) return { ...r, elevated: true };
    }
    throw new Error('El proceso elevado no termino a tiempo (15 min).');
  } finally {
    try { fs.unlinkSync(outFile); } catch (_) { /* ignore */ }
  }
}

async function listRecycleBins({ elevate = false } = {}) {
  const [r, mySid] = await Promise.all([runRecycleScript('list', { elevate }), currentUserSid()]);
  if (r.fatal) throw new Error(r.fatal);
  const bins = (r.bins || []).map(b => ({
    ...b,
    isCurrent: !!mySid && b.sid === mySid,
    system: b.sid === 'S-1-5-18'
  })).sort((a, b) => b.sizeBytes - a.sizeBytes);
  return { bins, errors: r.errors || [], elevated: r.elevated, date: new Date().toISOString() };
}

async function emptyRecycleBins(sids) {
  const list = (Array.isArray(sids) ? sids : []).map(String).filter(s => SID_RE.test(s));
  if (!list.length) throw new Error('No se eligio ninguna papelera.');
  const mySid = await currentUserSid();
  // Solo la propia -> sin UAC. Si hay alguna de otro usuario -> elevado.
  const elevate = !(mySid && list.every(s => s === mySid));
  const r = await runRecycleScript('empty', { sids: list, elevate });
  if (r.fatal) throw new Error(r.fatal);
  const emptied = r.emptied || [];
  return {
    emptied,
    freedBytes: emptied.reduce((a, e) => a + (e.freedBytes || 0), 0),
    errors: r.errors || [],
    elevated: r.elevated
  };
}

function emptyRecycleBin() {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Clear-RecycleBin -Force -ErrorAction Stop'],
      { windowsHide: true },
      (err, _stdout, stderr) => {
        // Papelera ya vacia -> PowerShell tira error; no es un fallo real.
        if (err && !/empty|vac/i.test(String(stderr))) return reject(new Error(String(stderr || err.message).trim()));
        const scan = loadLastScan();
        if (scan) {
          scan.candidates = (scan.candidates || []).filter(c => c.mode !== 'recycle');
          writeJson(lastScanPath(), scan);
        }
        resolve(getState());
      });
  });
}

/* ---------------- exclusiones ---------------- */

function addExclusion(p) {
  const clean = String(p || '').trim().replace(/[\\/]+$/, '');
  if (!clean || !path.isAbsolute(clean)) throw new Error('Ruta invalida.');
  const state = loadState();
  if (!state.exclusions.some(e => norm(e.path) === norm(clean))) {
    state.exclusions.push({ path: clean, addedAt: new Date().toISOString() });
    saveState(state);
  }
  // Que desaparezca ya de la lista de basura, sin re-escanear.
  const scan = loadLastScan();
  if (scan) {
    const n = norm(clean);
    scan.candidates = (scan.candidates || []).filter(c => !isInside(norm(c.path), n));
    scan.oldFiles = (scan.oldFiles || []).filter(f => !isInside(norm(f.path), n));
    writeJson(lastScanPath(), scan);
  }
  return getState();
}

function removeExclusion(p) {
  const state = loadState();
  state.exclusions = state.exclusions.filter(e => norm(e.path) !== norm(p));
  saveState(state);
  return getState();
}

function clearHistory() {
  const state = loadState();
  state.history = [];
  saveState(state);
  return getState();
}

module.exports = {
  getState, setSettings, scan, cancel, trash, cancelTrash, emptyRecycleBin, listFolder,
  listRecycleBins, emptyRecycleBins, whoLocks,
  addExclusion, removeExclusion, clearHistory
};
