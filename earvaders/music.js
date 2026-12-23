// Pure music + game-rule functions. No DOM, no audio, no globals.
// Notes are "degrees": semitones above the tonic Do (0). Low Sol = -5, high Do = 12.

export const mod = (n, m) => ((n % m) + m) % m;
export const pcOf = (deg) => mod(deg, 12);
export const octaveOf = (deg) => Math.floor(deg / 12);
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

const SOLFA = ['Do', 'Di', 'Re', 'Me', 'Mi', 'Fa', 'Fi', 'Sol', 'Si', 'La', 'Te', 'Ti'];
const NUMBERS = ['1', '#1', '2', 'b3', '3', '4', '#4', '5', '#5', '6', 'b7', '7'];

// One neon colour per scale degree, the same ones Pitch Pop uses.
export const COLORS = [
  '#ff2d55', '#ff5a36', '#ff8a00', '#ffb800', '#ffe600', '#7dff3a',
  '#21f5a0', '#00e5ff', '#2aa8ff', '#4d6bff', '#9b4dff', '#e040ff',
];

const DIATONIC_PCS = [0, 2, 4, 5, 7, 9, 11];
export const isDiatonic = (deg) => DIATONIC_PCS.includes(pcOf(deg));

// In minor keys the sixth is lowered, so it is Le / b6 rather than Si / #5.
export const noteLabel = (deg, mode = 'solfa', minor = false) => {
  const pc = pcOf(deg);
  const text = minor && pc === 8 ? (mode === 'numbers' ? 'b6' : 'Le') : (mode === 'numbers' ? NUMBERS : SOLFA)[pc];
  return { text, octave: octaveOf(deg) };
};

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
  // Colour chords that make the chromatic notes sound right
  i: { root: 0, q: 'min' },
  II: { root: 2, q: 'maj' },
  III: { root: 4, q: 'maj' },
  VI: { root: 9, q: 'maj' },
  bVII: { root: 10, q: 'maj' },
  // Minor-key family
  iv: { root: 5, q: 'min' },
  bIII: { root: 3, q: 'maj' },
  bVI: { root: 8, q: 'maj' },
};

export const chordRoot = (name) => CHORDS[name].root;
export const chordPcs = (name) => QUALITIES[CHORDS[name].q].map((i) => mod(CHORDS[name].root + i, 12));
export const chordHas = (name, deg) => chordPcs(name).includes(pcOf(deg));

const DIA_CHORDS = ['I', 'ii', 'IV', 'V', 'vi'];
const WIDE_CHORDS = [...DIA_CHORDS, 'iii'];
const CHROMA_CHORDS = [...WIDE_CHORDS, 'II', 'III', 'VI', 'bVII', 'i'];
const MINOR_CHORDS = ['i', 'iv', 'bIII', 'bVI', 'bVII', 'V'];

// ---------------- Random helpers ----------------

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
  let r = rng() * weights.reduce((a, b) => a + b, 0);
  const i = weights.findIndex((w) => (r -= w) < 0);
  return items[i < 0 ? items.length - 1 : i];
};

// Do between C4 and F#4: comfortable for a phone speaker.
export const chooseTonic = (rng) => 60 + Math.floor(rng() * 7);

// ---------------- Rhythm ----------------

// Cells of note lengths in beats. Players are only tested on pitch; rhythm
// makes the tunes sound like tunes.
const CELLS = [
  [[1]],
  [[1], [1], [0.5, 0.5]],
  [[1], [0.5, 0.5], [1.5, 0.5], [0.5, 1, 0.5]],
];

// Onsets and lengths for n notes. The last note always gets a full beat.
export const makeRhythm = (n, kind, rng) => {
  const fill = (left) => {
    if (left <= 0) return [];
    const cells = CELLS[kind].filter((c) => c.length <= left);
    const cell = cells[Math.floor(rng() * cells.length)];
    return [...cell, ...fill(left - cell.length)];
  };
  return [...fill(n - 1), 1].reduce(
    (acc, dur) => ({ notes: [...acc.notes, { at: acc.t, dur }], t: acc.t + dur }),
    { notes: [], t: 0 },
  ).notes;
};

const evenUp = (x) => Math.ceil(x / 2) * 2;

// ---------------- Melody ----------------

const leapWeight = (gap) => (gap === 0 ? 0.25 : gap <= 2 ? 3 : gap <= 4 ? 2 : gap <= 5 ? 1.4 : gap <= 7 ? 1 : gap <= 12 ? 0.35 : 0);

// Singable tunes: mostly steps and small leaps, chromatic notes resolve by
// step, and the tune starts and ends on the home chord.
export const makeDegrees = ({ pool, len, focus = [], start = null, home = 'I', rng }) => {
  const walk = (acc) => {
    if (acc.length === len) return acc;
    const i = acc.length;
    if (i === 0 && start !== null) return walk([start]);
    const prev = acc[i - 1];
    const edge = i === 0 || i === len - 1;
    const weights = pool.map((d) => {
      const homely = chordHas(home, d);
      const passing = home === 'I' && !isDiatonic(d);
      const thirdRepeat = i >= 2 && d === prev && acc[i - 2] === prev;
      return (i === 0 ? 1 : leapWeight(Math.abs(d - prev)))
        * (thirdRepeat ? 0 : 1)
        * (edge ? (homely ? 3 : passing ? 0.05 : 0.6) : 1)
        * (focus.includes(d) ? 2.5 : 1)
        * (i > 0 && home === 'I' && !isDiatonic(prev) && Math.abs(d - prev) <= 2 ? 3 : 1)
        / (1 + 0.5 * acc.filter((x) => x === d).length);
    });
    return walk([...acc, weightedPick(pool, weights, rng)]);
  };
  return walk([]);
};

// ---------------- Harmony ----------------

const rootMotion = (a, b) => {
  const up = mod(chordRoot(b) - chordRoot(a), 12);
  return a === b ? 0.2 : up === 5 ? 0.9 : up === 7 ? 0.6 : up === 2 || up === 10 ? 0.4 : 0.3;
};

// One chord per half-bar, chosen for the whole tune at once (best path):
// the strong note of each half-bar must be a chord tone, passing notes
// preferably, and roots like to move by fourths and fifths.
export const harmonise = ({ notes, beats, chords, home = 'I', rng }) => {
  const segs = Array.from({ length: beats / 2 }, (_, s) => {
    const inside = notes.filter((n) => n.at >= s * 2 && n.at < s * 2 + 2);
    return inside.length ? inside : [notes.filter((n) => n.at < s * 2 + 2).at(-1)];
  });
  const fit = (chord, seg, s) =>
    (chordHas(chord, seg[0].deg) ? 4 : -100)
    + seg.slice(1).reduce((sum, n) => sum + (chordHas(chord, n.deg) ? 1.2 * n.dur : -0.6 * n.dur), 0)
    + (chord === home && s === 0 ? 1 : 0)
    + (chord === home && s === segs.length - 1 ? 1.5 : 0)
    + rng() * 0.8;
  const paths = segs.reduce((prev, seg, s) => chords.map((c) => {
    const f = fit(c, seg, s);
    if (s === 0) return { score: f, path: [c] };
    const best = prev
      .map((p) => ({ score: p.score + rootMotion(p.path.at(-1), c), path: p.path }))
      .reduce((a, b) => (b.score > a.score ? b : a));
    return { score: best.score + f, path: [...best.path, c] };
  }), []);
  return paths.reduce((a, b) => (b.score > a.score ? b : a)).path;
};

// The chord the band vamps on while the player hunts for `deg`. It always
// contains that note. Every bar the player waits (turn), the same note is
// put over a different chord, so the music keeps moving under it.
export const vampChord = ({ deg, prefer, chords, turn = 0 }) => {
  const fits = chords.filter((c) => c !== prefer && chordHas(c, deg));
  const options = chordHas(prefer, deg) ? [prefer, ...fits] : fits;
  return options[turn % Math.min(options.length, 3)];
};

// ---------------- Tunes ----------------

// { notes: [{ deg, at, dur }], beats, chords (per half-bar) }
export const withHarmony = (notes, spec, rng) => {
  const last = notes.at(-1);
  const beats = evenUp(last.at + last.dur);
  return { notes, beats, chords: harmonise({ notes, beats, chords: spec.chords, home: spec.home, rng }) };
};

const tuneKey = (degs) => degs.join(',');

export const makeTune = (spec, rng, avoid = null) => {
  const attempt = (tries) => {
    const degs = makeDegrees({ ...spec, rng });
    const dull = new Set(degs).size < 2 || tuneKey(degs) === avoid;
    return dull && tries > 0 ? attempt(tries - 1) : degs;
  };
  const degs = attempt(30);
  const rhythm = makeRhythm(spec.len, spec.rhythm, rng);
  return withHarmony(rhythm.map((r, i) => ({ ...r, deg: degs[i] })), spec, rng);
};

// A boss has one long tune; each phase asks for a longer opening of it.
export const bossTune = (full, len, spec, rng) => withHarmony(full.notes.slice(0, len), spec, rng);

export const keyOfTune = (tune) => tuneKey(tune.notes.map((n) => n.deg));

export const chordAtBeat = (tune, beat) => tune.chords[Math.min(Math.floor(beat / 2), tune.chords.length - 1)];

// ---------------- Grooves ----------------

// 16 steps to the bar. Bass: r = root, o = octave up, f = fifth.
export const GROOVES = [
  { kick: 'x...x...x...x...', snare: '....x.......x...', hat: '..x...x...x...x.', bass: 'r.r.r.o.r.r.r.o.', voice: 0 },
  { kick: 'x.....x...x.....', snare: '....x.......x..x', hat: 'x.x.x.x.x.x.x.x.', bass: 'r.....r...f...o.', voice: 1 },
  { kick: 'x...x...x...x...', snare: '....x.......x...', hat: 'x.xxx.xxx.xxx.xx', bass: '..rr..rr..ro..rf', voice: 2 },
  { kick: 'x.........x.....', snare: '....x..x.x..x...', hat: 'x.x.x.x.x.x.x.x.', bass: 'r..r..o...r..f..', voice: 3 },
];

// ---------------- Pads ----------------

// Note pads, low to high from left to right. Up to 8 notes share one row.
// Bigger pools put sharps and flats on a half-row above, like a piano, and
// split into two banks (higher notes on top) once the naturals pass 8.
export const padLayout = (pool, width, maxHeight) => {
  const sorted = [...pool].sort((a, b) => a - b);
  const margin = 8;
  const gap = 5;
  const inner = width - margin * 2;
  const flat = sorted.length <= 8;
  const naturals = flat ? sorted : sorted.filter(isDiatonic);
  const sharps = flat ? [] : sorted.filter((d) => !isDiatonic(d));
  const half = Math.ceil(naturals.length / 2);
  const split = naturals.length > 8 ? naturals[half] : Infinity;
  const banks = [
    [naturals.filter((d) => d >= split), sharps.filter((d) => d > split)],
    [naturals.filter((d) => d < split), sharps.filter((d) => d < split)],
  ].filter(([n]) => n.length);
  const rowCount = banks.reduce((n, [, s]) => n + 1 + (s.length ? 1 : 0), 0);
  const rowH = Math.min((maxHeight - gap * (rowCount - 1)) / rowCount, rowCount === 1 ? 84 : 58);
  const most = Math.max(...banks.map(([n]) => n.length));
  const w = Math.min((inner - gap * (most - 1)) / most, 104);
  const place = ([nat, shp], top) => {
    const left = (width - (nat.length * (w + gap) - gap)) / 2;
    const natTop = top + (shp.length ? rowH + gap : 0);
    const below = (d) => nat.filter((n) => n < d).length;
    return [
      ...shp.map((deg) => ({
        deg, y: top, w, h: rowH, x: clamp(left + below(deg) * (w + gap) - gap / 2 - w / 2, margin, width - margin - w),
      })),
      ...nat.map((deg, i) => ({ deg, x: left + i * (w + gap), y: natTop, w, h: rowH })),
    ];
  };
  const heights = banks.map(([, s]) => (s.length ? 2 : 1) * (rowH + gap));
  const pads = banks.flatMap((b, i) => place(b, i === 0 ? 0 : heights[0]));
  return { pads: pads.sort((a, b) => a.deg - b.deg), height: rowCount * (rowH + gap) - gap };
};

// Nearest pad to a touch, forgiving near misses.
export const padAt = (pads, x, y, slop = 7) => {
  const dist = (p) => Math.hypot(Math.max(p.x - x, 0, x - p.x - p.w), Math.max(p.y - y, 0, y - p.y - p.h));
  const best = pads.map((p) => ({ p, d: dist(p) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= slop ? best.p : null;
};

// ---------------- Rules ----------------

export const multiplierFor = (cleanWaves) => Math.min(1 + Math.floor(cleanWaves / 2), 5);

// Points for finishing a tune: length, height left, and getting it in one take.
export const wavePoints = ({ len, dist, oneTake, mult }) =>
  (len * 100 + Math.round(Math.max(0, 1 - dist) * 20) * 10 + (oneTake ? 250 : 0)) * mult;

export const starsFor = ({ mistakes, breaches, waves }) =>
  breaches === 0 && mistakes <= 1 ? 3 : breaches <= 1 && mistakes <= Math.ceil(waves * 0.7) ? 2 : 1;

export const missMessage = (played, wanted) => (played > wanted ? 'TOO HIGH' : 'TOO LOW');

// How much help this wave gets after repeated misses.
export const helpFor = ({ level, misses }) => ({ contour: !!level.contour || misses >= 2, pad: misses >= 3 });

// ---------------- Levels ----------------

const SCALE = [0, 2, 4, 5, 7, 9, 11];
const LOW = [-5, -3, -1];
const CHROMA = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const span = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);

export const WORLDS = ['Low Orbit', 'The Nebula', 'Red Giant', 'Event Horizon'];

// lens: notes in each wave's tune. descent: seconds the ships take to reach
// you. drop: how far (0..1) a mistake brings them.
const base = { rhythm: 0, chords: DIA_CHORDS, home: 'I', focus: [], start: null, contour: false, boss: false };
export const LEVELS = [
  { title: 'First Contact', world: 0, pool: [0, 7], lens: [2, 2, 3, 3, 3], tempo: 92, descent: 50, drop: 0.2, start: 0, contour: true,
    text: 'Two notes: Do is home, Sol is high. Hear the tune, then play it back.' },
  { title: 'Three Tones', world: 0, pool: [0, 4, 7], lens: [2, 3, 3, 3, 4], tempo: 94, descent: 48, drop: 0.2, start: 0, contour: true, focus: [4],
    text: 'Mi joins in, between Do and Sol. Together they make the home chord.' },
  { title: 'Step by Step', world: 0, pool: [0, 2, 4], lens: [3, 3, 3, 4, 4], tempo: 96, descent: 46, drop: 0.2, start: 0, contour: true,
    text: 'Close neighbours: Do Re Mi. Is it a step or a skip?' },
  { title: 'Mothership', world: 0, pool: [0, 2, 4, 7], lens: [2, 3, 4, 5], tempo: 98, descent: 46, drop: 0.2, start: 0, boss: true,
    text: 'Her tune grows by one note every time you beat it. Remember it all!' },

  { title: 'Pentatonic', world: 1, pool: [0, 2, 4, 7, 9], lens: [3, 3, 4, 4, 4, 4], tempo: 96, descent: 44, drop: 0.2, rhythm: 1, focus: [9],
    text: 'Five notes that always sound good together. La sits just above Sol.' },
  { title: 'Enter Fa', world: 1, pool: [0, 2, 4, 5, 7], lens: [3, 4, 4, 4, 5], tempo: 98, descent: 44, drop: 0.2, rhythm: 1, focus: [5],
    text: 'Fa leans down toward Mi. Listen for the half step.' },
  { title: 'Full Scale', world: 1, pool: SCALE, lens: [3, 4, 4, 4, 5, 5], tempo: 100, descent: 42, drop: 0.2, rhythm: 1, focus: [11],
    text: 'All seven notes. Ti wants to climb home to Do.' },
  { title: 'Hive Queen', world: 1, pool: SCALE, lens: [3, 4, 5, 6], tempo: 104, descent: 42, drop: 0.2, rhythm: 1, boss: true,
    text: 'A growing tune from the whole scale.' },

  { title: 'Octave Jump', world: 2, pool: [...SCALE, 12], lens: [4, 4, 4, 5, 5, 5], tempo: 108, descent: 40, drop: 0.22, rhythm: 1, chords: WIDE_CHORDS, focus: [12],
    text: 'High Do has the same name as Do, but lives at the top.' },
  { title: 'Undertow', world: 2, pool: [...LOW, 0, 2, 4, 5, 7], lens: [4, 4, 5, 5, 5, 5], tempo: 110, descent: 40, drop: 0.22, rhythm: 2, chords: WIDE_CHORDS, focus: LOW,
    text: 'Now the tune dips below home.' },
  { title: 'Blue Shift', world: 2, pool: [...SCALE, 6, 10], lens: [4, 4, 4, 5, 5, 5], tempo: 112, descent: 40, drop: 0.22, rhythm: 2, chords: CHROMA_CHORDS, focus: [6, 10],
    text: 'Two outsiders: Fi pulls up to Sol, Te sinks to La.' },
  { title: 'Sunkiller', world: 2, pool: [...LOW, ...SCALE, 12], lens: [3, 4, 5, 6, 7], tempo: 114, descent: 40, drop: 0.22, rhythm: 1, chords: WIDE_CHORDS, boss: true,
    text: 'High and low, and up to seven notes long.' },

  { title: 'Dark Side', world: 3, pool: [0, 2, 3, 5, 7, 8, 10, 12], lens: [4, 4, 5, 5, 5, 6], tempo: 116, descent: 38, drop: 0.22, rhythm: 2, chords: MINOR_CHORDS, home: 'i',
    text: 'The minor scale. Same home, darker colours.' },
  { title: 'Chromatic', world: 3, pool: [...CHROMA, 12], lens: [4, 4, 5, 5, 5, 6], tempo: 116, descent: 38, drop: 0.22, rhythm: 1, chords: CHROMA_CHORDS, focus: [1, 3, 6, 8, 10],
    text: 'Every note there is.' },
  { title: 'Wide Field', world: 3, pool: [...LOW, ...SCALE, 12, 14, 16], lens: [5, 5, 6, 6, 6, 6], tempo: 120, descent: 38, drop: 0.22, rhythm: 2, chords: WIDE_CHORDS,
    text: 'Nearly two octaves of scale. Mind the leaps.' },
  { title: 'The Conductor', world: 3, pool: span(-5, 12), lens: [4, 5, 6, 7, 8], tempo: 122, descent: 40, drop: 0.22, rhythm: 1, chords: CHROMA_CHORDS, boss: true,
    text: 'The last ship. Eight notes long, every note in play.' },
].map((l) => ({ ...base, ...l }));

// Endless: the tune gets longer and the note pool wider as waves go by.
const STAGES = [
  { pool: [0, 4, 7], start: 0, contour: true },
  { pool: [0, 2, 4, 7], start: 0 },
  { pool: [0, 2, 4, 7, 9], rhythm: 1 },
  { pool: [0, 2, 4, 5, 7, 9], rhythm: 1 },
  { pool: SCALE, rhythm: 1 },
  { pool: [...SCALE, 12], rhythm: 1 },
  { pool: [...LOW, ...SCALE, 12], rhythm: 2, chords: WIDE_CHORDS },
  { pool: [...SCALE, 6, 10, 12], rhythm: 2, chords: CHROMA_CHORDS },
  { pool: [...CHROMA, 12], rhythm: 2, chords: CHROMA_CHORDS },
];
export const ENDLESS = { ...base, title: 'Endless', world: 0, pool: STAGES[0].pool, tempo: 104, endless: true, contour: true,
  text: 'The tunes grow and new notes join until your shields run out.' };

const endlessSpec = (i) => ({
  ...base,
  ...STAGES[Math.min(Math.floor(i / 3), STAGES.length - 1)],
  world: Math.floor(i / 6) % WORLDS.length,
  len: Math.min(2 + Math.floor((i + 1) / 3.5), 9),
  descent: Math.max(28, 46 - i * 0.6),
  drop: 0.2,
});

// Everything needed to build wave i of a level.
export const waveSpec = (level, i) => (level.endless ? endlessSpec(i) : { ...level, len: level.lens[i] });
export const waveCount = (level) => (level.endless ? Infinity : level.lens.length);

export const isUnlocked = (progress, index) => index === 0 || (progress[index - 1]?.stars || 0) >= 1;

// app-version.txt: "v2 718744c" (cache version, commit) shown as "v2 (718744c)".
export const appVersionText = (txt) => {
  const [v, hash] = txt.trim().split(/\s+/);
  return hash ? `${v} (${hash})` : v || '?';
};
