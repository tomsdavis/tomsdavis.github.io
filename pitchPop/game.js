// Game scene: canvas rendering, orbs, the beacon, and the play loop.
// Pure rules live in music.js; this file owns time, input and drawing.
// Look: neon / synthwave arcade. Glowing orbs rise out of a perspective grid.

import {
  octaveOf, noteLabel, noteColor, isDiatonic, chordPcs,
  pickChord, pickTarget, pickSpawnNote, isCorrect, plannedChord,
  pointsFor, starsFor, streakMessage, multiplierFor, SLOTS_PER_CHORD,
} from './music.js';
import { createSequencer, voice } from './audio.js';

export const THEMES = [
  { sky: ['#07031a', '#2b0b52'], floor: ['#1a0638', '#07021a'], grid: '#ff2bd6', decor: 'city' },
  { sky: ['#01081c', '#063a63'], floor: ['#042441', '#010814'], grid: '#00e5ff', decor: 'deep' },
  { sky: ['#12032b', '#6a0f5c'], floor: ['#2a0631', '#09020f'], grid: '#ff8a00', decor: 'sun' },
  { sky: ['#000004', '#100a2e'], floor: ['#0e0828', '#000004'], grid: '#9b4dff', decor: 'warp' },
];

const FONT = '"Avenir Next", "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
const NEUTRAL = '#bff6ff';
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const AMBIENT_POOL = [0, 2, 4, 5, 7, 9, 11, 12, -5];

const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

const readSafeBottom = () => {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;bottom:0;height:0;padding-bottom:env(safe-area-inset-bottom);visibility:hidden';
  document.body.appendChild(probe);
  const v = parseFloat(getComputedStyle(probe).paddingBottom) || 0;
  probe.remove();
  return v;
};

export function createGame(opts) {
  const {
    canvas, audio = null, level = null, tonic = 60, settings = { labels: 'solfa' },
    rng = Math.random, ambient = false, world = 0, onHud = () => {}, onComplete = () => {},
    showHelp = false,
  } = opts;

  const ctx = canvas.getContext('2d');
  const theme = THEMES[level ? level.world : world];
  const mode = level ? level.mode : 'target';
  const pool = level ? level.pool : AMBIENT_POOL;
  const labelMode = settings.labels;

  // ---------- Layout ----------
  let W = 0, H = 0, R = 36, dpr = 1, floorH = 110, playBottom = 0;
  let beacon = { x: 0, y: 0, r: 26 };
  let decor = [];
  let skyGrad = null, floorGrad = null;
  let sprites = new Map();

  const layout = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sb = readSafeBottom();
    floorH = 110 + sb;
    playBottom = H - floorH;
    R = clamp(W * 0.095, 30, 50);
    beacon = { x: 52, y: H - sb - 52, r: 25 };
    skyGrad = ctx.createLinearGradient(0, 0, 0, playBottom);
    skyGrad.addColorStop(0, theme.sky[0]);
    skyGrad.addColorStop(1, theme.sky[1]);
    floorGrad = ctx.createLinearGradient(0, playBottom, 0, H);
    floorGrad.addColorStop(0, theme.floor[0]);
    floorGrad.addColorStop(1, theme.floor[1]);
    sprites = new Map();
    decor = makeDecor();
  };

  const makeDecor = () => {
    const stars = Array.from({ length: theme.decor === 'warp' ? 90 : 45 }, () => ({
      x: Math.random() * W, y: Math.random() * playBottom, s: 0.4 + Math.random(), p: Math.random() * 6.28,
      a: Math.random() * 6.28, d: Math.random() * Math.max(W, H) * 0.7, v: 0.4 + Math.random(),
    }));
    const buildings = [];
    if (theme.decor === 'city') {
      for (let x = -10; x < W + 10;) {
        const w = 26 + Math.random() * 44;
        const h = 40 + Math.random() * Math.min(170, playBottom * 0.28);
        const windows = [];
        for (let wy = 8; wy < h - 6; wy += 11) {
          for (let wx = 5; wx < w - 6; wx += 9) if (Math.random() < 0.28) windows.push([wx, wy, Math.random() < 0.5 ? '#ff2bd6' : '#00e5ff', Math.random() * 6]);
        }
        buildings.push({ x, w, h, windows });
        x += w + 2 + Math.random() * 6;
      }
    }
    return { stars, buildings };
  };

  // ---------- State ----------
  const S = {
    time: 0, paused: false, done: false,
    bubbles: [], fx: [], waves: [], floaters: [], banner: null,
    target: null, queued: null, lastTarget: null, lastCallSlot: -99, counts: {},
    chord: 'I', activeChord: null,
    since: 0, hint: false, misses: 0, mistakes: 0, streak: 0, bestStreak: 0, score: 0, caught: [],
    spawnTimer: 0.2, lastForced: -1, singT: 0, lastReplay: -1, nextId: 1, flash: 0,
  };
  const timeouts = new Set();
  const later = (ms, fn) => {
    const id = setTimeout(() => { timeouts.delete(id); fn(); }, Math.max(0, ms));
    timeouts.add(id);
  };
  const atAudioTime = (t, fn) => later((t - audio.now()) * 1000, fn);

  const goal = level ? level.goal : Infinity;
  const progress = () => (level ? S.caught.length / goal : 0);

  const correctNow = (deg) => isCorrect({ mode, deg, target: S.target, chord: S.activeChord });
  const hasActiveQuestion = () => (mode === 'chord' ? S.activeChord !== null : S.target !== null);

  const hud = () => onHud({ score: S.score, caught: S.caught.map((c) => c.deg), goal, streak: S.streak });

  // The beacon "sings": rings of sound pulse out of it. Neutral colour so it never gives the answer away.
  const sing = () => {
    S.singT = 0.8;
    S.waves.push({ t: 0 }, { t: -0.15 }, { t: -0.3 });
  };

  const banner = (text, color = '#ff2bd6', dur = 1.4) => { S.banner = { text, color, t: 0, dur }; };

  // ---------- Sequencer (music + calls) ----------
  const onSlot = (slot, time) => {
    if (S.done) return null;
    const planned = plannedChord(level, slot);
    if (mode === 'chord') {
      const strum = slot % SLOTS_PER_CHORD.chord === 0;
      S.chord = planned;
      if (strum) {
        atAudioTime(time, () => {
          S.activeChord = planned;
          S.misses = 0;
          S.since = S.time;
          S.hint = false;
          sing();
          if (slot === 0) banner('LISTEN', '#00e5ff', 1.6);
          else banner('CHORD CHANGE', '#9b4dff', 1.1);
        });
      }
      return { chord: planned, strum };
    }

    let call = null;
    let fresh = false;
    if (slot >= 2 && S.target === null && S.queued === null) {
      S.queued = pickTarget({ pool, prev: S.lastTarget, planned, counts: S.counts, rng });
      call = S.queued;
      fresh = true;
      S.lastCallSlot = slot;
    } else if (S.target !== null && slot - S.lastCallSlot >= 4) {
      call = S.target;
      S.lastCallSlot = slot;
    }
    const want = S.queued !== null ? S.queued : S.target;
    S.chord = pickChord({ target: want, planned, prev: S.chord, allowed: level.chords, rng });
    if (call !== null) {
      atAudioTime(time, () => {
        if (fresh) {
          S.target = S.queued;
          S.queued = null;
          S.lastTarget = S.target;
          S.counts[S.target] = (S.counts[S.target] || 0) + 1;
          S.since = S.time;
          S.misses = 0;
          S.hint = false;
          S.lastForced = -1;
          if (S.caught.length === 0) banner('LISTEN', '#00e5ff', 1.1);
        }
        sing();
      });
    }
    if (slot === 0) banner('READY', '#ff8a00', 1.6);
    return { chord: S.chord, call, callGain: fresh ? 0.6 : 0.45 };
  };

  const seq = !ambient && audio ? createSequencer(audio, { tempo: level.tempo, tonic, onSlot }) : null;

  // ---------- Orbs ----------
  const radiusFor = (deg) => R * (octaveOf(deg) < 0 ? 1.12 : octaveOf(deg) > 0 ? 0.86 : 1);

  const spawn = (deg) => {
    const r = radiusFor(deg);
    const margin = r + 6;
    const recent = S.bubbles.filter((b) => b.y > playBottom - R * 4);
    const candidates = Array.from({ length: 8 }, () => margin + Math.random() * (W - 2 * margin));
    const score = (x) => recent.reduce((m, b) => Math.min(m, Math.abs(b.baseX - x)), W);
    const x = candidates.reduce((best, c) => (score(c) > score(best) ? c : best), candidates[0]);
    const base = (playBottom + 3 * R) / (level ? level.rise : 14);
    S.bubbles.push({
      id: S.nextId++, deg, r, x, baseX: x, y: playBottom + r * 1.1,
      speed: base * (0.9 + Math.random() * 0.2) * (1 + 0.2 * progress()),
      phase: Math.random() * 6.28, wobAmp: 4 + Math.random() * 6, wobFreq: 0.7 + Math.random() * 0.7,
      shake: 0, bounce: 0,
    });
  };

  const targetsVisible = () => S.bubbles.some((b) => b.y > H * 0.3 && correctNow(b.deg));

  const updateSpawning = (dt) => {
    const max = level ? level.bubbles : 6;
    const every = (level ? level.rise : 14) / max;
    if (S.done) return;
    if (!ambient && hasActiveQuestion() && !targetsVisible() && S.time - S.lastForced > 0.7 && S.bubbles.length < max + 2) {
      S.lastForced = S.time;
      spawn(pickSpawnNote({ pool, isTarget: correctNow, needTarget: true, rng }));
      return;
    }
    S.spawnTimer -= dt;
    if (S.spawnTimer <= 0 && S.bubbles.length < max) {
      S.spawnTimer = every * (0.75 + Math.random() * 0.5);
      const isT = ambient || !hasActiveQuestion() ? () => false : correctNow;
      spawn(pickSpawnNote({ pool, isTarget: isT, needTarget: false, targetChance: 0.3, rng }));
    }
  };

  // ---------- Effects ----------
  const burst = (b) => {
    const color = noteColor(b.deg);
    S.fx.push({ kind: 'ring', x: b.x, y: b.y, r: b.r, color, t: 0 });
    S.fx.push({ kind: 'flash', x: b.x, y: b.y, r: b.r, color, t: 0 });
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + Math.random() * 0.3;
      const sp = 220 + Math.random() * 260;
      S.fx.push({
        kind: 'spark', x: b.x + Math.cos(a) * b.r * 0.6, y: b.y + Math.sin(a) * b.r * 0.6,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        color: i % 4 === 0 ? '#ffffff' : color, t: 0, life: 0.35 + Math.random() * 0.25,
      });
    }
  };

  const floater = (x, y, text, color = '#ffffff', size = 20) =>
    S.floaters.push({ x, y, text, color, size, t: 0 });

  // ---------- Input ----------
  const replay = () => {
    if (!audio || S.time - S.lastReplay < 0.4) return;
    S.lastReplay = S.time;
    const t = audio.now() + 0.01;
    if (mode === 'chord' && S.activeChord) audio.strum(t, voice(tonic, chordPcs(S.activeChord), 64));
    else if (S.target !== null) audio.lead(t, tonic + S.target, { gain: 0.55 });
    else return;
    sing();
  };

  const popBubble = (b) => {
    const now = audio.now() + 0.005;
    audio.lead(now, tonic + b.deg, { gain: 0.5 });
    audio.pop(now);
    S.bubbles = S.bubbles.filter((x) => x !== b);
    burst(b);
    S.streak++;
    S.bestStreak = Math.max(S.bestStreak, S.streak);
    const pts = pointsFor({ streak: S.streak, reactionSec: S.time - S.since });
    S.score += pts;
    const mult = multiplierFor(S.streak);
    floater(b.x, b.y - 10, mult > 1 ? `+${pts}  x${mult}` : `+${pts}`, '#ffffff', 20);
    const msg = streakMessage(S.streak);
    if (msg) { banner(msg, noteColor(b.deg), 1.2); audio.sparkle(now + 0.1); S.flash = 0.25; }
    S.caught.push({ deg: b.deg, chord: mode === 'chord' ? S.activeChord : S.chord });
    S.since = S.time;
    S.misses = 0;
    S.hint = false;
    if (mode === 'target') { S.target = null; S.lastForced = -1; }
    hud();
    if (S.caught.length >= goal) finish();
  };

  const wrongBubble = (b) => {
    if (b.shake > 0) return;
    b.shake = 0.45;
    audio.glitch(audio.now() + 0.005, tonic + b.deg);
    S.mistakes++;
    S.streak = 0;
    S.misses++;
    if (S.misses >= 2) S.hint = true;
    if (mode === 'target') {
      const t = S.target;
      // Hear yours, then hear the right one again: a direct comparison.
      later(650, () => { if (S.target === t && !S.done && !S.paused) { audio.lead(audio.now() + 0.01, tonic + t, { gain: 0.5 }); sing(); } });
    }
    hud();
  };

  const exploreBubble = (b) => {
    if (b.bounce > 0) return;
    b.bounce = 0.3;
    audio.lead(audio.now() + 0.005, tonic + b.deg, { gain: 0.3, dur: 0.6 });
  };

  const onPointer = (e) => {
    if (ambient || S.paused || S.done || !audio) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (Math.hypot(x - beacon.x, y - beacon.y) < beacon.r * 2) { replay(); return; }
    const hit = S.bubbles
      .filter((b) => b.y < playBottom + b.r * 0.4)
      .map((b) => ({ b, d: Math.hypot(b.x - x, b.y - y) }))
      .filter(({ b, d }) => d < b.r * 1.15 + 8)
      .sort((a, c) => a.d - c.d)[0];
    if (!hit) return;
    const { b } = hit;
    if (!hasActiveQuestion()) exploreBubble(b);
    else if (correctNow(b.deg)) popBubble(b);
    else wrongBubble(b);
  };
  canvas.addEventListener('pointerdown', onPointer);

  // ---------- Finish ----------
  const finish = () => {
    S.done = true;
    if (seq) seq.stop();
    const t0 = audio.now() + 0.25;
    audio.fanfare(t0, tonic);
    const rest = [...S.bubbles];
    rest.forEach((b, i) => later(300 + i * 90, () => {
      S.bubbles = S.bubbles.filter((x) => x !== b);
      burst(b);
    }));
    later(800, () => { S.flash = 0.4; });
    banner('CLEAR!', '#ff2bd6', 2.4);
    later(2600, () => onComplete({
      stars: starsFor({ mistakes: S.mistakes, goal }), score: S.score, mistakes: S.mistakes,
      bestStreak: S.bestStreak, caught: S.caught, tonic,
    }));
  };

  // ---------- Update ----------
  const update = (dt) => {
    S.time += dt;
    updateSpawning(dt);
    S.bubbles.forEach((b) => {
      b.y -= b.speed * dt;
      b.x = b.baseX + Math.sin(S.time * b.wobFreq + b.phase) * b.wobAmp;
      b.shake = Math.max(0, b.shake - dt);
      b.bounce = Math.max(0, b.bounce - dt);
    });
    S.bubbles = S.bubbles.filter((b) => b.y > -b.r * 1.5);
    S.fx.forEach((p) => {
      p.t += dt;
      if (p.kind === 'spark') { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.9; p.vy *= 0.9; }
    });
    S.fx = S.fx.filter((p) => (p.kind === 'spark' ? p.t < p.life : p.t < 0.4));
    S.waves.forEach((w) => { w.t += dt; });
    S.waves = S.waves.filter((w) => w.t < 1.1);
    S.floaters.forEach((f) => { f.t += dt; f.y -= 45 * dt; });
    S.floaters = S.floaters.filter((f) => f.t < 0.9);
    if (S.banner) { S.banner.t += dt; if (S.banner.t > S.banner.dur) S.banner = null; }
    S.singT = Math.max(0, S.singT - dt);
    S.flash = Math.max(0, S.flash - dt);
    if (theme.decor === 'warp') {
      decor.stars.forEach((s) => {
        s.d += s.d * 0.9 * s.v * dt + 8 * dt;
        if (s.d > Math.max(W, H)) { s.d = 5 + Math.random() * 40; s.a = Math.random() * 6.28; }
      });
    } else if (theme.decor === 'deep') {
      decor.stars.forEach((s) => { s.y -= (6 + s.s * 10) * dt; if (s.y < -5) { s.y = playBottom; s.x = Math.random() * W; } });
    }
  };

  // ---------- Drawing ----------
  const drawSky = () => {
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, W, playBottom + 2);
    const { stars, buildings } = decor;

    if (theme.decor === 'warp') {
      const cx = W / 2, cy = playBottom * 0.45;
      ctx.lineCap = 'round';
      stars.forEach((s) => {
        const x1 = cx + Math.cos(s.a) * s.d, y1 = cy + Math.sin(s.a) * s.d;
        const len = 2 + s.d * 0.06 * s.v;
        const x0 = cx + Math.cos(s.a) * (s.d - len), y0 = cy + Math.sin(s.a) * (s.d - len);
        ctx.strokeStyle = `rgba(210,200,255,${clamp(s.d / 300, 0.1, 0.9)})`;
        ctx.lineWidth = 0.6 + s.s;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      });
      const neb = ctx.createRadialGradient(W * 0.25, playBottom * 0.3, 0, W * 0.25, playBottom * 0.3, W * 0.6);
      neb.addColorStop(0, 'rgba(155,77,255,0.22)');
      neb.addColorStop(1, 'rgba(155,77,255,0)');
      ctx.fillStyle = neb;
      ctx.fillRect(0, 0, W, playBottom);
    } else if (theme.decor === 'deep') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      [0.15, 0.45, 0.75].forEach((f, i) => {
        const x = W * f + Math.sin(S.time * 0.3 + i) * 30;
        const g = ctx.createLinearGradient(x, 0, x + 120, playBottom);
        g.addColorStop(0, 'rgba(0,229,255,0.10)');
        g.addColorStop(1, 'rgba(0,229,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.moveTo(x - 20, 0); ctx.lineTo(x + 40, 0); ctx.lineTo(x + 180, playBottom); ctx.lineTo(x + 60, playBottom); ctx.fill();
      });
      stars.forEach((s) => {
        ctx.fillStyle = `rgba(120,255,240,${0.25 + 0.5 * Math.abs(Math.sin(S.time + s.p))})`;
        ctx.beginPath(); ctx.arc(s.x + Math.sin(S.time + s.p) * 4, s.y, 0.8 + s.s * 1.4, 0, 6.28); ctx.fill();
      });
      ctx.restore();
    } else {
      stars.forEach((s) => {
        ctx.fillStyle = `rgba(255,255,255,${0.2 + 0.6 * Math.abs(Math.sin(S.time * (0.4 + s.s) + s.p))})`;
        ctx.fillRect(s.x, s.y * 0.8, s.s * 1.6, s.s * 1.6);
      });
    }

    if (theme.decor === 'sun') {
      const r = Math.min(W * 0.34, 150);
      const cx = W / 2, cy = playBottom - r * 0.35;
      const glow = ctx.createRadialGradient(cx, cy, r * 0.8, cx, cy, r * 1.9);
      glow.addColorStop(0, 'rgba(255,60,140,0.35)');
      glow.addColorStop(1, 'rgba(255,60,140,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, playBottom);
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.28); ctx.clip();
      const g = ctx.createLinearGradient(0, cy - r, 0, cy + r);
      g.addColorStop(0, '#ffe66d');
      g.addColorStop(0.55, '#ff7a3c');
      g.addColorStop(1, '#ff2d95');
      ctx.fillStyle = g;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      // retro stripes cut through the lower half, drifting down
      ctx.fillStyle = theme.sky[1];
      for (let i = 0; i < 7; i++) {
        const k = (i + (S.time * 0.4) % 1) / 7;
        const y = cy + r * 0.05 + k * r;
        ctx.fillRect(cx - r, y, r * 2, 1 + k * 9);
      }
      ctx.restore();
    }

    if (theme.decor === 'city') {
      const base = playBottom + 1;
      buildings.forEach((b) => {
        ctx.fillStyle = '#12052a';
        ctx.fillRect(b.x, base - b.h, b.w, b.h);
        ctx.fillStyle = 'rgba(255,43,214,0.35)';
        ctx.fillRect(b.x, base - b.h, b.w, 1.5);
        b.windows.forEach(([wx, wy, c, p]) => {
          ctx.fillStyle = rgba(c, 0.35 + 0.45 * (Math.sin(S.time * 0.7 + p) > -0.6 ? 1 : 0));
          ctx.fillRect(b.x + wx, base - b.h + wy, 4, 5);
        });
      });
    }
  };

  const drawFloor = () => {
    const hz = playBottom;
    ctx.fillStyle = floorGrad;
    ctx.fillRect(0, hz, W, H - hz);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, hz, W, H - hz); ctx.clip();
    ctx.globalCompositeOperation = 'lighter';
    // horizontal lines rushing toward the viewer
    const N = 9;
    const off = (S.time * 0.9) % 1;
    for (let i = 0; i < N; i++) {
      const z = (i + off) / N;
      const y = hz + (H - hz) * z * z;
      ctx.strokeStyle = rgba(theme.grid, 0.15 + 0.6 * z);
      ctx.lineWidth = 0.6 + z * 1.6;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    // vertical lines converging on the horizon
    const cx = W / 2;
    for (let k = -12; k <= 12; k++) {
      const xb = cx + k * W * 0.16;
      const xt = cx + k * W * 0.022;
      ctx.strokeStyle = rgba(theme.grid, 0.4);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(xt, hz); ctx.lineTo(xb, H); ctx.stroke();
    }
    ctx.restore();
    // horizon glow
    const g = ctx.createLinearGradient(0, hz - 14, 0, hz + 14);
    g.addColorStop(0, rgba(theme.grid, 0));
    g.addColorStop(0.5, rgba(theme.grid, 0.75));
    g.addColorStop(1, rgba(theme.grid, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, hz - 14, W, 28);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, hz - 0.75, W, 1.5);
  };

  const drawBeacon = () => {
    const { x, y, r } = beacon;
    const k = S.singT / 0.8;
    // sound waves
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    S.waves.forEach((w) => {
      if (w.t < 0) return;
      const p = w.t / 1.1;
      ctx.strokeStyle = rgba(NEUTRAL, 0.7 * (1 - p));
      ctx.lineWidth = 3 * (1 - p) + 0.5;
      ctx.beginPath(); ctx.arc(x, y, r + p * r * 4, 0, 6.28); ctx.stroke();
    });
    const halo = ctx.createRadialGradient(x, y, r * 0.5, x, y, r * 2.2);
    halo.addColorStop(0, rgba(NEUTRAL, 0.25 + 0.35 * k));
    halo.addColorStop(1, rgba(NEUTRAL, 0));
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(x, y, r * 2.2, 0, 6.28); ctx.fill();
    ctx.restore();
    // body
    ctx.fillStyle = '#0b0620';
    ctx.beginPath(); ctx.arc(x, y, r, 0, 6.28); ctx.fill();
    ctx.strokeStyle = NEUTRAL;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.strokeStyle = rgba(NEUTRAL, 0.35);
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(x, y, r - 5 + Math.sin(S.time * 3) * 1.5, 0, 6.28); ctx.stroke();
    // speaker icon
    const s = r * 0.42 * (1 + 0.12 * k);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(x - s * 1.05, y - s * 0.38);
    ctx.lineTo(x - s * 0.5, y - s * 0.38);
    ctx.lineTo(x + s * 0.15, y - s * 0.95);
    ctx.lineTo(x + s * 0.15, y + s * 0.95);
    ctx.lineTo(x - s * 0.5, y + s * 0.38);
    ctx.lineTo(x - s * 1.05, y + s * 0.38);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    [0.55, 0.95].forEach((rr, i) => {
      ctx.globalAlpha = i === 0 || k > 0 ? 1 : 0.45;
      ctx.beginPath(); ctx.arc(x + s * 0.2, y, s * rr, -0.8, 0.8); ctx.stroke();
    });
    ctx.globalAlpha = 1;
  };

  const drawHelp = () => {
    if (ambient || !hasActiveQuestion() || S.done) return;
    const waiting = S.time - S.since;
    const a = clamp((waiting - (showHelp ? 2.5 : 7)) * 2, 0, 1);
    if (a <= 0) return;
    ctx.globalAlpha = a;
    const x = beacon.x + beacon.r + 18;
    const y = beacon.y;
    const text = mode === 'chord' ? 'TAP TO HEAR THE CHORD' : 'TAP TO HEAR IT AGAIN';
    ctx.font = `700 12px ${FONT}`;
    const w = ctx.measureText(text).width + 24;
    ctx.fillStyle = 'rgba(8,4,24,0.85)';
    roundRect(x, y - 14, w, 28, 14);
    ctx.fill();
    ctx.strokeStyle = rgba(NEUTRAL, 0.7);
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = NEUTRAL;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 12, y + 1);
    ctx.globalAlpha = 1;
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

  // Orbs are pre-rendered once per note+size, then blitted: blur is expensive on phones.
  const orbSprite = (deg, r) => {
    const key = `${deg}|${r.toFixed(1)}`;
    if (sprites.has(key)) return sprites.get(key);
    const color = noteColor(deg);
    const size = Math.ceil(r * 3.2);
    const c = document.createElement('canvas');
    c.width = c.height = Math.ceil(size * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    g.translate(size / 2, size / 2);

    const glow = g.createRadialGradient(0, 0, r * 0.7, 0, 0, size / 2);
    glow.addColorStop(0, rgba(color, 0.5));
    glow.addColorStop(1, rgba(color, 0));
    g.fillStyle = glow;
    g.beginPath(); g.arc(0, 0, size / 2, 0, 6.28); g.fill();

    const body = g.createRadialGradient(0, -r * 0.2, r * 0.1, 0, 0, r);
    body.addColorStop(0, 'rgba(18,8,40,0.92)');
    body.addColorStop(0.72, 'rgba(18,8,40,0.88)');
    body.addColorStop(1, rgba(color, 0.65));
    g.fillStyle = body;
    g.beginPath(); g.arc(0, 0, r, 0, 6.28); g.fill();

    g.shadowColor = color;
    g.shadowBlur = 14;
    g.strokeStyle = color;
    g.lineWidth = 3.5;
    g.beginPath(); g.arc(0, 0, r - 1.5, 0, 6.28); g.stroke();
    g.shadowBlur = 0;

    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.lineWidth = 1.2;
    g.beginPath(); g.arc(0, 0, r - 1.5, 0, 6.28); g.stroke();

    if (!isDiatonic(deg)) {
      g.setLineDash([4, 4]);
      g.strokeStyle = rgba(color, 0.9);
      g.lineWidth = 2;
      g.beginPath(); g.arc(0, 0, r * 0.78, 0, 6.28); g.stroke();
      g.setLineDash([]);
    }

    g.strokeStyle = 'rgba(255,255,255,0.45)';
    g.lineWidth = 2;
    g.lineCap = 'round';
    g.beginPath(); g.arc(0, 0, r - 7, Math.PI * 1.1, Math.PI * 1.4); g.stroke();

    const { text, octave } = noteLabel(deg, labelMode);
    const label = text.toUpperCase();
    g.font = `italic 800 ${r * (label.length > 2 ? 0.5 : 0.6)}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowColor = color;
    g.shadowBlur = 10;
    g.fillStyle = '#ffffff';
    g.fillText(label, 0, r * 0.04);
    g.shadowBlur = 0;

    // octave chevrons: ^ for high, v for low
    if (octave !== 0) {
      const dir = octave > 0 ? -1 : 1;
      const cy = dir * r * 0.58;
      g.strokeStyle = color;
      g.lineWidth = 2.5;
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(-r * 0.16, cy - dir * r * 0.07);
      g.lineTo(0, cy + dir * r * 0.07);
      g.lineTo(r * 0.16, cy - dir * r * 0.07);
      g.stroke();
    }
    const sprite = { c, size };
    sprites.set(key, sprite);
    return sprite;
  };

  const drawBubble = (b) => {
    const { c, size } = orbSprite(b.deg, b.r);
    const sc = b.bounce > 0 ? 1 + Math.sin((b.bounce / 0.3) * Math.PI) * 0.14 : 1;
    const s = size * sc;
    const x0 = b.x - s / 2;
    const y0 = b.y - s / 2;

    if (S.hint && hasActiveQuestion() && correctNow(b.deg)) {
      const pulse = 0.5 + 0.5 * Math.sin(S.time * 9);
      ctx.strokeStyle = `rgba(255,255,255,${0.4 + 0.6 * pulse})`;
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 6]);
      ctx.lineDashOffset = -S.time * 40;
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r * 1.28, 0, 6.28); ctx.stroke();
      ctx.setLineDash([]);
    }

    if (b.shake > 0) {
      // glitch: sliced and offset, with a red ghost
      const k = b.shake / 0.45;
      const slices = 5;
      const sh = s / slices;
      const src = c.width / slices;
      ctx.globalAlpha = 0.55;
      ctx.drawImage(c, x0 - 6 * k, y0, s, s);
      ctx.globalAlpha = 1;
      for (let i = 0; i < slices; i++) {
        const dx = (Math.random() - 0.5) * 22 * k;
        ctx.drawImage(c, 0, i * src, c.width, src, x0 + dx, y0 + i * sh, s, sh);
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = `rgba(255,30,60,${0.35 * k})`;
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, 6.28); ctx.fill();
      ctx.restore();
    } else {
      ctx.drawImage(c, x0, y0, s, s);
    }
  };

  const drawFx = () => {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    S.fx.forEach((p) => {
      if (p.kind === 'ring') {
        const k = p.t / 0.4;
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 8 * (1 - k) + 1;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (1 + 1.4 * k), 0, 6.28); ctx.stroke();
      } else if (p.kind === 'flash') {
        const k = p.t / 0.4;
        ctx.globalAlpha = (1 - k) * 0.8;
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 1.6);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.3, p.color);
        g.addColorStop(1, rgba(p.color, 0));
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 1.6, 0, 6.28); ctx.fill();
      } else {
        ctx.globalAlpha = clamp(1 - p.t / p.life, 0, 1);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.05, p.y - p.vy * 0.05); ctx.stroke();
      }
    });
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    S.floaters.forEach((f) => {
      ctx.globalAlpha = clamp(1.6 - f.t * 1.8, 0, 1);
      ctx.font = `italic 800 ${f.size}px ${FONT}`;
      ctx.fillStyle = f.color;
      ctx.shadowColor = '#ff2bd6';
      ctx.shadowBlur = 8;
      ctx.fillText(f.text, f.x, f.y);
      ctx.shadowBlur = 0;
    });
    ctx.globalAlpha = 1;
  };

  const drawBanner = () => {
    const B = S.banner;
    if (!B) return;
    const k = B.t / B.dur;
    const zoom = B.t < 0.18 ? 1.6 - 0.6 * (B.t / 0.18) : 1;
    ctx.save();
    ctx.globalAlpha = k > 0.75 ? (1 - k) / 0.25 : 1;
    ctx.translate(W / 2, H * 0.3);
    ctx.scale(zoom, zoom);
    ctx.transform(1, 0, -0.12, 1, 0, 0);
    const size = Math.min(52, W * 0.12);
    ctx.font = `italic 900 ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = B.color;
    ctx.shadowBlur = 24;
    ctx.lineWidth = 3;
    ctx.strokeStyle = B.color;
    ctx.strokeText(B.text, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(B.text, 0, 0);
    // speed lines
    ctx.shadowBlur = 0;
    ctx.fillStyle = rgba(B.color, 0.8);
    const tw = ctx.measureText(B.text).width;
    ctx.fillRect(-tw / 2 - 40, size * 0.55, 30, 3);
    ctx.fillRect(tw / 2 + 10, -size * 0.55, 30, 3);
    ctx.restore();
  };

  const drawFlash = () => {
    if (S.flash <= 0) return;
    ctx.fillStyle = `rgba(255,255,255,${S.flash * 0.35})`;
    ctx.fillRect(0, 0, W, H);
  };

  const draw = () => {
    drawSky();
    S.bubbles.forEach(drawBubble);
    drawFloor();
    drawBeacon();
    drawFx();
    drawHelp();
    drawBanner();
    drawFlash();
  };

  // ---------- Loop ----------
  let raf = 0;
  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!S.paused) update(dt);
    draw();
    raf = requestAnimationFrame(frame);
  };

  const onResize = () => layout();
  window.addEventListener('resize', onResize);
  layout();
  if (ambient) {
    // Fill the sky so the title screen is lively straight away.
    for (let i = 0; i < 6; i++) { spawn(AMBIENT_POOL[i % AMBIENT_POOL.length]); S.bubbles[i].y = playBottom * (0.15 + i * 0.15); }
  }
  raf = requestAnimationFrame(frame);
  if (seq) seq.start();
  hud();

  return {
    pause() { if (S.paused || S.done) return; S.paused = true; if (seq) seq.stop(); },
    resume() { if (!S.paused) return; S.paused = false; last = performance.now(); if (seq) seq.start(); },
    get paused() { return S.paused; },
    get done() { return S.done; },
    destroy() {
      cancelAnimationFrame(raf);
      if (seq) seq.stop();
      timeouts.forEach(clearTimeout);
      timeouts.clear();
      window.removeEventListener('resize', onResize);
      canvas.removeEventListener('pointerdown', onPointer);
    },
  };
}
