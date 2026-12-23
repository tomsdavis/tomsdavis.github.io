// Pure-function tests. Run: node pitchInvaders/tests.js, deno run --allow-read
// pitchInvaders/tests.js, or open tests.html.
import {
  LEVELS, ENDLESS, CHORDS, GROOVES, WORLDS, isDiatonic, noteLabel, midiToFreq, chordHas, mulberry32,
  makeRhythm, makeTune, bossTune, keyOfTune, chordAtBeat, vampChord, padLayout, padAt,
  multiplierFor, wavePoints, starsFor, missMessage, padHint, waveSpec, waveCount, isUnlocked, appVersionText,
} from './music.js';

const groups = [];
let currentGroup = null;

function describe(name, fn) {
  currentGroup = { name, tests: [], passed: 0, failed: 0 };
  groups.push(currentGroup);
  fn();
  currentGroup = null;
}

function test(name, fn) {
  try {
    fn();
    currentGroup.tests.push({ name, pass: true });
    currentGroup.passed++;
  } catch (e) {
    currentGroup.tests.push({ name, pass: false, error: e.message });
    currentGroup.failed++;
  }
}

function assertEqual(actual, expected, msg = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg} Expected ${e}, got ${a}`);
}

function assertTrue(cond, msg = 'Expected true') {
  if (!cond) throw new Error(msg);
}


const readText = async (name) => {
  const url = new URL(name, import.meta.url);
  if (typeof Deno !== 'undefined') return Deno.readTextFile(url);
  if (typeof process !== 'undefined' && process.versions?.node) {
    const { readFile } = await import('node:fs/promises');
    return readFile(url, 'utf8');
  }
  return (await fetch(url)).text();
};
const SW = await readText('./sw.js');
const PAGE = await readText('./index.html');
const MANIFEST = JSON.parse(await readText('./manifest.json'));
const APP_VERSION = await readText('./app-version.txt');

// Every wave of every level, plus 40 endless waves.
const SPECS = [
  ...LEVELS.flatMap((l) => l.lens.map((_, i) => ({ name: `${l.title} ${i + 1}`, spec: waveSpec(l, i) }))),
  ...Array.from({ length: 40 }, (_, i) => ({ name: `Endless ${i + 1}`, spec: waveSpec(ENDLESS, i) })),
];
const eachTune = (fn) => SPECS.forEach(({ name, spec }) => {
  for (let seed = 1; seed <= 25; seed++) fn(makeTune(spec, mulberry32(seed)), spec, name);
});

describe('Notes', () => {
  test('labels', () => {
    assertEqual(noteLabel(12), { text: 'Do', octave: 1 });
    assertEqual(noteLabel(-5, 'numbers'), { text: '5', octave: -1 });
    assertEqual(noteLabel(8), { text: 'Si', octave: 0 });
    assertEqual(noteLabel(8, 'solfa', true), { text: 'Le', octave: 0 });
    assertEqual(noteLabel(8, 'numbers', true), { text: 'b6', octave: 0 });
  });
  test('A4 is 440 Hz', () => assertEqual(midiToFreq(69), 440));
  test('triads', () => {
    assertTrue([7, 11, 2].every((d) => chordHas('V', d)));
    assertTrue([8, 0, 3].every((d) => chordHas('bVI', d)));
  });
});

describe('Rhythm', () => {
  test('n notes, no gaps or overlaps, last gets a full beat', () => {
    for (let n = 1; n <= 10; n++) for (let kind = 0; kind < 3; kind++) for (let s = 0; s < 20; s++) {
      const r = makeRhythm(n, kind, mulberry32(s));
      assertEqual(r.length, n);
      assertEqual(r.at(-1).dur, 1);
      r.slice(1).forEach((x, i) => assertEqual(x.at, r[i].at + r[i].dur));
    }
  });
});

describe('Tunes', () => {
  test('right length, notes from the pool, at least two different notes', () => eachTune((t, spec, name) => {
    assertEqual(t.notes.length, spec.len, name);
    assertTrue(t.notes.every((n) => spec.pool.includes(n.deg)), name);
    assertTrue(new Set(t.notes.map((n) => n.deg)).size > 1, name);
  }));
  test('never the same note three times running, no leap over an octave', () => eachTune((t, spec, name) => {
    const d = t.notes.map((n) => n.deg);
    d.forEach((x, i) => {
      assertTrue(!(i > 1 && x === d[i - 1] && x === d[i - 2]), `${name} ${d}`);
      assertTrue(i === 0 || Math.abs(x - d[i - 1]) <= 12, `${name} ${d}`);
    });
  }));
  test('early levels start on Do', () => {
    for (let s = 0; s < 30; s++) assertEqual(makeTune(waveSpec(LEVELS[0], 0), mulberry32(s)).notes[0].deg, 0);
  });
  test('whole half-bars, one chord each', () => eachTune((t, spec, name) => {
    assertEqual(t.beats % 2, 0, name);
    assertEqual(t.chords.length, t.beats / 2, name);
    assertTrue(t.notes.at(-1).at + t.notes.at(-1).dur <= t.beats, name);
  }));
  test('the first note of each half-bar fits its chord', () => eachTune((t, spec, name) => {
    t.chords.forEach((c, s) => {
      const first = t.notes.find((n) => n.at >= s * 2 && n.at < s * 2 + 2);
      if (first) assertTrue(chordHas(c, first.deg), `${name}: ${first.deg} over ${c}`);
    });
  }));
  test('a new tune differs from the one to avoid', () => {
    const spec = waveSpec(LEVELS[1], 1);
    const a = makeTune(spec, mulberry32(5));
    assertTrue(keyOfTune(makeTune(spec, mulberry32(5), keyOfTune(a))) !== keyOfTune(a));
  });
  test('boss phases share their opening', () => {
    const l = LEVELS[3];
    const rng = mulberry32(9);
    const full = makeTune(waveSpec(l, l.lens.length - 1), rng);
    l.lens.forEach((len) => {
      const t = bossTune(full, len, waveSpec(l, 0), rng);
      assertEqual(t.notes.map((n) => n.deg), full.notes.slice(0, len).map((n) => n.deg));
      assertEqual(t.chords.length, t.beats / 2);
    });
  });
});

describe('Backing chords', () => {
  test('the vamp always contains the note being hunted', () => eachTune((t, spec, name) => {
    t.notes.forEach((n) => {
      for (let turn = 0; turn < 5; turn++) {
        const c = vampChord({ deg: n.deg, prefer: chordAtBeat(t, n.at), chords: spec.chords, turn });
        assertTrue(c && chordHas(c, n.deg), `${name}: ${n.deg} over ${c}`);
      }
    });
  }));
  test('waiting reharmonises the same note', () => {
    const at = (turn) => vampChord({ deg: 0, prefer: 'I', chords: ['I', 'IV', 'V', 'vi'], turn });
    assertEqual([0, 1, 2, 3].map(at), ['I', 'IV', 'vi', 'I']);
  });
  test('grooves are one bar of 16 steps', () => GROOVES.forEach((g) =>
    ['kick', 'snare', 'hat', 'bass'].forEach((k) => assertEqual(g[k].length, 16, k))));
  test('a groove for every world', () => assertEqual(GROOVES.length, WORLDS.length));
});

describe('Pads', () => {
  const layouts = [320, 375, 393, 440, 820].flatMap((w) => SPECS.map(({ name, spec }) => ({ name: `${name} @${w}`, w, spec, ...padLayout(spec.pool, w, 230) })));
  test('one pad per note, inside the screen', () => layouts.forEach(({ name, w, spec, pads, height }) => {
    assertEqual(pads.map((p) => p.deg), [...spec.pool].sort((a, b) => a - b), name);
    assertTrue(pads.every((p) => p.x >= 0 && p.x + p.w <= w + 0.01 && p.y >= 0 && p.y + p.h <= height + 0.01), name);
  }));
  test('pads never overlap', () => layouts.forEach(({ name, pads }) => pads.forEach((a, i) => pads.slice(i + 1).forEach((b) =>
    assertTrue(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01, `${name}: ${a.deg}/${b.deg}`)))));
  test('big enough for a thumb on an iPhone', () => layouts.filter((l) => l.w >= 375).forEach(({ name, pads }) =>
    assertTrue(pads.every((p) => p.w >= 40 && p.h >= 44), `${name} ${pads[0].w}x${pads[0].h}`)));
  test('padAt: hit, near miss, clear miss', () => {
    const { pads } = padLayout([0, 7], 393, 200);
    const p = pads[1];
    assertEqual(padAt(pads, p.x + 5, p.y + 5).deg, 7);
    assertEqual(padAt(pads, p.x + p.w + 5, p.y + 5).deg, 7);
    assertEqual(padAt(pads, p.x, p.y - 60), null);
  });
});

describe('Rules', () => {
  test('multiplier grows every two clean waves, to 5', () =>
    assertEqual([0, 1, 2, 4, 20].map(multiplierFor), [1, 1, 2, 3, 5]));
  test('points reward length, height and one take', () => {
    assertEqual(wavePoints({ len: 3, dist: 1, oneTake: false, mult: 1 }), 300);
    assertEqual(wavePoints({ len: 3, dist: 0, oneTake: true, mult: 2 }), 1500);
  });
  test('stars', () => {
    assertEqual(starsFor({ mistakes: 1, breaches: 0, waves: 5 }), 3);
    assertEqual(starsFor({ mistakes: 4, breaches: 1, waves: 5 }), 2);
    assertEqual(starsFor({ mistakes: 9, breaches: 0, waves: 5 }), 1);
  });
  test('miss message says which way you were off', () =>
    assertEqual([missMessage(7, 4), missMessage(0, 4)], ['TOO HIGH', 'TOO LOW']));
  test('the pad hint waits for three misses', () => assertEqual([0, 2, 3].map(padHint), [false, false, true]));
});

describe('Levels', () => {
  test('every note in a pool has a chord that fits it', () => SPECS.forEach(({ name, spec }) => {
    assertTrue(spec.chords.every((c) => CHORDS[c]), name);
    assertTrue(spec.pool.every((d) => spec.chords.some((c) => chordHas(c, d))), name);
  }));
  test('tunes get longer and pools wider across sectors', () => {
    const peak = (w, f) => Math.max(...LEVELS.filter((l) => l.world === w).map(f));
    [1, 2, 3].forEach((w) => {
      assertTrue(peak(w, (l) => Math.max(...l.lens)) > peak(w - 1, (l) => Math.max(...l.lens)), `length ${w}`);
      assertTrue(peak(w, (l) => l.pool.length) > peak(w - 1, (l) => l.pool.length), `pool ${w}`);
    });
  });
  test('each sector ends with a boss whose tune grows', () => [3, 7, 11, 15].forEach((i) => {
    assertTrue(LEVELS[i].boss);
    LEVELS[i].lens.slice(1).forEach((n, k) => assertEqual(n, LEVELS[i].lens[k] + 1));
  }));
  test('endless keeps growing, up to 9 notes', () => {
    const lens = Array.from({ length: 60 }, (_, i) => waveSpec(ENDLESS, i).len);
    assertTrue(lens.every((n, i) => i === 0 || n >= lens[i - 1]));
    assertEqual([lens[0], lens[59]], [2, 9]);
    assertEqual(waveCount(ENDLESS), Infinity);
  });
  test('levels unlock in order', () => {
    assertTrue(isUnlocked({}, 0));
    assertTrue(!isUnlocked({}, 1));
    assertTrue(isUnlocked({ 0: { stars: 1 } }, 1));
  });
  test('early pools are diatonic', () => LEVELS.slice(0, 8).forEach((l) => assertTrue(l.pool.every(isDiatonic))));
});

describe('Icons', () => {
  // Firefox's Add to Home Screen falls back to a letter when the first icon it
  // finds is an SVG, so PNGs come first and the manifest holds only PNGs.
  test('manifest icons are PNG', () => assertTrue(MANIFEST.icons.length > 1 && MANIFEST.icons.every((i) => i.type === 'image/png')));
  test('page links a sized PNG before the SVG, and a touch icon', () => {
    assertTrue(PAGE.indexOf('href="icon-192.png"') > 0 && PAGE.indexOf('href="icon-192.png"') < PAGE.indexOf('href="icon.svg"'));
    assertTrue(/rel="apple-touch-icon" href="apple-touch-icon.png" sizes="180x180"/.test(PAGE));
  });
});

describe('App version', () => {
  test('app-version.txt names the cache version in sw.js', () =>
    assertEqual(APP_VERSION.trim().split(/\s+/)[0], SW.match(/CACHE_NAME = 'pitchinvaders-(v\d+)'/)[1]));
  test('the commit, when given, is a short hash', () => {
    const hash = APP_VERSION.trim().split(/\s+/)[1];
    assertTrue(hash === undefined || /^[0-9a-f]{7,12}$/.test(hash), `commit ${hash}`);
  });
  test('shown as version and commit', () => assertEqual([appVersionText('v2 718744c\n'), appVersionText('v2\n')], ['v2 (718744c)', 'v2']));
});

// ============= Rendering =============

function summary() {
  const total = groups.reduce((n, g) => n + g.tests.length, 0);
  const totalPass = groups.reduce((n, g) => n + g.passed, 0);
  return { total, totalPass, totalFail: total - totalPass };
}

function renderHTML() {
  const resultsEl = document.getElementById('results');
  const summaryEl = document.getElementById('summary');
  let html = '';
  for (const group of groups) {
    const status = group.failed === 0 ? 'pass' : 'fail';
    html += `<div class="test-group"><h2 class="${status}">${group.name} (${group.passed}/${group.tests.length})</h2>`;
    for (const t of group.tests) {
      const cls = t.pass ? 'pass' : 'fail';
      html += `<div class="test-result ${cls}">${t.pass ? '✓' : '✗'} ${t.name}</div>`;
      if (!t.pass) html += `<div class="error-detail">${t.error}</div>`;
    }
    html += `</div>`;
  }
  resultsEl.innerHTML = html;
  const { totalPass, total, totalFail } = summary();
  summaryEl.innerHTML = `<span class="${totalFail === 0 ? 'pass' : 'fail'}">${totalPass}/${total} tests passed</span>`;
}

function renderConsole() {
  for (const group of groups) {
    console.log(`${group.failed === 0 ? 'PASS' : 'FAIL'} ${group.name} (${group.passed}/${group.tests.length})`);
    for (const t of group.tests) if (!t.pass) console.log(`  FAIL: ${t.name} - ${t.error}`);
  }
  const { totalPass, total, totalFail } = summary();
  console.log(`\n${totalPass}/${total} tests passed${totalFail > 0 ? ` (${totalFail} FAILED)` : ''}`);
}

if (typeof document !== 'undefined') renderHTML();
else renderConsole();
if (typeof process !== 'undefined' && summary().totalFail) process.exitCode = 1;
