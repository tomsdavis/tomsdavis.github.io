// Headless smoke test for game.js (dev only, not cached by the service worker).
// Stubs canvas, audio and timers with a fake clock, then lets a random-tapping
// "player" play every level to completion. Run: node pitchPop/smoke.js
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
globalThis.window = { devicePixelRatio: 3, addEventListener: noop, removeEventListener: noop };
globalThis.document = { createElement: () => ({ style: {}, remove: noop, getContext: () => ctx2d }), body: { appendChild: noop } };
globalThis.getComputedStyle = () => ({ paddingBottom: '34px' });
globalThis.requestAnimationFrame = (cb) => { rafCb = cb; return 1; };
globalThis.cancelAnimationFrame = noop;
Object.defineProperty(globalThis, 'performance', { value: { now: () => perfNow }, configurable: true });

const timers = [];
globalThis.setTimeout = (fn, ms) => { const id = Math.random(); timers.push({ id, at: now + (ms || 0) / 1000, fn }); return id; };
globalThis.clearTimeout = (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); };
const intervals = [];
globalThis.setInterval = (fn, ms) => { const id = Math.random(); intervals.push({ id, fn, ms, next: now }); return id; };
globalThis.clearInterval = (id) => { const i = intervals.findIndex((t) => t.id === id); if (i >= 0) intervals.splice(i, 1); };

const sounds = [];
const audio = new Proxy({ ctx: { get currentTime() { return now; } }, now: () => now }, {
  get: (t, k) => (k in t ? t[k] : (...a) => sounds.push([k, ...a.slice(0, 2)])),
});

const { createGame } = await import('./game.js');
const { LEVELS, chordHas } = await import('./music.js');

const step = (dt) => {
  now += dt;
  perfNow += dt * 1000;
  intervals.forEach((iv) => { while (iv.next <= now) { iv.fn(); iv.next += iv.ms / 1000; } });
  timers.sort((a, b) => a.at - b.at);
  while (timers.length && timers[0].at <= now) timers.shift().fn();
  if (rafCb) { const cb = rafCb; rafCb = null; cb(perfNow); }
};

let failures = 0;
for (const [i, L] of LEVELS.entries()) {
  sounds.length = 0; timers.length = 0; intervals.length = 0; listeners = {};
  let result = null;
  let hud = null;
  const g = createGame({
    canvas, audio, level: L, tonic: 62, settings: { labels: 'solfa' }, rng: Math.random,
    onHud: (h) => { hud = h; }, onComplete: (r) => { result = r; }, showHelp: true,
  });
  let taps = 0;
  let frame = 0;
  for (; frame < 60 * 600 && !result; frame++) {
    step(1 / 60);
    if (frame % 15 === 0) {
      taps++;
      listeners.pointerdown({ preventDefault: noop, clientX: 30 + Math.random() * 333, clientY: 80 + Math.random() * 650 });
    }
    if (frame === 60 * 20) { g.pause(); for (let k = 0; k < 120; k++) step(1 / 60); g.resume(); }
  }
  const kinds = sounds.reduce((m, [k]) => ((m[k] = (m[k] || 0) + 1), m), {});
  console.log(`L${i + 1} ${L.title.padEnd(18)} done=${!!result} secs=${(frame / 60).toFixed(0)} caught=${hud.caught.length}/${L.goal} score=${hud.score} stars=${result?.stars} mistakes=${result?.mistakes} taps=${taps}`);
  console.log('   sounds', JSON.stringify(kinds));
  if (!result) failures++;
  if (result) {
    const bad = result.caught.filter((c) => !chordHas(c.chord, c.deg));
    if (bad.length) { failures++; console.log('   NOTE OUTSIDE CHORD', JSON.stringify(bad)); }
  }
  g.destroy();
}
console.log(failures ? `\n${failures} PROBLEM(S)` : '\nAll levels completed cleanly');
