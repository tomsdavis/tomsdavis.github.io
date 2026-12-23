// Web Audio synthesis + a beat-by-beat sequencer. Everything is generated in
// code: no sample files. Instruments started out in ../pitchPop/audio.js.
// Effects are deliberately noise-based so they never muddle the tune.

import { GROOVES, midiToFreq, mod, chordPcs, chordRoot } from './music.js';

export function createAudio() {
  // Play through the iOS ringer/silent switch (Safari 17+).
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (_) { /* optional API */ }

  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC({ latencyHint: 'interactive' });

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -12;
  comp.ratio.value = 4;
  comp.attack.value = 0.005;
  comp.release.value = 0.15;
  const out = ctx.createGain(); // headroom: the drop is loud
  out.gain.value = 0.82;
  comp.connect(out);
  out.connect(ctx.destination);

  const master = ctx.createGain();
  master.gain.value = 0.85;
  master.connect(comp);

  const music = ctx.createGain();
  music.gain.value = 0.42;

  // The band steps back while a tune is being sung, and forward for the drop.
  const stage = ctx.createGain();
  music.connect(stage);
  stage.connect(master);

  // Bass + pad go through "pump", which the kick ducks (sidechain feel).
  const pump = ctx.createGain();
  pump.connect(music);

  const fx = ctx.createGain();
  fx.connect(master);

  // Reverb
  const reverb = ctx.createConvolver();
  reverb.buffer = makeImpulse(ctx, 2.2);
  const reverbSend = ctx.createGain();
  reverbSend.gain.value = 0.22;
  reverbSend.connect(reverb);
  reverb.connect(master);

  // Tempo-synced echo for the lead
  const delay = ctx.createDelay(2);
  delay.delayTime.value = 0.3;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.32;
  const delayTone = ctx.createBiquadFilter();
  delayTone.type = 'lowpass';
  delayTone.frequency.value = 2600;
  const delaySend = ctx.createGain();
  delaySend.gain.value = 0.22;
  delaySend.connect(delay);
  delay.connect(delayTone);
  delayTone.connect(feedback);
  feedback.connect(delay);
  delayTone.connect(master);

  const noise = makeNoise(ctx);

  const env = (g, t, peak, attack, decay) => {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  };

  const gainNode = (value, dest) => {
    const g = ctx.createGain();
    g.gain.value = value;
    if (dest) g.connect(dest);
    return g;
  };

  const filter = (type, freq, q, dest) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    if (q !== undefined) f.Q.value = q;
    if (dest) f.connect(dest);
    return f;
  };

  const osc = (type, freq, t, stopAt, dest, detune = 0) => {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.detune.value = detune;
    o.connect(dest);
    o.start(t);
    o.stop(stopAt);
    return o;
  };

  const noiseBurst = (t, dur, dest) => {
    const s = ctx.createBufferSource();
    s.buffer = noise;
    s.connect(dest);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur);
    return s;
  };

  // ---- Instruments ----

  // The tune voice. Each sector has its own timbre, so the ear learns the
  // interval and not the sound. The triangle/sine carries the pitch.
  const VOICES = [
    [['sawtooth', 1, 0.22, -7], ['square', 1, 0.16, 7], ['triangle', 1, 0.55, 0]], // synth lead
    [['sine', 1, 0.6, 0], ['sine', 2, 0.22, 3], ['triangle', 3, 0.1, 0]], // glassy bell
    [['square', 1, 0.3, 0], ['square', 0.5, 0.1, 4], ['triangle', 1, 0.45, 0]], // chip
    [['sawtooth', 1, 0.16, -14], ['sawtooth', 1, 0.16, 14], ['sine', 1, 0.6, 0]], // wide
  ];
  const lead = (t, midi, { gain = 0.5, dur = 0.9, wet = true, voice: v = 0 } = {}) => {
    const f = midiToFreq(midi);
    const out = gainNode(1, fx);
    if (wet) { out.connect(delaySend); out.connect(reverbSend); }
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(gain, t + 0.006);
    out.gain.setValueAtTime(gain, t + 0.06);
    out.gain.exponentialRampToValueAtTime(gain * 0.45, t + 0.3);
    out.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(dur, 0.35));
    const lp = filter('lowpass', 4500, 2, out);
    lp.frequency.setValueAtTime(5200, t);
    lp.frequency.exponentialRampToValueAtTime(1800, t + 0.35);
    VOICES[v].forEach(([type, ratio, g, detune]) =>
      osc(type, f * ratio, t, t + Math.max(dur, 0.35) + 0.05, gainNode(g, ratio === 1 && (type === 'triangle' || type === 'sine') ? out : lp), detune));
  };

  // Short pluck for the arpeggio.
  const pluck = (t, midi, gain = 0.09) => {
    const g = gainNode(0, music);
    g.connect(delaySend);
    env(g, t, gain, 0.002, 0.14);
    osc('square', midiToFreq(midi), t, t + 0.18, filter('lowpass', 2800, 4, g));
  };

  const pad = (t, midis, dur, gain = 0.04) => {
    const g = gainNode(0, pump);
    g.connect(reverbSend);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.06);
    g.gain.setValueAtTime(gain, t + Math.max(0.07, dur - 0.08));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const lp = filter('lowpass', 1300, 1, g);
    midis.forEach((m) => {
      osc('sawtooth', midiToFreq(m), t, t + dur + 0.05, lp, -9);
      osc('sawtooth', midiToFreq(m), t, t + dur + 0.05, lp, 9);
    });
  };

  const bass = (t, midi, dur) => {
    const g = gainNode(0, pump);
    env(g, t, 0.28, 0.004, dur);
    const lp = filter('lowpass', 1500, 7, g);
    lp.frequency.setValueAtTime(1600, t);
    lp.frequency.exponentialRampToValueAtTime(260, t + dur);
    osc('sawtooth', midiToFreq(midi), t, t + dur + 0.05, lp);
    osc('square', midiToFreq(midi) / 2, t, t + dur + 0.05, gainNode(0.5, lp));
  };

  const kick = (t) => {
    const g = gainNode(0, music);
    env(g, t, 0.95, 0.001, 0.28);
    const o = osc('sine', 170, t, t + 0.32, g);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.11);
    const click = gainNode(0, music);
    env(click, t, 0.25, 0.0005, 0.012);
    noiseBurst(t, 0.02, filter('highpass', 3000, 0.7, click));
    // duck bass + pad
    pump.gain.cancelScheduledValues(t);
    pump.gain.setValueAtTime(0.25, t);
    pump.gain.linearRampToValueAtTime(1, t + 0.22);
  };

  const snare = (t) => {
    const g = gainNode(0, music);
    g.connect(reverbSend);
    env(g, t, 0.42, 0.001, 0.18);
    noiseBurst(t, 0.22, filter('bandpass', 1900, 0.7, filter('highpass', 600, 0.7, g)));
    const body = gainNode(0, music);
    env(body, t, 0.3, 0.001, 0.08);
    const o = osc('triangle', 210, t, t + 0.12, body);
    o.frequency.exponentialRampToValueAtTime(150, t + 0.08);
  };

  const hat = (t, open) => {
    const g = gainNode(0, music);
    env(g, t, open ? 0.09 : 0.035, 0.001, open ? 0.12 : 0.025);
    noiseBurst(t, open ? 0.16 : 0.05, filter('highpass', open ? 6500 : 8500, 0.7, g));
  };

  const crash = (t) => {
    const g = gainNode(0, music);
    g.connect(reverbSend);
    env(g, t, 0.18, 0.002, 1.6);
    noiseBurst(t, 1.7, filter('highpass', 4500, 0.5, g));
  };

  // ---- Sound effects ----

  // A swept noise band, up or down: lasers, fly-ins, retreats.
  const sweep = (t, { from, to, dur, gain, q = 2.5 }) => {
    const g = gainNode(0, fx);
    env(g, t, gain, dur * 0.25, dur * 0.75);
    const bp = filter('bandpass', from, q, g);
    bp.frequency.setValueAtTime(from, t);
    bp.frequency.exponentialRampToValueAtTime(to, t + dur);
    noiseBurst(t, dur + 0.02, bp);
  };

  const laser = (t) => sweep(t, { from: 7000, to: 700, dur: 0.12, gain: 0.3 });
  const warpIn = (t) => sweep(t, { from: 300, to: 4000, dur: 0.9, gain: 0.12, q: 4 });

  const boom = (t, big = false) => {
    const len = big ? 1.1 : 0.32;
    const g = gainNode(0, fx);
    if (big) g.connect(reverbSend);
    env(g, t, big ? 0.36 : 0.2, 0.002, len);
    const lp = filter('lowpass', 2400, 0.7, g);
    lp.frequency.setValueAtTime(big ? 3500 : 2400, t);
    lp.frequency.exponentialRampToValueAtTime(140, t + len);
    noiseBurst(t, Math.min(len, 0.95), lp);
    const th = gainNode(0, fx);
    env(th, t, big ? 0.5 : 0.28, 0.002, len * 0.7);
    osc('sine', 130, t, t + len, th).frequency.exponentialRampToValueAtTime(32, t + len * 0.6);
  };

  // Streak reward: quick rising square arpeggio into the echo.
  const sparkle = (t) => {
    [0, 0.045, 0.09, 0.135].forEach((o, i) => {
      const g = gainNode(0, fx);
      g.connect(delaySend);
      env(g, t + o, 0.05, 0.002, 0.09);
      osc('square', 1046.5 * [1, 1.26, 1.5, 2][i], t + o, t + o + 0.12, filter('lowpass', 5000, 0.7, g));
    });
  };

  // Wrong answer: you still hear the note you picked, but stuttering and
  // bending down: a "glitch".
  const glitch = (t, midi) => {
    const g = gainNode(0, fx);
    const amp = 0.2;
    g.gain.setValueAtTime(0.0001, t);
    for (let k = 0; k < 6; k++) {
      g.gain.setValueAtTime(amp * (1 - k * 0.12), t + k * 0.05);
      g.gain.setValueAtTime(0.0001, t + k * 0.05 + 0.032);
    }
    const lp = filter('lowpass', 2200, 1, g);
    const f = midiToFreq(midi);
    const o = osc('square', f, t, t + 0.35, lp);
    o.frequency.setValueAtTime(f, t + 0.08);
    o.frequency.exponentialRampToValueAtTime(f * 0.89, t + 0.3);
    osc('triangle', f, t, t + 0.35, gainNode(0.8, lp));
  };

  // Chord announcement: a fast synth arpeggio.
  const strum = (t, midis, gain = 0.22) =>
    midis.forEach((m, i) => lead(t + i * 0.055, m, { gain, dur: 0.7 }));

  const fanfare = (t, tonic, minor = false) => {
    const third = minor ? 3 : 4;
    [0, third, 7, 12, 12 + third, 19, 24].forEach((d, i) => lead(t + i * 0.07, tonic + d, { gain: 0.28, dur: 0.4 }));
    const t2 = t + 0.55;
    kick(t2);
    crash(t2);
    pad(t2, [tonic - 12, tonic - 5, tonic, tonic + third, tonic + 7], 1.8, 0.06);
    lead(t2, tonic + 12, { gain: 0.35, dur: 1.4 });
    sparkle(t2 + 0.1);
  };

  // Pausing freezes the whole audio clock, and the game runs on that clock.
  let held = false;
  const hold = () => { held = true; ctx.suspend(); };
  const release = () => { held = false; ctx.resume(); };

  const unlock = () => {
    if (held) return;
    if (ctx.state !== 'running') ctx.resume();
    // iOS needs a sound started inside a gesture to fully wake the output.
    const s = ctx.createBufferSource();
    s.buffer = ctx.createBuffer(1, 1, 22050);
    s.connect(ctx.destination);
    s.start(0);
  };

  const setStage = (level, t) => stage.gain.setTargetAtTime(level, t, 0.06);
  const setMusicVolume = (v) => { music.gain.value = 0.6 * v; };
  const setTempo = (bpm) => { delay.delayTime.value = (60 / bpm) * 0.75; };

  return {
    ctx, now: () => ctx.currentTime, running: () => ctx.state === 'running', unlock, hold, release, setStage, setMusicVolume, setTempo,
    lead, pad, bass, kick, snare, hat, crash, pluck, laser, warpIn, boom, sparkle, glitch, strum, fanfare,
  };
}

function makeNoise(ctx) {
  const len = ctx.sampleRate;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function makeImpulse(ctx, seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
  }
  return buf;
}

// Voice a chord's pitch classes into a register: lowest midi >= floor for each.
export const voice = (tonic, pcs, floor) =>
  pcs.map((pc) => floor + mod(tonic + pc - floor, 12)).sort((a, b) => a - b);

// ---------------- Sequencer ----------------
// Works one beat at a time. onBeat(beat, time) returns what to play, or null
// to end: { chord, notes: [{ off, deg, gain, dur, harmony }], drums: 0..3,
// bass, arp, crash, stage, world }.
// Asking beat by beat is what lets the harmony follow the player.

export function createSequencer(audio, { tempo, tonic, onBeat }) {
  const { ctx } = audio;
  const beat = 60 / tempo;
  const step = beat / 4;
  let n = 0;
  let nextTime = 0;
  let timer = null;

  const playBeat = (ev, b, t) => {
    const { chord, notes = [], drums = 2, bass = true, arp = false, crash = false, stage = 1, world = 0 } = ev;
    const groove = GROOVES[world];
    const at = (pattern, k) => pattern[(b % 4) * 4 + k];
    audio.setStage(stage, t);
    if (crash) audio.crash(t);
    if (chord) {
      const root = 40 + mod(tonic + chordRoot(chord) - 40, 12);
      const tones = voice(tonic, chordPcs(chord), 55);
      audio.pad(t, tones, beat, 0.042);
      for (let k = 0; k < 4; k++) {
        const c = at(groove.bass, k);
        if (bass && c !== '.') audio.bass(t + k * step, root + (c === 'o' ? 12 : c === 'f' ? 7 : 0), step * 1.6);
        if (arp) audio.pluck(t + k * step, tones[(b * 4 + k) % 3] + 12 * (1 + (k % 2)));
      }
    }
    for (let k = 0; k < 4; k++) {
      const s = t + k * step;
      if (drums >= 1 && at(groove.hat, k) === 'x') audio.hat(s, world === 0 || k === 2);
      if (drums >= 1 && at(groove.kick, k) === 'x') audio.kick(s);
      if (drums >= 2 && at(groove.snare, k) === 'x') audio.snare(s);
      if (drums >= 3 && k % 2 === 1) audio.hat(s, false);
    }
    notes.forEach(({ off, deg, gain = 0.5, dur = 0.9, harmony = false }) => {
      const s = t + off * beat;
      audio.lead(s, tonic + deg, { gain, dur, voice: groove.voice });
      if (harmony && chord) {
        // Nearest chord tone at least a third below.
        const under = voice(tonic, chordPcs(chord), tonic + deg - 14).filter((m) => m <= tonic + deg - 3).at(-1);
        if (under) audio.lead(s, under, { gain: gain * 0.4, dur, voice: groove.voice });
      }
    });
  };

  const tick = () => {
    // After a stall, skip ahead rather than play the missed beats at once.
    if (nextTime < ctx.currentTime - 0.1) nextTime = ctx.currentTime + 0.05;
    while (timer !== null && nextTime < ctx.currentTime + 0.16) {
      const ev = onBeat(n, nextTime);
      if (ev === null) { stop(); return; }
      playBeat(ev, n, nextTime);
      nextTime += beat;
      n++;
    }
  };

  const start = () => {
    stop();
    audio.setTempo(tempo);
    nextTime = ctx.currentTime + 0.12;
    timer = setInterval(tick, 25);
    tick();
  };

  function stop() {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }

  return { start, stop, beat };
}
