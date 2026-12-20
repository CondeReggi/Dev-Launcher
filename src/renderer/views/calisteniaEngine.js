'use strict';

/**
 * Motor de entrenamiento (SIN DOM). Lo usan el renderer (window.__caliEngine) y
 * el servicio del main (require), asi la duracion estimada, el resumen y la
 * conversion de rutinas legacy salen del mismo codigo.
 *
 * Capas, separadas a proposito:
 *  1. Definicion: rutina v3 = { blocks: [{ modality, rounds, rests, config,
 *     exercises: [prescripcion] }] } (la valida y normaliza el servicio).
 *  2. Generacion: buildSequence() expande la rutina en una lista plana de pasos
 *     (trabajo / descanso) segun el `exec` de cada modalidad. Un solo modelo
 *     para todas: series, rondas, escalones, ventanas (EMOM), intervalos,
 *     AMRAP y For Time solo cambian el orden y las marcas de los pasos.
 *  3. Ejecucion: Session.* son transiciones puras (reciben `now`) sobre un
 *     objeto serializable; el reloj es { accum, since } (marcas de tiempo), nunca
 *     un contador de setInterval, asi sobrevive a pausas, navegacion, recargas
 *     y saltos de tiempo (ej: la PC suspendida).
 *  4. Resultados: summarizeSession() separa lo planificado de lo ejecutado.
 *
 * Tambien: cronometro independiente (Stopwatch.*), busqueda ES/EN del catalogo
 * y conversion de rutinas v2 (items[] / emom) a bloques.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.__caliEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {

  const REP_SECONDS = 3;
  const MAX_UNBOUNDED_ROUNDS = 60;     // AMRAP: rondas generadas (el tope real es el tiempo)
  const OPEN_EMOM_INTERVALS = 240;     // EMOM abierto: 4 h de ventanas
  const MAX_UNDO = 40;

  let uidSeq = 0;
  function uid(prefix) {
    uidSeq = (uidSeq + 1) % 1e6;
    return (prefix || '') + Date.now().toString(36) + uidSeq.toString(36) + Math.random().toString(36).slice(2, 6);
  }
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const pick = (...vals) => { for (const v of vals) if (isNum(v)) return v; return 0; };

  /* ====================================================================== */
  /*  Progresiones (escaleras / piramides)                                  */
  /* ====================================================================== */

  /** cfg: { shape:'up'|'down'|'pyramid'|'inverse', start, end, step } -> numeros */
  function genProgression(cfg) {
    cfg = cfg || {};
    const step = Math.max(1, Math.round(Math.abs(Number(cfg.step) || 1)));
    let a = Math.max(0, Math.round(Number(cfg.start) || 0));
    let b = Math.max(0, Math.round(Number(cfg.end) || 0));
    const range = (from, to) => {
      const out = [];
      if (from <= to) for (let v = from; v <= to && out.length < 50; v += step) out.push(v);
      else for (let v = from; v >= to && out.length < 50; v -= step) out.push(v);
      return out;
    };
    switch (cfg.shape) {
      case 'down': return range(Math.max(a, b), Math.min(a, b)).filter(v => v > 0);
      case 'pyramid': {
        const up = range(Math.min(a, b), Math.max(a, b)).filter(v => v > 0);
        return up.concat(up.slice(0, -1).reverse());
      }
      case 'inverse': {
        const down = range(Math.max(a, b), Math.min(a, b)).filter(v => v > 0);
        return down.concat(down.slice(0, -1).reverse());
      }
      default: return range(Math.min(a, b), Math.max(a, b)).filter(v => v > 0);
    }
  }

  /* ====================================================================== */
  /*  Resolucion de bloques (herencia global -> bloque -> ejercicio)        */
  /* ====================================================================== */

  function modalityMap(modalities) {
    const m = {};
    (modalities || []).forEach(x => { m[x.key] = x; });
    return m;
  }

  function presValue(p) { return p.measure === 'time' ? (p.timeSec || 0) : (p.reps || 0); }

  /** Lista de valores por escalon/serie de una prescripcion. */
  function presValues(p, block, mod) {
    if (Array.isArray(p.values) && p.values.length) return p.values.map(v => Math.max(0, Math.round(Number(v) || 0)));
    if (mod.exec === 'progression') {
      // block.config puede venir vacio ({}) o parcial: siempre sobre los defaults de la modalidad.
      const cfg = Object.assign({}, (mod.defaults && mod.defaults.config) || {}, block.config || {});
      return genProgression(p.prog ? Object.assign({}, cfg, p.prog) : cfg);
    }
    if (mod.exec === 'custom') {
      const n = isNum(p.sets) && p.sets > 0 ? p.sets : (block.rounds || 3);
      return Array.from({ length: n }, () => presValue(p));
    }
    return null;
  }

  function resolveBlock(block, routine, mod) {
    const d = (routine && routine.defaults) || {};
    const md = mod.defaults || {};
    // Modalidades con descanso intrinseco 0 (superseries, escaleras, EMOM...) no heredan el global.
    const restEx = isNum(block.restBetweenExercisesSec) ? block.restBetweenExercisesSec
      : (md.restBetweenExercisesSec === 0 ? 0 : pick(d.restBetweenExercisesSec, md.restBetweenExercisesSec));
    const restRound = isNum(block.restBetweenRoundsSec) ? block.restBetweenRoundsSec
      : (md.restBetweenRoundsSec === 0 ? 0 : pick(d.restBetweenRoundsSec, md.restBetweenRoundsSec));
    const restAfter = isNum(block.restAfterSec) ? block.restAfterSec : pick(d.restBetweenBlocksSec, 90);
    const config = Object.assign({}, md.config || {}, block.config || {});
    const rounds = isNum(block.rounds) && block.rounds > 0 ? Math.round(block.rounds) : (md.rounds || 1);
    return { restEx, restRound, restAfter, config, rounds };
  }

  /* ====================================================================== */
  /*  Generacion de la secuencia                                            */
  /* ====================================================================== */

  /**
   * ctx: { exById, modalities }. Devuelve { steps, blocks }.
   * work: { t:'work', b, round, roundsTotal, roundLabel, exIdx, pid, exerciseId, name,
   *         measure, target, perSide, toFailure, weightKg, tempo, rir, rpe, notes,
   *         auto, windowId, windowSec, phase, category }
   * rest: { t:'rest', b, sec, kind, untilWindow?, label, phase }
   */
  function buildSequence(routine, ctx) {
    ctx = ctx || {};
    const exById = ctx.exById || {};
    const mods = modalityMap(ctx.modalities);
    const steps = [];
    const blocks = [];
    const list = (routine && routine.blocks) || [];
    let windowSeq = 0;

    list.forEach((block, bIdx) => {
      const mod = mods[block.modality] || mods.straight || { key: 'straight', exec: 'sets', roundLabel: 'Serie', defaults: {} };
      const r = resolveBlock(block, routine, mod);
      const phase = block.phase || 'main';
      const presc = (block.exercises || []).filter(p => p && (p.exerciseId || p.name));
      const meta = {
        idx: bIdx, id: block.id || ('b' + bIdx), name: block.name || mod.label, modality: mod.key,
        label: mod.label, exec: mod.exec, phase, firstStep: steps.length, lastStep: steps.length - 1,
        roundsPlanned: null, capSec: 0, open: false, unbounded: false, notes: block.notes || ''
      };
      if (!presc.length) { blocks.push(meta); return; }

      const work = (p, exIdx, round, roundsTotal, target, extra) => {
        const ex = p.exerciseId ? exById[p.exerciseId] : null;
        steps.push(Object.assign({
          t: 'work', b: bIdx, round, roundsTotal, roundLabel: mod.roundLabel || 'Ronda', exIdx,
          pid: p.id || null, exerciseId: p.exerciseId || null,
          name: ex ? ex.name : (p.name || p.exerciseId || 'Ejercicio'),
          category: ex ? (ex.category || null) : null,
          measure: p.measure === 'time' ? 'time' : 'reps',
          target: Math.max(0, Math.round(target || 0)),
          perSide: !!p.perSide, toFailure: !!p.toFailure,
          weightKg: isNum(p.weightKg) ? p.weightKg : null,
          tempo: p.tempo || '', rir: isNum(p.rir) ? p.rir : null, rpe: isNum(p.rpe) ? p.rpe : null,
          notes: p.notes || '',
          auto: p.measure === 'time', phase
        }, extra || {}));
      };
      const rest = (sec, kind, label, extra) => {
        sec = Math.max(0, Math.round(sec || 0));
        if (!sec && !(extra && extra.untilWindow != null)) return;
        steps.push(Object.assign({ t: 'rest', b: bIdx, sec, kind, label, phase }, extra || {}));
      };
      const restAfterEx = (p) => isNum(p.restAfterSec) ? p.restAfterSec : r.restEx;

      switch (mod.exec) {
        case 'sets':
        case 'custom': {
          presc.forEach((p, i) => {
            const values = mod.exec === 'custom' ? presValues(p, block, mod) : null;
            const n = values ? values.length : (isNum(p.sets) && p.sets > 0 ? p.sets : r.rounds);
            const restSet = isNum(p.restBetweenSetsSec) ? p.restBetweenSetsSec : r.restRound;
            for (let s = 1; s <= n; s++) {
              work(p, i, s, n, values ? values[s - 1] : presValue(p), values && values[s - 1] === 0 ? { toFailure: true } : null);
              if (s < n) rest(restSet, 'set', 'Descanso entre series');
            }
            if (i < presc.length - 1) rest(restAfterEx(p), 'exercise', 'Descanso');
          });
          meta.roundsPlanned = presc.reduce((m, p) => Math.max(m, isNum(p.sets) && p.sets > 0 ? p.sets : r.rounds), 0);
          break;
        }
        case 'rounds':
        case 'fortime':
        case 'amrap': {
          const unbounded = mod.exec === 'amrap';
          const rounds = unbounded ? MAX_UNBOUNDED_ROUNDS : r.rounds;
          for (let rd = 1; rd <= rounds; rd++) {
            presc.forEach((p, i) => {
              work(p, i, rd, unbounded ? null : rounds, presValue(p));
              if (i < presc.length - 1) rest(restAfterEx(p), 'exercise', 'Descanso');
            });
            if (rd < rounds) rest(r.restRound, 'round', 'Descanso entre rondas');
          }
          meta.roundsPlanned = unbounded ? null : rounds;
          meta.unbounded = unbounded;
          meta.capSec = Math.max(0, Math.round(r.config.capSec || 0));
          break;
        }
        case 'progression': {
          const vals = presc.map(p => presValues(p, block, mod) || [presValue(p)]);
          const nSteps = vals.reduce((m, v) => Math.max(m, v.length), 0);
          const repeat = Math.max(1, r.rounds);
          for (let rep = 0; rep < repeat; rep++) {
            for (let k = 0; k < nSteps; k++) {
              const active = presc.map((p, i) => ({ p, i, v: vals[i][k] })).filter(x => x.v != null && x.v > 0);
              active.forEach((x, j) => {
                work(x.p, x.i, k + 1, nSteps, x.v, { cycle: rep + 1, cycles: repeat });
                if (j < active.length - 1) rest(restAfterEx(x.p), 'exercise', 'Descanso');
              });
              const last = rep === repeat - 1 && k === nSteps - 1;
              if (!last) rest(r.restRound, 'step', 'Descanso entre escalones');
            }
          }
          meta.roundsPlanned = nSteps * repeat;
          break;
        }
        case 'interval': {
          const open = !!r.config.open;
          const n = open ? OPEN_EMOM_INTERVALS : r.rounds;
          const windowSec = Math.max(10, Math.round(r.config.intervalSec || 60));
          const all = r.config.pattern === 'all';
          for (let k = 0; k < n; k++) {
            const w = windowSeq++;
            const group = all ? presc.map((p, i) => ({ p, i })) : [{ p: presc[k % presc.length], i: k % presc.length }];
            group.forEach(x => work(x.p, x.i, k + 1, open ? null : n, presValue(x.p), { windowId: w, windowSec, auto: false }));
            rest(0, 'window', 'Descanso hasta el proximo intervalo', { untilWindow: w, windowSec });
          }
          meta.roundsPlanned = open ? null : n;
          meta.open = open;
          meta.unbounded = open;
          break;
        }
        case 'timed': {
          const n = r.rounds;
          const workSec = Math.max(1, Math.round(r.config.workSec || 20));
          const restSec = Math.max(0, Math.round(r.config.restSec || 0));
          const all = r.config.pattern === 'all';
          for (let k = 0; k < n; k++) {
            const group = all ? presc.map((p, i) => ({ p, i })) : [{ p: presc[k % presc.length], i: k % presc.length }];
            group.forEach((x, j) => {
              // El objetivo del intervalo es el tiempo; las reps se pueden anotar.
              work(x.p, x.i, k + 1, n, workSec, { measure: 'time', auto: true, repsMeasure: x.p.measure !== 'time' });
              const lastOfAll = k === n - 1 && j === group.length - 1;
              if (!lastOfAll) rest(restSec, 'interval', 'Descanso');
            });
          }
          meta.roundsPlanned = n;
          break;
        }
        default: break;
      }
      meta.lastStep = steps.length - 1;
      blocks.push(meta);
      const isLast = bIdx === list.length - 1;
      if (!isLast && meta.lastStep >= meta.firstStep) rest(r.restAfter, 'block', 'Descanso entre bloques');
    });
    return { steps, blocks };
  }

  /* ====================================================================== */
  /*  Estimaciones / resumen de una rutina                                  */
  /* ====================================================================== */

  function workSeconds(step, repSeconds) {
    const sides = step.perSide ? 2 : 1;
    if (step.measure === 'time') return step.target * sides;
    return (step.toFailure ? 10 : step.target) * (repSeconds || REP_SECONDS) * sides;
  }

  function summarizeRoutine(routine, ctx) {
    ctx = ctx || {};
    const seq = buildSequence(routine, ctx);
    const repSec = ctx.repSeconds || REP_SECONDS;
    const exById = ctx.exById || {};
    const res = {
      blocks: 0, exercises: 0, rounds: 0, reps: 0, repsKnown: true, durationSec: 0,
      durationKnown: true, categories: [], patterns: [], modalities: []
    };
    const exIds = new Set();
    const cats = {}, pats = {}, mods = new Set();
    seq.blocks.forEach(bm => {
      if (bm.lastStep < bm.firstStep) return;
      if (bm.phase === 'main') res.blocks++;
      mods.add(bm.modality);
      if (bm.unbounded) {
        // AMRAP / EMOM abierto: duracion = tope; reps indeterminadas.
        res.repsKnown = false;
        if (bm.exec === 'amrap') res.durationSec += bm.capSec;
        else res.durationKnown = false;
        const seen = new Set();
        for (let i = bm.firstStep; i <= bm.lastStep; i++) {
          const s = seq.steps[i];
          if (s.t !== 'work' || seen.has(s.pid || s.name)) continue;
          seen.add(s.pid || s.name);
          if (s.exerciseId) exIds.add(s.exerciseId);
          const ex = exById[s.exerciseId];
          if (ex && ex.category && bm.phase === 'main') { cats[ex.category] = (cats[ex.category] || 0) + 1; if (ex.pattern) pats[ex.pattern] = (pats[ex.pattern] || 0) + 1; }
        }
        return;
      }
      if (bm.roundsPlanned) res.rounds += bm.phase === 'main' ? bm.roundsPlanned : 0;
      const windows = {};
      for (let i = bm.firstStep; i <= bm.lastStep; i++) {
        const s = seq.steps[i];
        if (s.t === 'work') {
          if (s.exerciseId) exIds.add(s.exerciseId);
          if (s.windowId != null) windows[s.windowId] = s.windowSec;
          else res.durationSec += workSeconds(s, repSec);
          if (bm.phase === 'main') {
            if (s.measure === 'reps' && !s.repsMeasure) {
              if (s.toFailure) res.repsKnown = false; else res.reps += s.target * (s.perSide ? 2 : 1);
            } else if (s.repsMeasure) res.repsKnown = false;
            const ex = exById[s.exerciseId];
            if (ex && ex.category) { cats[ex.category] = (cats[ex.category] || 0) + 1; if (ex.pattern) pats[ex.pattern] = (pats[ex.pattern] || 0) + 1; }
          }
        } else if (s.untilWindow == null) res.durationSec += s.sec;
      }
      Object.keys(windows).forEach(w => { res.durationSec += windows[w]; });
    });
    // descansos entre bloques (estan fuera del rango de cada bloque)
    seq.steps.forEach(s => { if (s.t === 'rest' && s.kind === 'block') res.durationSec += s.sec; });
    res.exercises = exIds.size || (routine.blocks || []).reduce((n, b) => n + (b.exercises || []).length, 0);
    res.categories = Object.keys(cats).sort((a, b) => cats[b] - cats[a]);
    res.patterns = Object.keys(pats).sort((a, b) => pats[b] - pats[a]);
    res.modalities = Array.from(mods);
    if (!res.repsKnown && res.reps === 0) res.reps = null;
    return res;
  }

  /* ====================================================================== */
  /*  Sesion activa (transiciones puras)                                    */
  /* ====================================================================== */

  function elapsed(clock, now) {
    return (clock.accum || 0) + (clock.since != null ? Math.max(0, now - clock.since) : 0);
  }

  const Session = {
    create(opts) {
      const now = opts.now != null ? opts.now : Date.now();
      const seq = opts.sequence || buildSequence(opts.routine, opts.ctx);
      const s = {
        v: 1, id: opts.id || uid('ses-'), createdAt: now, meta: opts.meta || {},
        routine: opts.routine ? clone(opts.routine) : null,
        steps: seq.steps, blocks: seq.blocks,
        cursor: 0, log: {}, spent: {}, extra: 0,
        clock: { accum: 0, since: now }, stepStart: 0,
        blockStart: {}, windowStart: {}, undo: [], finished: false, reachedEnd: false
      };
      Session._enter(s, 0, 0);
      return s;
    },

    elapsedMs(s, now) { return elapsed(s.clock, now); },
    isRunning(s) { return s.clock.since != null && !s.finished; },
    current(s) { return s.steps[s.cursor] || null; },

    pause(s, now) {
      if (s.clock.since == null) return s;
      s.clock.accum = elapsed(s.clock, now); s.clock.since = null;
      return s;
    },
    resume(s, now) {
      if (s.clock.since != null || s.finished) return s;
      s.clock.since = now;
      return s;
    },

    _enter(s, idx, at) {
      const prev = s.steps[s.cursor];
      if (prev && idx !== s.cursor) s.spent[s.cursor] = (s.spent[s.cursor] || 0) + Math.max(0, at - s.stepStart);
      s.cursor = idx; s.stepStart = at; s.extra = 0;
      if (idx >= s.steps.length) { s.finished = true; s.reachedEnd = true; return; }
      const st = s.steps[idx];
      if (s.blockStart[st.b] == null) s.blockStart[st.b] = at;
      if (st.windowId != null && s.windowStart[st.windowId] == null) s.windowStart[st.windowId] = at;
    },

    _snapshot(s, now) {
      s.undo.push(JSON.stringify({
        cursor: s.cursor, log: s.log, extra: s.extra, stepElapsed: elapsed(s.clock, now) - s.stepStart,
        windowStart: s.windowStart, finished: s.finished, reachedEnd: s.reachedEnd
      }));
      if (s.undo.length > MAX_UNDO) s.undo.shift();
    },

    /** Restante (ms) del paso actual si es de cuenta regresiva; null si cuenta hacia arriba. */
    remainingMs(s, now) {
      const st = Session.current(s);
      if (!st) return null;
      const el = elapsed(s.clock, now);
      if (st.t === 'rest') {
        if (st.untilWindow != null) {
          const ws = s.windowStart[st.untilWindow];
          return ws == null ? 0 : ws + st.windowSec * 1000 - el + s.extra * 1000;
        }
        return (st.sec + s.extra) * 1000 - (el - s.stepStart);
      }
      if (st.auto && st.measure === 'time') return st.target * 1000 * (st.perSide ? 2 : 1) - (el - s.stepStart);
      return null;
    },
    windowRemainingMs(s, now) {
      const st = Session.current(s);
      if (!st || st.windowId == null) return null;
      const ws = s.windowStart[st.windowId];
      return ws == null ? null : ws + st.windowSec * 1000 - elapsed(s.clock, now);
    },
    capRemainingMs(s, now) {
      const st = Session.current(s);
      if (!st) return null;
      const bm = s.blocks[st.b];
      if (!bm || !bm.capSec) return null;
      const bs = s.blockStart[st.b];
      return bs == null ? null : bs + bm.capSec * 1000 - elapsed(s.clock, now);
    },
    stepElapsedMs(s, now) { return elapsed(s.clock, now) - s.stepStart; },
    blockElapsedMs(s, now) {
      const st = Session.current(s);
      if (!st) return 0;
      const bs = s.blockStart[st.b];
      return bs == null ? 0 : elapsed(s.clock, now) - bs;
    },

    _logDone(s, idx, actual, at, auto) {
      const st = s.steps[idx];
      if (!st || st.t !== 'work') return;
      actual = actual || {};
      const stepMs = idx === s.cursor ? Math.max(0, at - s.stepStart) : 0;
      s.log[idx] = {
        status: 'done',
        reps: isNum(actual.reps) ? actual.reps : (st.measure === 'reps' ? st.target : null),
        timeSec: isNum(actual.timeSec) ? actual.timeSec : (st.measure === 'time' ? st.target : Math.round(stepMs / 1000)),
        weightKg: isNum(actual.weightKg) ? actual.weightKg : st.weightKg,
        auto: !!auto
      };
    },

    /** Avanza el reloj: fin de descansos, sostenidos, ventanas y topes. Devuelve eventos. */
    tick(s, now) {
      const events = [];
      let guard = 0;
      while (!s.finished && guard++ < 2000) {
        const st = Session.current(s);
        if (!st) break;
        const el = elapsed(s.clock, now);
        const bm = s.blocks[st.b];
        // 1) Tope del bloque (AMRAP / For Time)
        if (bm && bm.capSec && s.blockStart[st.b] != null) {
          const capEnd = s.blockStart[st.b] + bm.capSec * 1000;
          if (el >= capEnd) {
            const next = bm.lastStep + 1;
            Session._enter(s, Math.min(next, s.steps.length), capEnd);
            events.push({ type: 'cap', block: st.b });
            continue;
          }
        }
        // 2) Ventana (EMOM): al vencer, el trabajo pendiente de la ventana cuenta como hecho
        if (st.windowId != null) {
          const wEnd = s.windowStart[st.windowId] + st.windowSec * 1000;
          if (el >= wEnd) {
            let i = s.cursor;
            while (i < s.steps.length && (s.steps[i].windowId === st.windowId || s.steps[i].untilWindow === st.windowId)) {
              if (s.steps[i].t === 'work' && !s.log[i]) Session._logDone(s, i, null, wEnd, true);
              i++;
            }
            Session._enter(s, i, wEnd);
            events.push({ type: 'window', block: st.b });
            continue;
          }
          break;
        }
        // 3) Descansos con fin propio
        if (st.t === 'rest') {
          const end = st.untilWindow != null
            ? (s.windowStart[st.untilWindow] != null ? s.windowStart[st.untilWindow] + st.windowSec * 1000 + s.extra * 1000 : el)
            : s.stepStart + (st.sec + s.extra) * 1000;
          if (el >= end) { Session._enter(s, s.cursor + 1, Math.min(end, el)); events.push({ type: 'restEnd' }); continue; }
          break;
        }
        // 4) Trabajo por tiempo con auto-avance
        if (st.auto && st.measure === 'time') {
          const end = s.stepStart + st.target * 1000 * (st.perSide ? 2 : 1);
          if (el >= end) {
            Session._logDone(s, s.cursor, null, end, true);
            Session._enter(s, s.cursor + 1, end);
            events.push({ type: 'workEnd' });
            continue;
          }
        }
        break;
      }
      if (s.finished && s.clock.since != null) Session.pause(s, now);
      return events;
    },

    complete(s, now, actual) {
      const st = Session.current(s);
      if (!st || s.finished) return s;
      Session._snapshot(s, now);
      const at = elapsed(s.clock, now);
      if (st.t === 'work') Session._logDone(s, s.cursor, actual, at, false);
      Session._enter(s, s.cursor + 1, at);
      Session.tick(s, now);
      return s;
    },

    skip(s, now) {
      const st = Session.current(s);
      if (!st || s.finished) return s;
      Session._snapshot(s, now);
      const at = elapsed(s.clock, now);
      if (st.t === 'work') s.log[s.cursor] = { status: 'skipped', reps: null, timeSec: null, weightKg: null, auto: false };
      Session._enter(s, s.cursor + 1, at);
      Session.tick(s, now);
      return s;
    },

    /** Vuelve al ejercicio anterior y borra su registro (y todo lo posterior). */
    back(s, now) {
      let p = Math.min(s.cursor, s.steps.length) - 1;
      while (p >= 0 && s.steps[p].t !== 'work') p--;
      if (p < 0) return s;
      Session._snapshot(s, now);
      const at = elapsed(s.clock, now);
      Object.keys(s.log).forEach(k => { if (Number(k) >= p) delete s.log[k]; });
      s.finished = false; s.reachedEnd = false;
      const st = s.steps[p];
      if (st.windowId != null) s.windowStart[st.windowId] = null;
      if (s.cursor >= s.steps.length) { s.cursor = s.steps.length - 1; s.stepStart = at; }
      Session._enter(s, p, at);
      return s;
    },

    undo(s, now) {
      const raw = s.undo.pop();
      if (!raw) return false;
      const snap = JSON.parse(raw);
      const at = elapsed(s.clock, now);
      s.spent[s.cursor] = (s.spent[s.cursor] || 0) + Math.max(0, at - s.stepStart);
      s.cursor = snap.cursor; s.log = snap.log; s.extra = snap.extra;
      s.windowStart = snap.windowStart; s.finished = snap.finished; s.reachedEnd = snap.reachedEnd;
      s.stepStart = at - Math.max(0, snap.stepElapsed || 0);
      return true;
    },

    addRest(s, sec) {
      const st = Session.current(s);
      if (!st || st.t !== 'rest') return s;
      s.extra = Math.max(-(st.sec || 0), s.extra + sec);
      return s;
    },

    editLog(s, idx, actual) {
      const e = s.log[idx];
      if (!e) return s;
      if (actual.status === 'skipped') { s.log[idx] = { status: 'skipped', reps: null, timeSec: null, weightKg: null, auto: false }; return s; }
      e.status = 'done';
      if (isNum(actual.reps)) e.reps = Math.max(0, Math.round(actual.reps));
      if (isNum(actual.timeSec)) e.timeSec = Math.max(0, Math.round(actual.timeSec));
      if (isNum(actual.weightKg)) e.weightKg = actual.weightKg;
      e.auto = false;
      return s;
    },

    /** Termina ya (finalizar anticipado). */
    finish(s, now) {
      const at = elapsed(s.clock, now);
      s.spent[s.cursor] = (s.spent[s.cursor] || 0) + Math.max(0, at - s.stepStart);
      s.stepStart = at;
      s.finished = true;
      Session.pause(s, now);
      return s;
    },

    nextWork(s, from) {
      for (let i = (from != null ? from : s.cursor + 1); i < s.steps.length; i++) {
        if (s.steps[i].t === 'work') return { idx: i, step: s.steps[i] };
      }
      return null;
    },

    /** Progreso 0..1 ponderado por duracion estimada de cada bloque. */
    progress(s, now) {
      let total = 0, done = 0;
      const cur = Session.current(s);
      s.blocks.forEach(bm => {
        if (bm.lastStep < bm.firstStep) return;
        let w = 0;
        if (bm.unbounded) w = bm.capSec || 600;
        else for (let i = bm.firstStep; i <= bm.lastStep; i++) {
          const st = s.steps[i];
          w += st.t === 'work' ? (st.windowSec || workSeconds(st)) : (st.untilWindow != null ? 0 : st.sec);
        }
        total += w;
        if (s.finished || (cur && bm.idx < cur.b)) { done += w; return; }
        if (!cur || bm.idx > cur.b) return;
        if (bm.unbounded) { done += Math.min(w, Session.blockElapsedMs(s, now) / 1000); return; }
        for (let i = bm.firstStep; i < Math.min(s.cursor, bm.lastStep + 1); i++) {
          const st = s.steps[i];
          done += st.t === 'work' ? (st.windowSec || workSeconds(st)) : (st.untilWindow != null ? 0 : st.sec);
        }
      });
      return total ? Math.max(0, Math.min(1, done / total)) : 0;
    }
  };

  /* ====================================================================== */
  /*  Resultados (planificado vs ejecutado)                                 */
  /* ====================================================================== */

  function summarizeSession(s, ctx) {
    ctx = ctx || {};
    const exById = ctx.exById || {};
    const entries = [];
    let plannedWork = 0, doneWork = 0, skippedWork = 0, restMs = 0, workMs = 0;
    const blockResults = [];
    const curIdx = s.cursor;

    s.blocks.forEach(bm => {
      if (bm.lastStep < bm.firstStep) return;
      const main = bm.phase === 'main';
      const rounds = {};
      let blockPlanned = 0, blockDone = 0;
      for (let i = bm.firstStep; i <= bm.lastStep; i++) {
        const st = s.steps[i];
        if (st.t !== 'work') continue;
        const e = s.log[i];
        // En bloques sin fin solo cuenta lo alcanzado; en el resto, todo lo planificado.
        const counts = bm.unbounded ? (!!e || i === curIdx) : true;
        if (counts && main) { blockPlanned++; }
        // Una ronda esta completa solo si se hicieron TODOS sus ejercicios.
        if (!rounds[st.round]) rounds[st.round] = { planned: 0, done: 0 };
        rounds[st.round].planned++;
        if (!e) continue;
        if (e.status === 'done') { blockDone++; rounds[st.round].done++; }
        if (!main) continue;
        const ex = exById[st.exerciseId];
        entries.push({
          step: i, blockId: bm.id, blockName: bm.name, modality: bm.modality, round: st.round,
          exerciseId: st.exerciseId, exerciseName: st.name,
          category: ex ? (ex.category || null) : (st.category || null),
          measure: st.measure, perSide: st.perSide,
          planned: { reps: st.measure === 'reps' ? st.target : null, timeSec: st.measure === 'time' ? st.target : null, weightKg: st.weightKg },
          actual: { reps: e.reps, timeSec: e.timeSec, weightKg: e.weightKg },
          status: e.status, auto: !!e.auto
        });
      }
      if (main) {
        plannedWork += blockPlanned;
        doneWork += blockDone;
        const roundKeys = Object.keys(rounds);
        const roundsCompleted = roundKeys.filter(k => rounds[k].planned > 0 && rounds[k].done >= rounds[k].planned).length;
        blockResults.push({
          blockId: bm.id, name: bm.name, modality: bm.modality, exec: bm.exec,
          roundsPlanned: bm.roundsPlanned, roundsCompleted,
          workPlanned: blockPlanned, workDone: blockDone
        });
      }
    });
    Object.keys(s.spent).forEach(k => {
      const st = s.steps[k];
      if (!st) return;
      if (st.t === 'rest') restMs += s.spent[k]; else workMs += s.spent[k];
    });
    skippedWork = entries.filter(e => e.status === 'skipped').length;

    // Legacy: agregado por ejercicio (lo usan sugerencias / progresion historica).
    const agg = {};
    entries.forEach(e => {
      const key = e.exerciseId || e.exerciseName;
      if (!agg[key]) agg[key] = { exerciseId: e.exerciseId || null, exerciseName: e.exerciseName, type: e.measure === 'time' ? 'time' : 'reps', setsPlanned: 0, setsCompleted: 0, reps: 0, timeSec: 0, bestReps: 0, bestTimeSec: 0, totalReps: 0, totalTimeSec: 0 };
      const a = agg[key];
      a.setsPlanned++;
      if (e.planned.reps && e.planned.reps > a.reps) a.reps = e.planned.reps;
      if (e.planned.timeSec && e.planned.timeSec > a.timeSec) a.timeSec = e.planned.timeSec;
      if (e.status !== 'done') return;
      a.setsCompleted++;
      const r = e.actual.reps || 0, t = e.actual.timeSec || 0;
      if (e.measure === 'reps' || (e.actual.reps != null && e.measure !== 'time')) { a.totalReps += r; if (r > a.bestReps) a.bestReps = r; }
      if (e.measure === 'time') { a.totalTimeSec += t; if (t > a.bestTimeSec) a.bestTimeSec = t; if (e.actual.reps) { a.totalReps += e.actual.reps; if (e.actual.reps > a.bestReps) a.bestReps = e.actual.reps; } }
    });
    // Series planificadas no alcanzadas (solo bloques finitos) para el cumplimiento por ejercicio.
    s.blocks.forEach(bm => {
      if (bm.phase !== 'main' || bm.unbounded) return;
      for (let i = bm.firstStep; i <= bm.lastStep; i++) {
        const st = s.steps[i];
        if (st.t !== 'work' || s.log[i]) continue;
        const key = st.exerciseId || st.name;
        if (!agg[key]) agg[key] = { exerciseId: st.exerciseId || null, exerciseName: st.name, type: st.measure, setsPlanned: 0, setsCompleted: 0, reps: st.measure === 'reps' ? st.target : 0, timeSec: st.measure === 'time' ? st.target : 0, bestReps: 0, bestTimeSec: 0, totalReps: 0, totalTimeSec: 0 };
        agg[key].setsPlanned++;
      }
    });

    const totalMs = elapsed(s.clock, Date.now());
    let status = 'incompleta';
    if (doneWork === 0) status = 'iniciada';
    else if (doneWork >= plannedWork && skippedWork === 0) status = 'completada';
    else if (s.reachedEnd && plannedWork && doneWork / plannedWork >= 0.999) status = 'completada';
    return {
      entries, blocks: blockResults, results: Object.values(agg),
      plannedWork, doneWork, skippedWork,
      completion: plannedWork ? Math.round((doneWork / plannedWork) * 100) : 0,
      totalSec: Math.round(totalMs / 1000), restSec: Math.round(restMs / 1000), workSec: Math.round(workMs / 1000),
      totalReps: entries.reduce((n, e) => n + (e.status === 'done' && e.actual.reps ? e.actual.reps : 0), 0),
      status, reachedEnd: !!s.reachedEnd
    };
  }

  /* ====================================================================== */
  /*  Cronometro independiente                                              */
  /* ====================================================================== */

  const Stopwatch = {
    create() { return { accum: 0, since: null, laps: [], startedAt: null }; },
    elapsedMs(w, now) { return elapsed(w, now); },
    running(w) { return w.since != null; },
    start(w, now) { if (w.since == null) { w.since = now; if (!w.startedAt) w.startedAt = now; } return w; },
    pause(w, now) { if (w.since != null) { w.accum = elapsed(w, now); w.since = null; } return w; },
    reset(w) { w.accum = 0; w.since = null; w.laps = []; w.startedAt = null; return w; },
    lap(w, now) {
      const total = elapsed(w, now);
      const prev = w.laps.length ? w.laps[w.laps.length - 1].total : 0;
      w.laps.push({ n: w.laps.length + 1, total, split: total - prev, at: now });
      return w;
    }
  };

  /* ====================================================================== */
  /*  Busqueda del catalogo (ES / EN, sin acentos)                          */
  /* ====================================================================== */

  const SYNONYMS = {
    dominada: ['pull up', 'pullup', 'chin up', 'chinup'], dominadas: ['pull ups', 'pullups', 'chin ups'],
    flexion: ['push up', 'pushup'], flexiones: ['push ups', 'pushups'], lagartija: ['push up', 'pushup'], lagartijas: ['push ups', 'pushups'],
    fondo: ['dip'], fondos: ['dips'], sentadilla: ['squat'], sentadillas: ['squats'], zancada: ['lunge'], zancadas: ['lunges'],
    plancha: ['plank'], puente: ['bridge'], gemelo: ['calf'], gemelos: ['calf', 'calves'], remo: ['row'], salto: ['jump'], saltos: ['jumps'],
    elevacion: ['raise'], elevaciones: ['raises'], pierna: ['leg'], piernas: ['legs'], abdominal: ['crunch', 'sit up'], abdominales: ['crunches', 'abs'],
    pino: ['handstand'], vertical: ['handstand'], palanca: ['lever'], escuadra: ['l sit', 'l-sit'], equilibrio: ['balance'],
    estiramiento: ['stretch'], movilidad: ['mobility'], hombro: ['shoulder'], hombros: ['shoulders'], cadera: ['hip'],
    'pull up': ['dominada'], pullup: ['dominada'], 'push up': ['flexion', 'lagartija'], pushup: ['flexion', 'lagartija'],
    dip: ['fondo'], squat: ['sentadilla'], lunge: ['zancada'], plank: ['plancha'], bridge: ['puente'], calf: ['gemelo'],
    row: ['remo'], jump: ['salto'], raise: ['elevacion'], leg: ['pierna'], handstand: ['pino', 'vertical'], lever: ['palanca'],
    stretch: ['estiramiento'], mobility: ['movilidad'], crunch: ['abdominal'], core: ['abdominal', 'abdomen']
  };
  function norm(str) {
    return String(str == null ? '' : str).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[-_/.]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function compact(str) { return norm(str).replace(/\s/g, ''); }

  /** Texto indexable de un ejercicio (nombre, alias, etiquetas, patrones). */
  function exerciseHaystack(ex, labels) {
    labels = labels || {};
    const parts = [ex.name, ex.id].concat(ex.aliases || [], ex.tags || [], ex.musclesPrimary || [], ex.musclesSecondary || []);
    if (labels[ex.category]) parts.push(labels[ex.category]);
    if (labels[ex.pattern]) parts.push(labels[ex.pattern]);
    (ex.secondaryPatterns || []).forEach(k => { if (labels[k]) parts.push(labels[k]); });
    return norm(parts.join(' | '));
  }

  /** true si todos los terminos de la consulta (o un sinonimo) aparecen. */
  function matchQuery(haystack, query) {
    const q = norm(query);
    if (!q) return true;
    const hayC = haystack.replace(/\s/g, '');
    const fullSyn = SYNONYMS[q];
    if (fullSyn && fullSyn.some(s => hayC.includes(compact(s)))) return true;
    if (hayC.includes(q.replace(/\s/g, ''))) return true;
    return q.split(' ').every(term => {
      if (!term) return true;
      if (haystack.includes(term)) return true;
      const singular = term.replace(/(es|s)$/, '');
      if (singular.length > 2 && haystack.includes(singular)) return true;
      const syn = SYNONYMS[term] || SYNONYMS[singular] || [];
      return syn.some(s => hayC.includes(compact(s)));
    });
  }

  /* ====================================================================== */
  /*  Conversion de rutinas v2 (items[] / emom) a bloques                   */
  /* ====================================================================== */

  /** item v2 -> prescripcion v3 */
  function legacyItemToPresc(it) {
    const isTime = (it.timeSec || 0) > 0;
    return {
      id: uid('p-'), exerciseId: it.exerciseId, measure: isTime ? 'time' : 'reps',
      reps: isTime ? 0 : (it.reps || 0), timeSec: isTime ? it.timeSec : 0,
      sets: it.sets || 1, restBetweenSetsSec: it.restSetSec || 0, restAfterSec: it.restExerciseSec || 0,
      perSide: false, toFailure: false, weightKg: null, rir: null, rpe: null, tempo: '', notes: ''
    };
  }

  /**
   * Rutina v2 -> bloques v3 (exacto: mismas series, reps y descansos).
   *  - standard: un bloque "Series" con todos los ejercicios (series y descansos por ejercicio).
   *  - emom: un bloque EMOM rotando, ventana de 60 s.
   *  - asCircuit: (plantillas "Circuito") un bloque circuito por rondas.
   */
  function legacyToBlocks(r) {
    if (r && r.kind === 'emom') {
      const em = r.emom || {};
      return [{
        id: uid('b-'), name: 'EMOM', modality: 'emom', phase: 'main',
        rounds: em.totalMinutes || 10, restBetweenExercisesSec: 0, restBetweenRoundsSec: 0, restAfterSec: null,
        config: { intervalSec: 60, pattern: 'rotate', open: !em.totalMinutes }, notes: '',
        exercises: (em.items || []).map(i => ({ id: uid('p-'), exerciseId: i.exerciseId, measure: 'reps', reps: i.reps || 1, timeSec: 0, perSide: false, toFailure: false, weightKg: null, rir: null, rpe: null, tempo: '', notes: '' }))
      }];
    }
    const items = (r && r.items) || [];
    if (!items.length) return [];
    if (r.asCircuit) {
      const first = items[0];
      return [{
        id: uid('b-'), name: 'Circuito', modality: 'circuit', phase: 'main',
        rounds: first.sets || 3, restBetweenExercisesSec: first.restSetSec || 0, restBetweenRoundsSec: first.restExerciseSec || 60,
        restAfterSec: null, config: {}, notes: '',
        exercises: items.map(it => { const pz = legacyItemToPresc(it); delete pz.sets; delete pz.restBetweenSetsSec; pz.restAfterSec = null; return pz; })
      }];
    }
    return [{
      id: uid('b-'), name: 'Series', modality: 'straight', phase: 'main',
      rounds: items.reduce((m, it) => Math.max(m, it.sets || 1), 1),
      restBetweenExercisesSec: null, restBetweenRoundsSec: null, restAfterSec: null, config: {}, notes: '',
      exercises: items.map(legacyItemToPresc)
    }];
  }

  /** Bloque de calentamiento / estiramiento a partir de [{ name, timeSec }]. */
  function namedBlock(list, phase, name) {
    return {
      id: uid('b-'), name, modality: 'circuit', phase, rounds: 1,
      restBetweenExercisesSec: 0, restBetweenRoundsSec: 0, restAfterSec: 15, config: {}, notes: '',
      exercises: (list || []).map(x => ({ id: uid('p-'), exerciseId: null, name: x.name, measure: 'time', reps: 0, timeSec: x.timeSec, perSide: false, toFailure: false, weightKg: null, rir: null, rpe: null, tempo: '', notes: '' }))
    };
  }

  return {
    REP_SECONDS, uid, clone,
    genProgression, presValues, resolveBlock, modalityMap,
    buildSequence, summarizeRoutine, workSeconds,
    Session, summarizeSession, Stopwatch,
    norm, exerciseHaystack, matchQuery, SYNONYMS,
    legacyToBlocks, legacyItemToPresc, namedBlock
  };
});
