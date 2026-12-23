// Headless play-through (dev only). Stubs canvas and audio with a fake clock.
// A perfect player and a clumsy one must clear every level; an idle one must
// lose. Also checks that the band's chord always holds the hunted note.
// Run: node pitchInvaders/smoke.js        (everything), or in parallel parts:
//      node pitchInvaders/smoke.js 1-8 & node pitchInvaders/smoke.js 9-16 & node pitchInvaders/smoke.js endless
const noop = () => {};
const ctx2d = new Proxy({}, {
  get: (t, k) => (k in t ? t[k]
    : k === 'measureText' ? () => ({ width: 50 })
    : String(k).startsWith('create') ? () => ({ addColorStop: noop })
    : noop),
  set: (t, k, v) => { t[k] = v; return true; },
});
let listeners = {};
const canvas = {
  clientWidth: 393, clientHeight: 852, width: 0, height: 0, getContext: () => ctx2d,
  addEventListener: (k, f) => { listeners[k] = f; }, removeEventListener: noop,
  getBoundingClientRect: () => ({ left: 0, top: 0 }),
};
let rafCb = null;
let perfNow = 0;
let now = 0;
let held = false;
globalThis.window = { devicePixelRatio: 3, addEventListener: noop, removeEventListener: noop };
globalThis.document = { createElement: () => ({ style: {}, remove: noop, getContext: () => ctx2d }), body: { appendChild: noop } };
globalThis.getComputedStyle = () => ({ paddingBottom: '34px', paddingTop: '59px' });
globalThis.requestAnimationFrame = (cb) => { rafCb = cb; return 1; };
globalThis.cancelAnimationFrame = () => { rafCb = null; };
Object.defineProperty(globalThis, 'performance', { value: { now: () => perfNow }, configurable: true });
const intervals = [];
globalThis.setInterval = (fn, ms) => { const id = Math.random(); intervals.push({ id, fn, ms, next: now }); return id; };
globalThis.clearInterval = (id) => { const i = intervals.findIndex((t) => t.id === id); if (i >= 0) intervals.splice(i, 1); };

const { createGame } = await import('./game.js');
const { LEVELS, ENDLESS, chordPcs, mod, waveCount } = await import('./music.js');

const TONIC = 62;
let pad = null;
const audio = new Proxy({
  ctx: { get currentTime() { return now; } }, now: () => now, running: () => !held,
  hold: () => { held = true; }, release: () => { held = false; },
  pad: (t, midis) => { pad = { t, pcs: midis.map((m) => mod(m - TONIC, 12)) }; },
}, { get: (t, k) => (k in t ? t[k] : noop) });

const step = () => {
  const dt = 1 / 60;
  if (!held) now += dt;
  perfNow += dt * 1000;
  intervals.forEach((iv) => { if (iv.next <= now) { iv.fn(); iv.next = now + iv.ms / 1000; } });
  if (rafCb) { const cb = rafCb; rafCb = null; cb(perfNow); }
};

const problems = [];
let checks = 0;
let shots = 0;
let jump = 0;
const play = (level, name, { skill, every = 21, limit = 900, pauseAt = 900 }) => {
  listeners = {};
  intervals.length = 0;
  let result = null;
  const g = createGame({ canvas, audio, level, tonic: TONIC, onComplete: (r) => { result = r; } });
  let hunting = { idx: -1, since: 0 };
  let frame = 0;
  let off = 0;
  let stray = 0;
  let lastX = 0;
  const seen = new Set();
  for (; frame < 60 * limit && !result; frame++) {
    step();
    const v = g.view;
    // Every shot leaves the ship; replay shots go straight up from under the target.
    v.beams.forEach((b) => {
      if (b.y0 === v.gunY && !b.ship) stray++;
      if (!b.replay || seen.has(b)) return;
      seen.add(b);
      shots++;
      if (Math.abs(b.x1 - v.shipX) > 2) stray++;
      jump = Math.max(jump, Math.abs(b.x1 - lastX)); // the ship must be there already, not leap
    });
    lastX = v.shipX;
    if (!v.open || v.sec !== 'play') hunting = { idx: -1, since: now };
    else if (v.idx !== hunting.idx) hunting = { idx: v.idx, since: now };
    // Within about a beat of moving to a note, the chord must contain it.
    if (v.open && now - hunting.since > 1) { checks++; if (!pad.pcs.includes(mod(v.tune.notes[v.idx].deg, 12))) off++; }
    if (frame % every === 0 && v.open) {
      const want = v.tune.notes[v.idx].deg;
      if (skill !== null) {
        const p = Math.random() < skill ? v.pads.find((x) => x.deg === want) : v.pads[Math.floor(Math.random() * v.pads.length)];
        listeners.pointerdown({ preventDefault: noop, clientX: p.x + p.w / 2, clientY: p.y + p.h / 2 });
        if (skill < 1 && Math.random() < 0.03) listeners.pointerdown({ preventDefault: noop, clientX: 100, clientY: v.bar.y + 10 });
      }
    }
    if (frame === pauseAt) {
      g.pause();
      const before = JSON.stringify(g.view);
      for (let k = 0; k < 120; k++) step();
      if (JSON.stringify(g.view) !== before) problems.push(`${name}: moved while paused`);
      g.resume();
    }
  }
  g.destroy();
  if (stray) problems.push(`${name}: ${stray} shots not from the ship`);
  if (off) problems.push(`${name}: ${off} hunts over a chord without the note`);
  if (!result) problems.push(`${name}: never finished`);
  return { ...result, secs: Math.round(frame / 60) };
};

const part = process.argv[2];
const [lo, hi] = part === 'endless' ? [0, -1] : (part || '1-16').split('-').map(Number);
LEVELS.forEach((level, i) => {
  if (i + 1 < lo || i + 1 > hi) return;
  const good = play(level, `L${i + 1} perfect`, { skill: 1, every: 97 });
  const ok = play(level, `L${i + 1} clumsy`, { skill: 0.95 });
  const idle = play(level, `L${i + 1} idle`, { skill: null });
  if (good.stars !== 3 || good.lost) problems.push(`L${i + 1}: perfect player got ${good.stars} stars`);
  if (!idle.lost) problems.push(`L${i + 1}: idle player did not lose`);
  if (good.wave !== waveCount(level)) problems.push(`L${i + 1}: wrong wave count`);
  console.log(`L${String(i + 1).padEnd(2)} ${level.title.padEnd(14)} perfect ${good.secs}s ${good.score}pts | clumsy ${ok.secs}s stars=${ok.stars} misses=${ok.mistakes} breaches=${ok.breaches} | idle lost at ${idle.secs}s`);
});
const endless = !part || part === 'endless' ? play(ENDLESS, 'endless', { skill: 0.85, limit: 1800 }) : null;
if (endless) console.log(`Endless: reached wave ${endless.wave + 1}, ${endless.score}pts, ${endless.secs}s`);
console.log(`${checks} chord checks, ${shots} replay shots, ship at most ${jump.toFixed(1)}px off target`);
if (jump > 12) problems.push('ship leapt to its target in a replay');
console.log(problems.length ? `\n${problems.length} PROBLEM(S)\n${problems.join('\n')}` : '\nPlays through cleanly');
process.exitCode = problems.length ? 1 : 0;
