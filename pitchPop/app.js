// App shell: screens, saving, settings, and wiring the game to the UI.

import {
  LEVELS, WORLDS, COLORS, noteLabel, noteColor, isDiatonic, chooseTonic,
  chordPcs, chordHas, instructionFor, isUnlocked, mulberry32,
} from './music.js';
import { createAudio, createSequencer, voice } from './audio.js';
import { createGame } from './game.js';

const $ = (id) => document.getElementById(id);
const canvas = $('stage');

// ---------------- Save data ----------------

const SAVE_KEY = 'pitchpop.v1';
const DEFAULT_SETTINGS = { labels: 'solfa', music: 0.7 };

const loadSave = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVE_KEY) || '{}');
    return { progress: raw.progress || {}, settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) } };
  } catch (_) {
    return { progress: {}, settings: { ...DEFAULT_SETTINGS } };
  }
};
let save = loadSave();
const persist = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (_) { /* private mode */ } };

const recordResult = (index, { stars, score }) => {
  const prev = save.progress[index] || { stars: 0, best: 0 };
  const isBest = score > prev.best;
  save = {
    ...save,
    progress: { ...save.progress, [index]: { stars: Math.max(prev.stars, stars), best: Math.max(prev.best, score) } },
  };
  persist();
  return { isBest, best: Math.max(prev.best, score) };
};

// ---------------- Audio (created on first touch, as iOS requires) ----------------

let audio = null;
const ensureAudio = () => {
  if (!audio) {
    audio = createAudio();
    audio.setMusicVolume(save.settings.music);
  }
  audio.unlock();
  return audio;
};
['pointerdown', 'touchend', 'click'].forEach((ev) =>
  document.addEventListener(ev, () => ensureAudio(), { capture: true, passive: true }));

// ---------------- Screen + scene management ----------------

let scene = null;
let current = 0;
let tonic = 60;
let lastResult = null;
let stopSong = () => {};
let uiTimers = [];

const clearUiTimers = () => { uiTimers.forEach(clearTimeout); uiTimers = []; };
const uiLater = (ms, fn) => uiTimers.push(setTimeout(fn, ms));

const setScene = (make) => {
  if (scene) scene.destroy();
  scene = make();
};
const ambient = (world) => setScene(() => createGame({ canvas, ambient: true, world, settings: save.settings }));

const SCREENS = ['title', 'levels', 'intro', 'pause', 'results', 'settings'];
const show = (name) => {
  SCREENS.forEach((s) => $(s).classList.toggle('hidden', s !== name));
  $('hud').classList.toggle('hidden', !(name === 'play' || name === 'pause'));
};

const go = (where) => {
  clearUiTimers();
  stopSong();
  if (where === 'title') { ambient(0); show('title'); }
  else if (where === 'levels') { renderLevels(); ambient(LEVELS[current].world); show('levels'); }
  else if (where === 'settings') { renderSettings(); show('settings'); }
};
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

// ---------------- Title ----------------

$('playBtn').addEventListener('click', () => go('levels'));
$('settingsBtn').addEventListener('click', () => go('settings'));

// ---------------- Level map ----------------

const DIA = [0, 2, 4, 5, 7, 9, 11];
const starText = (n) => [0, 1, 2].map((i) => `<span class="${i < n ? 'on' : ''}">&#9733;</span>`).join('');

function renderLevels() {
  const total = Object.values(save.progress).reduce((n, p) => n + (p.stars || 0), 0);
  $('totalStars').innerHTML = `&#9733; ${total} / ${LEVELS.length * 3}`;
  $('levelList').innerHTML = WORLDS.map((name, w) => {
    const tiles = LEVELS.map((L, i) => ({ L, i })).filter(({ L }) => L.world === w).map(({ L, i }) => {
      const open = isUnlocked(save.progress, i);
      const stars = save.progress[i]?.stars || 0;
      const badge = !open ? 'LOCKED' : L.mode === 'chord' ? 'CHORD' : '';
      return `<button class="tile ${open ? '' : 'locked'}" data-level="${i}" style="--c:${COLORS[DIA[i % 7]]}"
        aria-label="Level ${i + 1}: ${L.title}${open ? '' : ' (locked)'}">
        <span class="badge">${badge}</span>${i + 1}<span class="tstars">${starText(stars)}</span></button>`;
    }).join('');
    return `<div class="world"><h3>${name}</h3><div class="tiles">${tiles}</div></div>`;
  }).join('');
  $('levelList').querySelectorAll('.tile').forEach((t) => t.addEventListener('click', () => {
    const i = Number(t.dataset.level);
    if (isUnlocked(save.progress, i)) openIntro(i);
  }));
}

// ---------------- Intro ----------------

const chipHtml = (deg, extra = '') => {
  const { text, octave } = noteLabel(deg, save.settings.labels);
  const cls = ['chip', isDiatonic(deg) ? '' : 'chroma', octave > 0 ? 'hi' : '', octave < 0 ? 'lo' : '', extra].join(' ');
  return `<button class="${cls}" data-deg="${deg}" style="--c:${noteColor(deg)}">${text}</button>`;
};

const introChips = () => [...$('introNotes').querySelectorAll('.chip')];

function openIntro(i) {
  clearUiTimers();
  stopSong();
  current = i;
  tonic = chooseTonic(Math.random);
  const L = LEVELS[i];
  ambient(L.world);
  $('introWorld').textContent = `${WORLDS[L.world]} - Level ${i + 1}`;
  $('introTitle').textContent = L.title;
  $('introText').textContent = instructionFor(L);
  $('introNotes').innerHTML = [...L.pool].sort((a, b) => a - b).map((d) => chipHtml(d)).join('');
  introChips().forEach((c) => c.addEventListener('click', () => {
    const a = ensureAudio();
    a.lead(a.now() + 0.01, tonic + Number(c.dataset.deg), { gain: 0.5 });
    flash(c);
  }));
  show('intro');
}

const flash = (el, ms = 380) => { el.classList.add('lit'); uiLater(ms, () => el.classList.remove('lit')); };

function meetNotes() {
  const a = ensureAudio();
  clearUiTimers();
  const L = LEVELS[current];
  const chips = introChips();
  const t0 = a.now() + 0.1;
  const at = (t, fn) => uiLater((t - a.now()) * 1000, fn);
  if (L.mode === 'chord') {
    const chords = [...new Set(L.prog)];
    chords.forEach((c, k) => {
      const t = t0 + k * 2;
      a.pad(t, voice(tonic, chordPcs(c), 53), 1.9);
      a.strum(t, voice(tonic, chordPcs(c), 64));
      at(t, () => chips.forEach((ch) => {
        const fits = chordHas(c, Number(ch.dataset.deg));
        ch.classList.toggle('dim', !fits);
        ch.classList.toggle('lit', fits);
      }));
    });
    at(t0 + chords.length * 2, () => chips.forEach((ch) => ch.classList.remove('dim', 'lit')));
  } else {
    a.pad(t0, voice(tonic, chordPcs('I'), 53), 0.5 + chips.length * 0.45);
    chips.forEach((ch, k) => {
      const t = t0 + 0.35 + k * 0.45;
      a.lead(t, tonic + Number(ch.dataset.deg), { gain: 0.5 });
      at(t, () => flash(ch, 400));
    });
  }
}
$('meetBtn').addEventListener('click', meetNotes);
$('goBtn').addEventListener('click', () => startLevel());

// ---------------- Play ----------------

function buildProgress(goal) {
  $('progress').innerHTML = Array.from({ length: goal }, () => '<i></i>').join('');
  $('score').textContent = '0';
}

function onHud({ score, caught }) {
  $('score').textContent = score.toLocaleString();
  [...$('progress').children].forEach((dot, k) => {
    const got = k < caught.length;
    dot.classList.toggle('got', got);
    dot.style.setProperty('--c', got ? noteColor(caught[k]) : '');
  });
}

function startLevel() {
  clearUiTimers();
  stopSong();
  const a = ensureAudio();
  const L = LEVELS[current];
  buildProgress(L.goal);
  setScene(() => createGame({
    canvas, audio: a, level: L, tonic, settings: save.settings,
    rng: mulberry32((Math.random() * 2 ** 32) >>> 0),
    showHelp: current <= 1, onHud, onComplete: showResults,
  }));
  show('play');
}

$('pauseBtn').addEventListener('click', () => {
  if (!scene || scene.done) return;
  scene.pause();
  show('pause');
});
$('resumeBtn').addEventListener('click', () => { show('play'); scene.resume(); });
$('restartBtn').addEventListener('click', () => { tonic = chooseTonic(Math.random); startLevel(); });
$('quitBtn').addEventListener('click', () => go('levels'));

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopSong();
    if (scene && !scene.done && !$('hud').classList.contains('hidden') && !scene.paused) {
      scene.pause();
      show('pause');
    }
    if (audio) audio.ctx.suspend();
  } else if (audio) {
    audio.ctx.resume();
  }
});

// ---------------- Results ----------------

const TITLES = { 1: 'CLEARED', 2: 'SHARP EARS', 3: 'FLAWLESS' };

function showResults(result) {
  lastResult = result;
  const { isBest, best } = recordResult(current, result);
  $('resultTitle').textContent = TITLES[result.stars];
  [...$('resultStars').children].forEach((s, i) => s.classList.toggle('on', i < result.stars));
  $('resultScore').textContent = result.score.toLocaleString();
  $('resultBest').textContent = isBest ? 'NEW HIGH SCORE' : `BEST ${best.toLocaleString()}`;
  $('songNotes').innerHTML = result.caught.map((c) => chipHtml(c.deg)).join('');
  const last = current >= LEVELS.length - 1;
  $('nextBtn').textContent = last ? 'Levels' : 'Next';
  show('results');
  uiLater(900, playSong);
}

function playSong() {
  stopSong();
  if (!lastResult || !audio) return;
  const notes = lastResult.caught;
  const chips = [...$('songNotes').children];
  const L = LEVELS[current];
  const seq = createSequencer(audio, {
    tempo: L.tempo + 8,
    tonic: lastResult.tonic,
    onSlot: (s, t) => {
      if (s < notes.length) {
        uiLater((t - audio.now()) * 1000, () => chips[s] && flash(chips[s], 500));
        return { chord: notes[s].chord, call: notes[s].deg, callGain: 0.5 };
      }
      if (s === notes.length) return { chord: 'I', call: 0, strum: true, drums: false, callGain: 0.4 };
      return null;
    },
  });
  seq.start();
  $('songBtn').disabled = true;
  const done = () => { seq.stop(); $('songBtn').disabled = false; stopSong = () => {}; };
  stopSong = done;
  uiLater((notes.length + 2) * seq.slotDur * 1000, done);
}
$('songBtn').addEventListener('click', playSong);
$('againBtn').addEventListener('click', () => { stopSong(); openIntro(current); });
$('nextBtn').addEventListener('click', () => {
  stopSong();
  if (current < LEVELS.length - 1) openIntro(current + 1);
  else go('levels');
});

// ---------------- Settings ----------------

function renderSettings() {
  document.querySelectorAll('#labelToggle button').forEach((b) =>
    b.classList.toggle('on', b.dataset.labels === save.settings.labels));
  $('musicVol').value = save.settings.music;
}
document.querySelectorAll('#labelToggle button').forEach((b) => b.addEventListener('click', () => {
  save = { ...save, settings: { ...save.settings, labels: b.dataset.labels } };
  persist();
  renderSettings();
}));
$('musicVol').addEventListener('input', (e) => {
  save = { ...save, settings: { ...save.settings, music: Number(e.target.value) } };
  persist();
  if (audio) audio.setMusicVolume(save.settings.music);
});
$('resetBtn').addEventListener('click', () => {
  if (!confirm('Reset all stars and scores?')) return;
  save = { ...save, progress: {} };
  persist();
});

// ---------------- Boot ----------------

go('title');

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
