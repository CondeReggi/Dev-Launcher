'use strict';

/**
 * Entrenamiento (calistenia). Persistencia JSON en `userData/calistenia.json`
 * (sin secretos, no va al repo). Mismo contrato que deudasService: cada mutacion
 * devuelve el estado completo y computado (`computeState`) para que el renderer
 * re-renderice de una sola fuente de verdad.
 *
 * v3: las rutinas son Rutina -> Bloques -> Prescripciones (ver el motor
 * `renderer/views/calisteniaEngine.js`, compartido con el renderer). La primera
 * carga de un archivo v2 lo copia a `calistenia.v2.bak.json` y convierte cada
 * rutina en bloques equivalentes (mismas series, reps y descansos); las sesiones
 * historicas no se tocan. Las sesiones nuevas guardan `entries[]` (lo planificado
 * y lo ejecutado por serie) ademas del agregado legacy `results[]`.
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const catalog = require('../config/calistenia.catalog');
const engine = require('../renderer/views/calisteniaEngine');

const {
  CATEGORIES, PATTERN_INDEX, MUSCLES, EQUIPMENT, MODALITIES,
  SEED_EXERCISES, SEED_BY_ID, QUICK_TEMPLATES, WEEKLY_TEMPLATE, MUSCLE_GROUPS, LEVELS, TYPES, FOCUS_LIST,
  SESSION_KINDS, SESSION_STATUS, SESSION_STATUS_LABELS, CONDITIONS, DISCOMFORT_ZONES, ZONE_MUSCLES, LEVEL_DIFFICULTY,
  REP_SECONDS, WARMUP_BLOCK, COOLDOWN_BLOCK, TEMPLATE_LIBRARY, BLOCK_TEMPLATES, GROUP_STYLE_OPTIONS,
  QUICK_FOCUS_POOLS, QUICK_DURATIONS, LOW_IMPACT_ALT, legacyMuscleFor, inferTaxonomy
} = catalog;

const DATA_VERSION = 3;
const CONDITION_KEYS = CONDITIONS.map(c => c.key);
const MODALITY_KEYS = MODALITIES.map(m => m.key);
const MODALITY_BY_KEY = engine.modalityMap(MODALITIES);
const CATEGORY_KEYS = CATEGORIES.map(c => c.key);
const EQUIPMENT_KEYS = EQUIPMENT.map(e => e.key);
const SUGGESTION_TTL = 14 * 24 * 3600 * 1000;
const MAX_SESSIONS = 3000;
const MAX_ENTRIES = 4000;

const filePath = () => path.join(app.getPath('userData'), 'calistenia.json');
const backupPath = () => path.join(app.getPath('userData'), 'calistenia.v2.bak.json');

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function num(v, def = 0) {
  const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).replace(',', '.'));
  return Number.isFinite(n) ? n : def;
}
function clampInt(v, min, max, def) {
  let n = Math.round(num(v, def));
  if (n < min) n = min;
  if (max != null && n > max) n = max;
  return n;
}
function optInt(v, min, max) {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(num(v, NaN));
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}
function optNum(v, min, max) {
  if (v === null || v === undefined || v === '') return null;
  const n = num(v, NaN);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
}
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max || 500);
const strList = (v, max) => (Array.isArray(v) ? v : String(v || '').split(','))
  .map(x => str(x, 60)).filter(Boolean).slice(0, max || 20);

function seedExercises() { return SEED_EXERCISES.map(e => JSON.parse(JSON.stringify(e))); }

function emptyState() {
  return {
    version: DATA_VERSION, exercises: seedExercises(), routines: [], videoRoutines: [], sessions: [],
    weeklyPlan: null, suggestionDecisions: {}, blockLibrary: []
  };
}

/* ====================================================================== */
/*  Carga + migracion                                                     */
/* ====================================================================== */

function migrateExercise(e, i) {
  if (e.baseId === undefined) e.baseId = null;
  if (typeof e.difficulty !== 'number') e.difficulty = LEVEL_DIFFICULTY[e.level] || 3;
  if (typeof e.active !== 'boolean') e.active = true;
  if (typeof e.favorite !== 'boolean') e.favorite = false;
  if (typeof e.custom !== 'boolean') e.custom = false;
  if (typeof e.order !== 'number') e.order = i;
  if (typeof e.lowImpact !== 'boolean') e.lowImpact = false;
  if (!TYPES.includes(e.type)) e.type = 'reps';
  const seed = SEED_BY_ID[e.id];
  if (!CATEGORY_KEYS.includes(e.category) || !PATTERN_INDEX[e.pattern]) {
    const t = seed ? { category: seed.category, pattern: seed.pattern } : inferTaxonomy(e);
    e.category = t.category; e.pattern = t.pattern;
  }
  const fill = (key, fallback) => { if (!Array.isArray(e[key])) e[key] = seed ? seed[key].slice() : fallback; };
  fill('secondaryPatterns', []);
  fill('musclesPrimary', []);
  fill('musclesSecondary', []);
  fill('equipment', []);
  fill('aliases', []);
  if (!Array.isArray(e.tags)) e.tags = [];
  if (typeof e.videoUrl !== 'string') e.videoUrl = '';
  if (typeof e.description !== 'string') e.description = '';
  if (!e.muscle || !MUSCLE_GROUPS.includes(e.muscle)) e.muscle = legacyMuscleFor(e.category, e.pattern);
}

function migrateRoutine(r) {
  if (typeof r.favorite !== 'boolean') r.favorite = false;
  if (typeof r.archived !== 'boolean') r.archived = false;
  if (typeof r.description !== 'string') r.description = '';
  if (typeof r.notes !== 'string') r.notes = '';
  if (!Array.isArray(r.tags)) r.tags = [];
  if (!r.defaults || typeof r.defaults !== 'object') r.defaults = { restBetweenExercisesSec: null, restBetweenRoundsSec: null, restBetweenBlocksSec: 90 };
  if (!Array.isArray(r.blocks)) {
    r.blocks = engine.legacyToBlocks(r);
    r.migratedFrom = r.kind === 'emom' ? 'emom' : 'standard';
  }
  delete r.items; delete r.emom; delete r.kind;
}

function migrate(data) {
  if (!data || typeof data !== 'object') return emptyState();
  if (!Array.isArray(data.routines)) data.routines = [];
  if (!Array.isArray(data.videoRoutines)) data.videoRoutines = [];
  if (!Array.isArray(data.sessions)) data.sessions = [];
  if (!Array.isArray(data.blockLibrary)) data.blockLibrary = [];

  data.videoRoutines.forEach(v => {
    if (typeof v.title !== 'string') v.title = String(v.title || '');
    if (typeof v.url !== 'string') v.url = String(v.url || '');
    if (typeof v.note !== 'string') v.note = String(v.note || '');
  });

  if (!Array.isArray(data.exercises) || !data.exercises.length) {
    data.exercises = seedExercises();
  } else {
    data.exercises.forEach(migrateExercise);
    // Merge: ejercicios nuevos del SEED que falten, sin pisar los del usuario.
    const have = new Set(data.exercises.map(e => e.id));
    let order = data.exercises.reduce((m, e) => Math.max(m, e.order || 0), 0);
    SEED_EXERCISES.forEach(se => { if (!have.has(se.id)) data.exercises.push({ ...JSON.parse(JSON.stringify(se)), order: ++order }); });
  }

  if (!data.suggestionDecisions || typeof data.suggestionDecisions !== 'object') data.suggestionDecisions = {};
  data.routines.forEach(migrateRoutine);

  data.sessions.forEach(s => {
    if (!s.status) s.status = s.completed ? 'completada' : 'incompleta';
    if (typeof s.completed !== 'boolean') s.completed = s.status === 'completada';
    if (!s.startedAt) s.startedAt = s.ts ? (s.ts - (s.actualSec || 0) * 1000) : null;
    if (!s.endedAt) s.endedAt = s.ts || null;
    if (!Array.isArray(s.results)) s.results = [];
    if (s.effort === undefined) s.effort = null;
    if (s.feeling === undefined) s.feeling = '';
    if (s.kind === undefined) s.kind = 'standard';
    if (s.condition === undefined) s.condition = null;
    if (!Array.isArray(s.discomforts)) s.discomforts = [];
    if (!s.blocks || typeof s.blocks !== 'object') s.blocks = { warmup: false, cooldown: false };
  });

  data.version = DATA_VERSION;
  return data;
}

function load() {
  try {
    const p = filePath();
    if (!fs.existsSync(p)) return emptyState();
    const raw = fs.readFileSync(p, 'utf8');
    if (!raw.trim()) return emptyState();
    const data = JSON.parse(raw);
    const fromVersion = data && data.version;
    const state = migrate(data);
    if (!fromVersion || fromVersion < DATA_VERSION) {
      // Respaldo unico del formato anterior y persistencia inmediata (los ids
      // de bloques nuevos quedan estables entre cargas).
      try { if (!fs.existsSync(backupPath())) fs.writeFileSync(backupPath(), raw, 'utf8'); } catch (_) { /* ignore */ }
      persist(state);
    }
    return state;
  } catch (_) {
    return emptyState();
  }
}

function persist(state) {
  const p = filePath();
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, p);
}

function exMap(state) { return state.exercises.reduce((m, e) => { m[e.id] = e; return m; }, {}); }
function familyRoot(ex) { return ex.baseId || ex.id; }
function engineCtx(byId) { return { exById: byId, modalities: MODALITIES, repSeconds: REP_SECONDS }; }

/* ---------- Duracion / resumen ---------- */
function routineDuration(routine, byId) {
  return engine.summarizeRoutine(routine, engineCtx(byId || {})).durationSec;
}

/* ====================================================================== */
/*  Vista computada                                                        */
/* ====================================================================== */

function computeExercises(state, usage) {
  const catOrder = (k) => { const i = CATEGORY_KEYS.indexOf(k); return i < 0 ? 99 : i; };
  const byIdRaw = exMap(state);
  const list = state.exercises.slice().sort((a, b) => {
    const ra = familyRoot(a), rb = familyRoot(b);
    if (ra === rb) return (a.baseId ? a.difficulty : -1) - (b.baseId ? b.difficulty : -1);
    const baseA = byIdRaw[ra] || a, baseB = byIdRaw[rb] || b;
    const c = catOrder(baseA.category) - catOrder(baseB.category);
    if (c) return c;
    return (baseA.order || 0) - (baseB.order || 0);
  });
  usage = usage || {};
  return list.map(e => ({
    ...e,
    familyRoot: familyRoot(e),
    isBase: !e.baseId,
    baseName: e.baseId && byIdRaw[e.baseId] ? byIdRaw[e.baseId].name : null,
    lastUsedAt: (usage[e.id] && usage[e.id].lastAt) || null,
    timesUsed: (usage[e.id] && usage[e.id].sessions) || 0
  }));
}

function routineFocus(summary) {
  const cat = summary.categories[0];
  const c = CATEGORIES.find(x => x.key === cat);
  if (!c) return null;
  if (summary.categories.length >= 3) return 'Full body';
  return c.label;
}

function computeRoutine(byId, routine, usage) {
  const summary = engine.summarizeRoutine(routine, engineCtx(byId));
  const times = usage ? usage.times : 0;
  const completed = usage ? usage.completed : 0;
  const missing = [];
  (routine.blocks || []).forEach(b => (b.exercises || []).forEach(p => {
    if (p.exerciseId && !byId[p.exerciseId]) missing.push(p.exerciseId);
  }));
  return {
    id: routine.id, name: routine.name, description: routine.description || '', notes: routine.notes || '',
    tags: routine.tags || [], favorite: !!routine.favorite, archived: !!routine.archived,
    createdAt: routine.createdAt, updatedAt: routine.updatedAt, weeklyGenerated: !!routine.weeklyGenerated,
    defaults: routine.defaults, blocks: routine.blocks,
    summary,
    estimatedSec: summary.durationSec, estimatedMin: Math.round(summary.durationSec / 60),
    focus: routineFocus(summary),
    exerciseCount: summary.exercises,
    missingExercises: missing,
    lastDoneAt: usage ? usage.lastAt : null,
    lastStatus: usage ? usage.lastStatus : null,
    timesDone: times, completedTimes: completed,
    completion: times ? Math.round((completed / times) * 100) : null,
    avgCompletion: usage && usage.compN ? Math.round(usage.compSum / usage.compN) : null
  };
}

/* ----- fechas locales ----- */
function isoDate(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function weekStart(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
const sessionDate = (s) => s.date || (s.ts ? isoDate(new Date(s.ts)) : null);
const trainedStatus = (st) => st === 'completada' || st === 'incompleta';

function computeWeekly(sessions) {
  const now = new Date();
  const start = weekStart(now);
  const endExclusive = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  const daysThisWeek = new Set();
  const trainedDays = new Set();
  let sessionsThisWeek = 0, minutesThisWeek = 0, completedThisWeek = 0;

  sessions.forEach(s => {
    const date = sessionDate(s);
    if (!date) return;
    if (trainedStatus(s.status)) trainedDays.add(date);
    const sd = new Date(date + 'T00:00:00');
    if (sd >= start && sd < endExclusive) {
      if (trainedStatus(s.status)) daysThisWeek.add(date);
      sessionsThisWeek++;
      minutesThisWeek += (s.actualSec || 0) / 60;
      if (s.status === 'completada') completedThisWeek++;
    }
  });

  let streak = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!trainedDays.has(isoDate(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (trainedDays.has(isoDate(cursor))) { streak++; cursor.setDate(cursor.getDate() - 1); }

  return {
    weekStartISO: isoDate(start),
    daysTrainedThisWeek: daysThisWeek.size,
    sessionsThisWeek,
    minutesThisWeek: Math.round(minutesThisWeek),
    completedThisWeek,
    streak,
    totalSessions: sessions.length
  };
}

function computeCalendar(sessions) {
  const map = {};
  sessions.forEach(s => {
    const date = sessionDate(s);
    if (!date) return;
    if (!map[date]) map[date] = { date, total: 0, completed: 0, partial: 0, cancelled: 0 };
    map[date].total++;
    if (s.status === 'completada') map[date].completed++;
    else if (s.status === 'cancelada') map[date].cancelled++;
    else map[date].partial++;
  });
  return map;
}

function computeWeekDays(sessions) {
  const now = new Date();
  const start = weekStart(now);
  const labels = ['Lun', 'Mar', 'Mie', 'Jue', 'Vie', 'Sab', 'Dom'];
  const days = labels.map((label, i) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    return { label, iso: isoDate(d), sessions: 0, minutes: 0, completed: 0, isToday: isoDate(d) === isoDate(now) };
  });
  const byIso = days.reduce((m, d) => { m[d.iso] = d; return m; }, {});
  sessions.forEach(s => {
    const day = byIso[sessionDate(s)];
    if (!day) return;
    day.sessions++;
    day.minutes += Math.round((s.actualSec || 0) / 60);
    if (s.status === 'completada') day.completed++;
  });
  return days;
}

/**
 * Series ejecutadas de una sesion, normalizadas: de `entries` (v3, exacto) o
 * estimadas desde `results` legacy (series completas x reps planificadas).
 */
function executedSets(s, byId) {
  if (Array.isArray(s.entries) && s.entries.length) {
    return s.entries.filter(e => e.status === 'done').map(e => {
      const ex = byId[e.exerciseId];
      return {
        exerciseId: e.exerciseId, name: e.exerciseName, category: (ex && ex.category) || e.category || null,
        reps: e.actual && e.actual.reps ? e.actual.reps : 0, timeSec: e.actual && e.actual.timeSec && e.measure === 'time' ? e.actual.timeSec : 0,
        measure: e.measure, estimated: false
      };
    });
  }
  const out = [];
  (s.results || []).forEach(r => {
    const ex = byId[r.exerciseId];
    const n = num(r.setsCompleted);
    for (let i = 0; i < n; i++) {
      out.push({
        exerciseId: r.exerciseId, name: r.exerciseName, category: ex ? ex.category : null,
        reps: r.type === 'time' ? 0 : (num(r.bestReps) || num(r.reps)),
        timeSec: r.type === 'time' ? (num(r.bestTimeSec) || num(r.timeSec)) : 0,
        measure: r.type === 'time' ? 'time' : 'reps', estimated: true
      });
    }
  });
  return out;
}

/** Analitica sobre lo EJECUTADO (nunca suma lo planificado no realizado). */
function computeAnalytics(sessions, byId) {
  const perEx = {};            // exerciseId|name -> totals + history
  const catTotals = {};        // category -> { sets, reps, timeSec }
  const weeks = {}, months = {};
  const dow = [0, 0, 0, 0, 0, 0, 0];
  let restSum = 0, timeWithRest = 0, compSum = 0, compN = 0;
  const records = { bestSessionReps: null, longestSession: null };
  const statusCount = { completada: 0, incompleta: 0, iniciada: 0, cancelada: 0 };

  const now = new Date();
  const ws0 = weekStart(now);
  for (let i = 11; i >= 0; i--) {
    const d = new Date(ws0.getFullYear(), ws0.getMonth(), ws0.getDate() - i * 7);
    weeks[isoDate(d)] = { key: isoDate(d), label: d.getDate() + '/' + (d.getMonth() + 1), sessions: 0, minutes: 0, reps: 0, sets: 0 };
  }
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    months[k] = { key: k, label: d.toLocaleDateString('es-UY', { month: 'short' }), sessions: 0, minutes: 0, reps: 0, sets: 0 };
  }

  sessions.forEach(s => {
    statusCount[s.status] = (statusCount[s.status] || 0) + 1;
    const date = sessionDate(s);
    if (!date) return;
    const d = new Date(date + 'T00:00:00');
    const sets = executedSets(s, byId);
    const sessReps = sets.reduce((n, x) => n + x.reps, 0);
    const wk = weeks[isoDate(weekStart(d))];
    const mk = months[date.slice(0, 7)];
    [wk, mk].forEach(b => { if (!b) return; b.sessions++; b.minutes += Math.round((s.actualSec || 0) / 60); b.reps += sessReps; b.sets += sets.length; });
    if (trainedStatus(s.status)) dow[(d.getDay() + 6) % 7]++;
    if (num(s.restSec) > 0 && num(s.actualSec) > 0) { restSum += s.restSec; timeWithRest += s.actualSec; }
    if (s.kind !== 'video' && s.kind !== 'stopwatch') {
      const c = num(s.completion, NaN);
      if (Number.isFinite(c)) { compSum += c; compN++; }
      else if (s.exercisesTotal > 0) { compSum += Math.min(100, (s.exercisesCompleted / s.exercisesTotal) * 100); compN++; }
    }
    if (sessReps && (!records.bestSessionReps || sessReps > records.bestSessionReps.value)) records.bestSessionReps = { value: sessReps, date, name: s.routineName };
    if (s.actualSec && (!records.longestSession || s.actualSec > records.longestSession.value)) records.longestSession = { value: s.actualSec, date, name: s.routineName };

    const perSession = {};
    sets.forEach(x => {
      const key = x.exerciseId || x.name;
      if (!key) return;
      if (!perEx[key]) {
        const ex = byId[x.exerciseId];
        perEx[key] = { exerciseId: x.exerciseId || null, name: ex ? ex.name : x.name, category: x.category, measure: x.measure,
          sets: 0, reps: 0, timeSec: 0, bestReps: 0, bestTimeSec: 0, bestRepsDate: null, bestTimeDate: null, sessions: 0, lastAt: null, history: [] };
      }
      const p = perEx[key];
      p.sets++; p.reps += x.reps; p.timeSec += x.timeSec;
      if (x.reps > p.bestReps) { p.bestReps = x.reps; p.bestRepsDate = date; }
      if (x.timeSec > p.bestTimeSec) { p.bestTimeSec = x.timeSec; p.bestTimeDate = date; }
      const ps = perSession[key] || (perSession[key] = { date, reps: 0, timeSec: 0, sets: 0, best: 0 });
      ps.reps += x.reps; ps.timeSec += x.timeSec; ps.sets++; ps.best = Math.max(ps.best, x.reps || x.timeSec);
      const cat = x.category || 'other';
      const ct = catTotals[cat] || (catTotals[cat] = { sets: 0, reps: 0, timeSec: 0 });
      ct.sets++; ct.reps += x.reps; ct.timeSec += x.timeSec;
    });
    Object.keys(perSession).forEach(k => {
      const p = perEx[k];
      p.sessions++;
      if (!p.lastAt) p.lastAt = s.endedAt || s.ts || null;
      if (p.history.length < 40) p.history.push(perSession[k]);
    });
  });

  const exercises = Object.values(perEx).map(p => ({ ...p, history: p.history.slice().reverse() }))
    .sort((a, b) => b.sets - a.sets);
  const last8 = Object.values(weeks).slice(-8);
  const freq = last8.reduce((n, w) => n + w.sessions, 0) / 8;
  return {
    exercises,
    categories: CATEGORIES.map(c => ({ key: c.key, label: c.label, ...(catTotals[c.key] || { sets: 0, reps: 0, timeSec: 0 }) })),
    weeks: Object.values(weeks),
    months: Object.values(months),
    dayOfWeek: dow,
    frequencyPerWeek: Math.round(freq * 10) / 10,
    avgCompletion: compN ? Math.round(compSum / compN) : null,
    restShare: timeWithRest ? Math.round((restSum / timeWithRest) * 100) : null,
    restSec: restSum,
    records,
    statusCount
  };
}

/* ---------- Plantillas (biblioteca resuelta) ---------- */

function siblingsOf(state, ex) { const root = familyRoot(ex); return state.exercises.filter(x => familyRoot(x) === root); }
function harderVariant(state, ex) { return siblingsOf(state, ex).filter(x => x.difficulty > ex.difficulty).sort((a, b) => a.difficulty - b.difficulty)[0] || null; }
function easierVariant(state, ex) { return siblingsOf(state, ex).filter(x => x.difficulty < ex.difficulty).sort((a, b) => b.difficulty - a.difficulty)[0] || null; }

// Plantillas convertidas a bloques una sola vez (ids estables mientras corre la app).
let TEMPLATE_CACHE = null;
function templateDefs() {
  if (TEMPLATE_CACHE) return TEMPLATE_CACHE;
  const fromLegacy = TEMPLATE_LIBRARY.map(t => ({
    id: t.id, name: t.name, goal: t.goal || '', level: t.level, levelLabel: t.levelLabel || t.level,
    style: t.style || null, styleLabel: t.styleLabel || null, focus: t.focus,
    warmup: !!t.warmup, cooldown: !!t.cooldown, notes: t.notes || '', source: 'legacy',
    blocks: engine.legacyToBlocks(t)
  }));
  const blockTpls = BLOCK_TEMPLATES.map(t => ({
    id: t.id, name: t.name, goal: t.goal || '', level: t.level, levelLabel: t.level, style: 'bloques', styleLabel: 'Por bloques',
    focus: t.focus, warmup: !!t.warmup, cooldown: !!t.cooldown, notes: t.notes || '', source: 'blocks',
    blocks: t.blocks.map(b => ({
      id: engine.uid('b-'), name: b.name, modality: b.modality, phase: 'main',
      rounds: b.rounds != null ? b.rounds : (MODALITY_BY_KEY[b.modality].defaults.rounds || 1),
      restBetweenExercisesSec: b.restBetweenExercisesSec != null ? b.restBetweenExercisesSec : null,
      restBetweenRoundsSec: b.restBetweenRoundsSec != null ? b.restBetweenRoundsSec : null,
      restAfterSec: b.restAfterSec != null ? b.restAfterSec : null,
      config: b.config || {}, notes: '',
      exercises: b.exercises.map(x => ({ id: engine.uid('p-'), perSide: false, toFailure: false, weightKg: null, rir: null, rpe: null, tempo: '', notes: '', ...x }))
    }))
  }));
  TEMPLATE_CACHE = blockTpls.concat(fromLegacy);
  return TEMPLATE_CACHE;
}

function computeLibrary(state, byId) {
  return templateDefs().map(t => {
    const blocks = t.blocks.map(b => ({ ...b, exercises: b.exercises.filter(p => !p.exerciseId || byId[p.exerciseId]) }))
      .filter(b => b.exercises.length);
    const summary = engine.summarizeRoutine({ blocks }, engineCtx(byId));
    const alts = {};
    blocks.forEach(b => b.exercises.forEach(p => {
      const ex = byId[p.exerciseId];
      if (!ex || alts[ex.id]) return;
      const easier = easierVariant(state, ex);
      const lowAltId = LOW_IMPACT_ALT[ex.id];
      const lowAlt = lowAltId && byId[lowAltId] && !ex.lowImpact ? byId[lowAltId] : null;
      if (easier || lowAlt) alts[ex.id] = { easier: easier ? easier.name : null, lowImpact: lowAlt ? lowAlt.name : null };
    }));
    return { ...t, blocks, summary, estimatedMin: Math.round(summary.durationSec / 60), exerciseCount: summary.exercises, alternatives: alts };
  }).filter(t => t.blocks.length);
}

/* ---------- Sugerencias de progresion ---------- */

function sessionSignal(s) {
  const completed = s.status === 'completada';
  const hard = !completed || (s.effort != null && s.effort >= 8) || s.condition === 'pesado' || s.condition === 'limite';
  const easy = completed && ((s.effort != null && s.effort <= 4) || s.condition === 'facil');
  if (hard) return 'hard';
  if (easy) return 'easy';
  return completed ? 'normal' : 'hard';
}

function computeSuggestions(state, sessions, byId) {
  const decisions = state.suggestionDecisions || {};
  const now = Date.now();
  const out = [];
  const recent = sessions.slice(0, 8);
  const zoneHits = {};
  recent.forEach(s => (s.discomforts || []).forEach(d => { if (d.intensity >= 4) zoneHits[d.zone] = (zoneHits[d.zone] || 0) + 1; }));
  const cautionMuscles = new Set();
  Object.keys(zoneHits).forEach(zone => { if (zoneHits[zone] >= 2) (ZONE_MUSCLES[zone] || []).forEach(m => cautionMuscles.add(m)); });

  const trained = {};
  sessions.forEach(s => {
    if (s.status === 'iniciada' || s.status === 'cancelada') return;
    const sig = sessionSignal(s);
    (s.results || []).forEach(r => {
      if (!r.exerciseId || !num(r.setsCompleted)) return;
      (trained[r.exerciseId] || (trained[r.exerciseId] = [])).push(sig);
    });
  });

  Object.keys(trained).forEach(exId => {
    const ex = byId[exId];
    if (!ex) return;
    const sigs = trained[exId];
    const lead = (val) => { let n = 0; for (const x of sigs) { if (x === val) n++; else break; } return n; };
    const caution = cautionMuscles.has(ex.muscle);
    let sug = null;
    if (caution) {
      const easier = easierVariant(state, ex);
      const lowAlt = LOW_IMPACT_ALT[exId] && byId[LOW_IMPACT_ALT[exId]] ? byId[LOW_IMPACT_ALT[exId]] : null;
      sug = { type: 'deload', severity: 'warn', title: `Cuidado con "${ex.name}"`,
        message: `Registraste molestias en una zona relacionada. Baja el volumen, suma descanso${easier ? ` o usa una variante mas suave (${easier.name})` : ''}${lowAlt ? ` o de bajo impacto (${lowAlt.name})` : ''}.`,
        detail: 'No es un diagnostico. Si el dolor persiste o es agudo, consulta a un profesional.' };
    } else if (lead('hard') >= 2) {
      const easier = easierVariant(state, ex);
      sug = { type: 'reduce', severity: 'warn', title: `"${ex.name}" te viene costando`,
        message: `Te costo varias veces. Baja repeticiones, aumenta el descanso${easier ? ` o pasa a "${easier.name}"` : ''} hasta consolidar la tecnica.`,
        detail: 'Regla: si fallas o el esfuerzo es 8-10 repetidas veces, conviene retroceder un escalon.' };
    } else if (lead('easy') >= 3) {
      const harder = harderVariant(state, ex);
      sug = { type: 'increase', severity: 'ok', title: `Venis completando bien "${ex.name}"`,
        message: harder ? `3 sesiones faciles seguidas. ¿Subis a una variante mas dificil (${harder.name})?` : '3 sesiones faciles seguidas. Subi repeticiones o tiempo, o agrega una serie.',
        detail: 'Regla: 3 sesiones completas con esfuerzo <=4 o estado "Facil" => progresar.' };
    } else if (lead('normal') >= 3) {
      sug = { type: 'maintain', severity: 'info', title: `"${ex.name}" en buen punto`,
        message: '3 sesiones en estado "Normal". Mantene la dificultad o suma una progresion leve (1-2 reps).',
        detail: 'Carga adecuada: progresa de a poco cuando se sienta facil.' };
    }
    if (!sug) return;
    const key = `${exId}:${sug.type}`;
    const dec = decisions[key];
    if (dec && (now - (dec.ts || 0) < SUGGESTION_TTL)) return;
    out.push({ key, exerciseId: exId, exerciseName: ex.name, ...sug });
  });
  const rank = { deload: 0, reduce: 1, increase: 2, maintain: 3 };
  out.sort((a, b) => (rank[a.type] - rank[b.type]));
  return out.slice(0, 6);
}

function computeState(state) {
  const byId = exMap(state);
  const sessions = (state.sessions || []).slice().sort((a, b) => (b.endedAt || b.ts || 0) - (a.endedAt || a.ts || 0));

  const exUsage = {};
  const routineUsage = {};
  const videoLast = {}, videoTimes = {};
  sessions.forEach(s => {
    const at = s.endedAt || s.ts;
    const seen = new Set();
    executedSets(s, byId).forEach(x => {
      if (!x.exerciseId || seen.has(x.exerciseId)) return;
      seen.add(x.exerciseId);
      const u = exUsage[x.exerciseId] || (exUsage[x.exerciseId] = { lastAt: at, sessions: 0 });
      u.sessions++;
    });
    if (s.routineId) {
      const u = routineUsage[s.routineId] || (routineUsage[s.routineId] = { lastAt: at, lastStatus: s.status, times: 0, completed: 0, compSum: 0, compN: 0 });
      u.times++;
      if (s.status === 'completada') u.completed++;
      const c = num(s.completion, NaN);
      if (Number.isFinite(c)) { u.compSum += c; u.compN++; }
      else if (s.exercisesTotal > 0) { u.compSum += Math.min(100, (s.exercisesCompleted / s.exercisesTotal) * 100); u.compN++; }
    }
    if (s.videoRoutineId) {
      if (!videoLast[s.videoRoutineId]) videoLast[s.videoRoutineId] = at;
      videoTimes[s.videoRoutineId] = (videoTimes[s.videoRoutineId] || 0) + 1;
    }
  });

  const videoRoutines = (state.videoRoutines || []).map(v => ({
    id: v.id, title: v.title, url: v.url, note: v.note || '',
    createdAt: v.createdAt || null, updatedAt: v.updatedAt || null,
    timesDone: videoTimes[v.id] || 0, lastDoneAt: videoLast[v.id] || null
  })).sort((a, b) => (b.lastDoneAt || b.createdAt || 0) - (a.lastDoneAt || a.createdAt || 0));

  const exComputed = computeExercises(state, exUsage);
  const routines = state.routines.map(r => computeRoutine(byId, r, routineUsage[r.id]));
  routines.sort((a, b) => (b.favorite - a.favorite) || ((b.lastDoneAt || b.updatedAt || 0) - (a.lastDoneAt || a.updatedAt || 0)));
  const routinesById = state.routines.reduce((m, r) => { m[r.id] = r; return m; }, {});
  const weekly = computeWeekly(sessions);
  const analytics = computeAnalytics(sessions, byId);

  return {
    version: DATA_VERSION,
    meta: {
      categories: CATEGORIES, patternIndex: PATTERN_INDEX, muscles: MUSCLES, equipment: EQUIPMENT, modalities: MODALITIES,
      muscleGroups: MUSCLE_GROUPS, levels: LEVELS, types: TYPES, focusList: FOCUS_LIST,
      sessionKinds: SESSION_KINDS, sessionStatus: SESSION_STATUS, statusLabels: SESSION_STATUS_LABELS,
      conditions: CONDITIONS, discomfortZones: DISCOMFORT_ZONES, repSeconds: REP_SECONDS,
      templates: QUICK_TEMPLATES.map(t => ({ key: t.key, name: t.name, focus: t.focus })),
      templateStyles: GROUP_STYLE_OPTIONS.concat([{ key: 'bloques', label: 'Por bloques' }]),
      warmupBlock: WARMUP_BLOCK, cooldownBlock: COOLDOWN_BLOCK,
      quickPools: QUICK_FOCUS_POOLS, quickDurations: QUICK_DURATIONS, lowImpactAlt: LOW_IMPACT_ALT
    },
    exercises: exComputed,
    activeExercises: exComputed.filter(e => e.active),
    routines,
    blockLibrary: (state.blockLibrary || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
    videoRoutines,
    library: computeLibrary(state, byId),
    sessions,
    weekly,
    weekDays: computeWeekDays(sessions),
    stats: { ...weekly, completedTotal: analytics.statusCount.completada || 0 },
    analytics,
    suggestions: computeSuggestions(state, sessions, byId),
    calendar: computeCalendar(sessions),
    weeklyPlan: computeWeeklyPlan(state.weeklyPlan, routinesById, byId)
  };
}

function computeWeeklyPlan(plan, routinesById, byId) {
  if (!plan) return null;
  return {
    id: plan.id, name: plan.name, createdAt: plan.createdAt,
    days: (plan.days || []).map(d => {
      const r = d.routineId ? routinesById[d.routineId] : null;
      return {
        day: d.day, focus: d.focus, rest: !!d.rest,
        routineId: r ? d.routineId : null,
        routineName: r ? r.name : null,
        estimatedMin: r ? Math.round(routineDuration(r, byId) / 60) : 0
      };
    })
  };
}

function getState() { return computeState(load()); }

/* ====================================================================== */
/*  EJERCICIOS                                                             */
/* ====================================================================== */

function slugify(name) {
  return String(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 40) || 'ej';
}

function normalizeExerciseInput(state, input) {
  const name = str(input && input.name, 80);
  if (!name) throw new Error('El nombre del ejercicio es obligatorio.');
  let category = CATEGORY_KEYS.includes(input.category) ? input.category : null;
  let pattern = PATTERN_INDEX[input.pattern] ? input.pattern : null;
  if (pattern && !category) category = PATTERN_INDEX[pattern].category;
  if (!category || !pattern || PATTERN_INDEX[pattern].category !== category) {
    const t = inferTaxonomy({ name, muscle: input.muscle });
    category = category || t.category;
    pattern = PATTERN_INDEX[pattern] && PATTERN_INDEX[pattern].category === category ? pattern
      : (CATEGORIES.find(c => c.key === category).patterns[0].key);
  }
  const type = TYPES.includes(input.type) ? input.type : 'reps';
  const level = LEVELS.includes(input.level) ? input.level : 'principiante';
  const baseId = input.baseId && state.exercises.some(e => e.id === input.baseId && e.id !== input.id) ? input.baseId : null;
  const videoUrl = str(input.videoUrl, 400);
  if (videoUrl && !/^https?:\/\//i.test(videoUrl)) throw new Error('El video de referencia debe ser un link http/https.');
  return {
    name, category, pattern, type, level, baseId,
    muscle: legacyMuscleFor(category, pattern),
    secondaryPatterns: strList(input.secondaryPatterns, 8).filter(k => PATTERN_INDEX[k] && k !== pattern),
    musclesPrimary: strList(input.musclesPrimary, 8).filter(m => MUSCLES.includes(m)),
    musclesSecondary: strList(input.musclesSecondary, 8).filter(m => MUSCLES.includes(m)),
    equipment: strList(input.equipment, 8).filter(k => EQUIPMENT_KEYS.includes(k)),
    aliases: strList(input.aliases, 12),
    tags: strList(input.tags, 12),
    videoUrl,
    difficulty: clampInt(input.difficulty, 1, 99, LEVEL_DIFFICULTY[level] || 3),
    description: str(input.description, 400),
    lowImpact: !!input.lowImpact
  };
}

function saveExercise(input) {
  const state = load();
  const data = normalizeExerciseInput(state, input || {});
  if (input.id) {
    const e = state.exercises.find(x => x.id === input.id);
    if (!e) throw new Error('Ejercicio no encontrado.');
    if (data.baseId === e.id) throw new Error('Un ejercicio no puede ser variante de si mismo.');
    Object.assign(e, data);
    if (typeof input.active === 'boolean') e.active = input.active;
    if (typeof input.favorite === 'boolean') e.favorite = input.favorite;
    persist(state);
    return { state: computeState(state), exerciseId: e.id };
  }
  let id = slugify(data.name);
  while (state.exercises.some(e => e.id === id)) id += '-' + Math.random().toString(36).slice(2, 5);
  const order = state.exercises.reduce((m, e) => Math.max(m, e.order || 0), 0) + 1;
  state.exercises.push({ id, ...data, active: true, favorite: !!input.favorite, custom: true, order });
  persist(state);
  return { state: computeState(state), exerciseId: id };
}

function duplicateExercise(id) {
  const state = load();
  const e = state.exercises.find(x => x.id === id);
  if (!e) throw new Error('Ejercicio no encontrado.');
  const copy = JSON.parse(JSON.stringify(e));
  copy.name = e.name + ' (copia)';
  let nid = slugify(copy.name);
  while (state.exercises.some(x => x.id === nid)) nid += '-' + Math.random().toString(36).slice(2, 5);
  copy.id = nid; copy.custom = true; copy.favorite = false; copy.active = true;
  copy.order = state.exercises.reduce((m, x) => Math.max(m, x.order || 0), 0) + 1;
  state.exercises.push(copy);
  persist(state);
  return { state: computeState(state), exerciseId: nid };
}

function exerciseInUse(state, id) {
  return state.routines.some(r => (r.blocks || []).some(b => (b.exercises || []).some(p => p.exerciseId === id)));
}

function removeExercise(id) {
  const state = load();
  const e = state.exercises.find(x => x.id === id);
  if (!e) throw new Error('Ejercicio no encontrado.');
  // Si lo usa una rutina, no se borra: se archiva (no se pierde historial ni rutinas).
  if (exerciseInUse(state, id)) {
    e.active = false;
    persist(state);
    return { state: computeState(state), exerciseId: id, archived: true };
  }
  state.exercises.forEach(x => { if (x.baseId === id) x.baseId = null; });
  state.exercises = state.exercises.filter(x => x.id !== id);
  persist(state);
  return { state: computeState(state), exerciseId: null, archived: false };
}

function setExerciseActive(id, active) {
  const state = load();
  const e = state.exercises.find(x => x.id === id);
  if (!e) throw new Error('Ejercicio no encontrado.');
  e.active = !!active;
  persist(state);
  return { state: computeState(state), exerciseId: id };
}

function toggleExerciseFavorite(id) {
  const state = load();
  const e = state.exercises.find(x => x.id === id);
  if (!e) throw new Error('Ejercicio no encontrado.');
  e.favorite = !e.favorite;
  persist(state);
  return { state: computeState(state), exerciseId: id };
}

function reorderExerciseDifficulty(id, dir) {
  const state = load();
  const e = state.exercises.find(x => x.id === id);
  if (!e) throw new Error('Ejercicio no encontrado.');
  const root = familyRoot(e);
  const fam = state.exercises.filter(x => familyRoot(x) === root).sort((a, b) => a.difficulty - b.difficulty);
  const i = fam.findIndex(x => x.id === id);
  const j = dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= fam.length) return { state: computeState(state), exerciseId: id };
  const a = fam[i], b = fam[j];
  const tmp = a.difficulty; a.difficulty = b.difficulty; b.difficulty = tmp;
  if (a.difficulty === b.difficulty) { if (dir === 'up') a.difficulty -= 1; else a.difficulty += 1; }
  persist(state);
  return { state: computeState(state), exerciseId: id };
}

/* ====================================================================== */
/*  RUTINAS (v3: bloques)                                                  */
/* ====================================================================== */

const SHAPES = ['up', 'down', 'pyramid', 'inverse'];

function normalizeConfig(mod, raw) {
  raw = raw || {};
  const d = (mod.defaults && mod.defaults.config) || {};
  const out = {};
  switch (mod.exec) {
    case 'progression':
      out.shape = SHAPES.includes(raw.shape) ? raw.shape : d.shape;
      out.start = clampInt(raw.start, 0, 999, d.start);
      out.end = clampInt(raw.end, 0, 999, d.end);
      out.step = clampInt(raw.step, 1, 999, d.step);
      break;
    case 'interval':
      out.intervalSec = clampInt(raw.intervalSec, 10, 3600, d.intervalSec || 60);
      out.pattern = raw.pattern === 'all' ? 'all' : 'rotate';
      out.open = !!raw.open;
      break;
    case 'timed':
      out.workSec = clampInt(raw.workSec, 1, 3600, d.workSec || 20);
      out.restSec = clampInt(raw.restSec, 0, 3600, d.restSec || 0);
      out.pattern = raw.pattern === 'all' ? 'all' : 'rotate';
      break;
    case 'amrap':
      out.capSec = clampInt(raw.capSec, 30, 14400, d.capSec || 600);
      break;
    case 'fortime':
      out.capSec = clampInt(raw.capSec, 0, 14400, d.capSec || 0);
      break;
    default: break;
  }
  return out;
}

function normalizePresc(state, raw, mod, where) {
  const ex = raw && raw.exerciseId ? state.exercises.find(e => e.id === raw.exerciseId) : null;
  const name = str(raw && raw.name, 80);
  if (raw && raw.exerciseId && !ex) throw new Error(`${where}: ejercicio desconocido (${raw.exerciseId}).`);
  if (!ex && !name) throw new Error(`${where}: falta el ejercicio.`);
  const measure = raw.measure === 'time' ? 'time' : (raw.measure === 'reps' ? 'reps' : (ex && ex.type === 'time' ? 'time' : 'reps'));
  const p = {
    id: str(raw.id, 40) || engine.uid('p-'),
    exerciseId: ex ? ex.id : null,
    measure,
    reps: clampInt(raw.reps, 0, 9999, 0),
    timeSec: clampInt(raw.timeSec, 0, 86400, 0),
    perSide: !!raw.perSide,
    toFailure: !!raw.toFailure,
    weightKg: optNum(raw.weightKg, -500, 500),
    rir: optInt(raw.rir, 0, 10),
    rpe: optNum(raw.rpe, 1, 10),
    tempo: str(raw.tempo, 16),
    notes: str(raw.notes, 200),
    sets: optInt(raw.sets, 1, 99),
    restBetweenSetsSec: optInt(raw.restBetweenSetsSec, 0, 3600),
    restAfterSec: optInt(raw.restAfterSec, 0, 3600),
    values: Array.isArray(raw.values) && raw.values.length ? raw.values.slice(0, 50).map(v => clampInt(v, 0, 9999, 0)) : null,
    prog: raw.prog && typeof raw.prog === 'object'
      ? { shape: SHAPES.includes(raw.prog.shape) ? raw.prog.shape : undefined, start: clampInt(raw.prog.start, 0, 999, 0), end: clampInt(raw.prog.end, 0, 999, 0), step: clampInt(raw.prog.step, 1, 999, 1) }
      : null
  };
  if (!ex) p.name = name;
  if (p.prog && !p.prog.shape) delete p.prog.shape;
  const hasTarget = (measure === 'time' ? p.timeSec : p.reps) > 0;
  const generated = mod.exec === 'progression' || mod.exec === 'timed' || (mod.exec === 'custom' && p.values);
  if (!hasTarget && !p.toFailure && !generated) {
    throw new Error(`${where}: "${ex ? ex.name : name}" necesita ${measure === 'time' ? 'una duracion' : 'repeticiones'} (o marcar "al fallo").`);
  }
  return p;
}

function normalizeBlock(state, raw, idx) {
  const where = `Bloque ${idx + 1}`;
  const mod = MODALITY_BY_KEY[raw && raw.modality];
  if (!mod) throw new Error(`${where}: modalidad desconocida.`);
  const exercises = (Array.isArray(raw.exercises) ? raw.exercises : []).map((p, i) => normalizePresc(state, p, mod, `${where}, ejercicio ${i + 1}`));
  if (!exercises.length) throw new Error(`${where} (${raw.name || mod.label}): agrega al menos un ejercicio.`);
  const block = {
    id: str(raw.id, 40) || engine.uid('b-'),
    name: str(raw.name, 80) || mod.label,
    modality: mod.key,
    phase: ['warmup', 'cooldown'].includes(raw.phase) ? raw.phase : 'main',
    rounds: clampInt(raw.rounds, mod.exec === 'amrap' ? 0 : 1, 999, (mod.defaults && mod.defaults.rounds) || 1),
    restBetweenExercisesSec: optInt(raw.restBetweenExercisesSec, 0, 3600),
    restBetweenRoundsSec: optInt(raw.restBetweenRoundsSec, 0, 3600),
    restAfterSec: optInt(raw.restAfterSec, 0, 3600),
    config: normalizeConfig(mod, raw.config),
    notes: str(raw.notes, 400),
    exercises
  };
  if (mod.exec === 'progression') {
    exercises.forEach((p, i) => {
      const vals = engine.presValues(p, block, mod);
      if (!vals || !vals.length) throw new Error(`${where}, ejercicio ${i + 1}: la progresion no genera valores (revisa inicio/fin/paso).`);
    });
  }
  return block;
}

function normalizeRoutine(state, input) {
  const name = str(input && input.name, 100);
  if (!name) throw new Error('El nombre de la rutina es obligatorio.');
  const blocks = (Array.isArray(input.blocks) ? input.blocks : []).map((b, i) => normalizeBlock(state, b, i));
  if (!blocks.length) throw new Error('La rutina necesita al menos un bloque con ejercicios.');
  const d = input.defaults || {};
  return {
    name,
    description: str(input.description, 400),
    notes: str(input.notes, 1000),
    tags: strList(input.tags, 12),
    defaults: {
      restBetweenExercisesSec: optInt(d.restBetweenExercisesSec, 0, 3600),
      restBetweenRoundsSec: optInt(d.restBetweenRoundsSec, 0, 3600),
      restBetweenBlocksSec: clampInt(d.restBetweenBlocksSec, 0, 3600, 90)
    },
    blocks
  };
}

function saveRoutine(input) {
  const state = load();
  const normalized = normalizeRoutine(state, input || {});
  const now = Date.now();
  if (input && input.id) {
    const r = state.routines.find(x => x.id === input.id);
    if (!r) throw new Error('Rutina no encontrada.');
    Object.assign(r, normalized, { updatedAt: now });
    persist(state);
    return { state: computeState(state), routineId: r.id };
  }
  const routine = { id: uid(), createdAt: now, updatedAt: now, weeklyGenerated: false, favorite: !!(input && input.favorite), archived: false, ...normalized };
  state.routines.push(routine);
  persist(state);
  return { state: computeState(state), routineId: routine.id };
}

function removeRoutine(id) {
  const state = load();
  if (!state.routines.some(x => x.id === id)) throw new Error('Rutina no encontrada.');
  state.routines = state.routines.filter(x => x.id !== id);
  if (state.weeklyPlan && Array.isArray(state.weeklyPlan.days)) {
    state.weeklyPlan.days.forEach(d => { if (d.routineId === id) { d.routineId = null; d.rest = true; } });
  }
  persist(state);
  return { state: computeState(state), routineId: null };
}

function freshIds(blocks) {
  return (blocks || []).map(b => ({ ...JSON.parse(JSON.stringify(b)), id: engine.uid('b-'), exercises: (b.exercises || []).map(p => ({ ...p, id: engine.uid('p-') })) }));
}

function duplicateRoutine(id) {
  const state = load();
  const r = state.routines.find(x => x.id === id);
  if (!r) throw new Error('Rutina no encontrada.');
  const now = Date.now();
  const copy = JSON.parse(JSON.stringify(r));
  copy.id = uid(); copy.name = r.name + ' (copia)';
  copy.createdAt = now; copy.updatedAt = now; copy.weeklyGenerated = false; copy.favorite = false; copy.archived = false;
  copy.blocks = freshIds(r.blocks);
  state.routines.push(copy);
  persist(state);
  return { state: computeState(state), routineId: copy.id };
}

function toggleRoutineFavorite(id) {
  const state = load();
  const r = state.routines.find(x => x.id === id);
  if (!r) throw new Error('Rutina no encontrada.');
  r.favorite = !r.favorite;
  persist(state);
  return { state: computeState(state), routineId: id };
}

function setRoutineArchived(id, archived) {
  const state = load();
  const r = state.routines.find(x => x.id === id);
  if (!r) throw new Error('Rutina no encontrada.');
  r.archived = !!archived;
  persist(state);
  return { state: computeState(state), routineId: id };
}

function newRoutineFromBlocks(state, name, blocks, extra) {
  const now = Date.now();
  const normalized = normalizeRoutine(state, { name, blocks: freshIds(blocks), ...(extra || {}) });
  const routine = { id: uid(), createdAt: now, updatedAt: now, weeklyGenerated: false, favorite: false, archived: false, ...normalized };
  state.routines.push(routine);
  return routine;
}

function createFromTemplate(key) {
  const state = load();
  const quick = QUICK_TEMPLATES.find(t => t.key === key);
  const lib = quick ? null : templateDefs().find(t => t.id === key);
  if (!quick && !lib) throw new Error('Plantilla no encontrada.');
  const byId = exMap(state);
  const blocks = (quick ? engine.legacyToBlocks(quick) : lib.blocks)
    .map(b => ({ ...b, exercises: b.exercises.filter(p => !p.exerciseId || byId[p.exerciseId]) }))
    .filter(b => b.exercises.length);
  if (!blocks.length) throw new Error('La plantilla no tiene ejercicios disponibles.');
  const routine = newRoutineFromBlocks(state, (quick || lib).name, blocks, { notes: lib ? lib.notes : '' });
  persist(state);
  return { state: computeState(state), routineId: routine.id };
}

/* ---------- Bloques reutilizables ---------- */

function saveLibraryBlock(input) {
  const state = load();
  const block = normalizeBlock(state, input && input.block, 0);
  const name = str(input && input.name, 80) || block.name;
  const item = { id: uid(), name, block: { ...block, name }, createdAt: Date.now() };
  state.blockLibrary.unshift(item);
  if (state.blockLibrary.length > 200) state.blockLibrary.length = 200;
  persist(state);
  return { state: computeState(state), blockId: item.id };
}

function removeLibraryBlock(id) {
  const state = load();
  if (!state.blockLibrary.some(b => b.id === id)) throw new Error('Bloque no encontrado.');
  state.blockLibrary = state.blockLibrary.filter(b => b.id !== id);
  persist(state);
  return { state: computeState(state), blockId: null };
}

/* ---------- Exportar / importar rutinas ---------- */

const EXPORT_FORMAT = 'devlauncher-calistenia-routines';

function exportRoutines(ids, file) {
  const state = load();
  const set = new Set(Array.isArray(ids) && ids.length ? ids : state.routines.map(r => r.id));
  const routines = state.routines.filter(r => set.has(r.id));
  if (!routines.length) throw new Error('No hay rutinas para exportar.');
  const exIds = new Set();
  routines.forEach(r => (r.blocks || []).forEach(b => (b.exercises || []).forEach(p => { if (p.exerciseId) exIds.add(p.exerciseId); })));
  const payload = {
    format: EXPORT_FORMAT, version: DATA_VERSION, exportedAt: new Date().toISOString(),
    routines: routines.map(r => ({ name: r.name, description: r.description, notes: r.notes, tags: r.tags, defaults: r.defaults, blocks: r.blocks })),
    exercises: state.exercises.filter(e => exIds.has(e.id)).map(e => { const c = { ...e }; delete c.order; return c; })
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  return { file, count: routines.length };
}

function importRoutines(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || raw.format !== EXPORT_FORMAT || !Array.isArray(raw.routines)) throw new Error('El archivo no es una exportacion de rutinas de Dev Launcher.');
  const state = load();
  const byNorm = {};
  state.exercises.forEach(e => { byNorm[engine.norm(e.name)] = e.id; });
  const remap = {};
  let addedEx = 0;
  (raw.exercises || []).forEach(e => {
    if (!e || !e.id) return;
    if (state.exercises.some(x => x.id === e.id)) { remap[e.id] = e.id; return; }
    const same = byNorm[engine.norm(e.name)];
    if (same) { remap[e.id] = same; return; }
    const data = normalizeExerciseInput(state, e);
    let id = slugify(data.name);
    while (state.exercises.some(x => x.id === id)) id += '-' + Math.random().toString(36).slice(2, 5);
    state.exercises.push({ id, ...data, active: true, favorite: false, custom: true, order: state.exercises.length + 1 });
    remap[e.id] = id; addedEx++;
  });
  const names = new Set(state.routines.map(r => r.name));
  let added = 0;
  const errors = [];
  raw.routines.forEach(r => {
    try {
      const blocks = (r.blocks || []).map(b => ({ ...b, exercises: (b.exercises || []).map(p => ({ ...p, exerciseId: p.exerciseId ? (remap[p.exerciseId] || p.exerciseId) : null })) }));
      let name = str(r.name, 100) || 'Rutina importada';
      if (names.has(name)) name += ' (importada)';
      names.add(name);
      newRoutineFromBlocks(state, name, blocks, { description: r.description, notes: r.notes, tags: r.tags, defaults: r.defaults });
      added++;
    } catch (e) { errors.push(`${r && r.name}: ${e.message}`); }
  });
  if (!added) throw new Error('No se pudo importar ninguna rutina. ' + errors.join(' | '));
  persist(state);
  return { state: computeState(state), added, addedExercises: addedEx, errors };
}

/* ====================================================================== */
/*  RUTINAS EN VIDEO                                                       */
/* ====================================================================== */

function saveVideoRoutine(input) {
  const state = load();
  const title = String(input && input.title || '').trim();
  if (!title) throw new Error('El titulo de la rutina es obligatorio.');
  const url = String(input && input.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Ingresa un link valido (http/https).');
  const note = String(input && input.note || '').trim();
  const now = Date.now();
  if (input && input.id) {
    const v = state.videoRoutines.find(x => x.id === input.id);
    if (!v) throw new Error('Rutina de video no encontrada.');
    Object.assign(v, { title, url, note, updatedAt: now });
    persist(state);
    return { state: computeState(state), videoRoutineId: v.id };
  }
  const video = { id: uid(), title, url, note, createdAt: now, updatedAt: now };
  state.videoRoutines.unshift(video);
  persist(state);
  return { state: computeState(state), videoRoutineId: video.id };
}

function removeVideoRoutine(id) {
  const state = load();
  if (!state.videoRoutines.some(x => x.id === id)) throw new Error('Rutina de video no encontrada.');
  state.videoRoutines = state.videoRoutines.filter(x => x.id !== id);
  persist(state);
  return { state: computeState(state), videoRoutineId: null };
}

function markVideoRoutineDone(id, date) {
  const state = load();
  const v = state.videoRoutines.find(x => x.id === id);
  if (!v) throw new Error('Rutina de video no encontrada.');
  return recordSession({
    kind: 'video', status: 'completada', routineName: v.title, videoRoutineId: v.id,
    date: date || undefined, exercisesTotal: 1, exercisesCompleted: 1
  });
}

/* ====================================================================== */
/*  SESIONES                                                               */
/* ====================================================================== */

function sanitizeResults(results, state) {
  if (!Array.isArray(results)) return [];
  const byId = exMap(state);
  return results.slice(0, 200).map(r => {
    const ex = r.exerciseId ? byId[r.exerciseId] : null;
    return {
      exerciseId: r.exerciseId || null,
      exerciseName: String(r.exerciseName || (ex ? ex.name : 'Ejercicio')).trim(),
      type: r.type || (ex ? ex.type : 'reps'),
      setsPlanned: clampInt(r.setsPlanned, 0, 9999, 0),
      setsCompleted: clampInt(r.setsCompleted, 0, 9999, 0),
      reps: clampInt(r.reps, 0, 99999, 0),
      timeSec: clampInt(r.timeSec, 0, 999999, 0),
      bestReps: clampInt(r.bestReps, 0, 99999, 0),
      bestTimeSec: clampInt(r.bestTimeSec, 0, 999999, 0),
      totalReps: clampInt(r.totalReps, 0, 9999999, 0),
      totalTimeSec: clampInt(r.totalTimeSec, 0, 9999999, 0)
    };
  });
}

function sanitizeEntries(list) {
  if (!Array.isArray(list)) return [];
  const pickNum = (v, max) => (v === null || v === undefined || v === '' ? null : clampInt(v, 0, max, 0));
  return list.slice(0, MAX_ENTRIES).map(e => ({
    blockId: str(e.blockId, 40), blockName: str(e.blockName, 80), modality: MODALITY_KEYS.includes(e.modality) ? e.modality : 'straight',
    round: clampInt(e.round, 0, 9999, 0),
    exerciseId: e.exerciseId ? str(e.exerciseId, 60) : null, exerciseName: str(e.exerciseName, 80),
    category: CATEGORY_KEYS.includes(e.category) ? e.category : null,
    measure: e.measure === 'time' ? 'time' : 'reps', perSide: !!e.perSide,
    planned: { reps: pickNum(e.planned && e.planned.reps, 99999), timeSec: pickNum(e.planned && e.planned.timeSec, 999999), weightKg: optNum(e.planned && e.planned.weightKg, -500, 500) },
    actual: { reps: pickNum(e.actual && e.actual.reps, 99999), timeSec: pickNum(e.actual && e.actual.timeSec, 999999), weightKg: optNum(e.actual && e.actual.weightKg, -500, 500) },
    status: e.status === 'skipped' ? 'skipped' : 'done', auto: !!e.auto
  }));
}

function sanitizeDiscomforts(list, state) {
  if (!Array.isArray(list)) return [];
  const byId = exMap(state);
  return list.filter(d => d && DISCOMFORT_ZONES.includes(d.zone)).map(d => ({
    zone: d.zone, intensity: clampInt(d.intensity, 1, 10, 5),
    exerciseId: d.exerciseId && byId[d.exerciseId] ? d.exerciseId : null, note: String(d.note || '').trim()
  }));
}

function recordSession(input) {
  const state = load();
  const s = input || {};
  const routine = s.routineId ? state.routines.find(x => x.id === s.routineId) : null;
  const status = SESSION_STATUS.includes(s.status) ? s.status : (s.completed ? 'completada' : 'incompleta');
  const endedAt = s.endedAt || Date.now();
  const actualSec = Math.max(0, Math.round(num(s.actualSec, 0)));
  const clientId = s.clientId ? str(s.clientId, 60) : null;
  const session = {
    id: uid(), clientId,
    ts: endedAt, startedAt: s.startedAt || (endedAt - actualSec * 1000), endedAt,
    date: s.date ? String(s.date) : isoDate(new Date(s.startedAt || endedAt)),
    routineId: s.routineId || null, videoRoutineId: s.videoRoutineId || null,
    routineName: String(s.routineName || (routine ? routine.name : (SESSION_KINDS[s.kind] || 'Sesion'))).trim() || 'Sesion',
    kind: SESSION_KINDS[s.kind] ? s.kind : 'standard',
    status, completed: status === 'completada',
    plannedSec: Math.max(0, Math.round(num(s.plannedSec, 0))),
    actualSec,
    restSec: Math.max(0, Math.round(num(s.restSec, 0))),
    workSec: Math.max(0, Math.round(num(s.workSec, 0))),
    exercisesCompleted: clampInt(s.exercisesCompleted, 0, 99999, 0),
    exercisesTotal: clampInt(s.exercisesTotal, 0, 99999, 0),
    completion: s.completion == null ? null : clampInt(s.completion, 0, 100, 0),
    totalReps: clampInt(s.totalReps, 0, 9999999, 0),
    results: sanitizeResults(s.results, state),
    entries: sanitizeEntries(s.entries),
    blockResults: Array.isArray(s.blockResults) ? s.blockResults.slice(0, 50).map(b => ({
      blockId: str(b.blockId, 40), name: str(b.name, 80), modality: MODALITY_KEYS.includes(b.modality) ? b.modality : 'straight',
      roundsPlanned: b.roundsPlanned == null ? null : clampInt(b.roundsPlanned, 0, 9999, 0),
      roundsCompleted: clampInt(b.roundsCompleted, 0, 9999, 0),
      workPlanned: clampInt(b.workPlanned, 0, 99999, 0), workDone: clampInt(b.workDone, 0, 99999, 0)
    })) : [],
    laps: Array.isArray(s.laps) ? s.laps.slice(0, 500).map(l => ({ n: clampInt(l.n, 1, 9999, 1), total: clampInt(l.total, 0, 1e10, 0), split: clampInt(l.split, 0, 1e10, 0) })) : [],
    effort: s.effort == null ? null : clampInt(s.effort, 1, 10, 5),
    condition: CONDITION_KEYS.includes(s.condition) ? s.condition : null,
    discomforts: sanitizeDiscomforts(s.discomforts, state),
    blocks: { warmup: !!(s.blocks && s.blocks.warmup), cooldown: !!(s.blocks && s.blocks.cooldown) },
    feeling: String(s.feeling || '').trim(),
    note: String(s.note || '').trim()
  };
  // Anti-duplicados: la misma sesion activa (clientId) se actualiza, no se agrega.
  const existing = clientId ? state.sessions.findIndex(x => x.clientId === clientId) : -1;
  if (existing >= 0) {
    session.id = state.sessions[existing].id;
    state.sessions[existing] = session;
  } else {
    state.sessions.unshift(session);
    if (state.sessions.length > MAX_SESSIONS) state.sessions.length = MAX_SESSIONS;
  }
  persist(state);
  return { state: computeState(state), sessionId: session.id, updated: existing >= 0 };
}

function removeSession(id) {
  const state = load();
  if (!(state.sessions || []).some(s => s.id === id)) throw new Error('Sesion no encontrada.');
  state.sessions = state.sessions.filter(s => s.id !== id);
  persist(state);
  return { state: computeState(state), sessionId: null };
}

function clearSessions() {
  const state = load();
  state.sessions = [];
  persist(state);
  return { state: computeState(state), sessionId: null };
}

/* ====================================================================== */
/*  PLAN SEMANAL                                                           */
/* ====================================================================== */

function generateWeeklyPlan() {
  const state = load();
  state.routines = state.routines.filter(r => !r.weeklyGenerated);
  const byId = exMap(state);
  const now = Date.now();
  const days = WEEKLY_TEMPLATE.map((tpl, i) => {
    if (tpl.rest || !tpl.templateKey) return { day: tpl.day, focus: tpl.focus, rest: true, routineId: null };
    const q = QUICK_TEMPLATES.find(t => t.key === tpl.templateKey);
    const blocks = q ? engine.legacyToBlocks({ ...q, items: q.items.filter(it => byId[it.exerciseId]) }) : [];
    if (!blocks.length) return { day: tpl.day, focus: tpl.focus, rest: true, routineId: null };
    const routine = newRoutineFromBlocks(state, `${tpl.day} — ${tpl.focus}`, blocks);
    routine.weeklyGenerated = true; routine.createdAt = now + i; routine.updatedAt = now + i;
    return { day: tpl.day, focus: tpl.focus, rest: false, routineId: routine.id };
  });
  state.weeklyPlan = { id: uid(), name: 'Plan semanal de calistenia', createdAt: now, days };
  persist(state);
  return { state: computeState(state), planId: state.weeklyPlan.id };
}

function setWeeklyPlanDay(dayIndex, routineId) {
  const state = load();
  if (!state.weeklyPlan || !Array.isArray(state.weeklyPlan.days)) throw new Error('No hay un plan semanal todavia.');
  const day = state.weeklyPlan.days[dayIndex];
  if (!day) throw new Error('Dia del plan no valido.');
  if (routineId && !state.routines.some(r => r.id === routineId)) throw new Error('Rutina no encontrada.');
  day.routineId = routineId || null;
  day.rest = !routineId;
  persist(state);
  return { state: computeState(state) };
}

function removeWeeklyPlan() {
  const state = load();
  state.weeklyPlan = null;
  persist(state);
  return { state: computeState(state) };
}

function setSuggestionDecision(key, decision) {
  const state = load();
  if (!key) throw new Error('Falta la clave de la sugerencia.');
  const d = decision === 'accepted' ? 'accepted' : 'rejected';
  if (!state.suggestionDecisions || typeof state.suggestionDecisions !== 'object') state.suggestionDecisions = {};
  state.suggestionDecisions[key] = { decision: d, ts: Date.now() };
  persist(state);
  return { state: computeState(state), key, decision: d };
}

module.exports = {
  getState,
  // ejercicios
  saveExercise, duplicateExercise, removeExercise, setExerciseActive, toggleExerciseFavorite, reorderExerciseDifficulty,
  // rutinas
  saveRoutine, removeRoutine, duplicateRoutine, toggleRoutineFavorite, setRoutineArchived, createFromTemplate,
  exportRoutines, importRoutines,
  // bloques reutilizables
  saveLibraryBlock, removeLibraryBlock,
  // rutinas en video
  saveVideoRoutine, removeVideoRoutine, markVideoRoutineDone,
  // sesiones
  recordSession, removeSession, clearSessions,
  // plan semanal
  generateWeeklyPlan, setWeeklyPlanDay, removeWeeklyPlan,
  // sugerencias
  setSuggestionDecision,
  // tests
  routineDuration, _migrate: migrate, _normalizeRoutine: normalizeRoutine
};
