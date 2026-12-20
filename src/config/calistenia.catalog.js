'use strict';

/**
 * SEED + taxonomia del modulo Entrenamiento (calistenia).
 *
 * Los ejercicios NO son la fuente de verdad en runtime: el servicio los copia a
 * `userData/calistenia.json` la primera vez (o mergea los que falten) y desde ahi
 * el usuario los gestiona. Este archivo define ademas:
 *  - CATEGORIES: patron de movimiento principal (categoria -> patrones).
 *  - MUSCLES / EQUIPMENT: listas cerradas para el catalogo.
 *  - MODALITIES: modalidades de bloque. Solo datos: el comportamiento lo pone el
 *    motor (renderer/views/calisteniaEngine.js) segun `exec`.
 *  - Plantillas: las legacy (formato items[]) se convierten a bloques en el
 *    servicio; BLOCK_TEMPLATES ya vienen en formato v3.
 *
 * Ejercicio v3: { id, name, aliases[], category, pattern, secondaryPatterns[],
 *   musclesPrimary[], musclesSecondary[], equipment[], type:'reps'|'time'|'both',
 *   level, difficulty, baseId, description, videoUrl, tags[], favorite, active,
 *   custom, order, lowImpact, muscle (legacy, derivado de la categoria) }.
 */

/* ---------- Taxonomia ---------- */
const CATEGORIES = [
  { key: 'push', label: 'Empuje', patterns: [
    { key: 'push-h', label: 'Empuje horizontal' },
    { key: 'push-v', label: 'Empuje vertical' },
    { key: 'dips',   label: 'Fondos y variantes' }] },
  { key: 'pull', label: 'Tiron', patterns: [
    { key: 'pull-h',    label: 'Tiron horizontal' },
    { key: 'pull-v',    label: 'Tiron vertical' },
    { key: 'scapular',  label: 'Trabajo escapular' }] },
  { key: 'legs', label: 'Piernas', patterns: [
    { key: 'knee',       label: 'Dominancia de rodilla' },
    { key: 'hip',        label: 'Dominancia de cadera' },
    { key: 'unilateral', label: 'Trabajo unilateral' },
    { key: 'calves',     label: 'Gemelos' },
    { key: 'jumps',      label: 'Saltos' }] },
  { key: 'core', label: 'Core', patterns: [
    { key: 'flexion',   label: 'Flexion' },
    { key: 'anti-ext',  label: 'Anti-extension' },
    { key: 'anti-rot',  label: 'Anti-rotacion' },
    { key: 'stability', label: 'Estabilidad' },
    { key: 'lateral',   label: 'Trabajo lateral' }] },
  { key: 'skills', label: 'Habilidades', patterns: [
    { key: 'muscle-up',   label: 'Muscle up' },
    { key: 'front-lever', label: 'Front lever' },
    { key: 'back-lever',  label: 'Back lever' },
    { key: 'planche',     label: 'Planche' },
    { key: 'handstand',   label: 'Handstand' },
    { key: 'l-sit',       label: 'L-sit' }] },
  { key: 'other', label: 'Complementos', patterns: [
    { key: 'mobility',    label: 'Movilidad' },
    { key: 'warmup',      label: 'Calentamiento' },
    { key: 'cardio',      label: 'Cardio' },
    { key: 'flexibility', label: 'Flexibilidad' },
    { key: 'balance',     label: 'Equilibrio' }] }
];
const PATTERN_INDEX = {};
CATEGORIES.forEach(c => c.patterns.forEach(p => { PATTERN_INDEX[p.key] = { ...p, category: c.key }; }));

const MUSCLES = [
  'Pectoral', 'Deltoides anterior', 'Deltoides lateral', 'Deltoides posterior', 'Triceps', 'Biceps',
  'Antebrazos', 'Dorsal', 'Trapecio', 'Romboides', 'Serrato', 'Recto abdominal', 'Oblicuos',
  'Transverso', 'Lumbares', 'Gluteos', 'Cuadriceps', 'Isquiotibiales', 'Aductores', 'Gemelos',
  'Flexores de cadera'
];

const EQUIPMENT = [
  { key: 'none',     label: 'Peso corporal' },
  { key: 'bar',      label: 'Barra' },
  { key: 'parallel', label: 'Paralelas' },
  { key: 'rings',    label: 'Anillas' },
  { key: 'bench',    label: 'Banco / cajon' },
  { key: 'wall',     label: 'Pared' },
  { key: 'band',     label: 'Bandas' },
  { key: 'weight',   label: 'Lastre / chaleco' },
  { key: 'paralettes', label: 'Paralettes' },
  { key: 'mat',      label: 'Colchoneta' }
];

// Grupo legacy (`muscle`) que siguen usando sugerencias, plantillas y pools.
const MUSCLE_GROUPS = ['Empuje', 'Tiron', 'Piernas', 'Core', 'Full body', 'Cardio', 'Movilidad'];
const LEVELS = ['principiante', 'intermedio', 'avanzado'];
const TYPES = ['reps', 'time', 'both'];
const LEVEL_DIFFICULTY = { principiante: 1, intermedio: 3, avanzado: 5 };

function legacyMuscleFor(category, pattern) {
  switch (category) {
    case 'push': return 'Empuje';
    case 'pull': return 'Tiron';
    case 'legs': return 'Piernas';
    case 'core': return 'Core';
    case 'skills':
      if (pattern === 'planche' || pattern === 'handstand') return 'Empuje';
      if (pattern === 'l-sit') return 'Core';
      return 'Tiron';
    default:
      return pattern === 'cardio' ? 'Cardio' : 'Movilidad';
  }
}

// Focos para entreno rapido / plantillas / rutinas por grupo.
const FOCUS_LIST = ['Full body', 'Empuje', 'Tiron', 'Piernas', 'Core', 'Movilidad'];

const SESSION_KINDS = {
  standard: 'Rutina',
  emom: 'EMOM',
  'emom-random': 'EMOM abierto',
  free: 'Ejercicio libre',
  quick: 'Entreno rapido',
  template: 'Plantilla',
  video: 'Rutina en video',
  stopwatch: 'Cronometro'
};

// 'incompleta' se muestra como "Parcial" (valor historico, no se renombra).
const SESSION_STATUS = ['completada', 'incompleta', 'iniciada', 'cancelada'];
const SESSION_STATUS_LABELS = { completada: 'Completada', incompleta: 'Parcial', iniciada: 'Iniciada', cancelada: 'Cancelada' };

const CONDITIONS = [
  { key: 'facil',  label: 'Facil' },
  { key: 'normal', label: 'Normal' },
  { key: 'pesado', label: 'Pesado' },
  { key: 'limite', label: 'Al limite' }
];

const DISCOMFORT_ZONES = ['Rodilla', 'Hombro', 'Muñeca', 'Espalda', 'Codo', 'Otra'];
const ZONE_MUSCLES = {
  'Rodilla': ['Piernas'],
  'Hombro': ['Empuje', 'Tiron'],
  'Muñeca': ['Empuje'],
  'Espalda': ['Core', 'Tiron'],
  'Codo': ['Empuje', 'Tiron']
};

/* ---------- Modalidades de bloque ----------
 * exec (comportamiento en el motor):
 *  - sets:        cada ejercicio hace todas sus series antes de pasar al siguiente.
 *  - rounds:      ronda = todos los ejercicios seguidos; se repite N veces.
 *  - progression: escalones; cada escalon usa el valor i de la progresion de cada ejercicio.
 *  - interval:    ventanas fijas (EMOM); al terminar el trabajo se descansa lo que sobra.
 *  - timed:       trabajo/descanso por tiempo (Tabata, intervalos).
 *  - amrap:       rondas sin fin hasta que se acaba el tiempo del bloque.
 *  - fortime:     rondas fijas lo mas rapido posible (tope opcional).
 *  - custom:      cada ejercicio con su propia lista de series.
 * fields: que muestra el constructor para el bloque.
 */
const MODALITIES = [
  { key: 'straight', label: 'Series', group: 'Fuerza', exec: 'sets', roundLabel: 'Serie', minEx: 1,
    desc: 'Todas las series de un ejercicio y luego el siguiente.',
    defaults: { rounds: 3, restBetweenExercisesSec: 90, restBetweenRoundsSec: 60 }, fields: ['rounds', 'restEx', 'restRound'] },
  { key: 'superset', label: 'Superserie', group: 'Fuerza', exec: 'rounds', roundLabel: 'Ronda', minEx: 2, maxEx: 2,
    desc: '2 ejercicios seguidos = 1 ronda. Descanso al cerrar la ronda.',
    defaults: { rounds: 4, restBetweenExercisesSec: 0, restBetweenRoundsSec: 90 }, fields: ['rounds', 'restEx', 'restRound'] },
  { key: 'triset', label: 'Triserie', group: 'Fuerza', exec: 'rounds', roundLabel: 'Ronda', minEx: 3, maxEx: 3,
    desc: '3 ejercicios seguidos = 1 ronda.',
    defaults: { rounds: 3, restBetweenExercisesSec: 0, restBetweenRoundsSec: 120 }, fields: ['rounds', 'restEx', 'restRound'] },
  { key: 'giant', label: 'Serie gigante', group: 'Fuerza', exec: 'rounds', roundLabel: 'Ronda', minEx: 4,
    desc: '4 o mas ejercicios seguidos = 1 ronda.',
    defaults: { rounds: 3, restBetweenExercisesSec: 0, restBetweenRoundsSec: 150 }, fields: ['rounds', 'restEx', 'restRound'] },
  { key: 'circuit', label: 'Circuito', group: 'Resistencia', exec: 'rounds', roundLabel: 'Vuelta', minEx: 1,
    desc: 'Estaciones encadenadas con descanso corto entre ejercicios.',
    defaults: { rounds: 3, restBetweenExercisesSec: 15, restBetweenRoundsSec: 90 }, fields: ['rounds', 'restEx', 'restRound'] },
  { key: 'ladder-up', label: 'Escalera ascendente', group: 'Progresiones', exec: 'progression', roundLabel: 'Escalon', minEx: 1,
    desc: 'Cada escalon suma repeticiones: 2, 4, 6, 8, 10.',
    defaults: { rounds: 1, restBetweenExercisesSec: 0, restBetweenRoundsSec: 30, config: { shape: 'up', start: 2, end: 10, step: 2 } }, fields: ['progression', 'restEx', 'restRound', 'repeat'] },
  { key: 'ladder-down', label: 'Escalera descendente', group: 'Progresiones', exec: 'progression', roundLabel: 'Escalon', minEx: 1,
    desc: 'Cada escalon resta repeticiones: 10, 8, 6, 4, 2.',
    defaults: { rounds: 1, restBetweenExercisesSec: 0, restBetweenRoundsSec: 30, config: { shape: 'down', start: 10, end: 2, step: 2 } }, fields: ['progression', 'restEx', 'restRound', 'repeat'] },
  { key: 'pyramid', label: 'Piramide', group: 'Progresiones', exec: 'progression', roundLabel: 'Escalon', minEx: 1,
    desc: 'Sube hasta un pico y vuelve: 5, 10, 15, 10, 5.',
    defaults: { rounds: 1, restBetweenExercisesSec: 0, restBetweenRoundsSec: 45, config: { shape: 'pyramid', start: 5, end: 15, step: 5 } }, fields: ['progression', 'restEx', 'restRound', 'repeat'] },
  { key: 'pyramid-inverse', label: 'Piramide invertida', group: 'Progresiones', exec: 'progression', roundLabel: 'Escalon', minEx: 1,
    desc: 'Arranca alto, baja y vuelve a subir: 15, 10, 5, 10, 15.',
    defaults: { rounds: 1, restBetweenExercisesSec: 0, restBetweenRoundsSec: 45, config: { shape: 'inverse', start: 15, end: 5, step: 5 } }, fields: ['progression', 'restEx', 'restRound', 'repeat'] },
  { key: 'emom', label: 'EMOM', group: 'Por tiempo', exec: 'interval', roundLabel: 'Minuto', minEx: 1,
    desc: 'Cada minuto, el trabajo indicado; descansas lo que sobra.',
    defaults: { rounds: 10, restBetweenExercisesSec: 0, restBetweenRoundsSec: 0, config: { intervalSec: 60, pattern: 'rotate', open: false } }, fields: ['intervals', 'pattern'] },
  { key: 'emom-custom', label: 'EMOM intervalo libre', group: 'Por tiempo', exec: 'interval', roundLabel: 'Intervalo', minEx: 1,
    desc: 'Como EMOM pero con ventana a medida (E2MOM, 90 s...).',
    defaults: { rounds: 8, restBetweenExercisesSec: 0, restBetweenRoundsSec: 0, config: { intervalSec: 90, pattern: 'all', open: false } }, fields: ['intervals', 'intervalSec', 'pattern'] },
  { key: 'amrap', label: 'AMRAP', group: 'Por tiempo', exec: 'amrap', roundLabel: 'Ronda', minEx: 1,
    desc: 'Tantas rondas como puedas en el tiempo indicado.',
    defaults: { rounds: 0, restBetweenExercisesSec: 0, restBetweenRoundsSec: 0, config: { capSec: 600 } }, fields: ['cap', 'restEx', 'restRound'] },
  { key: 'tabata', label: 'Tabata', group: 'Por tiempo', exec: 'timed', roundLabel: 'Intervalo', minEx: 1,
    desc: '8 intervalos de 20 s de trabajo y 10 s de descanso.',
    defaults: { rounds: 8, restBetweenExercisesSec: 0, restBetweenRoundsSec: 0, config: { workSec: 20, restSec: 10, pattern: 'rotate' } }, fields: ['timed', 'pattern'] },
  { key: 'intervals', label: 'Intervalos', group: 'Por tiempo', exec: 'timed', roundLabel: 'Intervalo', minEx: 1,
    desc: 'Trabajo y descanso por tiempo, a medida.',
    defaults: { rounds: 6, restBetweenExercisesSec: 0, restBetweenRoundsSec: 0, config: { workSec: 40, restSec: 20, pattern: 'rotate' } }, fields: ['timed', 'pattern'] },
  { key: 'fortime', label: 'For Time', group: 'Por tiempo', exec: 'fortime', roundLabel: 'Ronda', minEx: 1,
    desc: 'Completa las rondas lo mas rapido posible.',
    defaults: { rounds: 3, restBetweenExercisesSec: 0, restBetweenRoundsSec: 0, config: { capSec: 0 } }, fields: ['rounds', 'cap'] },
  { key: 'isometric', label: 'Isometricos', group: 'Resistencia', exec: 'rounds', roundLabel: 'Ronda', minEx: 1, measure: 'time',
    desc: 'Sostenes por tiempo encadenados por ronda.',
    defaults: { rounds: 3, restBetweenExercisesSec: 15, restBetweenRoundsSec: 45 }, fields: ['rounds', 'restEx', 'restRound'] },
  { key: 'custom', label: 'Series personalizadas', group: 'Fuerza', exec: 'custom', roundLabel: 'Serie', minEx: 1,
    desc: 'Cada ejercicio con su propia lista de series (ej: 12, 10, 8, max).',
    defaults: { rounds: 3, restBetweenExercisesSec: 90, restBetweenRoundsSec: 60 }, fields: ['restEx', 'restRound'] }
];

/* ---------- Ejercicios base ---------- */
// tx(category, pattern, secondary[], musclesPrimary[], musclesSecondary[], equipment[], aliases[])
const tx = (category, pattern, sec, mp, ms, eq, aliases) => ({ category, pattern, secondaryPatterns: sec || [], musclesPrimary: mp || [], musclesSecondary: ms || [], equipment: eq || ['none'], aliases: aliases || [] });

const BASE_EXERCISES = [
  { id: 'pushups',           name: 'Lagartijas / Push ups',  type: 'reps', level: 'principiante', difficulty: 2, description: 'Flexiones de brazos en el piso. Cuerpo recto, codos a ~45°.', ...tx('push', 'push-h', ['anti-ext'], ['Pectoral', 'Triceps'], ['Deltoides anterior', 'Serrato'], ['none'], ['flexiones', 'push-ups', 'pushup', 'lagartijas']) },
  { id: 'pullups',           name: 'Pull ups / Dominadas',   type: 'reps', level: 'avanzado',     difficulty: 4, description: 'Traccion en barra con agarre prono (palmas al frente).', ...tx('pull', 'pull-v', [], ['Dorsal', 'Biceps'], ['Romboides', 'Antebrazos'], ['bar'], ['dominadas', 'pull-ups', 'pullup', 'dominada prona']) },
  { id: 'chinups',           name: 'Chin ups',               type: 'reps', level: 'intermedio',   difficulty: 3, description: 'Traccion en barra con agarre supino (palmas hacia vos).', ...tx('pull', 'pull-v', [], ['Dorsal', 'Biceps'], ['Antebrazos'], ['bar'], ['dominadas supinas', 'chin-ups', 'chinup']) },
  { id: 'dips',              name: 'Dips / Fondos',          type: 'reps', level: 'intermedio',   difficulty: 3, description: 'Fondos en paralelas o entre dos apoyos. Baja controlado.', ...tx('push', 'dips', ['push-v'], ['Triceps', 'Pectoral'], ['Deltoides anterior'], ['parallel'], ['fondos', 'paralelas', 'dip']) },
  { id: 'squats',            name: 'Sentadillas',            type: 'reps', level: 'principiante', difficulty: 2, description: 'Sentadilla con peso corporal. Rodillas siguiendo la punta del pie.', ...tx('legs', 'knee', [], ['Cuadriceps', 'Gluteos'], ['Aductores'], ['none'], ['squat', 'air squat', 'sentadilla']) },
  { id: 'lunges',            name: 'Zancadas',               type: 'reps', level: 'principiante', difficulty: 2, description: 'Estocadas alternando piernas. Rodilla trasera cerca del piso.', ...tx('legs', 'unilateral', ['knee'], ['Cuadriceps', 'Gluteos'], ['Isquiotibiales'], ['none'], ['lunges', 'estocadas', 'lunge']) },
  { id: 'plank',             name: 'Plancha',                type: 'time', level: 'principiante', difficulty: 2, description: 'Isometrico en antebrazos. Abdomen y gluteos firmes, cadera neutra.', ...tx('core', 'anti-ext', ['stability'], ['Recto abdominal', 'Transverso'], ['Gluteos'], ['mat'], ['plank', 'plancha abdominal']) },
  { id: 'hollow',            name: 'Hollow hold',            type: 'time', level: 'intermedio',   difficulty: 3, description: 'Boca arriba, lumbar pegada al piso, hombros y piernas elevados.', ...tx('core', 'anti-ext', ['flexion'], ['Recto abdominal'], ['Flexores de cadera'], ['mat'], ['hollow body', 'canoa']) },
  { id: 'mountain-climbers', name: 'Mountain climbers',      type: 'both', level: 'principiante', difficulty: 2, description: 'En plancha alta, llevar rodillas al pecho alternando rapido.', ...tx('other', 'cardio', ['anti-ext'], ['Recto abdominal'], ['Flexores de cadera', 'Deltoides anterior'], ['none'], ['escaladores', 'climbers']) },
  { id: 'burpees',           name: 'Burpees',                type: 'reps', level: 'intermedio',   difficulty: 3, description: 'Sentadilla + plancha + flexion + salto. Movimiento completo.', ...tx('other', 'cardio', ['jumps', 'push-h'], ['Cuadriceps', 'Pectoral'], ['Gluteos', 'Triceps'], ['none'], ['burpee']) },
  { id: 'leg-raises',        name: 'Elevaciones de piernas', type: 'reps', level: 'principiante', difficulty: 2, description: 'Boca arriba, subir piernas rectas sin despegar la lumbar.', ...tx('core', 'flexion', [], ['Recto abdominal', 'Flexores de cadera'], [], ['mat'], ['leg raises', 'elevacion de piernas']) },
  { id: 'inverted-row',      name: 'Remo invertido',         type: 'reps', level: 'principiante', difficulty: 2, description: 'Traccion horizontal bajo una barra baja o mesa firme.', ...tx('pull', 'pull-h', ['scapular'], ['Dorsal', 'Romboides'], ['Biceps', 'Deltoides posterior'], ['bar'], ['inverted row', 'remo australiano', 'body row']) },
  { id: 'pike-pushups',      name: 'Pike push ups',          type: 'reps', level: 'intermedio',   difficulty: 3, description: 'Flexion en V invertida, empuja la cabeza hacia el piso (hombros).', ...tx('push', 'push-v', ['handstand'], ['Deltoides anterior', 'Triceps'], ['Trapecio'], ['none'], ['flexiones pica', 'pike push-ups']) },
  { id: 'wall-sit',          name: 'Wall sit',               type: 'time', level: 'principiante', difficulty: 1, description: 'Sentadilla isometrica contra la pared, muslos paralelos al piso.', lowImpact: true, ...tx('legs', 'knee', [], ['Cuadriceps'], ['Gluteos'], ['wall'], ['sentadilla isometrica', 'silla en la pared']) },
  { id: 'glute-bridge',      name: 'Puente de gluteos',      type: 'reps', level: 'principiante', difficulty: 1, description: 'Boca arriba, elevar la cadera apretando gluteos. Bajo impacto, apto rodilla.', lowImpact: true, ...tx('legs', 'hip', [], ['Gluteos'], ['Isquiotibiales', 'Lumbares'], ['mat'], ['glute bridge', 'hip bridge', 'puente']) },
  { id: 'calf-raise',        name: 'Elevacion de gemelos',   type: 'reps', level: 'principiante', difficulty: 1, description: 'Elevar talones de pie. Bajo impacto.', lowImpact: true, ...tx('legs', 'calves', [], ['Gemelos'], [], ['none'], ['calf raises', 'pantorrillas']) },
  { id: 'bird-dog',          name: 'Bird dog',               type: 'reps', level: 'principiante', difficulty: 1, description: 'Cuadrupedia: extender brazo y pierna opuestos. Cuida la espalda.', lowImpact: true, ...tx('core', 'anti-rot', ['stability'], ['Transverso', 'Lumbares'], ['Gluteos'], ['mat'], ['perro pajaro', 'cuadrupedia']) },
  { id: 'superman',          name: 'Superman',               type: 'time', level: 'principiante', difficulty: 1, description: 'Boca abajo, elevar brazos y piernas. Cadena posterior, bajo impacto.', lowImpact: true, ...tx('core', 'stability', ['hip'], ['Lumbares'], ['Gluteos'], ['mat'], ['superman hold']) },
  { id: 'jumping-jacks',     name: 'Jumping jacks / marcha', type: 'time', level: 'principiante', difficulty: 1, description: 'Saltos de tijera (o marcha en el lugar si querés bajo impacto).', ...tx('other', 'warmup', ['cardio'], ['Gemelos'], ['Deltoides lateral'], ['none'], ['saltos de tijera', 'jacks']) },
  // --- nuevos v3: habilidades / core / complementos ---
  { id: 'muscle-up',         name: 'Muscle up',              type: 'reps', level: 'avanzado',     difficulty: 7, description: 'Dominada explosiva + transicion + fondo sobre la barra.', ...tx('skills', 'muscle-up', ['pull-v', 'dips'], ['Dorsal', 'Triceps'], ['Pectoral', 'Biceps'], ['bar'], ['muscle-up', 'muscleup']) },
  { id: 'front-lever-tuck',  name: 'Tuck front lever',       type: 'time', level: 'intermedio',   difficulty: 4, description: 'Colgado, cuerpo horizontal con rodillas al pecho. Escapulas deprimidas.', ...tx('skills', 'front-lever', ['pull-h', 'anti-ext'], ['Dorsal', 'Recto abdominal'], ['Deltoides posterior'], ['bar'], ['front lever tuck', 'palanca frontal']) },
  { id: 'back-lever-tuck',   name: 'Tuck back lever',        type: 'time', level: 'intermedio',   difficulty: 4, description: 'Desde skin the cat, cuerpo horizontal boca abajo con rodillas al pecho.', ...tx('skills', 'back-lever', [], ['Deltoides anterior', 'Biceps'], ['Pectoral', 'Lumbares'], ['bar', 'rings'], ['back lever tuck', 'palanca dorsal']) },
  { id: 'planche-lean',      name: 'Planche lean',           type: 'time', level: 'intermedio',   difficulty: 3, description: 'Plancha alta inclinando hombros por delante de las manos.', ...tx('skills', 'planche', ['push-h'], ['Deltoides anterior'], ['Pectoral', 'Serrato'], ['none', 'paralettes'], ['inclinacion planche', 'lean']) },
  { id: 'tuck-planche',      name: 'Tuck planche',           type: 'time', level: 'avanzado',     difficulty: 6, description: 'Cuerpo suspendido sobre las manos con rodillas recogidas.', ...tx('skills', 'planche', [], ['Deltoides anterior', 'Serrato'], ['Triceps', 'Recto abdominal'], ['paralettes'], ['planche tuck']) },
  { id: 'wall-handstand',    name: 'Pino contra la pared',   type: 'time', level: 'intermedio',   difficulty: 4, description: 'Vertical de manos con apoyo en la pared, cuerpo alineado.', ...tx('skills', 'handstand', ['push-v'], ['Deltoides anterior', 'Trapecio'], ['Triceps', 'Recto abdominal'], ['wall'], ['wall handstand', 'parada de manos', 'vertical']) },
  { id: 'l-sit',             name: 'L-sit',                  type: 'time', level: 'avanzado',     difficulty: 5, description: 'Apoyado en manos, piernas extendidas al frente formando una L.', ...tx('skills', 'l-sit', ['flexion'], ['Recto abdominal', 'Flexores de cadera'], ['Triceps'], ['parallel', 'paralettes'], ['l sit', 'escuadra']) },
  { id: 'side-plank',        name: 'Plancha lateral',        type: 'time', level: 'principiante', difficulty: 2, description: 'Apoyo en un antebrazo, cuerpo alineado de costado.', ...tx('core', 'lateral', ['stability'], ['Oblicuos'], ['Gluteos'], ['mat'], ['side plank']) },
  { id: 'dead-bug',          name: 'Dead bug',               type: 'reps', level: 'principiante', difficulty: 1, description: 'Boca arriba, extender brazo y pierna opuestos sin arquear la lumbar.', lowImpact: true, ...tx('core', 'anti-ext', ['anti-rot'], ['Transverso', 'Recto abdominal'], [], ['mat'], ['bicho muerto']) },
  { id: 'box-jumps',         name: 'Saltos al cajon',        type: 'reps', level: 'intermedio',   difficulty: 3, description: 'Salto a un cajon estable, aterrizaje suave.', ...tx('legs', 'jumps', ['knee'], ['Cuadriceps', 'Gluteos'], ['Gemelos'], ['bench'], ['box jumps', 'salto al banco']) },
  { id: 'single-leg-balance',name: 'Equilibrio a una pierna', type: 'time', level: 'principiante', difficulty: 1, description: 'De pie en una pierna, cadera estable. Cambiar de lado.', lowImpact: true, ...tx('other', 'balance', ['unilateral'], ['Gluteos'], ['Gemelos'], ['none'], ['single leg balance', 'balance']) },
  { id: 'hamstring-stretch', name: 'Estiramiento de isquios', type: 'time', level: 'principiante', difficulty: 1, description: 'Pierna extendida, inclinar el tronco sin redondear la espalda.', lowImpact: true, ...tx('other', 'flexibility', [], ['Isquiotibiales'], [], ['mat'], ['hamstring stretch', 'estiramiento']) },
  { id: 'shoulder-dislocates', name: 'Dislocaciones con banda', type: 'reps', level: 'principiante', difficulty: 1, description: 'Pasar la banda por encima de la cabeza con brazos rectos.', lowImpact: true, ...tx('other', 'mobility', [], ['Deltoides posterior'], ['Trapecio'], ['band'], ['shoulder dislocates', 'pass throughs', 'movilidad de hombros']) }
];

/* ---------- Variantes / progresiones ---------- */
const VARIANT_EXERCISES = [
  { id: 'pushups-incline',        name: 'Lagartijas inclinadas',     baseId: 'pushups', type: 'reps', level: 'principiante', difficulty: 1, description: 'Manos elevadas (banco/pared). Menos carga, ideal para empezar.', ...tx('push', 'push-h', [], ['Pectoral', 'Triceps'], ['Deltoides anterior'], ['bench'], ['incline push ups', 'flexiones inclinadas']) },
  { id: 'pushups-diamond',        name: 'Lagartijas diamante',       baseId: 'pushups', type: 'reps', level: 'intermedio',   difficulty: 3, description: 'Manos juntas formando un diamante. Enfasis en triceps.', ...tx('push', 'push-h', [], ['Triceps', 'Pectoral'], [], ['none'], ['diamond push ups', 'flexiones diamante']) },
  { id: 'pushups-decline',        name: 'Lagartijas declinadas',     baseId: 'pushups', type: 'reps', level: 'intermedio',   difficulty: 3, description: 'Pies elevados. Mas carga en porcion superior del pecho/hombros.', ...tx('push', 'push-h', ['push-v'], ['Pectoral', 'Deltoides anterior'], ['Triceps'], ['bench'], ['decline push ups', 'flexiones declinadas']) },
  { id: 'pushups-archer',         name: 'Archer push ups',           baseId: 'pushups', type: 'reps', level: 'avanzado',     difficulty: 4, description: 'Carga sobre un brazo mientras el otro se extiende lateral.', ...tx('push', 'push-h', [], ['Pectoral', 'Triceps'], ['Deltoides anterior'], ['none'], ['flexiones arquero']) },
  { id: 'pushups-pseudo-planche', name: 'Pseudo planche push ups',   baseId: 'pushups', type: 'reps', level: 'avanzado',     difficulty: 5, description: 'Manos a la altura de la cadera, inclinado al frente. Hacia planche.', ...tx('push', 'push-h', ['planche'], ['Deltoides anterior', 'Pectoral'], ['Serrato'], ['none', 'paralettes'], ['pseudo planche', 'ppp']) },
  { id: 'scapular-pulls',         name: 'Retraccion escapular (barra)', baseId: 'pullups', type: 'reps', level: 'principiante', difficulty: 1, description: 'Colgado de la barra, juntar escapulas sin doblar codos. Base del tiron.', ...tx('pull', 'scapular', [], ['Trapecio', 'Romboides'], ['Dorsal'], ['bar'], ['scapular pulls', 'pull ups escapulares']) },
  { id: 'pullups-negative',       name: 'Dominadas negativas',       baseId: 'pullups', type: 'reps', level: 'principiante', difficulty: 2, description: 'Saltas arriba y bajas lento (excentrica). Progresion a la dominada.', ...tx('pull', 'pull-v', [], ['Dorsal', 'Biceps'], [], ['bar'], ['negative pull ups', 'excentricas']) },
  { id: 'pullups-wide',           name: 'Dominadas agarre ancho',    baseId: 'pullups', type: 'reps', level: 'avanzado',     difficulty: 5, description: 'Agarre mas ancho, mayor enfasis en dorsal.', ...tx('pull', 'pull-v', [], ['Dorsal'], ['Biceps', 'Romboides'], ['bar'], ['wide grip pull ups']) },
  { id: 'pullups-archer',         name: 'Archer pull ups',           baseId: 'pullups', type: 'reps', level: 'avanzado',     difficulty: 6, description: 'Traccion cargando un brazo, el otro asiste extendido.', ...tx('pull', 'pull-v', [], ['Dorsal', 'Biceps'], [], ['bar'], ['dominadas arquero']) },
  { id: 'squats-bulgarian',       name: 'Bulgarian split squat',     baseId: 'squats', type: 'reps', level: 'intermedio',   difficulty: 3, description: 'Pie trasero elevado, trabajo unilateral de cuadriceps/gluteo.', ...tx('legs', 'unilateral', ['knee'], ['Cuadriceps', 'Gluteos'], [], ['bench'], ['sentadilla bulgara', 'bulgaras']) },
  { id: 'squats-pistol-assisted', name: 'Pistol squat asistida',     baseId: 'squats', type: 'reps', level: 'intermedio',   difficulty: 4, description: 'Sentadilla a una pierna con apoyo/sosten. Progresion al pistol.', ...tx('legs', 'unilateral', ['knee', 'balance'], ['Cuadriceps', 'Gluteos'], [], ['none'], ['assisted pistol', 'pistola asistida']) },
  { id: 'squats-pistol',          name: 'Pistol squat',              baseId: 'squats', type: 'reps', level: 'avanzado',     difficulty: 5, description: 'Sentadilla completa a una sola pierna sin apoyo.', ...tx('legs', 'unilateral', ['knee', 'balance'], ['Cuadriceps', 'Gluteos'], [], ['none'], ['pistol', 'sentadilla a una pierna']) },
  { id: 'glute-bridge-single',    name: 'Puente a una pierna',       baseId: 'glute-bridge', type: 'reps', level: 'intermedio', difficulty: 3, description: 'Puente de gluteos apoyando una sola pierna. Bajo impacto.', lowImpact: true, ...tx('legs', 'hip', ['unilateral'], ['Gluteos'], ['Isquiotibiales'], ['mat'], ['single leg glute bridge']) },
  { id: 'dips-bench',             name: 'Dips de banco',             baseId: 'dips', type: 'reps', level: 'principiante', difficulty: 1, description: 'Fondos con los pies en el piso y manos en un banco.', ...tx('push', 'dips', [], ['Triceps'], ['Deltoides anterior'], ['bench'], ['bench dips', 'fondos en banco']) },
  { id: 'plank-knees',            name: 'Plancha de rodillas',       baseId: 'plank', type: 'time', level: 'principiante', difficulty: 1, description: 'Plancha apoyando rodillas. Menos carga lumbar.', lowImpact: true, ...tx('core', 'anti-ext', [], ['Recto abdominal', 'Transverso'], [], ['mat'], ['knee plank']) },
  { id: 'plank-single-leg',       name: 'Plancha una pierna',        baseId: 'plank', type: 'time', level: 'intermedio',   difficulty: 3, description: 'Plancha levantando una pierna, mas demanda de estabilidad.', ...tx('core', 'anti-ext', ['anti-rot'], ['Recto abdominal', 'Transverso'], ['Gluteos'], ['mat'], ['single leg plank']) },
  { id: 'muscle-up-negative',     name: 'Muscle up negativo',        baseId: 'muscle-up', type: 'reps', level: 'intermedio', difficulty: 5, description: 'Desde arriba de la barra, bajar lento pasando la transicion.', ...tx('skills', 'muscle-up', ['pull-v'], ['Dorsal', 'Triceps'], ['Pectoral'], ['bar'], ['negative muscle up']) }
];

const SEED_EXERCISES = BASE_EXERCISES.concat(VARIANT_EXERCISES).map((e, i) => ({
  id: e.id, name: e.name, type: e.type, level: e.level,
  muscle: legacyMuscleFor(e.category, e.pattern),
  category: e.category, pattern: e.pattern,
  secondaryPatterns: e.secondaryPatterns.slice(), musclesPrimary: e.musclesPrimary.slice(),
  musclesSecondary: e.musclesSecondary.slice(), equipment: e.equipment.slice(), aliases: e.aliases.slice(),
  tags: [], videoUrl: '',
  description: e.description || '', baseId: e.baseId || null,
  difficulty: typeof e.difficulty === 'number' ? e.difficulty : (LEVEL_DIFFICULTY[e.level] || 3),
  active: true, favorite: false, custom: false, order: i, lowImpact: !!e.lowImpact
}));
const SEED_BY_ID = SEED_EXERCISES.reduce((m, e) => { m[e.id] = e; return m; }, {});
const TYPE_BY_ID = SEED_EXERCISES.reduce((m, e) => { m[e.id] = e.type; return m; }, {});

const LOW_IMPACT_ALT = {
  'squats': 'glute-bridge', 'lunges': 'glute-bridge', 'squats-bulgarian': 'glute-bridge',
  'squats-pistol-assisted': 'wall-sit', 'squats-pistol': 'wall-sit', 'burpees': 'mountain-climbers',
  'box-jumps': 'glute-bridge'
};

/* ---------- Inferencia de taxonomia para ejercicios propios (migracion) ---------- */
const INFER_RULES = [
  [/muscle.?up/, 'skills', 'muscle-up'], [/front.?lever/, 'skills', 'front-lever'], [/back.?lever/, 'skills', 'back-lever'],
  [/planche/, 'skills', 'planche'], [/handstand|pino|vertical de manos|wall.?walk/, 'skills', 'handstand'], [/l.?sit|v.?sit/, 'skills', 'l-sit'],
  [/pike/, 'push', 'push-v'], [/dip|fondo/, 'push', 'dips'], [/push|lagartija|flexion de brazo|flexiones/, 'push', 'push-h'],
  [/scapular|escapular|dead.?hang|colgado/, 'pull', 'scapular'], [/row|remo|australian/, 'pull', 'pull-h'], [/pull|domin|chin/, 'pull', 'pull-v'],
  [/nordic|hamstring|isquio|bridge|puente|hip thrust/, 'legs', 'hip'], [/calf|gemelo|pantorrilla/, 'legs', 'calves'],
  [/jump|salto/, 'legs', 'jumps'], [/lunge|zancada|split|bulgar|pistol|estocada/, 'legs', 'unilateral'], [/squat|sentadilla|wall.?sit/, 'legs', 'knee'],
  [/side.?plank|lateral|russian|windshield|oblic|twist/, 'core', 'lateral'], [/bird|dead.?bug|anti.?rot|pallof/, 'core', 'anti-rot'],
  [/plank|plancha|hollow|rollout/, 'core', 'anti-ext'], [/superman/, 'core', 'stability'],
  [/crunch|raise|elevacion|v.?up|sit.?up|abdominal|scissor|tijera|toe|leg circle|knee tuck/, 'core', 'flexion'],
  [/stretch|estira/, 'other', 'flexibility'], [/mobil|movilidad|cat.?cow|circulo/, 'other', 'mobility'],
  [/balance|equilibrio/, 'other', 'balance'], [/high.?knee|jack|burpee|thrust|climber|cardio|trote|run/, 'other', 'cardio']
];
const MUSCLE_FALLBACK = { Empuje: ['push', 'push-h'], Tiron: ['pull', 'pull-v'], Piernas: ['legs', 'knee'], Core: ['core', 'flexion'], 'Full body': ['other', 'cardio'], Cardio: ['other', 'cardio'], Movilidad: ['other', 'mobility'] };

function inferTaxonomy(ex) {
  const name = String(ex.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') + ' ' + String(ex.id || '');
  // El grupo legacy manda: un "Movilidad" con "push" en el nombre (scapular push ups) es movilidad.
  if (ex.muscle === 'Movilidad') return { category: 'other', pattern: /stretch|estira/.test(name) ? 'flexibility' : 'mobility' };
  if (ex.muscle === 'Cardio') return { category: 'other', pattern: 'cardio' };
  for (const [re, category, pattern] of INFER_RULES) if (re.test(name)) return { category, pattern };
  const fb = MUSCLE_FALLBACK[ex.muscle] || ['other', 'cardio'];
  return { category: fb[0], pattern: fb[1] };
}

/* ---------- Warm-up / cool-down (bloques de tiempo por nombre) ---------- */
const WARMUP_BLOCK = [
  { name: 'Marcha / jumping jacks suave', timeSec: 40 },
  { name: 'Movilidad de muñecas', timeSec: 30 },
  { name: 'Circulos de hombros', timeSec: 30 },
  { name: 'Movilidad de cadera', timeSec: 30 },
  { name: 'Sentadillas suaves', timeSec: 30 },
  { name: 'Scapular push ups', timeSec: 30 },
  { name: 'Hollow hold suave', timeSec: 20 }
];
const COOLDOWN_BLOCK = [
  { name: 'Estiramiento de hombros', timeSec: 30 },
  { name: 'Estiramiento de pecho', timeSec: 30 },
  { name: 'Flexores de cadera', timeSec: 30 },
  { name: 'Estiramiento de isquios', timeSec: 30 },
  { name: 'Estiramiento de cuadriceps', timeSec: 30 },
  { name: 'Estiramiento de espalda (gato/niño)', timeSec: 30 },
  { name: 'Respiracion final', timeSec: 40 }
];

/* ---------- Plantillas legacy (items[]; el servicio las pasa a bloques) ---------- */
const I = (exerciseId, sets, reps, timeSec, restSetSec, restExerciseSec) =>
  ({ exerciseId, sets, reps, timeSec, restSetSec, restExerciseSec });

const QUICK_TEMPLATES = [
  { key: 'empuje',   name: 'Empuje rapido',   focus: 'Empuje',    items: [I('pushups',4,10,0,45,75), I('pike-pushups',3,8,0,45,75), I('dips',3,8,0,45,75), I('plank',3,0,30,30,0)] },
  { key: 'tiron',    name: 'Tiron rapido',    focus: 'Tiron',     items: [I('pullups',4,6,0,60,90), I('inverted-row',3,10,0,45,75), I('chinups',3,6,0,60,75), I('leg-raises',3,12,0,30,0)] },
  { key: 'piernas',  name: 'Piernas',         focus: 'Piernas',   items: [I('squats',4,15,0,45,75), I('lunges',3,12,0,45,75), I('wall-sit',3,0,40,40,75), I('squats-bulgarian',3,10,0,45,0)] },
  { key: 'core',     name: 'Core rapido',     focus: 'Core',      items: [I('plank',3,0,30,30,60), I('hollow',3,0,20,30,60), I('leg-raises',3,12,0,30,60), I('mountain-climbers',3,0,30,40,0)] },
  { key: 'fullbody', name: 'Full body',       focus: 'Full body', items: [I('burpees',3,10,0,50,80), I('squats',3,15,0,45,75), I('pushups',3,10,0,45,75), I('mountain-climbers',3,0,30,40,0)] },
  { key: 'movilidad',name: 'Movilidad / liviano', focus: 'Movilidad', items: [I('bird-dog',3,10,0,20,40), I('superman',3,0,20,20,40), I('glute-bridge',3,12,0,20,40), I('plank-knees',3,0,20,20,0)] }
];

const WEEKLY_TEMPLATE = [
  { day: 'Dia 1', focus: 'Empuje',                templateKey: 'empuje',   rest: false },
  { day: 'Dia 2', focus: 'Piernas + core',        templateKey: 'piernas',  rest: false },
  { day: 'Dia 3', focus: 'Tiron',                 templateKey: 'tiron',    rest: false },
  { day: 'Dia 4', focus: 'Movilidad / core liviano', templateKey: 'movilidad', rest: false },
  { day: 'Dia 5', focus: 'Full body',             templateKey: 'fullbody', rest: false },
  { day: 'Dia 6', focus: 'Descanso', rest: true },
  { day: 'Dia 7', focus: 'Descanso', rest: true }
];

const T = I;
const SMART_TEMPLATES = [
  { id: 'tpl-fb-beg', name: 'Principiante full body', goal: 'Base de fuerza general', level: 'principiante', focus: 'Full body', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Patrones basicos empuje/tiron/pierna/core. Tecnica antes que volumen.',
    items: [T('pushups-incline',3,8,0,60,75), T('squats',3,12,0,60,75), T('inverted-row',3,8,0,60,75), T('glute-bridge',3,12,0,45,75), T('plank',3,0,20,45,0)] },
  { id: 'tpl-push-basic', name: 'Empuje basico', goal: 'Pecho / hombros / triceps', level: 'principiante', focus: 'Empuje', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Si las flexiones cuestan, empeza inclinadas; baja siempre controlado.',
    items: [T('pushups',4,8,0,75,90), T('pike-pushups',3,6,0,60,75), T('dips-bench',3,8,0,60,75), T('plank',3,0,30,45,0)] },
  { id: 'tpl-core-express', name: 'Core express', goal: 'Abdomen y estabilidad', level: 'intermedio', focus: 'Core', kind: 'standard', warmup: false, cooldown: true,
    notes: 'Circuito corto de ~12 min. Manten la lumbar neutra.',
    items: [T('hollow',3,0,20,30,45), T('plank',3,0,40,30,45), T('leg-raises',3,12,0,30,45), T('mountain-climbers',3,0,30,30,0)] },
  { id: 'tpl-legs-lowimpact', name: 'Piernas sin impacto', goal: 'Piernas cuidando la rodilla', level: 'principiante', focus: 'Piernas', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Sin saltos. Ideal si molesta la rodilla: rango comodo y sin dolor.',
    items: [T('glute-bridge',3,15,0,45,75), T('wall-sit',3,0,40,45,75), T('calf-raise',3,20,0,30,75), T('bird-dog',3,10,0,30,0)] },
  { id: 'tpl-pull-basic', name: 'Tiron basico', goal: 'Espalda y biceps', level: 'principiante', focus: 'Tiron', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Si no salen dominadas, usa negativas y remo invertido.',
    items: [T('scapular-pulls',3,10,0,45,75), T('inverted-row',4,10,0,60,75), T('pullups-negative',4,5,0,75,75), T('leg-raises',3,12,0,30,0)] },
  { id: 'tpl-emom-soft', name: 'EMOM suave', goal: 'Acondicionamiento liviano', level: 'principiante', focus: 'Full body', kind: 'emom', warmup: true, cooldown: true,
    notes: 'Cada minuto un ejercicio, descansa lo que sobre. Ritmo comodo.',
    emom: { totalMinutes: 10, items: [{ exerciseId: 'squats', reps: 12 }, { exerciseId: 'pushups-incline', reps: 8 }, { exerciseId: 'mountain-climbers', reps: 20 }] } },
  { id: 'tpl-emom-hard', name: 'EMOM intenso', goal: 'Condicion metabolica', level: 'avanzado', focus: 'Full body', kind: 'emom', warmup: true, cooldown: true,
    notes: 'Alta intensidad. Baja reps si no llegas a descansar dentro del minuto.',
    emom: { totalMinutes: 16, items: [{ exerciseId: 'burpees', reps: 10 }, { exerciseId: 'pullups', reps: 6 }, { exerciseId: 'pushups', reps: 12 }, { exerciseId: 'squats', reps: 15 }] } },
  { id: 'tpl-recovery', name: 'Recuperacion / movilidad', goal: 'Recuperar y movilizar', level: 'principiante', focus: 'Movilidad', kind: 'standard', warmup: false, cooldown: true,
    notes: 'Dia liviano. Movimientos suaves, sin llegar a la fatiga.',
    items: [T('bird-dog',2,10,0,20,40), T('superman',2,0,20,20,40), T('glute-bridge',2,12,0,20,40), T('plank-knees',2,0,20,20,40), T('hollow',2,0,15,20,0)] },
  { id: 'tpl-fb-int', name: 'Full body intermedio', goal: 'Cuerpo completo equilibrado', level: 'intermedio', focus: 'Full body', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Empuje + tiron + pierna + core en una sola sesion.',
    items: [T('pushups',4,10,0,60,80), T('inverted-row',4,10,0,60,80), T('squats',4,12,0,60,80), T('hollow',3,0,25,40,0)] },
  { id: 'tpl-push-adv', name: 'Empuje avanzado', goal: 'Fuerza de empuje', level: 'avanzado', focus: 'Empuje', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Progresiones duras. Baja a una variante mas facil si pierdes la tecnica.',
    items: [T('pushups-archer',4,6,0,90,90), T('dips',4,8,0,90,90), T('pike-pushups',3,8,0,75,75), T('pushups-diamond',3,10,0,60,0)] },
  { id: 'tpl-legs-strength', name: 'Piernas fuerza', goal: 'Fuerza de piernas', level: 'intermedio', focus: 'Piernas', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Trabajo unilateral. Si molesta la rodilla, reduce rango o usa bajo impacto.',
    items: [T('squats',4,15,0,60,80), T('squats-bulgarian',3,10,0,75,80), T('lunges',3,12,0,60,80), T('calf-raise',3,20,0,40,0)] },
  { id: 'tpl-core-cardio', name: 'Core + cardio', goal: 'Abdomen y condicion', level: 'intermedio', focus: 'Core', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Mezcla isometricos con trabajo dinamico para subir pulsaciones.',
    items: [T('mountain-climbers',4,0,30,30,45), T('hollow',3,0,25,30,45), T('leg-raises',3,14,0,30,45), T('plank',3,0,40,30,0)] },
  { id: 'tpl-pull-int', name: 'Tiron intermedio', goal: 'Espalda y biceps', level: 'intermedio', focus: 'Tiron', kind: 'standard', warmup: true, cooldown: true,
    notes: 'Si las dominadas salen, sumalas; si no, sostene remo y negativas.',
    items: [T('pullups',4,6,0,90,90), T('inverted-row',4,10,0,60,80), T('chinups',3,6,0,75,75), T('leg-raises',3,12,0,30,0)] },
  { id: 'tpl-mob-morning', name: 'Movilidad matutina', goal: 'Activar el cuerpo', level: 'principiante', focus: 'Movilidad', kind: 'standard', warmup: false, cooldown: true,
    notes: 'Rutina corta para empezar el dia. Suave y sin fatiga.',
    items: [T('jumping-jacks',2,0,30,20,30), T('glute-bridge',2,12,0,20,30), T('bird-dog',2,10,0,20,30), T('superman',2,0,20,20,0)] },
  { id: 'tpl-emom-mid', name: 'EMOM intermedio', goal: 'Acondicionamiento', level: 'intermedio', focus: 'Full body', kind: 'emom', warmup: true, cooldown: true,
    notes: 'Cada minuto un ejercicio (rota). Baja reps si no llegas a descansar.',
    emom: { totalMinutes: 12, items: [{ exerciseId: 'pushups', reps: 10 }, { exerciseId: 'squats', reps: 15 }, { exerciseId: 'mountain-climbers', reps: 24 }, { exerciseId: 'inverted-row', reps: 10 }] } }
];

/* ---------- Plantillas por bloques (v3) ---------- */
// p(exerciseId, measure, value, extra) -> prescripcion compacta
const p = (exerciseId, measure, value, extra) => ({ exerciseId, measure, reps: measure === 'reps' ? value : 0, timeSec: measure === 'time' ? value : 0, ...(extra || {}) });
const blk = (modality, name, exercises, over) => ({ modality, name, exercises, ...(over || {}) });

const BLOCK_TEMPLATES = [
  { id: 'tplb-mixed-strength', name: 'Fuerza mixta por bloques', goal: 'Superserie + escalera + piramide + isometricos', level: 'intermedio', focus: 'Full body', warmup: true, cooldown: true,
    notes: 'Ejemplo completo de varias modalidades en una misma rutina.',
    blocks: [
      blk('superset', 'Superserie tiron/empuje', [p('pullups', 'reps', 10), p('pushups', 'reps', 10)], { rounds: 4, restBetweenRoundsSec: 90 }),
      blk('ladder-up', 'Escalera de fondos', [p('dips', 'reps', 2)], { config: { shape: 'up', start: 2, end: 10, step: 2 }, restBetweenRoundsSec: 30 }),
      blk('pyramid', 'Piramide de sentadillas', [p('squats', 'reps', 5)], { config: { shape: 'pyramid', start: 5, end: 15, step: 5 }, restBetweenRoundsSec: 45 }),
      blk('isometric', 'Isometricos de core', [p('plank', 'time', 30), p('hollow', 'time', 20)], { rounds: 3, restBetweenExercisesSec: 0, restBetweenRoundsSec: 45 })
    ] },
  { id: 'tplb-amrap-20', name: 'AMRAP 20 minutos', goal: 'Resistencia muscular', level: 'intermedio', focus: 'Full body', warmup: true, cooldown: true,
    notes: 'Anota las rondas que completas y trata de superarlas la proxima.',
    blocks: [blk('amrap', 'AMRAP 20', [p('pullups', 'reps', 5), p('pushups', 'reps', 10), p('squats', 'reps', 15)], { config: { capSec: 1200 } })] },
  { id: 'tplb-tabata-core', name: 'Tabata de core y piernas', goal: 'Condicion metabolica', level: 'intermedio', focus: 'Core', warmup: true, cooldown: true,
    notes: '2 tabatas de 4 minutos con 1 minuto de pausa entre bloques.',
    blocks: [
      blk('tabata', 'Tabata core', [p('mountain-climbers', 'time', 20), p('hollow', 'time', 20)], { config: { workSec: 20, restSec: 10, pattern: 'rotate' }, rounds: 8, restAfterSec: 60 }),
      blk('tabata', 'Tabata piernas', [p('squats', 'time', 20), p('lunges', 'time', 20)], { config: { workSec: 20, restSec: 10, pattern: 'rotate' }, rounds: 8 })
    ] },
  { id: 'tplb-fortime-cindy', name: 'For Time 5 rondas', goal: 'Velocidad y capacidad', level: 'avanzado', focus: 'Full body', warmup: true, cooldown: true,
    notes: '5 rondas lo mas rapido posible. Tope de 25 minutos.',
    blocks: [blk('fortime', '5 rondas por tiempo', [p('pullups', 'reps', 5), p('dips', 'reps', 10), p('squats', 'reps', 15)], { rounds: 5, config: { capSec: 1500 } })] },
  { id: 'tplb-skills', name: 'Habilidades: base de palancas', goal: 'Front lever, planche y L-sit', level: 'intermedio', focus: 'Tiron', warmup: true, cooldown: true,
    notes: 'Calidad antes que cantidad: corta el sostenido si se pierde la forma.',
    blocks: [
      blk('straight', 'Front lever', [p('front-lever-tuck', 'time', 10)], { rounds: 5, restBetweenRoundsSec: 90 }),
      blk('straight', 'Planche', [p('planche-lean', 'time', 20)], { rounds: 4, restBetweenRoundsSec: 75 }),
      blk('circuit', 'Accesorios', [p('l-sit', 'time', 10), p('scapular-pulls', 'reps', 10)], { rounds: 3, restBetweenExercisesSec: 30, restBetweenRoundsSec: 60 })
    ] },
  { id: 'tplb-emom-pull-push', name: 'EMOM 12 tiron/empuje', goal: 'Volumen de calidad', level: 'intermedio', focus: 'Full body', warmup: true, cooldown: false,
    notes: 'Minutos pares e impares alternan; ajusta reps para descansar 20-30 s.',
    blocks: [blk('emom', 'EMOM 12', [p('pullups', 'reps', 5), p('pushups', 'reps', 12)], { rounds: 12, config: { intervalSec: 60, pattern: 'rotate', open: false } })] }
];

/* ---------- Rutinas por grupo / foco (legacy items[], generadas) ---------- */
const FOCUS_POOLS = {
  'Empuje':   ['pushups-incline', 'dips-bench', 'pushups', 'pike-pushups', 'pushups-diamond', 'pushups-decline', 'dips', 'pushups-archer', 'pushups-pseudo-planche'],
  'Tiron':    ['scapular-pulls', 'inverted-row', 'pullups-negative', 'chinups', 'pullups', 'pullups-wide', 'pullups-archer'],
  'Piernas':  ['glute-bridge', 'wall-sit', 'calf-raise', 'squats', 'lunges', 'squats-bulgarian', 'squats-pistol-assisted', 'squats-pistol'],
  'Core':     ['bird-dog', 'superman', 'plank-knees', 'plank', 'hollow', 'leg-raises', 'plank-single-leg'],
  'Full body':['squats', 'pushups-incline', 'mountain-climbers', 'pushups', 'lunges', 'burpees', 'pullups-negative', 'dips'],
  'Movilidad':['bird-dog', 'superman', 'glute-bridge', 'wall-sit', 'plank-knees', 'hollow']
};

const FIVE_LEVELS = ['principiante', 'principiante/intermedio', 'intermedio', 'intermedio/avanzado', 'avanzado'];
const GROUP_PARAMS = [
  { sets: 3, reps: 8,  timeSec: 20, restSet: 60, restEx: 75, n: 3 },
  { sets: 3, reps: 10, timeSec: 25, restSet: 60, restEx: 75, n: 4 },
  { sets: 4, reps: 10, timeSec: 30, restSet: 75, restEx: 80, n: 4 },
  { sets: 4, reps: 12, timeSec: 35, restSet: 75, restEx: 85, n: 4 },
  { sets: 4, reps: 12, timeSec: 40, restSet: 90, restEx: 90, n: 4 }
];
const MOBILITY_PARAMS = { sets: 2, reps: 10, timeSec: 25, restSet: 30, restEx: 45, n: 4 };
const GROUP_STYLES = [
  { key: 'fuerza',      label: 'Fuerza',      adj: q => ({ sets: q.sets, reps: Math.max(5, q.reps - 2), timeSec: q.timeSec, restSet: q.restSet + 15, restEx: q.restEx + 10, n: Math.min(4, q.n) }) },
  { key: 'resistencia', label: 'Resistencia', adj: q => ({ sets: q.sets, reps: q.reps + 4, timeSec: q.timeSec + 10, restSet: Math.max(30, q.restSet - 15), restEx: Math.max(45, q.restEx - 15), n: q.n }) },
  { key: 'circuito',    label: 'Circuito',    adj: q => ({ sets: Math.max(2, q.sets - 1), reps: q.reps + 2, timeSec: q.timeSec + 5, restSet: 30, restEx: 45, n: q.n + 1 }) }
];

function buildGroupRoutines() {
  const out = [];
  FOCUS_LIST.forEach(focus => {
    const pool = FOCUS_POOLS[focus] || [];
    FIVE_LEVELS.forEach((level, i) => {
      const baseParams = focus === 'Movilidad' ? MOBILITY_PARAMS : GROUP_PARAMS[i];
      GROUP_STYLES.forEach((style, sIdx) => {
        const base = style.adj(baseParams);
        const n = Math.max(2, Math.min(base.n, pool.length));
        const start = Math.max(0, Math.min(pool.length - n, (i - 1) + sIdx));
        const ids = pool.slice(start, start + n);
        if (!ids.length) return;
        const items = ids.map(id => {
          const isTime = TYPE_BY_ID[id] === 'time';
          return T(id, base.sets, isTime ? 0 : base.reps, isTime ? base.timeSec : 0, base.restSet, base.restEx);
        });
        out.push({
          id: `tpl-grp-${focus.toLowerCase().replace(/[^a-z]/g, '')}-${i + 1}-${style.key}`,
          name: `${focus} · ${level} · ${style.label}`,
          goal: `${focus} ${style.label.toLowerCase()} (${level})`,
          level: i <= 1 ? 'principiante' : (i >= 3 ? 'avanzado' : 'intermedio'),
          levelLabel: level, style: style.key, styleLabel: style.label,
          focus, kind: 'standard',
          // Circuito por grupo = bloque circuito (rondas); el resto, series.
          asCircuit: style.key === 'circuito',
          warmup: focus !== 'Movilidad', cooldown: true,
          notes: focus === 'Movilidad'
            ? 'Sesion suave de movilidad y recuperacion.'
            : `Estilo ${style.label.toLowerCase()}. Si un ejercicio cuesta, usa una variante mas facil; si molesta una articulacion, baja carga o usa la opcion de bajo impacto.`,
          items
        });
      });
    });
  });
  return out;
}

const GROUP_ROUTINES = buildGroupRoutines();
const GROUP_STYLE_OPTIONS = GROUP_STYLES.map(s => ({ key: s.key, label: s.label }));
const TEMPLATE_LIBRARY = SMART_TEMPLATES.concat(GROUP_ROUTINES);
const QUICK_FOCUS_POOLS = FOCUS_POOLS;

const REP_SECONDS = 3;
const QUICK_DURATIONS = [10, 20, 30, 40, 60];

module.exports = {
  CATEGORIES, PATTERN_INDEX, MUSCLES, EQUIPMENT, MODALITIES,
  MUSCLE_GROUPS, LEVELS, TYPES, FOCUS_LIST, legacyMuscleFor, inferTaxonomy,
  SESSION_KINDS, SESSION_STATUS, SESSION_STATUS_LABELS, CONDITIONS, DISCOMFORT_ZONES, ZONE_MUSCLES,
  LEVEL_DIFFICULTY, SEED_EXERCISES, SEED_BY_ID, TYPE_BY_ID, LOW_IMPACT_ALT,
  WARMUP_BLOCK, COOLDOWN_BLOCK,
  QUICK_TEMPLATES, WEEKLY_TEMPLATE, SMART_TEMPLATES, GROUP_ROUTINES, TEMPLATE_LIBRARY, GROUP_STYLE_OPTIONS,
  BLOCK_TEMPLATES, QUICK_FOCUS_POOLS, QUICK_DURATIONS, REP_SECONDS
};
