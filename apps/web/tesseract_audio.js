// Tesseract 4D — Crystalline procedural harmonic Web Audio synthesizer
// Reacts to AUDIO_CUE_STRIDE=12 cues (floor_impact, w_wall_bounce, collide, spawn, slice_chime)
// with subtle W-coordinate pitch modulation and clean gesture unlock.

import {
  AUDIO_CUE_STRIDE,
  AUDIO_CUE_FLOOR_IMPACT,
  AUDIO_CUE_W_WALL_BOUNCE,
  AUDIO_CUE_COLLIDE,
  AUDIO_CUE_SPAWN,
  AUDIO_CUE_SLICE_CHIME,
  AUDIO_CUE_NAMES,
} from './tesseract_constants.js';

const MAX_RECENT_CUES = 24;
const MAX_ACTIVE_VOICES = 14;

const CUE_MIN_INTERVAL_MS = Object.freeze({
  [AUDIO_CUE_FLOOR_IMPACT]: 60,
  [AUDIO_CUE_W_WALL_BOUNCE]: 75,
  [AUDIO_CUE_COLLIDE]: 50,
  [AUDIO_CUE_SPAWN]: 80,
  [AUDIO_CUE_SLICE_CHIME]: 140,
});

// Just-intonation crystalline pentatonic ratios for harmonic resonance
const HARM_RATIOS = [1.0, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2.0, 9 / 4, 5 / 2];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export class TesseractAudioEngine {
  constructor({ muted = false, volume = 0.56 } = {}) {
    this._muted = Boolean(muted);
    this._volume = clamp(Number.isFinite(volume) ? volume : 0.56, 0, 1);

    this._ctx = null;
    this._masterGain = null;
    this._limiter = null;
    this._delayL = null;
    this._delayGain = null;
    this._activeVoices = 0;
    this._lastCueMs = Object.create(null);
    this._recentCues = [];
    this._disposed = false;
  }

  unlock() {
    if (this._disposed) return false;
    const AudioCtx =
      typeof globalThis !== 'undefined'
        ? globalThis.AudioContext || globalThis.webkitAudioContext || null
        : null;
    if (!AudioCtx) return false;

    if (!this._ctx) {
      let ctx;
      try {
        ctx = new AudioCtx();
      } catch {
        return false;
      }
      this._ctx = ctx;
      this._buildGraph(ctx);
    }

    if (this._ctx && typeof this._ctx.resume === 'function' && this._ctx.state === 'suspended') {
      try {
        const res = this._ctx.resume();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {
        // Ignore autoplay restrictions
      }
    }

    this._applyMasterGain();
    return true;
  }

  setMuted(muted) {
    this._muted = Boolean(muted);
    this._applyMasterGain();
  }

  isMuted() {
    return this._muted;
  }

  setVolume(v) {
    const num = Number(v);
    if (!Number.isFinite(num)) return;
    this._volume = clamp(num, 0, 1);
    this._applyMasterGain();
  }

  getRecentCues() {
    return this._recentCues;
  }

  _buildGraph(ctx) {
    const master = ctx.createGain();
    master.gain.value = this._muted ? 0 : this._volume;
    this._masterGain = master;

    let outNode = master;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const lim = ctx.createDynamicsCompressor();
      lim.threshold.value = -12;
      lim.knee.value = 16;
      lim.ratio.value = 8;
      lim.attack.value = 0.004;
      lim.release.value = 0.16;
      master.connect(lim);
      lim.connect(ctx.destination);
      this._limiter = lim;
      outNode = lim;
    } else {
      master.connect(ctx.destination);
    }

    // Subtle crystalline shimmer feedback delay
    if (typeof ctx.createDelay === 'function') {
      const delay = ctx.createDelay(0.6);
      delay.delayTime.value = 0.19;
      const fb = ctx.createGain();
      fb.gain.value = 0.24;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3400;
      const wet = ctx.createGain();
      wet.gain.value = 0.22;

      master.connect(delay);
      delay.connect(lp);
      lp.connect(fb);
      fb.connect(delay);
      lp.connect(wet);
      wet.connect(ctx.destination);

      this._delayL = delay;
      this._delayGain = wet;
    }

    return outNode;
  }

  _applyMasterGain() {
    if (!this._ctx || !this._masterGain) return;
    const t = this._ctx.currentTime;
    const target = this._muted ? 0 : this._volume;
    try {
      this._masterGain.gain.cancelScheduledValues(t);
      this._masterGain.gain.setTargetAtTime(target, t, 0.02);
    } catch {
      this._masterGain.gain.value = target;
    }
  }

  playCues(rawFloats, paused = false) {
    if (!rawFloats || rawFloats.length < AUDIO_CUE_STRIDE) return;
    const count = Math.floor(rawFloats.length / AUDIO_CUE_STRIDE);
    const ms = nowMs();

    for (let i = 0; i < count; i++) {
      const o = i * AUDIO_CUE_STRIDE;
      const kind = Math.round(rawFloats[o] || 0);
      const wCoord = Number.isFinite(rawFloats[o + 4]) ? rawFloats[o + 4] : 0;
      const intensity = clamp(Number.isFinite(rawFloats[o + 5]) ? rawFloats[o + 5] : 0.4, 0.03, 1.0);
      const pitch = clamp(Number.isFinite(rawFloats[o + 6]) ? rawFloats[o + 6] : 1.0, 0.4, 2.8);
      const duration = clamp(Number.isFinite(rawFloats[o + 7]) ? rawFloats[o + 7] : 0.22, 0.06, 1.4);
      const entityId = Math.round(rawFloats[o + 8] || -1);

      if (!AUDIO_CUE_NAMES[kind]) continue;

      this._recentCues.unshift({
        kind,
        name: AUDIO_CUE_NAMES[kind],
        entityId,
        w: wCoord,
        intensity,
        pitch,
        at: ms,
      });
      if (this._recentCues.length > MAX_RECENT_CUES) {
        this._recentCues.length = MAX_RECENT_CUES;
      }

      if (paused || this._muted || !this._ctx || this._ctx.state !== 'running') continue;
      if (this._activeVoices >= MAX_ACTIVE_VOICES) continue;

      const minGap = CUE_MIN_INTERVAL_MS[kind] || 70;
      if (ms - (this._lastCueMs[kind] || 0) < minGap) continue;
      this._lastCueMs[kind] = ms;

      this._triggerCue(kind, wCoord, intensity, pitch, duration);
    }
  }

  _wPitchMul(wCoord) {
    // Subtle crystalline shift along W: -W warmer/deeper, +W brighter/higher
    return Math.pow(2, clamp(wCoord, -3.0, 3.0) * 0.14);
  }

  _triggerCue(kind, wCoord, intensity, pitch, duration) {
    const ctx = this._ctx;
    if (!ctx || !this._masterGain) return;
    const t = ctx.currentTime;
    const wMul = this._wPitchMul(wCoord);

    if (kind === AUDIO_CUE_FLOOR_IMPACT) {
      // Resonant obsidian bell-thud with subtle glass overtone
      const freq = 96 * pitch * wMul;
      this._voice(freq, 'triangle', intensity * 0.34, Math.min(duration, 0.32), t, 0.55);
      this._voice(freq * 2.756, 'sine', intensity * 0.10, Math.min(duration * 0.7, 0.24), t, 0.92);
      return;
    }

    if (kind === AUDIO_CUE_W_WALL_BOUNCE) {
      // Ethereal glassy W-boundary chime
      const base = 293.66 * pitch * wMul;
      const ratio = HARM_RATIOS[Math.abs(Math.round(wCoord * 2)) % HARM_RATIOS.length];
      this._voice(base * ratio, 'sine', intensity * 0.18, Math.max(0.28, duration), t, 0.99);
      this._voice(base * ratio * 1.5, 'triangle', intensity * 0.09, Math.max(0.22, duration * 0.8), t + 0.012, 0.98);
      return;
    }

    if (kind === AUDIO_CUE_COLLIDE) {
      // Bright harmonic glass clink
      const base = 392.0 * pitch * wMul;
      this._voice(base, 'sine', intensity * 0.16, Math.min(duration, 0.28), t, 0.98);
      this._voice(base * 2.01, 'sine', intensity * 0.08, Math.min(duration * 0.65, 0.18), t, 0.95);
      return;
    }

    if (kind === AUDIO_CUE_SPAWN) {
      // Ascending crystalline triad arpeggio
      const base = 261.63 * pitch * wMul;
      const notes = [1.0, 5 / 4, 3 / 2, 2.0];
      for (let i = 0; i < notes.length; i++) {
        this._voice(base * notes[i], 'sine', intensity * 0.13, 0.28, t + i * 0.042, 1.0);
      }
      return;
    }

    if (kind === AUDIO_CUE_SLICE_CHIME) {
      // Soft shimmering hyperplane cross-section chime
      const base = 523.25 * pitch * wMul;
      this._voice(base, 'sine', intensity * 0.10, 0.42, t, 1.004);
      this._voice(base * 1.25, 'sine', intensity * 0.06, 0.36, t + 0.02, 0.996);
    }
  }

  _voice(freq, type, gainPeak, durSec, startTime, endFreqMul = 1.0) {
    const ctx = this._ctx;
    if (!ctx || !this._masterGain) return;
    if (!Number.isFinite(freq) || freq < 20 || freq > 14000) return;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);
    if (Math.abs(endFreqMul - 1.0) > 1e-4) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq * endFreqMul), startTime + durSec);
    }

    const g = ctx.createGain();
    const peak = clamp(gainPeak, 0.002, 0.45);
    g.gain.setValueAtTime(0.0001, startTime);
    g.gain.linearRampToValueAtTime(peak, startTime + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, startTime + Math.max(0.04, durSec));

    osc.connect(g);
    g.connect(this._masterGain);

    this._activeVoices += 1;
    osc.onended = () => {
      this._activeVoices = Math.max(0, this._activeVoices - 1);
      try { osc.disconnect(); } catch {}
      try { g.disconnect(); } catch {}
    };

    try {
      osc.start(startTime);
      osc.stop(startTime + Math.max(0.05, durSec + 0.02));
    } catch {
      this._activeVoices = Math.max(0, this._activeVoices - 1);
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    try { this._masterGain?.disconnect(); } catch {}
    try { this._delayL?.disconnect(); } catch {}
    try { this._delayGain?.disconnect(); } catch {}
    try { this._limiter?.disconnect(); } catch {}
    if (this._ctx && typeof this._ctx.close === 'function') {
      try { this._ctx.close(); } catch {}
    }
    this._ctx = null;
    this._masterGain = null;
    this._recentCues = [];
  }
}
