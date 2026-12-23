// App shell: screens, saving, settings, and wiring the game to the UI.

import {
  LEVELS, ENDLESS, WORLDS, COLORS, noteLabel, noteColor, isDiatonic, chooseTonic,
  chordPcs, chordAtBeat, isUnlocked, mulberry32, appVersionText,
} from './music.js';
import { createAudio, createSequencer, voice } from './audio.js';
import { createGame } from './game.js';
import { wordPath } from './sprites.js';

const $ = (id) => document.getElementById(id);
const canvas = $('stage');

// ---------------- Save data ----------------

const SAVE_KEY = 'pitchinvaders.v1';
const OLD_SAVE_KEY = 'earvaders.v1'; // the game's first name
const DEFAULT_SETTINGS = { labels: 'solfa', music: 0.7 };

const loadSave = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVE_KEY) || localStorage.getItem(OLD_SAVE_KEY) || '{}');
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
let current = 0; // index into LEVELS, or 'endless'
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
const levelOf = (i) => (i === 'endless' ? ENDLESS : LEVELS[i]);
const isEndless = () => current === 'endless';
const ambient = (world, fleet = false) => setScene(() => createGame({ canvas, ambient: true, world, fleet, settings: save.settings }));

const SCREENS = ['title', 'levels', 'intro', 'pause', 'results', 'settings'];
const show = (name) => {
  SCREENS.forEach((s) => $(s).classList.toggle('hidden', s !== name));
  $('hud').classList.toggle('hidden', !(name === 'play' || name === 'pause'));
};

const go = (where) => {
  clearUiTimers();
  stopSong();
  if (where === 'title') { ambient(0, true); show('title'); }
  else if (where === 'levels') { renderLevels(); ambient(levelOf(current).world); show('levels'); }
  else if (where === 'settings') { renderSettings(); ambient(0); show('settings'); }
};
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

// ---------------- Title ----------------

const [pitch, invaders] = ['PITCH', 'INVADERS'].map(wordPath);
const pitchScale = 1.45;
const pitchH = pitch.h * pitchScale;
$('logo').innerHTML = `<svg viewBox="0 0 ${invaders.w} ${pitchH + 1.2 + invaders.h}" aria-hidden="true"><defs><linearGradient id="lg" x1="0" y1="0" x2="0" y2="1">
  <stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#9dffdf"/><stop offset=".55" stop-color="#39ffb0"/><stop offset="1" stop-color="#1f8bff"/>
</linearGradient></defs><path d="${pitch.d}" fill="#ff5fd2" transform="translate(${(invaders.w - pitch.w * pitchScale) / 2} 0) scale(${pitchScale})"/>
<path d="${invaders.d}" fill="url(#lg)" transform="translate(0 ${pitchH + 1.2})"/></svg>`;

$('playBtn').addEventListener('click', () => go('levels'));
$('endlessBtn').addEventListener('click', () => openIntro('endless'));
$('settingsBtn').addEventListener('click', () => go('settings'));

// ---------------- Level map ----------------

const DIA = [0, 2, 4, 5, 7, 9, 11];
const starText = (n) => [0, 1, 2].map((i) => `<span class="${i < n ? 'on' : ''}">&#9733;</span>`).join('');

function renderLevels() {
  const total = LEVELS.reduce((n, _, i) => n + (save.progress[i]?.stars || 0), 0);
  $('totalStars').innerHTML = `&#9733; ${total} / ${LEVELS.length * 3}`;
  $('levelList').innerHTML = WORLDS.map((name, w) => {
    const tiles = LEVELS.map((L, i) => ({ L, i })).filter(({ L }) => L.world === w).map(({ L, i }) => {
      const open = isUnlocked(save.progress, i);
      const stars = save.progress[i]?.stars || 0;
      const badge = !open ? 'LOCKED' : L.boss ? 'BOSS' : '';
      return `<button class="tile ${open ? '' : 'locked'} ${L.boss ? 'boss' : ''}" data-level="${i}" ${L.boss ? '' : `style="--c:${COLORS[DIA[i % 7]]}"`}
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
  const { text, octave } = noteLabel(deg, save.settings.labels, levelOf(current).home === 'i');
  const cls = ['chip', isDiatonic(deg) ? '' : 'chroma', octave > 0 ? 'hi' : '', octave < 0 ? 'lo' : '', extra].join(' ');
  return `<button class="${cls}" data-deg="${deg}" style="--c:${noteColor(deg)}">${text}</button>`;
};

const introChips = () => [...$('introNotes').querySelectorAll('.chip')];

function openIntro(i) {
  clearUiTimers();
  stopSong();
  current = i;
  tonic = chooseTonic(Math.random);
  const L = levelOf(i);
  ambient(L.world);
  $('introWorld').textContent = isEndless() ? 'How long can you last?' : `${WORLDS[L.world]} - Level ${i + 1}`;
  $('introTitle').textContent = L.title;
  $('introText').textContent = L.text;
  const longest = L.lens ? Math.max(...L.lens) : 0;
  $('introHow').innerHTML = i === 0 || isEndless()
    ? '<li><b>Listen</b> while the ships sing their tune.</li><li><b>Play it back</b> on the note pads, in order.</li><li><b>One wrong note</b> and you start the tune again, with the ships closer.</li>'
    : `<li>${L.boss ? 'Tune grows to' : 'Tunes up to'} <b>${longest} notes</b></li>`;
  $('introNotes').innerHTML = [...L.pool].sort((a, b) => a - b).map((d) => chipHtml(d)).join('');
  introChips().forEach((c) => c.addEventListener('click', () => {
    const a = ensureAudio();
    a.lead(a.now() + 0.01, tonic + Number(c.dataset.deg), { gain: 0.5, voice: L.world });
    flash(c);
  }));
  show('intro');
}

const flash = (el, ms = 380) => { el.classList.add('lit'); uiLater(ms, () => el.classList.remove('lit')); };

function meetNotes() {
  const a = ensureAudio();
  clearUiTimers();
  const L = levelOf(current);
  const chips = introChips();
  const t0 = a.now() + 0.1;
  a.pad(t0, voice(tonic, chordPcs(L.home), 53), 0.5 + chips.length * 0.45);
  chips.forEach((ch, k) => {
    const t = t0 + 0.35 + k * 0.45;
    a.lead(t, tonic + Number(ch.dataset.deg), { gain: 0.5, voice: L.world });
    uiLater((t - a.now()) * 1000, () => flash(ch, 400));
  });
}
$('meetBtn').addEventListener('click', meetNotes);
$('goBtn').addEventListener('click', () => startLevel());

// ---------------- Play ----------------

function onHud({ score, wave, waves, shields, endless }) {
  $('score').textContent = score.toLocaleString();
  $('progress').classList.toggle('hidden', endless);
  $('waveText').classList.toggle('hidden', !endless);
  if (endless) $('waveText').textContent = `WAVE ${wave + 1}`;
  else {
    if ($('progress').children.length !== waves) $('progress').innerHTML = '<i></i>'.repeat(waves);
    [...$('progress').children].forEach((dot, k) => {
      dot.classList.toggle('got', k < wave);
      dot.style.setProperty('--c', COLORS[DIA[k % 7]]);
    });
  }
  [...$('shields').children].forEach((pip, k) => pip.classList.toggle('on', k < shields));
}

function startLevel() {
  clearUiTimers();
  stopSong();
  const a = ensureAudio();
  const L = levelOf(current);
  setScene(() => createGame({
    canvas, audio: a, level: L, tonic, settings: save.settings,
    rng: mulberry32((Math.random() * 2 ** 32) >>> 0),
    onHud, onComplete: showResults,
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
$('quitBtn').addEventListener('click', () => go(isEndless() ? 'title' : 'levels'));

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopSong();
    if (scene && !scene.done && !$('hud').classList.contains('hidden') && !scene.paused) {
      scene.pause();
      show('pause');
    }
    if (audio) audio.ctx.suspend();
  } else if (audio) {
    audio.unlock(); // stays frozen if the game is paused
  }
});

// ---------------- Results ----------------

const TITLES = { 1: 'CLEARED', 2: 'SHARP EARS', 3: 'FLAWLESS' };

function showResults(result) {
  lastResult = result;
  const { lost } = result;
  const endless = isEndless();
  // A lost level earns no stars and no score; endless always ends in a loss.
  const { isBest, best } = lost && !endless
    ? { isBest: false, best: save.progress[current]?.best || 0 }
    : recordResult(current, result);
  $('resultTitle').textContent = endless ? `Wave ${result.wave + 1}` : lost ? 'Invaded!' : TITLES[result.stars];
  $('resultCard').classList.toggle('lost', !!lost && !endless);
  $('resultStars').classList.toggle('hidden', endless);
  [...$('resultStars').children].forEach((s, i) => s.classList.toggle('on', i < result.stars));
  $('resultScore').textContent = result.score.toLocaleString();
  $('resultBest').textContent = isBest ? 'NEW HIGH SCORE' : best ? `BEST ${best.toLocaleString()}` : '';
  $('songNotes').innerHTML = result.tunes.map((t) => t.notes.map((n) => chipHtml(n.deg)).join('')).join('<span class="gap"></span>');
  $('songBtn').classList.toggle('hidden', !result.tunes.length);
  $('nextBtn').classList.toggle('hidden', endless || !!lost);
  $('nextBtn').textContent = current === LEVELS.length - 1 ? 'Levels' : 'Next';
  show('results');
  if (!lost) uiLater(900, playSong);
}

// Every tune the player beat, back to back with the full band.
function playSong() {
  stopSong();
  if (!lastResult || !audio) return;
  const L = levelOf(current);
  const chips = [...$('songNotes').querySelectorAll('.chip')];
  const { beats, total } = lastResult.tunes.reduce((acc, tune) => ({
    beats: [...acc.beats, ...Array.from({ length: Math.ceil(tune.beats / 4) * 4 }, (_, i) => ({ tune, i, first: acc.total }))],
    total: acc.total + tune.notes.length,
  }), { beats: [], total: 0 });
  const seq = createSequencer(audio, {
    tempo: L.tempo,
    tonic: lastResult.tonic,
    onBeat: (b, t) => {
      if (b === beats.length) return { chord: L.home, notes: [{ off: 0, deg: 0, gain: 0.35, dur: 1.5 }], drums: 0, bass: false, crash: true, world: L.world };
      if (b > beats.length) return null;
      const { tune, i, first } = beats[b];
      const notes = tune.notes.flatMap((n, k) => (n.at >= i && n.at < i + 1 ? [{ ...n, k }] : []));
      notes.forEach((n) => uiLater((t + (n.at - i) * seq.beat - audio.now()) * 1000, () => {
        const chip = chips[first + n.k];
        flash(chip, 300);
        chip.scrollIntoView({ block: 'nearest' });
      }));
      return {
        chord: i < tune.beats ? chordAtBeat(tune, i) : L.home, arp: true, drums: 3, world: L.world, crash: b === 0,
        notes: notes.map((n) => ({ off: n.at - i, deg: n.deg, gain: 0.5, dur: n.dur * seq.beat * 1.4, harmony: true })),
      };
    },
  });
  seq.start();
  $('songBtn').disabled = true;
  const done = () => { seq.stop(); $('songBtn').disabled = false; stopSong = () => {}; };
  stopSong = done;
  uiLater((beats.length + 2) * seq.beat * 1000, done);
}
$('songBtn').addEventListener('click', playSong);
$('againBtn').addEventListener('click', () => { tonic = chooseTonic(Math.random); startLevel(); });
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

fetch('app-version.txt').then((r) => r.text()).then((v) => { $('appVersion').textContent = appVersionText(v); }).catch(() => {});

go('title');
window.pitchInvadersBooted = true;

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // Clear away what the game left behind under its first name.
  navigator.serviceWorker.getRegistrations()
    .then((regs) => regs.filter((r) => r.scope.endsWith('/earvaders/')).forEach((r) => r.unregister())).catch(() => {});
  caches.keys().then((keys) => keys.filter((k) => k.startsWith('earvaders-')).forEach((k) => caches.delete(k))).catch(() => {});
}
