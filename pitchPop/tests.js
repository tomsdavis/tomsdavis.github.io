import {
  mod, pcOf, octaveOf, noteLabel, noteColor, midiToFreq, isDiatonic,
  CHORDS, chordPcs, chordHas, chordsContaining, pickChord,
  mulberry32, weightedPick, pickTarget, isCorrect, pickSpawnNote, chooseTonic,
  multiplierFor, pointsFor, starsFor, streakMessage,
  LEVELS, plannedChord, isUnlocked, SLOTS_PER_CHORD,
} from './music.js';

// ============= Test Framework =============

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

function assertAlmostEqual(actual, expected, tolerance, msg = '') {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${msg} Expected ${expected} +/-${tolerance}, got ${actual}`);
  }
}

// ============= Tests =============

describe('Note basics', () => {
  test('mod handles negatives', () => assertEqual(mod(-5, 12), 7));
  test('pcOf low Sol is Sol', () => assertEqual(pcOf(-5), 7));
  test('octaveOf: low, middle, high', () => assertEqual([octaveOf(-5), octaveOf(0), octaveOf(11), octaveOf(12)], [-1, 0, 0, 1]));
  test('solfa labels', () => assertEqual(noteLabel(7), { text: 'Sol', octave: 0 }));
  test('number labels with octave', () => assertEqual(noteLabel(14, 'numbers'), { text: '2', octave: 1 }));
  test('chromatic label', () => assertEqual(noteLabel(10).text, 'Te'));
  test('colour repeats per octave', () => assertEqual(noteColor(-5), noteColor(7)));
  test('A4 = 440 Hz', () => assertAlmostEqual(midiToFreq(69), 440, 1e-9));
  test('C4 ~ 261.63 Hz', () => assertAlmostEqual(midiToFreq(60), 261.6256, 1e-3));
  test('diatonic check', () => assertEqual([0, 1, 4, 6, 11, -1].map(isDiatonic), [true, false, true, false, true, true]));
});

describe('Chords', () => {
  test('I = Do Mi Sol', () => assertEqual(chordPcs('I'), [0, 4, 7]));
  test('vi = La Do Mi', () => assertEqual(chordPcs('vi'), [9, 0, 4]));
  test('V = Sol Ti Re', () => assertEqual(chordPcs('V'), [7, 11, 2]));
  test('bVII = Te Re Fa', () => assertEqual(chordPcs('bVII'), [10, 2, 5]));
  test('chordHas works across octaves', () => assertTrue(chordHas('I', 12) && chordHas('I', -5) && !chordHas('I', 2)));
  test('chordsContaining Re', () => assertEqual(chordsContaining(2, ['I', 'ii', 'IV', 'V', 'vi']), ['ii', 'V']));
  test('every pitch class has some chord', () => {
    for (let pc = 0; pc < 12; pc++) {
      assertTrue(chordsContaining(pc, Object.keys(CHORDS)).length > 0, `no chord for pc ${pc}`);
    }
  });
});

describe('pickChord', () => {
  const rng = mulberry32(1);
  const allowed = ['I', 'ii', 'IV', 'V', 'vi'];
  test('no target: planned chord', () => assertEqual(pickChord({ target: null, planned: 'IV', prev: 'I', allowed, rng }), 'IV'));
  test('planned has target: planned', () => assertEqual(pickChord({ target: 0, planned: 'IV', prev: 'V', allowed, rng }), 'IV'));
  test('holds previous chord if it fits', () => assertEqual(pickChord({ target: 7, planned: 'IV', prev: 'V', allowed, rng }), 'V'));
  test('otherwise picks a chord containing target', () => {
    for (let i = 0; i < 20; i++) {
      const c = pickChord({ target: 11, planned: 'IV', prev: 'I', allowed, rng });
      assertTrue(chordHas(c, 11), `${c} lacks Ti`);
    }
  });
});

describe('Random helpers', () => {
  test('mulberry32 is deterministic', () => {
    const a = mulberry32(42), b = mulberry32(42);
    assertEqual([a(), a(), a()], [b(), b(), b()]);
  });
  test('mulberry32 in [0,1)', () => {
    const r = mulberry32(7);
    for (let i = 0; i < 1000; i++) { const x = r(); assertTrue(x >= 0 && x < 1); }
  });
  test('weightedPick never picks zero weight', () => {
    const r = mulberry32(3);
    for (let i = 0; i < 200; i++) assertTrue(weightedPick(['a', 'b', 'c'], [1, 0, 1], r) !== 'b');
  });
  test('chooseTonic in C4..F#4', () => {
    const r = mulberry32(9);
    for (let i = 0; i < 200; i++) { const t = chooseTonic(r); assertTrue(t >= 60 && t <= 66); }
  });
});

describe('pickTarget', () => {
  test('always from pool', () => {
    const r = mulberry32(5);
    const pool = [0, 2, 4, 7];
    let prev = null;
    for (let i = 0; i < 200; i++) { prev = pickTarget({ pool, prev, planned: 'I', rng: r }); assertTrue(pool.includes(prev)); }
  });
  test('rarely repeats with a big pool', () => {
    const r = mulberry32(11);
    const pool = [0, 2, 4, 5, 7, 9, 11];
    let prev = 0, repeats = 0;
    for (let i = 0; i < 500; i++) { const n = pickTarget({ pool, prev, planned: 'I', rng: r }); if (n === prev) repeats++; prev = n; }
    assertTrue(repeats < 25, `repeats ${repeats}`);
  });
  test('every note in the pool gets heard', () => {
    const r = mulberry32(12);
    const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const counts = {};
    let prev = null;
    for (let i = 0; i < 120; i++) {
      prev = pickTarget({ pool, prev, planned: 'I', counts, rng: r });
      counts[prev] = (counts[prev] || 0) + 1;
    }
    assertTrue(pool.every((d) => counts[d] > 0), JSON.stringify(counts));
  });
});

describe('isCorrect', () => {
  test('target mode exact degree', () => assertTrue(isCorrect({ mode: 'target', deg: 7, target: 7 })));
  test('target mode octave is wrong', () => assertTrue(!isCorrect({ mode: 'target', deg: -5, target: 7 })));
  test('target mode with no target', () => assertTrue(!isCorrect({ mode: 'target', deg: 7, target: null })));
  test('chord mode any chord tone', () => assertTrue(isCorrect({ mode: 'chord', deg: 12, chord: 'IV' })));
  test('chord mode non-chord tone', () => assertTrue(!isCorrect({ mode: 'chord', deg: 2, chord: 'IV' })));
});

describe('pickSpawnNote', () => {
  const pool = [0, 2, 4, 7];
  test('needTarget forces a target', () => {
    const r = mulberry32(2);
    for (let i = 0; i < 50; i++) assertEqual(pickSpawnNote({ pool, isTarget: (d) => d === 4, needTarget: true, rng: r }), 4);
  });
  test('no target active: any pool note', () => {
    const r = mulberry32(2);
    for (let i = 0; i < 50; i++) assertTrue(pool.includes(pickSpawnNote({ pool, isTarget: () => false, needTarget: false, rng: r })));
  });
  test('mix of targets and decoys', () => {
    const r = mulberry32(4);
    const picks = Array.from({ length: 300 }, () => pickSpawnNote({ pool, isTarget: (d) => d === 0, needTarget: false, rng: r }));
    const t = picks.filter((d) => d === 0).length;
    assertTrue(t > 50 && t < 150, `targets ${t}`);
  });
});

describe('Scoring', () => {
  test('multiplier steps every 3', () => assertEqual([0, 2, 3, 6, 30].map(multiplierFor), [1, 1, 2, 3, 5]));
  test('fast catch scores more', () => assertTrue(pointsFor({ streak: 0, reactionSec: 0.5 }) > pointsFor({ streak: 0, reactionSec: 4 })));
  test('slow catch still scores base', () => assertEqual(pointsFor({ streak: 0, reactionSec: 60 }), 100));
  test('stars', () => assertEqual(
    [0, 1, 2, 3, 4, 10].map((m) => starsFor({ mistakes: m, goal: 10 })),
    [3, 3, 2, 2, 1, 1]));
  test('streak messages', () => assertEqual([streakMessage(3), streakMessage(4)], ['NICE', null]));
  test('unlocking', () => {
    const p = { 0: { stars: 2 } };
    assertEqual([isUnlocked(p, 0), isUnlocked(p, 1), isUnlocked(p, 2)], [true, true, false]);
  });
});

describe('Level design', () => {
  test('all chord names exist', () => {
    LEVELS.forEach((L, i) => [...L.prog, ...L.chords].forEach((c) => assertTrue(CHORDS[c], `level ${i + 1}: ${c}`)));
  });
  test('target levels: every note has a harmonising chord', () => {
    LEVELS.forEach((L, i) => {
      if (L.mode !== 'target') return;
      L.pool.forEach((d) => assertTrue(chordsContaining(d, L.chords).length > 0, `level ${i + 1} note ${d}`));
    });
  });
  test('chord levels: each chord has fitting and non-fitting bubbles', () => {
    LEVELS.forEach((L, i) => {
      if (L.mode !== 'chord') return;
      L.prog.forEach((c) => {
        const fit = L.pool.filter((d) => chordHas(c, d)).length;
        assertTrue(fit > 0 && fit < L.pool.length, `level ${i + 1} chord ${c}`);
      });
    });
  });
  test('pools have no duplicates', () => {
    LEVELS.forEach((L, i) => assertEqual(new Set(L.pool).size, L.pool.length, `level ${i + 1}`));
  });
  test('difficulty never drops in pool size across target levels', () => {
    const sizes = LEVELS.filter((L) => L.mode === 'target').map((L) => L.pool.length);
    sizes.slice(1).forEach((s, i) => assertTrue(s >= sizes[i] - 1, `step ${i}: ${sizes[i]} -> ${s}`));
  });
  test('plannedChord: one per bar in target mode', () => {
    const L = LEVELS[0];
    assertEqual([0, 1, 2, 3, 4].map((s) => plannedChord(L, s)), ['I', 'I', 'IV', 'IV', 'I']);
  });
  test('plannedChord: two bars per chord in chord mode', () => {
    const L = LEVELS[3];
    assertEqual(SLOTS_PER_CHORD.chord, 4);
    assertEqual([0, 3, 4, 8].map((s) => plannedChord(L, s)), ['I', 'I', 'V', 'I']);
  });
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
