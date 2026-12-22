// Web Audio synthesis + a half-bar lookahead sequencer. Everything is
// generated in code: no sample files to download or cache.
// Sound palette: synthwave / electro. Four-on-the-floor kick, pumping saw
// bass and pad (ducked by the kick), and a bright synth lead with echo for
// the notes the player has to find.

import { midiToFreq, mod, chordPcs, chordRoot } from './music.js';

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
  comp.connect(ctx.destination);

  const master = ctx.createGain();
  master.gain.value = 0.85;
  master.connect(comp);

  const music = ctx.createGain();
  music.gain.value = 0.42;
  music.connect(master);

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

  // The "question" voice: a bright synth lead with a solid fundamental.
  const lead = (t, midi, { gain = 0.5, dur = 0.9, wet = true } = {}) => {
    const f = midiToFreq(midi);
    const out = gainNode(1, fx);
    if (wet) { out.connect(delaySend); out.connect(reverbSend); }
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(gain, t + 0.006);
    out.gain.setValueAtTime(gain, t + 0.06);
    out.gain.exponentialRampToValueAtTime(gain * 0.45, t + 0.3);
    out.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const lp = filter('lowpass', 4500, 3, out);
    lp.frequency.setValueAtTime(5200, t);
    lp.frequency.exponentialRampToValueAtTime(1800, t + 0.35);
    const stop = t + dur + 0.05;
    // Late vibrato in cents
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.5;
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(0, t);
    depth.gain.linearRampToValueAtTime(0, t + 0.25);
    depth.gain.linearRampToValueAtTime(12, t + 0.5);
    lfo.connect(depth);
    lfo.start(t);
    lfo.stop(stop);
    const oscs = [
      osc('sawtooth', f, t, stop, gainNode(0.22, lp), -7),
      osc('square', f, t, stop, gainNode(0.16, lp), 7),
      osc('triangle', f, t, stop, gainNode(0.55, out)), // pitch anchor, unfiltered
    ];
    oscs.forEach((o) => depth.connect(o.detune));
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

  // Hit: a filtered-noise "zap" with a low thump.
  const pop = (t) => {
    const g = gainNode(0, fx);
    env(g, t, 0.3, 0.001, 0.09);
    const bp = filter('bandpass', 900, 2.5, g);
    bp.frequency.setValueAtTime(700, t);
    bp.frequency.exponentialRampToValueAtTime(7000, t + 0.09);
    noiseBurst(t, 0.12, bp);
    const th = gainNode(0, fx);
    env(th, t, 0.35, 0.001, 0.1);
    const o = osc('sine', 120, t, t + 0.14, th);
    o.frequency.exponentialRampToValueAtTime(55, t + 0.1);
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

  const fanfare = (t, tonic) => {
    [0, 4, 7, 12, 16, 19, 24].forEach((d, i) => lead(t + i * 0.07, tonic + d, { gain: 0.28, dur: 0.4 }));
    const t2 = t + 0.55;
    kick(t2);
    crash(t2);
    pad(t2, [tonic - 12, tonic - 5, tonic, tonic + 4, tonic + 7], 1.8, 0.06);
    lead(t2, tonic + 12, { gain: 0.35, dur: 1.4 });
    sparkle(t2 + 0.1);
  };

  const unlock = () => {
    if (ctx.state !== 'running') ctx.resume();
    // iOS needs a sound started inside a gesture to fully wake the output.
    const s = ctx.createBufferSource();
    s.buffer = ctx.createBuffer(1, 1, 22050);
    s.connect(ctx.destination);
    s.start(0);
  };

  const setMusicVolume = (v) => { music.gain.value = 0.6 * v; };
  const setTempo = (bpm) => { delay.delayTime.value = (60 / bpm) * 0.75; };

  return {
    ctx, now: () => ctx.currentTime, unlock, setMusicVolume, setTempo,
    lead, pad, bass, kick, snare, hat, crash, pop, sparkle, glitch, strum, fanfare,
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
// Works in "slots" of half a bar (2 beats). For every slot it asks
// onSlot(slot, time) for { chord, call, strum, drums } and schedules the
// backing groove plus the call note. Returning null ends the sequence.

export function createSequencer(audio, { tempo, tonic, onSlot, onEnd }) {
  const { ctx } = audio;
  const beat = 60 / tempo;
  const eighth = beat / 2;
  const sixteenth = beat / 4;
  const slotDur = beat * 2;
  let slot = 0;
  let nextTime = 0;
  let timer = null;

  const scheduleSlot = (ev, s, t) => {
    const { chord, call = null, strum = false, drums = true, callGain = 0.55 } = ev;
    if (chord) {
      const root = 40 + mod(tonic + chordRoot(chord) - 40, 12);
      [0, 1, 2, 3].forEach((e) =>
        audio.bass(t + e * eighth, e === 3 && s % 2 === 1 ? root + 12 : root, eighth * 0.8));
      audio.pad(t, voice(tonic, chordPcs(chord), 55), slotDur);
      if (strum) audio.strum(t, voice(tonic, chordPcs(chord), 64));
    }
    if (drums) {
      audio.kick(t);
      audio.kick(t + beat);
      audio.snare(t + beat);
      if (s % 8 === 7) audio.snare(t + beat + eighth * 1.5);
      for (let k = 0; k < 8; k++) audio.hat(t + k * sixteenth, k % 2 === 0 && k % 4 === 2);
    }
    if (call !== null) audio.lead(t, tonic + call, { gain: callGain });
  };

  const tick = () => {
    while (nextTime < ctx.currentTime + 0.18) {
      const ev = onSlot(slot, nextTime);
      if (ev === null) {
        stop();
        if (onEnd) setTimeout(onEnd, Math.max(0, (nextTime - ctx.currentTime) * 1000));
        return;
      }
      scheduleSlot(ev, slot, nextTime);
      nextTime += slotDur;
      slot++;
    }
  };

  const start = () => {
    stop();
    if (audio.setTempo) audio.setTempo(tempo);
    nextTime = ctx.currentTime + 0.12;
    timer = setInterval(tick, 25);
    tick();
  };

  function stop() {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }

  return { start, stop, slotDur, beat, get slot() { return slot; } };
}
