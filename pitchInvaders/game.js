// Game scene: canvas drawing, input and the wave state machine.
// Pure rules live in music.js. Everything that happens on the beat is driven
// by the audio clock: the sequencer asks onBeat() what to play, and onBeat()
// queues the matching visuals with at(). Pausing freezes that clock.

import {
  clamp, noteLabel, noteColor, chordAtBeat, vampChord, makeTune, bossTune, keyOfTune,
  padLayout, padAt, multiplierFor, wavePoints, starsFor, missMessage, padHint, waveSpec, waveCount,
} from './music.js';
import { createSequencer } from './audio.js';
import { ALIENS, BOSS, SHIP, pixelsOf } from './sprites.js';

export const THEMES = [
  { sky: ['#02030f', '#071b3d'], tint: '#39ffb0', glow: '#1f8bff' },
  { sky: ['#0a0220', '#2d0a4a'], tint: '#ff5fd2', glow: '#a13dff' },
  { sky: ['#120204', '#43100c'], tint: '#ffb03a', glow: '#ff4a1f' },
  { sky: ['#000003', '#0b0820'], tint: '#8ea2ff', glow: '#ff9a4d' },
];

const FONT = '"Avenir Next", "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
const CLOAK = '#d5f1ff';
const SHIP_COLOR = '#7dffd9';
const RED = '#ff3355';
const TAU = Math.PI * 2;
const SWAY = [-1, -0.4, 0.4, 1, 0.4, -0.4];
const PRAISE = ['NICE', 'SHARP EARS', 'IN TUNE', 'STELLAR', 'BOOM'];
const SHIELDS = 3;

const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
const ease = (x) => 1 - (1 - clamp(x, 0, 1)) ** 3;

const readSafe = () => {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)';
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const v = { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
  probe.remove();
  return v;
};

export function createGame({
  canvas, audio = null, level = null, tonic = 60, settings = { labels: 'solfa' }, rng = Math.random,
  ambient = false, fleet = false, world = 0, onHud = () => {}, onComplete = () => {},
}) {
  const ctx = canvas.getContext('2d');
  const calm = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const waves = level ? waveCount(level) : 0;
  const minor = level?.home === 'i';

  // ---------- State ----------
  const S = {
    time: 0, paused: false, over: false,
    // Wave
    wave: 0, spec: level ? waveSpec(level, 0) : { world, pool: [] }, tune: null, bossFull: null, lastKey: null, aliens: [],
    sec: { kind: 'enter', start: 0, len: 8 }, open: false, selfCall: false, idx: 0, complete: false,
    wantCall: false, notBefore: 0, callId: 0, hunt: null, misses: 0, missIdx: -1, replayed: false,
    dist: 0, shown: 0, enterT: 9,
    // Totals
    shields: SHIELDS, mistakes: 0, breaches: 0, clean: 0, score: 0, tunes: [],
    // Looks
    beat: 0, pulse: 0, sway: 0, shipX: null, shipTo: null, fly: 0, shipGone: false, boss: level?.boss ? { hit: 0, dead: false, t: 0 } : null,
    beams: [], bits: [], rings: [], floats: [], banner: null, shake: 0, flash: 0, red: 0, lit: {},
    fleet: [], nextShot: 1,
  };

  // ---------- Layout ----------
  let W = 0, H = 0, dpr = 1, bg = null, bgWorld = -1, stars = [];
  let L = {};
  let sprites = new Map();

  const layoutPads = () => {
    const { pads, height } = padLayout(S.spec.pool, W, clamp(H * 0.29, 150, 245));
    const top = H - Math.max(L.safe.bottom * 0.7, 8) - height - 2;
    L = {
      ...L,
      pads: pads.map((p) => ({ ...p, y: p.y + top })),
      bar: { x: 8, y: top - 50, w: W - 16, h: 42 },
      shipY: top - 84,
      line: top - 118,
      top: L.safe.top + 62,
    };
  };

  const layout = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    L = { safe: readSafe() };
    sprites = new Map();
    stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), z: 0.2 + Math.random() ** 2 * 0.8, p: Math.random() * TAU }));
    if (ambient) L = { ...L, shipY: H - L.safe.bottom - 60, top: L.safe.top + 40, line: H * 0.7, pads: [] };
    else layoutPads();
    if (S.shipX === null || S.shipX > W) S.shipX = S.shipTo = W / 2;
    bgWorld = -1;
    if (fleet) S.fleet = makeFleet();
  };

  const makeFleet = () => {
    const cols = Math.min(6, Math.floor((W - 30) / 54));
    const gap = Math.min((W - 30) / cols, 70);
    return Array.from({ length: cols * (H < 740 ? 2 : 3) }, (_, i) => {
      const row = Math.floor(i / cols);
      const col = i % cols;
      return { x: W / 2 + (col - (cols - 1) / 2) * gap, y: L.top + 26 + row * 50, sp: (row + world) % ALIENS.length, deg: [12, 9, 7, 5, 4, 2, 0][(row * 2 + (col % 2)) % 7], gone: 0 };
    });
  };

  const alienSize = () => clamp(((W - 44) / S.aliens.length) * 0.76, 26, S.boss ? 38 : 56);
  const bossSize = () => Math.min(W * 0.62, 270);
  const bossH = () => (S.boss ? (bossSize() * BOSS.length) / BOSS[0].length + 16 : 0);
  const squadY = () => {
    const sz = alienSize();
    const y0 = L.top + bossH() + 34 + sz / 2;
    return y0 + S.shown * (L.line - sz * 0.6 - y0);
  };
  const alienPos = (a) => {
    const n = S.aliens.length;
    const sz = alienSize();
    const gap = Math.min((W - 44) / n, sz * 1.5);
    const inT = ease((S.enterT - a.i * 0.07) / 0.8);
    const spread = (a.i - (n - 1) / 2) * gap;
    return {
      x: W / 2 + spread + S.sway * Math.min(14, (W - gap * n) / 2) + (1 - inT) * Math.sin(a.i * 2.1) * W * 0.6,
      y: squadY() - a.lift - (1 - inT) * (squadY() + 80) + Math.sin(S.time * 2.2 + a.i * 0.9) * 2.5,
      sz,
    };
  };

  // How far a ship rises or falls once its note has been played back, so the
// tune's shape is a reward for getting it right and never a clue.
  const liftFor = (deg) => {
    const degs = S.tune.notes.map((n) => n.deg);
    const lo = Math.min(...degs);
    const hi = Math.max(...degs);
    return hi === lo ? 0 : ((deg - lo) / (hi - lo) - 0.5) * 44;
  };

  // ---------- Timeline ----------
  let queue = [];
  const at = (t, fn) => { queue.push({ t, fn }); };
  const flush = () => {
    const now = audio.now();
    const due = queue.filter((e) => e.t <= now).sort((a, b) => a.t - b.t);
    if (!due.length) return;
    queue = queue.filter((e) => e.t > now);
    due.forEach((e) => e.fn());
  };

  const banner = (text, color = THEMES[S.spec.world].tint, dur = 1.1) => { S.banner = { text, color, dur, t: 0 }; };
  const float = (x, y, text, color = '#ffffff', size = 18) => S.floats.push({ x: clamp(x, 60, W - 60), y, text, color, size, t: 0 });
  const hud = () => onHud({ score: S.score, wave: S.wave, waves, shields: S.shields, endless: !!level?.endless });
  const beatSec = level ? 60 / level.tempo : 0.6;

  // ---------- Waves ----------
  const spawnWave = () => {
    S.spec = waveSpec(level, S.wave);
    if (S.boss) {
      S.bossFull = S.bossFull || makeTune(waveSpec(level, waves - 1), rng);
      S.tune = bossTune(S.bossFull, S.spec.len, S.spec, rng);
    } else {
      S.tune = makeTune(S.spec, rng, S.lastKey);
      S.lastKey = keyOfTune(S.tune);
    }
    S.aliens = S.tune.notes.map((n, i) => ({ i, deg: n.deg, sp: (S.wave + (S.boss ? 4 : i % 2)) % ALIENS.length, cracked: false, dead: false, lift: 0, sing: 0, hit: 0, shown: false }));
    Object.assign(S, { idx: 0, dist: 0, shown: 0, enterT: 0, misses: 0, missIdx: -1, complete: false, replayed: false, open: false, wantCall: false, hunt: null });
    layoutPads();
    hud();
  };

  const startCall = (b, t) => {
    const id = ++S.callId;
    const { notes, beats } = S.tune;
    S.sec = { kind: 'call', start: b, len: beats };
    S.wantCall = false;
    at(t, () => { S.open = false; });
    notes.forEach((n, i) => at(t + n.at * beatSec, () => {
      if (S.callId !== id) return;
      const a = S.aliens[i];
      a.sing = 1;
      const p = alienPos(a);
      S.rings.push({ x: p.x, y: p.y, r: p.sz * 0.6, color: a.cracked ? noteColor(a.deg) : CLOAK, t: 0 });
    }));
    at(t + (notes.at(-1).at + 0.5) * beatSec, () => {
      if (S.callId !== id || S.over) return;
      S.open = true;
      S.selfCall = false;
      if (S.wave === 0 && S.idx === 0 && S.misses === 0 && !S.replayed) banner('YOUR TURN', SHIP_COLOR, 0.9);
    });
  };

  const killAlien = (a, last) => {
    const p = alienPos(a);
    const color = noteColor(a.deg);
    S.shipX = S.shipTo = p.x; // already there, bar the last pixel or so of its dash
    S.beams.push({ ship: true, replay: true, y0: L.shipY - 18, x1: p.x, y1: p.y, color, t: 0, w: 9 });
    explode(ALIENS[a.sp][0], p.x, p.y, p.sz, color);
    a.dead = true;
    if (!calm) S.shake = Math.max(S.shake, last ? 0.5 : 0.22);
    if (S.boss) S.boss.hit = 0.35;
  };

  const startDrop = (b, t) => {
    const tune = S.tune;
    const len = Math.ceil(tune.beats / 4) * 4;
    const final = S.wave + 1 >= waves;
    S.sec = { kind: 'drop', start: b, len };
    tune.notes.forEach((n, i) => {
      const s = t + n.at * beatSec;
      const last = i === tune.notes.length - 1;
      audio.boom(s, last && (final || !S.boss));
      // Hold still while the last shot fades, then dash under the next target.
      const prev = i ? t + tune.notes[i - 1].at * beatSec : t - 1;
      at(Math.max(prev + 0.08, s - 0.18), () => { S.shipTo = alienPos(S.aliens[i]).x; });
      at(s, () => killAlien(S.aliens[i], last));
    });
    at(t + tune.notes.at(-1).at * beatSec, () => {
      const oneTake = S.misses === 0 && !S.replayed;
      const mult = multiplierFor(S.clean);
      const pts = wavePoints({ len: tune.notes.length, dist: S.dist, oneTake, mult });
      S.score += pts;
      S.clean = S.misses === 0 ? S.clean + 1 : 0;
      S.tunes = S.boss ? [tune] : [...S.tunes, tune];
      S.flash = 0.3;
      float(W / 2, L.top + (L.line - L.top) * 0.66 + 56, mult > 1 ? `+${pts}  x${mult}` : `+${pts}`, '#ffffff', 24);
      if (final && S.boss) destroyBoss();
      else banner(oneTake ? 'ONE TAKE!' : PRAISE[Math.floor(Math.random() * PRAISE.length)], oneTake ? '#ffe600' : undefined, 1);
      if (oneTake) audio.sparkle(audio.now() + 0.1);
      S.wave++;
      hud();
    });
  };

  const destroyBoss = () => {
    S.boss.dead = true;
    const y = bossY();
    ['#ffffff', '#ff2d55', '#ffe600', '#00e5ff'].forEach((c, i) =>
      at(audio.now() + i * 0.12, () => { explode(BOSS, W / 2 + (i % 2 ? 24 : -24) * (i > 0), y, bossSize(), c, 0.5); if (!calm) S.shake = 0.9; S.flash = 0.6; }));
    banner('MOTHERSHIP DOWN', '#ffe600', 2);
  };

  // Called by the sequencer a moment before every beat b, sounding at time t.
  const onBeat = (b, t) => {
    flush();
    if (S.over) return null;
    at(t, () => { S.beat++; S.pulse = 1; });

    const done = b - S.sec.start >= S.sec.len;
    if (S.sec.kind === 'enter' && done) startCall(b, t);
    else if (S.sec.kind === 'call' && done) S.sec = { kind: 'play', start: b, len: Infinity };
    else if (S.sec.kind === 'drop' && done) {
      if (S.wave >= waves) { win(t); return null; }
      S.sec = { kind: 'enter', start: b, len: 4 };
    }
    if (S.sec.kind === 'play' && b % 2 === 0) {
      if (S.complete) startDrop(b, t);
      else if (S.wantCall && t >= S.notBefore) startCall(b, t);
    }

    const { kind, start } = S.sec;
    const i = b - start;
    const { home, chords } = S.spec;
    if (kind === 'enter') {
      const opening = b < 8;
      const spawnAt = opening ? 4 : 0;
      if (b === 0) at(t, () => banner(level.boss ? 'WARNING' : 'GET READY', level.boss ? RED : undefined, 1.8));
      if (i === spawnAt) {
        audio.warpIn(t);
        at(t, () => { spawnWave(); if (level.endless || S.wave > 0) banner(level.boss ? 'IT GROWS' : `WAVE ${S.wave + 1}`, undefined, 0.9); });
      }
      if (i === spawnAt + 3) at(t, () => banner('LISTEN', '#ffffff', 0.9));
      // The first bar sings the home chord, so the ear knows where Do is.
      const third = home === 'i' ? 3 : 4;
      const notes = opening && i < 4 ? [{ off: 0, deg: [0, third, 7, 0][i], gain: 0.3, dur: 0.8 }] : [];
      const w = S.spec.world;
      return { chord: home, notes, drums: opening && i < 4 ? 1 : 2, arp: !opening || i >= 4, crash: i === spawnAt, stage: 0.9, world: w };
    }
    const w = S.spec.world;
    if (kind === 'call') {
      const notes = S.tune.notes.filter((n) => n.at >= i && n.at < i + 1).map((n) => ({ off: n.at - i, deg: n.deg, gain: 0.55, dur: Math.max(0.5, n.dur * beatSec * 1.3) }));
      return { chord: chordAtBeat(S.tune, i), notes, drums: 1, stage: 0.55, world: w };
    }
    if (kind === 'drop') {
      const notes = S.tune.notes.filter((n) => n.at >= i && n.at < i + 1).map((n) => ({ off: n.at - i, deg: n.deg, gain: 0.55, dur: Math.max(0.5, n.dur * beatSec * 1.5), harmony: true }));
      return { chord: i < S.tune.beats ? chordAtBeat(S.tune, i) : home, notes, drums: 3, arp: true, crash: i === 0, stage: 1.25, world: w };
    }
    // Hunting: the band vamps on a chord holding the very note being hunted.
    const n = S.tune.notes[Math.min(S.idx, S.tune.notes.length - 1)];
    if (S.hunt === null) S.hunt = b;
    const chord = vampChord({ deg: n.deg, prefer: chordAtBeat(S.tune, n.at), chords, turn: Math.floor((b - S.hunt) / 4) });
    return { chord, drums: S.dist > 0.66 ? 3 : S.dist > 0.33 ? 2 : 1, stage: 0.75, world: w };
  };

  const seq = !ambient ? createSequencer(audio, { tempo: level.tempo, tonic, onBeat }) : null;

  // ---------- Playing ----------
  const crack = (a, pad) => {
    const now = audio.now() + 0.004;
    audio.lead(now, tonic + a.deg, { gain: 0.5, voice: S.spec.world });
    audio.laser(now);
    const p = alienPos(a);
    const color = noteColor(a.deg);
    S.beams.push({ ship: true, y0: L.shipY - 18, x1: p.x, y1: p.y, color, t: 0, w: 5 });
    S.rings.push({ x: p.x, y: p.y, r: p.sz * 0.5, color, t: 0 });
    sparks(p.x, p.y, color, 10);
    a.cracked = true;
    a.shown = true;
    a.hit = 0.25;
    S.idx++;
    S.hunt = null;
    S.score += 50 * multiplierFor(S.clean);
    if (S.idx === S.tune.notes.length) {
      S.complete = true;
      S.open = false;
      S.banner = null;
    }
    hud();
  };

  const miss = (a, pad) => {
    const now = audio.now() + 0.004;
    audio.glitch(now, tonic + pad.deg);
    const p = alienPos(a);
    S.beams.push({ ship: true, y0: L.shipY - 18, x1: p.x, y1: p.y + p.sz * 0.6, color: RED, t: 0, w: 3 });
    S.beams.push({ x0: p.x, y0: p.y + p.sz * 0.6, x1: p.x + (p.x > W / 2 ? 160 : -160), y1: p.y + 220, color: RED, t: 0, w: 2 });
    sparks(p.x, p.y + p.sz * 0.6, RED, 8);
    float(p.x, p.y + p.sz + 16, missMessage(pad.deg, a.deg), '#ffd0d8', 20);
    S.missIdx = S.idx;
    S.misses++;
    S.mistakes++;
    S.clean = 0;
    S.idx = 0;
    S.hunt = null;
    S.dist += S.spec.drop;
    S.open = false;
    S.wantCall = true;
    S.notBefore = audio.now() + 0.9;
    S.aliens.forEach((x) => { x.cracked = false; x.shown = false; x.hit = 0.3; });
    if (!calm) S.shake = 0.3;
    S.red = 0.35;
    hud();
  };

  const press = (pad) => {
    if (!S.open || S.paused || S.over) return;
    S.lit[pad.deg] = 1;
    S.shipX = S.shipTo = pad.x + pad.w / 2;
    const a = S.aliens[S.idx];
    if (pad.deg === a.deg) crack(a, pad);
    else miss(a, pad);
  };

  const replay = () => {
    if (!S.open || S.paused || S.over) return;
    // The ships keep coming while you listen again: that is the price.
    S.open = false;
    S.selfCall = true;
    S.replayed = true;
    S.wantCall = true;
    S.notBefore = 0;
  };

  const breach = () => {
    S.callId++;
    S.sec = { kind: 'play', start: 0, len: Infinity };
    S.shields--;
    S.breaches++;
    S.clean = 0;
    S.idx = 0;
    S.hunt = null;
    S.open = false;
    S.selfCall = false;
    S.dist = 0;
    S.red = 0.8;
    if (!calm) S.shake = 0.8;
    audio.boom(audio.now() + 0.01, true);
    for (let i = 0; i < 14; i++) sparks((W * (i + 0.5)) / 14, L.line, shieldColor(S.shields + 1), 5);
    S.aliens.forEach((a) => { a.cracked = false; a.shown = false; });
    hud();
    if (S.shields <= 0) { lose(); return; }
    banner('SHIELD LOST', RED, 1.3);
    S.wantCall = true;
    S.notBefore = audio.now() + 1.3;
  };

  const finish = (delay, extra) => at(audio.now() + delay, () => onComplete({
    score: S.score, mistakes: S.mistakes, breaches: S.breaches, wave: S.wave, tunes: S.tunes, tonic, ...extra,
  }));

  const win = (t) => {
    S.over = true;
    audio.setStage(1, t);
    audio.fanfare(t, tonic, minor);
    at(t + 0.2, () => banner('LEVEL CLEAR', '#ffe600', 2.4));
    at(t + 0.6, () => { S.fly = 0.01; });
    finish(3, { stars: starsFor({ mistakes: S.mistakes, breaches: S.breaches, waves }) });
  };

  const lose = () => {
    S.over = true;
    S.shipGone = true;
    explode(SHIP, S.shipX, L.shipY, 46, SHIP_COLOR);
    audio.boom(audio.now() + 0.25, true);
    banner('GAME OVER', RED, 2.6);
    finish(2.6, { lost: true, stars: 0 });
  };

  // ---------- Input ----------
  const onPointer = (e) => {
    if (ambient) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { bar } = L;
    const pad = padAt(L.pads, x, y);
    if (pad) press(pad);
    else if (y > bar.y - 6 && y < bar.y + bar.h + 4) replay();
  };
  const onKey = (e) => {
    if (ambient || e.repeat || e.metaKey || e.ctrlKey) return;
    if (e.key === ' ') { e.preventDefault(); replay(); return; }
    const pad = L.pads['1234567890'.indexOf(e.key)];
    if (e.key.length === 1 && pad) press(pad);
  };
  canvas.addEventListener('pointerdown', onPointer);
  window.addEventListener('keydown', onKey);

  // ---------- Particles ----------
  const sparks = (x, y, color, n) => {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const v = 60 + Math.random() * 240;
      S.bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: 2 + Math.random() * 2, color, t: 0, life: 0.25 + Math.random() * 0.3 });
    }
  };
  // Blow a sprite apart into its own pixels.
  const explode = (rows, cx, cy, size, color, keep = 1) => {
    const px = size / rows[0].length;
    pixelsOf(rows).filter(() => Math.random() < keep).forEach(([gx, gy]) => {
      const dx = (gx + 0.5) * px - size / 2;
      const dy = (gy + 0.5) * px - (rows.length * px) / 2;
      const k = 3 + Math.random() * 6;
      S.bits.push({ x: cx + dx, y: cy + dy, vx: dx * k + (Math.random() - 0.5) * 90, vy: dy * k + (Math.random() - 0.5) * 90 - 30, s: px, color: Math.random() < 0.18 ? '#ffffff' : color, t: 0, life: 0.45 + Math.random() * 0.5 });
    });
    S.rings.push({ x: cx, y: cy, r: size * 0.5, color, t: 0 });
  };

  // ---------- Update ----------
  const update = (dt) => {
    S.time += dt;
    if (ambient) updateAmbient(dt);
    else {
      flush();
      if ((S.open || S.selfCall) && !S.complete && audio.running()) S.dist += dt / S.spec.descent;
      if (S.tune && !S.complete && !S.over && S.dist >= 1) breach();
    }
    const near = (k) => Math.min(1, dt * k);
    S.enterT += dt;
    S.shown += (Math.min(S.dist, 1) - S.shown) * near(7);
    S.sway += (SWAY[S.beat % SWAY.length] - S.sway) * near(12);
    S.shipX += (S.shipTo - S.shipX) * near(S.sec.kind === 'drop' ? 30 : 16);
    if (S.fly) S.fly += dt * (1 + S.fly * 6);
    S.pulse = Math.max(0, S.pulse - dt * 3);
    S.aliens.forEach((a) => {
      a.sing = Math.max(0, a.sing - dt * 2.6);
      a.hit = Math.max(0, a.hit - dt);
      a.lift += ((a.shown ? liftFor(a.deg) : 0) - a.lift) * near(12);
    });
    if (S.boss) { S.boss.hit = Math.max(0, S.boss.hit - dt); S.boss.t += dt; }
    S.beams.forEach((b) => { b.t += dt; });
    S.beams = S.beams.filter((b) => b.t < 0.28);
    const drag = 0.02 ** dt;
    S.bits.forEach((b) => { b.t += dt; b.x += b.vx * dt; b.y += b.vy * dt; b.vx *= drag; b.vy = b.vy * drag + 160 * dt; });
    S.bits = S.bits.filter((b) => b.t < b.life);
    S.rings.forEach((r) => { r.t += dt; });
    S.rings = S.rings.filter((r) => r.t < 0.5);
    S.floats.forEach((f) => { f.t += dt; f.y -= 26 * dt; });
    S.floats = S.floats.filter((f) => f.t < 1.3);
    if (S.banner && (S.banner.t += dt) > S.banner.dur) S.banner = null;
    ['shake', 'flash', 'red'].forEach((k) => { S[k] = Math.max(0, S[k] - dt); });
    Object.keys(S.lit).forEach((k) => { S.lit[k] = Math.max(0, S.lit[k] - dt * 3); });
    const speed = S.spec.world === 3 ? 0.16 : 0.03;
    stars.forEach((s) => { s.y += s.z * speed * dt; if (s.y > 1) { s.y = 0; s.x = Math.random(); } });
  };

  const updateAmbient = (dt) => {
    const beat = Math.floor(S.time / 0.6);
    if (beat !== S.beat) { S.beat = beat; S.pulse = 1; }
    if (!fleet) return;
    S.fleet.forEach((a) => { a.gone = Math.max(0, a.gone - dt); });
    if (S.time > S.nextShot) {
      S.nextShot = S.time + 0.6 + Math.random() * 0.9;
      const alive = S.fleet.filter((a) => a.gone <= 0);
      const a = alive[Math.floor(Math.random() * alive.length)];
      if (!a) return;
      const x = a.x + S.sway * 12;
      S.shipX = S.shipTo = x;
      S.beams.push({ x0: x, y0: L.shipY - 18, x1: x, y1: a.y, color: noteColor(a.deg), t: 0, w: 5 });
      explode(ALIENS[a.sp][0], x, a.y, 36, noteColor(a.deg));
      a.gone = 4;
    }
  };

  // ---------- Drawing ----------
  const shieldColor = (n) => (n >= 3 ? '#39ffb0' : n === 2 ? '#ffd23a' : RED);

  const newCanvas = (w, h, scale) => {
    const c = document.createElement('canvas');
    c.width = Math.ceil(w * scale);
    c.height = Math.ceil(h * scale);
    const g = c.getContext('2d');
    g.scale(scale, scale);
    return { c, g };
  };

  // Glow is expensive on phones, so sprites are drawn once and then copied.
  const sprite = (rows, size, color, key) => {
    const id = `${key}|${color}|${size.toFixed(1)}`;
    if (sprites.has(id)) return sprites.get(id);
    const px = size / rows[0].length;
    const pad = 14;
    const h = rows.length * px;
    const { c, g } = newCanvas(size + pad * 2, h + pad * 2, dpr);
    const draw = () => pixelsOf(rows).forEach(([x, y]) => g.rect(pad + x * px, pad + y * px, px + 0.3, px + 0.3));
    g.beginPath();
    draw();
    g.shadowColor = color;
    g.shadowBlur = 12 * dpr;
    g.fillStyle = color;
    g.fill();
    g.shadowBlur = 0;
    const shine = g.createLinearGradient(0, pad, 0, pad + h);
    shine.addColorStop(0, 'rgba(255,255,255,0.75)');
    shine.addColorStop(0.5, 'rgba(255,255,255,0.1)');
    shine.addColorStop(1, 'rgba(0,0,0,0.25)');
    g.fillStyle = shine;
    g.fill();
    const s = { c, w: size + pad * 2, h: h + pad * 2 };
    sprites.set(id, s);
    return s;
  };
  const blit = (s, x, y, k = 1) => ctx.drawImage(s.c, x - (s.w * k) / 2, y - (s.h * k) / 2, s.w * k, s.h * k);

  const blob = (g, x, y, r, color, a) => {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, rgba(color, a));
    f.addColorStop(1, rgba(color, 0));
    g.fillStyle = f;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };

  // Each sector's backdrop, painted once.
  const paintSky = (w) => {
    const { c, g } = newCanvas(W, H, Math.min(dpr, 2));
    const th = THEMES[w];
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, th.sky[0]);
    sky.addColorStop(1, th.sky[1]);
    g.fillStyle = sky;
    g.fillRect(0, 0, W, H);
    if (w === 0) { // The home planet's edge under you
      const r = W * 1.5;
      const cy = H * 0.63 + r;
      blob(g, W / 2, H * 0.66, W * 0.9, th.glow, 0.35);
      g.save();
      g.beginPath(); g.arc(W / 2, cy, r, 0, TAU); g.clip();
      const sea = g.createLinearGradient(0, H * 0.63, 0, H);
      sea.addColorStop(0, '#2b8fd6');
      sea.addColorStop(0.12, '#0f4a86');
      sea.addColorStop(1, '#04122b');
      g.fillStyle = sea;
      g.fillRect(0, 0, W, H);
      for (let i = 0; i < 26; i++) blob(g, Math.random() * W, H * (0.66 + Math.random() * 0.34), 20 + Math.random() * 60, '#9fe0ff', 0.09);
      g.restore();
      g.strokeStyle = 'rgba(170,230,255,0.8)';
      g.lineWidth = 1.5;
      g.beginPath(); g.arc(W / 2, cy, r, 0, TAU); g.stroke();
    } else if (w === 1) {
      for (let i = 0; i < 26; i++) {
        const k = i / 26;
        blob(g, W * (0.1 + k * 0.85) + (Math.random() - 0.5) * 120, H * (0.55 - k * 0.42) + (Math.random() - 0.5) * 130, 70 + Math.random() * 120, ['#ff3fb4', '#7b3cff', '#2f7bff', '#ff7ad9'][i % 4], 0.17);
      }
    } else if (w === 2) {
      const r = W * 0.62;
      const [x, y] = [W * 0.82, H * 0.2];
      blob(g, x, y, r * 1.9, th.glow, 0.55);
      g.save();
      g.beginPath(); g.arc(x, y, r, 0, TAU); g.clip();
      const sun = g.createRadialGradient(x - r * 0.3, y + r * 0.3, r * 0.1, x, y, r);
      sun.addColorStop(0, '#ff9a3c');
      sun.addColorStop(0.7, '#d63a12');
      sun.addColorStop(1, '#8a1408');
      g.fillStyle = sun;
      g.fillRect(x - r, y - r, r * 2, r * 2);
      for (let i = 0; i < 30; i++) blob(g, x + (Math.random() - 0.5) * r * 2, y + (Math.random() - 0.5) * r * 2, 20 + Math.random() * 50, i % 2 ? '#ffd27a' : '#5a0a04', 0.22);
      g.restore();
      g.fillStyle = 'rgba(0,0,0,0.28)'; // keep the ships readable against the sun
      g.fillRect(0, 0, W, H);
    } else { // Black hole with a tilted accretion disc
      const [x, y, r] = [W * 0.5, H * 0.3, W * 0.17];
      blob(g, x, y, W * 0.8, '#5a3cff', 0.22);
      g.save();
      g.translate(x, y);
      g.rotate(-0.3);
      const disc = (from, to) => {
        for (let i = 0; i < 34; i++) {
          const k = i / 34;
          g.strokeStyle = `hsla(${38 - k * 34},100%,${72 - k * 40}%,${0.42 * (1 - k)})`;
          g.lineWidth = 2.4;
          g.beginPath(); g.ellipse(0, 0, r * (1.25 + k * 1.5), r * (0.2 + k * 0.42), 0, from, to); g.stroke();
        }
      };
      disc(Math.PI, TAU);
      g.fillStyle = '#000';
      g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(255,214,150,0.75)';
      g.lineWidth = 2;
      g.stroke();
      disc(0, Math.PI);
      g.restore();
    }
    return c;
  };

  const drawSky = () => {
    if (bgWorld !== S.spec.world) { bgWorld = S.spec.world; bg = paintSky(bgWorld); }
    ctx.drawImage(bg, 0, 0, W, H);
    const warp = S.spec.world === 3;
    stars.forEach((s) => {
      ctx.fillStyle = `rgba(255,255,255,${s.z * (0.45 + 0.4 * Math.sin(S.time * 2 + s.p)) + 0.1})`;
      const r = 0.7 + s.z * 1.5;
      ctx.fillRect(s.x * W, s.y * H, r, warp ? r + s.z * 22 : r);
    });
    if (S.pulse > 0) {
      const g = ctx.createLinearGradient(0, 0, 0, H * 0.5);
      g.addColorStop(0, rgba(THEMES[S.spec.world].glow, 0.16 * S.pulse));
      g.addColorStop(1, rgba(THEMES[S.spec.world].glow, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H * 0.5);
    }
  };

  const text = (str, x, y, size, color, { weight = 800, italic = true, align = 'center' } = {}) => {
    ctx.font = `${italic ? 'italic ' : ''}${weight} ${size}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  };

  const roundRect = (x, y, w, h, r) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  const bossY = () => squadY() - alienSize() / 2 - 30 - bossH() / 2;
  const drawBoss = () => {
    if (!S.boss || S.boss.dead || (S.wave === 0 && !S.tune)) return;
    const inT = S.wave === 0 ? ease(S.enterT / 1.2) : 1;
    const color = S.boss.hit > 0 ? '#ffffff' : THEMES[S.spec.world].tint;
    const x = W / 2 + S.sway * 10 + (S.boss.hit > 0 ? (Math.random() - 0.5) * 8 : 0);
    const y = bossY() - (1 - inT) * 320 + Math.sin(S.boss.t * 1.4) * 4;
    blit(sprite(BOSS, bossSize(), color, 'boss'), x, y);
    // Two eyes that watch your ship
    const u = bossSize() / BOSS[0].length;
    [-1, 1].forEach((d) => {
      const look = clamp((S.shipX - W / 2) / W, -0.5, 0.5) * u * 1.4;
      ctx.fillStyle = RED;
      ctx.fillRect(x + d * u * 5 - u * 0.5 + look, y - u * 2.6, u, u * 1.2);
    });
  };

  const drawAlien = (a) => {
    if (a.dead) return;
    const p = alienPos(a);
    const color = a.cracked ? noteColor(a.deg) : CLOAK;
    const k = 1 + a.sing * 0.35 + (a.hit > 0 ? 0.15 : 0);
    const next = S.open && a.i === S.idx;
    if (!a.cracked) {
      ctx.strokeStyle = rgba(CLOAK, 0.18 + a.sing * 0.6 + (next ? 0.35 : 0));
      ctx.lineWidth = next ? 2 : 1.2;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.sz * 0.68 * (1 + a.sing * 0.15), 0, TAU); ctx.stroke();
      ctx.globalAlpha = Math.min(1, 0.75 + a.sing * 0.25 + (next ? 0.25 : 0));
    }
    blit(sprite(ALIENS[a.sp][S.beat % 2], p.sz, color, `a${a.sp}${S.beat % 2}`), p.x + (a.hit > 0 ? (Math.random() - 0.5) * 5 : 0), p.y, k);
    ctx.globalAlpha = 1;
    if (a.cracked) label(a.deg, p.x, p.y + p.sz * 0.5 + 10, Math.min(15, p.sz * 0.4));
    if (next) { // marker under the ship your next shot hits
      const y = p.y + p.sz * 0.72 + 9 + Math.sin(S.time * 6) * 2;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.moveTo(p.x, y - 5); ctx.lineTo(p.x + 6, y + 4); ctx.lineTo(p.x - 6, y + 4); ctx.fill();
    }
  };

  const label = (deg, x, y, size) => {
    const { text: s, octave } = noteLabel(deg, settings.labels, minor);
    text(s + (octave > 0 ? '\u2191' : octave < 0 ? '\u2193' : ''), x, y, size, noteColor(deg));
  };

  const drawBarrier = () => {
    const danger = clamp((S.shown - 0.55) / 0.45, 0, 1);
    for (let i = 0; i < S.shields; i++) {
      const y = L.line + i * 6;
      const g = ctx.createLinearGradient(0, 0, W, 0);
      const a = 0.35 + 0.3 * S.pulse + 0.35 * danger;
      const c = shieldColor(S.shields);
      g.addColorStop(0, rgba(c, 0));
      g.addColorStop(0.5, rgba(c, Math.min(1, a)));
      g.addColorStop(1, rgba(c, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, y, W, 2.5);
    }
  };

  const drawShip = () => {
    if (S.shipGone) return;
    const y = L.shipY - (S.fly ? (S.fly ** 2) * H * 0.5 : Math.sin(S.time * 3) * 1.5);
    if (y < -60) return;
    const f = 10 + Math.random() * 8 + (S.fly ? 40 : 0);
    const g = ctx.createLinearGradient(0, y + 14, 0, y + 14 + f);
    g.addColorStop(0, 'rgba(255,220,120,0.95)');
    g.addColorStop(1, 'rgba(255,70,40,0)');
    ctx.fillStyle = g;
    ctx.fillRect(S.shipX - 4, y + 14, 8, f);
    blit(sprite(SHIP, 40, SHIP_COLOR, 'ship'), S.shipX, y);
  };

  const drawFx = () => {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    S.beams.forEach((b) => {
      const k = 1 - b.t / 0.28;
      [[b.w * 2.6, rgba(b.color, 0.35 * k)], [b.w, rgba(b.color, k)], [b.w * 0.4, `rgba(255,255,255,${k})`]].forEach(([w, c]) => {
        ctx.strokeStyle = c;
        ctx.lineWidth = w * (0.4 + 0.6 * k);
        ctx.beginPath(); ctx.moveTo(b.ship ? S.shipX : b.x0, b.y0); ctx.lineTo(b.x1, b.y1); ctx.stroke();
      });
    });
    S.rings.forEach((r) => {
      const k = r.t / 0.5;
      ctx.strokeStyle = rgba(r.color, 0.9 * (1 - k));
      ctx.lineWidth = 5 * (1 - k) + 0.5;
      ctx.beginPath(); ctx.arc(r.x, r.y, r.r * (1 + k * 1.8), 0, TAU); ctx.stroke();
    });
    ctx.restore();
    S.bits.forEach((b) => {
      ctx.globalAlpha = 1 - b.t / b.life;
      ctx.fillStyle = b.color;
      ctx.fillRect(b.x - b.s / 2, b.y - b.s / 2, b.s, b.s);
    });
    ctx.globalAlpha = 1;
    S.floats.forEach((f) => {
      ctx.globalAlpha = clamp((1.3 - f.t) * 2, 0, 1);
      text(f.text, f.x, f.y, f.size, f.color, { weight: 900 });
    });
    ctx.globalAlpha = 1;
  };

  const drawBar = () => {
    const { x, y, w, h } = L.bar;
    const calling = !S.open && !S.complete && !!S.tune && !S.over;
    const c = S.open ? SHIP_COLOR : '#ffffff';
    ctx.globalAlpha = S.open || calling ? 1 : 0.4;
    ctx.fillStyle = 'rgba(4,8,26,0.8)';
    roundRect(x, y, w, h, 12);
    ctx.fill();
    ctx.strokeStyle = rgba(c, S.open ? 0.8 : 0.3);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // Replay icon when it is your turn, a little equaliser when listening
    const cx = x + 24;
    const cy = y + h / 2;
    if (S.open) {
      ctx.strokeStyle = c;
      ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.arc(cx, cy, 8, -0.6, Math.PI * 1.45); ctx.stroke();
      ctx.fillStyle = c;
      ctx.beginPath(); ctx.moveTo(cx + 2, cy - 12); ctx.lineTo(cx + 2, cy - 3); ctx.lineTo(cx + 8, cy - 8); ctx.fill();
    } else {
      ctx.fillStyle = c;
      for (let i = 0; i < 4; i++) {
        const v = calling ? 5 + 11 * Math.abs(Math.sin(S.time * 7 + i * 1.3)) : 3;
        ctx.fillRect(cx - 9 + i * 5, cy - v / 2, 3, v);
      }
    }
    const msg = S.open ? 'HEAR IT AGAIN' : calling ? 'LISTEN' : S.complete ? 'LOCKED ON' : 'STAND BY';
    text(msg, x + 44, cy + 1, 13, c, { align: 'left', italic: false });
    // One slot per note of the tune
    if (S.tune) {
      const n = S.tune.notes.length;
      const gap = Math.min(19, (w - 180) / n);
      S.tune.notes.forEach((note, i) => {
        const px = x + w - 18 - (n - 1 - i) * gap;
        const got = i < S.idx;
        ctx.fillStyle = got ? noteColor(note.deg) : 'rgba(255,255,255,0.16)';
        ctx.beginPath(); ctx.arc(px, cy, got ? 6 : 4.5, 0, TAU); ctx.fill();
      });
    }
    ctx.globalAlpha = 1;
  };

  const drawPads = () => {
    const hint = padHint(S.misses) && S.open && S.idx === S.missIdx ? S.aliens[S.idx].deg : null;
    L.pads.forEach((p) => {
      const color = noteColor(p.deg);
      const lit = S.lit[p.deg] || 0;
      const pulse = p.deg === hint ? 0.5 + 0.5 * Math.sin(S.time * 9) : 0;
      ctx.globalAlpha = S.open || lit > 0 ? 1 : 0.42;
      const y = p.y + lit * 3;
      ctx.fillStyle = 'rgba(6,8,28,0.92)';
      roundRect(p.x, y, p.w, p.h, 11);
      ctx.fill();
      const g = ctx.createLinearGradient(0, y, 0, y + p.h);
      g.addColorStop(0, rgba(color, 0.14 + lit * 0.6 + pulse * 0.4));
      g.addColorStop(1, rgba(color, 0.48 + lit * 0.5 + pulse * 0.4));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = pulse > 0 ? '#ffffff' : color;
      ctx.lineWidth = 2 + lit * 2 + pulse * 2;
      ctx.stroke();
      const { text: s, octave } = noteLabel(p.deg, settings.labels, minor);
      const size = Math.min(p.w * (s.length > 2 ? 0.36 : 0.42), 24);
      text(s, p.x + p.w / 2, y + p.h / 2 + (octave < 0 ? -3 : octave > 0 ? 4 : 1), size, '#ffffff');
      if (octave !== 0) { // chevron: the same note an octave up or down
        const d = octave > 0 ? 1 : -1;
        const cx = p.x + p.w / 2;
        const cy = octave > 0 ? y + 9 : y + p.h - 9;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(cx - 6, cy + 2.5 * d); ctx.lineTo(cx, cy - 2.5 * d); ctx.lineTo(cx + 6, cy + 2.5 * d); ctx.stroke();
      }
    });
    ctx.globalAlpha = 1;
  };

  const drawBanner = () => {
    const B = S.banner;
    if (!B) return;
    const zoom = B.t < 0.16 ? 1.6 - 0.6 * (B.t / 0.16) : 1;
    ctx.save();
    ctx.globalAlpha = clamp((B.dur - B.t) * 5, 0, 1);
    ctx.translate(W / 2, L.top + (L.line - L.top) * 0.66);
    ctx.scale(zoom, zoom);
    const size = Math.min(46, (W * 1.35) / B.text.length);
    ctx.font = `italic 900 ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = B.color;
    ctx.shadowBlur = 22;
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(2,3,15,0.85)';
    ctx.strokeText(B.text, 0, 0);
    ctx.fillStyle = B.color;
    ctx.fillText(B.text, 0, 0);
    ctx.restore();
  };

  const drawFleet = () => S.fleet.forEach((a) => {
    if (a.gone > 0.5) return;
    ctx.globalAlpha = 1 - a.gone * 2;
    blit(sprite(ALIENS[a.sp][S.beat % 2], 36, noteColor(a.deg), `a${a.sp}${S.beat % 2}`), a.x + S.sway * 12, a.y);
    ctx.globalAlpha = 1;
  });

  const draw = () => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawSky();
    const k = S.shake * 16;
    ctx.save();
    ctx.translate((Math.random() - 0.5) * k, (Math.random() - 0.5) * k);
    if (ambient) drawFleet();
    else {
      drawBarrier();
      drawBoss();
      if (S.tune) S.aliens.forEach(drawAlien);
    }
    if (!ambient || fleet) drawShip();
    drawFx();
    ctx.restore();
    if (!ambient) {
      drawBar();
      drawPads();
      drawBanner();
    }
    const danger = ambient ? 0 : clamp((S.shown - 0.6) / 0.4, 0, 1) * (0.5 + 0.5 * S.pulse);
    const red = Math.max(danger * 0.3, S.red * 0.6);
    if (red > 0) {
      const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, H * 0.7);
      g.addColorStop(0, 'rgba(255,20,50,0)');
      g.addColorStop(1, `rgba(255,20,50,${Math.min(red, 0.6)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    if (S.flash > 0 && !calm) {
      ctx.fillStyle = `rgba(255,255,255,${S.flash * 0.5})`;
      ctx.fillRect(0, 0, W, H);
    }
  };

  // ---------- Loop ----------
  let raf = 0;
  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (!S.paused) update(dt);
    draw();
    raf = requestAnimationFrame(frame);
  };

  window.addEventListener('resize', layout);
  layout();
  raf = requestAnimationFrame(frame);
  if (seq) seq.start();
  if (!ambient) hud();

  return {
    pause() { if (!S.paused && audio) { S.paused = true; audio.hold(); } },
    resume() { if (S.paused) { S.paused = false; audio.release(); } },
    get paused() { return S.paused; },
    get done() { return S.over; },
    // What a test player can see and hear.
    get view() { return { open: S.open, idx: S.idx, tune: S.tune, pads: L.pads, bar: L.bar, dist: S.dist, shields: S.shields, wave: S.wave, sec: S.sec.kind, shipX: S.shipX, gunY: L.shipY - 18, beams: S.beams }; },
    destroy() {
      cancelAnimationFrame(raf);
      if (seq) seq.stop();
      if (S.paused) audio.release();
      queue = [];
      window.removeEventListener('resize', layout);
      window.removeEventListener('keydown', onKey);
      canvas.removeEventListener('pointerdown', onPointer);
    },
  };
}
