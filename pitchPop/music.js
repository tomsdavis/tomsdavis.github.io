// Pure music + game-rule functions. No DOM, no audio, no globals.
// Notes are "degrees": semitones above the tonic Do (0). Low Sol = -5, high Do = 12.

export const mod = (n, m) => ((n % m) + m) % m;
export const pcOf = (deg) => mod(deg, 12);
export const octaveOf = (deg) => Math.floor(deg / 12);

export const SOLFA = ['Do', 'Di', 'Re', 'Me', 'Mi', 'Fa', 'Fi', 'Sol', 'Si', 'La', 'Te', 'Ti'];
export const NUMBERS = ['1', '#1', '2', 'b3', '3', '4', '#4', '5', '#5', '6', 'b7', '7'];

// One neon colour per scale degree, spectrum-ordered so pitch height reads as colour.
export const COLORS = [
  '#ff2d55', // Do
  '#ff5a36', // Di
  '#ff8a00', // Re
  '#ffb800', // Me
  '#ffe600', // Mi
  '#7dff3a', // Fa
  '#21f5a0', // Fi
  '#00e5ff', // Sol
  '#2aa8ff', // Si
  '#4d6bff', // La
  '#9b4dff', // Te
  '#e040ff', // Ti
];

const DIATONIC_PCS = [0, 2, 4, 5, 7, 9, 11];
export const isDiatonic = (deg) => DIATONIC_PCS.includes(pcOf(deg));

export const noteLabel = (deg, mode = 'solfa') => ({
  text: (mode === 'numbers' ? NUMBERS : SOLFA)[pcOf(deg)],
  octave: octaveOf(deg),
});

export const noteColor = (deg) => COLORS[pcOf(deg)];

export const midiToFreq = (midi) => 440 * 2 ** ((midi - 69) / 12);

// ---------------- Chords ----------------

const QUALITIES = { maj: [0, 4, 7], min: [0, 3, 7] };

export const CHORDS = {
  I: { root: 0, q: 'maj' },
  ii: { root: 2, q: 'min' },
  iii: { root: 4, q: 'min' },
  IV: { root: 5, q: 'maj' },
  V: { root: 7, q: 'maj' },
  vi: { root: 9, q: 'min' },
  // Colour chords that make the chromatic notes sound "right"
  i: { root: 0, q: 'min' }, // Do Me Sol
  II: { root: 2, q: 'maj' }, // Re Fi La
  III: { root: 4, q: 'maj' }, // Mi Si Ti
  VI: { root: 9, q: 'maj' }, // La Di Mi
  bVII: { root: 10, q: 'maj' }, // Te Re Fa
};

export const chordRoot = (name) => CHORDS[name].root;

export const chordPcs = (name) => {
  const { root, q } = CHORDS[name];
  return QUALITIES[q].map((i) => mod(root + i, 12));
};

export const chordHas = (name, deg) => chordPcs(name).includes(pcOf(deg));

export const chordsContaining = (deg, allowed) => allowed.filter((c) => chordHas(c, deg));

// Choose the chord for the next half-bar. The pending target note must always
// be a chord tone, so the melody the player is chasing fits the harmony.
export const pickChord = ({ target, planned, prev, allowed, rng }) => {
  if (target === null || target === undefined || chordHas(planned, target)) return planned;
  if (prev && chordHas(prev, target)) return prev;
  const options = chordsContaining(target, allowed);
  return options.length ? options[Math.floor(rng() * options.length)] : planned;
};

// ---------------- Random helpers ----------------

// Small seeded PRNG so games (and tests) are reproducible.
export const mulberry32 = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const weightedPick = (items, weights, rng) => {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r < 0) return items[i];
  }
  return items[items.length - 1];
};

export const pickOne = (items, rng) => items[Math.floor(rng() * items.length)];

// ---------------- Melody / spawning ----------------

// Next note for Pip to sing. Prefers chord tones of the planned chord, small
// leaps, notes not heard much yet, and avoids repeating the last note.
export const pickTarget = ({ pool, prev = null, planned = null, counts = {}, rng }) => {
  const plannedPcs = planned ? chordPcs(planned) : null;
  const weights = pool.map((d) => {
    let w = 1;
    if (d === prev) w *= pool.length <= 2 ? 0.35 : 0.05;
    if (plannedPcs && plannedPcs.includes(pcOf(d))) w *= 2.5;
    w /= 1 + (counts[d] || 0) * 0.6;
    if (prev !== null) w /= 1 + Math.abs(d - prev) / 12;
    return w;
  });
  return weightedPick(pool, weights, rng);
};

export const isCorrect = ({ mode, deg, target, chord }) =>
  mode === 'chord'
    ? chord !== null && chord !== undefined && chordHas(chord, deg)
    : target !== null && target !== undefined && deg === target;

// Which note should the next bubble carry?
export const pickSpawnNote = ({ pool, isTarget, needTarget, targetChance = 0.3, rng }) => {
  const targets = pool.filter(isTarget);
  const decoys = pool.filter((d) => !isTarget(d));
  if (targets.length && (needTarget || decoys.length === 0 || rng() < targetChance)) {
    return pickOne(targets, rng);
  }
  return pickOne(decoys.length ? decoys : pool, rng);
};

// Comfortable key for a small phone speaker and a child's ear: Do between C4 and F#4.
export const chooseTonic = (rng) => 60 + Math.floor(rng() * 7);

// ---------------- Scoring ----------------

export const multiplierFor = (streak) => Math.min(1 + Math.floor(streak / 3), 5);

export const pointsFor = ({ streak, reactionSec }) => {
  const speed = Math.max(0, Math.round(100 - reactionSec * 20));
  return (100 + speed) * multiplierFor(streak);
};

export const starsFor = ({ mistakes, goal }) =>
  mistakes <= 1 ? 3 : mistakes <= Math.ceil(goal * 0.3) ? 2 : 1;

export const streakMessage = (streak) =>
  ({ 3: 'NICE', 5: 'GREAT', 8: 'ON FIRE', 12: 'UNREAL', 16: 'UNSTOPPABLE', 20: 'LEGEND' })[streak] || null;

// ---------------- Levels ----------------

const SCALE = [0, 2, 4, 5, 7, 9, 11];
const CHROMA = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DIA_CHORDS = ['I', 'ii', 'IV', 'V', 'vi'];
const ALL_CHORDS = Object.keys(CHORDS);
const range = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);

export const WORLDS = ['Neon City', 'Deep Blue', 'Sunset Drive', 'Hyperspace'];

export const LEVELS = [
  { title: 'Do and Sol', world: 0, mode: 'target', pool: [0, 7], bubbles: 3, rise: 8.5, tempo: 88, goal: 8,
    prog: ['I', 'IV', 'I', 'V'], chords: DIA_CHORDS },
  { title: 'Enter Mi', world: 0, mode: 'target', pool: [0, 4, 7], bubbles: 4, rise: 8, tempo: 90, goal: 10,
    prog: ['I', 'vi', 'IV', 'V'], chords: DIA_CHORDS },
  { title: 'Stepwise', world: 0, mode: 'target', pool: [0, 2, 4], bubbles: 4, rise: 8, tempo: 92, goal: 10,
    prog: ['I', 'V', 'I', 'V'], chords: DIA_CHORDS },
  { title: 'Chord Catch', world: 0, mode: 'chord', pool: [0, 2, 4, 7, 11], bubbles: 5, rise: 8.5, tempo: 88, goal: 12,
    prog: ['I', 'V'], chords: ['I', 'V'] },

  { title: 'Pentatonic', world: 1, mode: 'target', pool: [0, 2, 4, 7, 9], bubbles: 5, rise: 7.5, tempo: 96, goal: 12,
    prog: ['I', 'vi', 'ii', 'V'], chords: DIA_CHORDS },
  { title: 'Enter Fa', world: 1, mode: 'target', pool: [0, 2, 4, 5, 7], bubbles: 5, rise: 7.5, tempo: 96, goal: 12,
    prog: ['I', 'IV', 'V', 'I'], chords: DIA_CHORDS },
  { title: 'Full Spectrum', world: 1, mode: 'target', pool: SCALE, bubbles: 6, rise: 7, tempo: 100, goal: 14,
    prog: ['I', 'V', 'vi', 'IV'], chords: DIA_CHORDS },
  { title: 'Three Chords', world: 1, mode: 'chord', pool: SCALE, bubbles: 6, rise: 8, tempo: 96, goal: 14,
    prog: ['I', 'IV', 'V', 'I'], chords: ['I', 'IV', 'V'] },

  { title: 'Te and Fi', world: 2, mode: 'target', pool: [...SCALE, 6, 10].sort((a, b) => a - b), bubbles: 7, rise: 6.5, tempo: 104, goal: 14,
    prog: ['I', 'bVII', 'IV', 'II', 'V'], chords: [...DIA_CHORDS, 'II', 'bVII'] },
  { title: 'Minor Moods', world: 2, mode: 'chord', pool: SCALE, bubbles: 7, rise: 7, tempo: 100, goal: 16,
    prog: ['vi', 'IV', 'I', 'V', 'ii', 'V'], chords: DIA_CHORDS },
  { title: 'Octave Jump', world: 2, mode: 'target', pool: [-5, -3, -1, ...SCALE, 12], bubbles: 7, rise: 6.5, tempo: 104, goal: 14,
    prog: ['I', 'IV', 'ii', 'V'], chords: DIA_CHORDS },

  { title: 'Chromatic', world: 3, mode: 'target', pool: CHROMA, bubbles: 8, rise: 6, tempo: 108, goal: 16,
    prog: ['I', 'VI', 'ii', 'V'], chords: ALL_CHORDS },
  { title: 'Chord Master', world: 3, mode: 'chord', pool: CHROMA, bubbles: 8, rise: 6.5, tempo: 104, goal: 16,
    prog: ['I', 'bVII', 'IV', 'II', 'V', 'III', 'vi', 'i'], chords: ALL_CHORDS },
  { title: 'Two Octaves', world: 3, mode: 'target', pool: [-5, -3, -1, ...SCALE, 12, 14, 16], bubbles: 8, rise: 5.5, tempo: 112, goal: 18,
    prog: ['I', 'V', 'vi', 'iii', 'IV', 'I', 'ii', 'V'], chords: [...DIA_CHORDS, 'iii'] },
  { title: 'Maestro', world: 3, mode: 'target', pool: range(-5, 16), bubbles: 9, rise: 5, tempo: 120, goal: 20,
    prog: ['I', 'VI', 'ii', 'V', 'I', 'bVII', 'IV', 'III'], chords: ALL_CHORDS },
];

// Slots are half-bars (2 beats). Target levels follow `prog` one chord per bar;
// chord levels hold each chord for two bars so there is time to hunt.
export const SLOTS_PER_CHORD = { target: 2, chord: 4 };
export const plannedChord = (level, slot) =>
  level.prog[Math.floor(slot / SLOTS_PER_CHORD[level.mode]) % level.prog.length];

export const isUnlocked = (progress, index) => index === 0 || (progress[index - 1]?.stars || 0) >= 1;

export const instructionFor = (level) =>
  level.mode === 'chord'
    ? 'Hit any orb that fits the music. When the chord changes, listen again!'
    : 'Hear the note from the beacon, then hit the orb that matches!';
