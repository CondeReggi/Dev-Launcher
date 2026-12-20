'use strict';

/**
 * Worker de "Carpetas comunes": lista los hijos INMEDIATOS de una carpeta con su tamano
 * recursivo (subcarpetas) o propio (archivos). A diferencia de diskScanWorker no poda
 * nada: devuelve todos los hijos, aunque pesen poco.
 *
 * workerData: { root }
 * postMessage: { type: 'progress', current, index, total } y { type: 'done', result }
 */
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const { root } = workerData;
const SUBDIR_CONCURRENCY = 8;

// Tamano recursivo de una carpeta (sin seguir junctions/symlinks).
async function dirSize(dir, acc) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
  catch (_) { acc.skipped++; return; }
  const subs = [];
  const stats$ = [];
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) { subs.push(full); continue; }
    if (!ent.isFile()) continue;
    stats$.push(fs.promises.stat(full).then((st) => {
      acc.size += st.size;
      acc.files++;
      if (st.mtimeMs > acc.mtimeMs) acc.mtimeMs = st.mtimeMs;
    }, () => {}));
  }
  await Promise.all(stats$);
  for (let i = 0; i < subs.length; i += SUBDIR_CONCURRENCY) {
    await Promise.all(subs.slice(i, i + SUBDIR_CONCURRENCY).map(s => dirSize(s, acc)));
  }
}

async function main() {
  const started = Date.now();
  let entries;
  try { entries = await fs.promises.readdir(root, { withFileTypes: true }); }
  catch (e) { throw new Error(`No se pudo leer ${root}: ${e.code || e.message}`); }

  const items = [];
  const dirs = entries.filter(e => e.isDirectory() && !e.isSymbolicLink());
  const files = entries.filter(e => e.isFile() && !e.isSymbolicLink());

  await Promise.all(files.map(async (ent) => {
    const full = path.join(root, ent.name);
    try {
      const st = await fs.promises.stat(full);
      items.push({ name: ent.name, path: full, isDir: false, size: st.size, files: 1, mtimeMs: st.mtimeMs });
    } catch (_) { /* bloqueado */ }
  }));

  let lastEmit = 0;
  for (let i = 0; i < dirs.length; i++) {
    const full = path.join(root, dirs[i].name);
    const now = Date.now();
    if (now - lastEmit > 150) {
      lastEmit = now;
      parentPort.postMessage({ type: 'progress', current: full, index: i, total: dirs.length });
    }
    const acc = { size: 0, files: 0, skipped: 0, mtimeMs: 0 };
    await dirSize(full, acc);
    items.push({ name: dirs[i].name, path: full, isDir: true, size: acc.size, files: acc.files, skipped: acc.skipped, mtimeMs: acc.mtimeMs || null });
  }

  items.sort((a, b) => b.size - a.size);
  parentPort.postMessage({
    type: 'done',
    result: {
      path: root,
      size: items.reduce((a, x) => a + x.size, 0),
      files: items.reduce((a, x) => a + x.files, 0),
      items,
      durationMs: Date.now() - started,
      date: new Date().toISOString()
    }
  });
}

main().catch((e) => { throw e; });
