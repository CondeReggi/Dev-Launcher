'use strict';

/**
 * Worker del escaneo de disco ("Limpieza de disco"). Corre en un worker_thread para que
 * recorrer todo C: (millones de archivos, I/O sincronico) no congele el main process.
 *
 * Entrada (workerData): { root, knownPaths: [{ path, category, label, risk, mode }],
 *   exclusions: [path], minFileBytes, oldBeforeMs, treeMinBytes }
 * Salida (postMessage): { type: 'progress', ... } periodicos y un { type: 'done', result }.
 *
 * No sigue junctions/symlinks (dirent.isSymbolicLink) -> evita loops tipo
 * "Application Data" y no cuenta dos veces lo mismo. Lo que no se puede leer
 * (EPERM/EACCES sin admin) se saltea y se cuenta en `skipped`.
 */
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const {
  root, knownPaths, exclusions, minFileBytes, oldBeforeMs, treeMinBytes, homeDir
} = workerData;

// Basura dentro del perfil de OTRO usuario de la maquina (C:\Users\<otro>\...): se
// lista, pero como "revisar" para que no se seleccione junto con lo propio.
const lowerHome = String(homeDir || '').replace(/[\\/]+$/, '').toLowerCase();
const lowerUsersRoot = lowerHome ? path.dirname(lowerHome) : '';
function otherUser(lowerPath, rule) {
  if (!lowerUsersRoot || !lowerPath.startsWith(lowerUsersRoot + '\\')) return rule;
  if (lowerPath === lowerHome || lowerPath.startsWith(lowerHome + '\\')) return rule;
  return { ...rule, risk: 'review', label: `${rule.label} — perfil de otro usuario` };
}

const TOP_FILES = 200;
const MAX_OLD_FILES = 500;
const MAX_TREE_CHILDREN = 60;
const MAX_SKIPPED_SAMPLE = 50;
const SUBDIR_CONCURRENCY = 8;
const ARCHIVE_EXT = new Set(['.exe', '.msi', '.iso', '.zip', '.rar', '.7z', '.tar', '.gz', '.img', '.vhd', '.vhdx']);

const norm = (p) => p.replace(/[\\/]+$/, '').toLowerCase();
const known = new Map(knownPaths.map(k => [norm(k.path), k]));
const excl = exclusions.map(norm);
const isExcluded = (lp) => excl.some(e => lp === e || lp.startsWith(e + '\\'));

// Carpetas de proyecto regenerables, detectadas por nombre + archivo "marca" en el padre.
const PROJECT_MARKERS = {
  csproj: (files) => files.some(f => /\.(cs|vb|fs)proj$/i.test(f)),
  sln:    (files) => files.some(f => /\.slnx?$/i.test(f)),
  npm:    (files) => files.includes('package.json'),
  maven:  (files) => files.includes('pom.xml'),
  gradle: (files) => files.some(f => /^(build|settings)\.gradle(\.kts)?$/i.test(f))
};
const DEV_RULES = {
  'node_modules':   { marker: null,     label: 'node_modules (npm install lo regenera)' },
  'bin':            { marker: 'csproj', label: 'bin/ de .NET (se regenera al compilar)' },
  'obj':            { marker: 'csproj', label: 'obj/ de .NET (se regenera al compilar)' },
  '.vs':            { marker: 'sln',    label: '.vs/ de Visual Studio (cache del IDE)' },
  'dist':           { marker: 'npm',    label: 'dist/ (build de frontend)' },
  'build':          { marker: 'npm',    label: 'build/ (build de frontend)' },
  '.next':          { marker: 'npm',    label: '.next/ (cache de Next.js)' },
  '.angular':       { marker: 'npm',    label: '.angular/ (cache de Angular CLI)' },
  '.turbo':         { marker: 'npm',    label: '.turbo/ (cache de Turborepo)' },
  '.parcel-cache':  { marker: 'npm',    label: '.parcel-cache/' },
  '.expo':          { marker: 'npm',    label: '.expo/ (cache de Expo)' },
  'target':         { marker: 'maven',  label: 'target/ de Maven (mvn package lo regenera)' },
  '.gradle':        { marker: 'gradle', label: '.gradle/ del proyecto (cache de Gradle)' }
};

// Carpetas de cache de navegadores Chromium (dentro de "...\User Data\<perfil>\").
const BROWSER_CACHE_DIRS = new Set(['cache', 'code cache', 'gpucache']);

const stats = { files: 0, dirs: 0, bytes: 0, skipped: 0, skippedSample: [] };
let topFiles = [];
let oldFiles = [];
const candidates = [];
let currentDir = root;
let lastProgress = 0;

function pushTop(item) {
  topFiles.push(item);
  if (topFiles.length > TOP_FILES * 2) {
    topFiles.sort((a, b) => b.size - a.size);
    topFiles = topFiles.slice(0, TOP_FILES);
  }
}

function pushOld(item) {
  oldFiles.push(item);
  if (oldFiles.length > MAX_OLD_FILES * 2) {
    oldFiles.sort((a, b) => b.size - a.size);
    oldFiles = oldFiles.slice(0, MAX_OLD_FILES);
  }
}

function progress(force) {
  const now = Date.now();
  if (!force && now - lastProgress < 250) return;
  lastProgress = now;
  parentPort.postMessage({
    type: 'progress',
    currentDir, files: stats.files, dirs: stats.dirs, bytes: stats.bytes, skipped: stats.skipped
  });
}

function skip(dir, err) {
  stats.skipped++;
  if (stats.skippedSample.length < MAX_SKIPPED_SAMPLE) {
    stats.skippedSample.push({ path: dir, code: (err && err.code) || 'ERR' });
  }
}

/**
 * Recorre `dir` y devuelve { size, node } donde node es el nodo del arbol (solo si la
 * carpeta pesa >= treeMinBytes). `flagged` = ya estamos dentro de un candidato a basura
 * (no se marcan candidatos anidados, ej. node_modules dentro de node_modules).
 */
// Async: los stat corren en paralelo en el threadpool de libuv (~4x mas rapido que
// statSync en NTFS). Subcarpetas de a SUBDIR_CONCURRENCY para acotar lo pendiente.
async function walk(dir, flagged) {
  currentDir = dir;
  stats.dirs++;
  progress(false);

  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
  catch (e) { skip(dir, e); return { size: 0, node: null }; }

  const lowerDir = dir.toLowerCase();
  const excluded = isExcluded(lowerDir);
  const fileNames = [];
  const subdirs = [];
  const stats$ = [];
  let size = 0;

  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) { subdirs.push(ent.name); continue; }
    if (!ent.isFile()) continue;
    fileNames.push(ent.name);
    const full = path.join(dir, ent.name);
    stats$.push(fs.promises.stat(full).then((st) => {
      stats.files++;
      stats.bytes += st.size;
      size += st.size;
      if (st.size < minFileBytes) return;
      const item = { path: full, size: st.size, mtimeMs: st.mtimeMs, ext: path.extname(ent.name).toLowerCase() };
      pushTop(item);
      if (!flagged && !excluded && st.mtimeMs < oldBeforeMs) {
        pushOld({ ...item, archive: ARCHIVE_EXT.has(item.ext) });
      }
    }, () => { /* pagefile.sys, hiberfil.sys, archivos bloqueados */ }));
  }
  await Promise.all(stats$);

  const jobs = subdirs.map((name) => {
    const full = path.join(dir, name);
    const lowerFull = full.toLowerCase();
    let rule = null;
    if (!flagged && !isExcluded(lowerFull)) {
      const k = known.get(lowerFull);
      if (k) {
        rule = { category: k.category, label: k.label, risk: k.risk || 'safe', mode: k.mode || 'folder' };
      } else {
        const lowerName = name.toLowerCase();
        const dev = DEV_RULES[lowerName];
        if (dev && (!dev.marker || PROJECT_MARKERS[dev.marker](fileNames))) {
          rule = { category: 'dev', label: dev.label, risk: 'safe', mode: 'folder' };
        } else if (lowerName.endsWith('.avd') && lowerDir.endsWith('\\.android\\avd')) {
          rule = { category: 'dev', label: 'AVD del emulador Android (lo usa "Iniciar emulador")', risk: 'review', mode: 'folder' };
        } else if (BROWSER_CACHE_DIRS.has(lowerName) && lowerFull.includes('\\user data\\')) {
          rule = { category: 'cache', label: 'Cache de navegador (Chrome/Edge/Brave)', risk: 'safe', mode: 'contents' };
        }
      }
    }
    return { full, rule };
  });

  const children = [];
  for (let i = 0; i < jobs.length; i += SUBDIR_CONCURRENCY) {
    const batch = jobs.slice(i, i + SUBDIR_CONCURRENCY);
    const results = await Promise.all(batch.map(j => walk(j.full, flagged || !!j.rule)));
    results.forEach((r, idx) => {
      const { full, rule } = batch[idx];
      size += r.size;
      if (rule && r.size > 0) candidates.push({ path: full, size: r.size, ...otherUser(full.toLowerCase(), rule) });
      if (r.node) children.push(r.node);
    });
  }

  let node = null;
  if (size >= treeMinBytes) {
    children.sort((a, b) => b.size - a.size);
    node = { name: path.basename(dir) || dir, path: dir, size, children: children.slice(0, MAX_TREE_CHILDREN) };
  }
  return { size, node };
}

async function main() {
  const started = Date.now();
  const r = await walk(root, false);
  progress(true);
  topFiles.sort((a, b) => b.size - a.size);
  oldFiles.sort((a, b) => b.size - a.size);
  oldFiles = oldFiles.slice(0, MAX_OLD_FILES);
  candidates.sort((a, b) => b.size - a.size);

  parentPort.postMessage({
    type: 'done',
    result: {
      root,
      durationMs: Date.now() - started,
      totalBytes: r.size,
      files: stats.files,
      dirs: stats.dirs,
      skipped: stats.skipped,
      skippedSample: stats.skippedSample,
      tree: r.node || { name: root, path: root, size: r.size, children: [] },
      topFiles: topFiles.slice(0, TOP_FILES),
      oldFiles,
      candidates
    }
  });
}

main().catch((e) => { throw e; });
