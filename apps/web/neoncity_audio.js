// Neon City — Zero-dependency Web Audio API 3D HRTF city soundscape
// Matches examples/neoncity audio cue ABI stride-12 layout:
// [kind, x, y, z, vx, vy, vz, intensity, pitch, duration, entity_id, timbre_seed]

import {
  AUDIO_CUE_STRIDE,
  AUDIO_CUE_SIREN,
  AUDIO_CUE_FLYBY,
  AUDIO_CUE_HORN,
  AUDIO_CUE_NEON_HUM,
  AUDIO_CUE_CHIME,
  AUDIO_CUE_SURGE,
} from './neoncity_constants.js';

const MAX_RECENT_CUES = 24;
const MAX_ACTIVE_VOICES = 16;
const SPEED_OF_SOUND = 343.0;

const CUE_NAMES = Object.freeze({
  [AUDIO_CUE_SIREN]: 'SIREN',
  [AUDIO_CUE_FLYBY]: 'FLYBY',
  [AUDIO_CUE_HORN]: 'HORN',
  [AUDIO_CUE_NEON_HUM]: 'HUM',
  [AUDIO_CUE_CHIME]: 'CHIME',
  [AUDIO_CUE_SURGE]: 'SURGE',
});

// Per-kind cooldown (ms) so the city sounds alive without clipping or flooding voices.
const CUE_MIN_INTERVAL_MS = Object.freeze({
  [AUDIO_CUE_SIREN]: 1600,
  [AUDIO_CUE_FLYBY]: 190,
  [AUDIO_CUE_HORN]: 260,
  [AUDIO_CUE_NEON_HUM]: 420,
  [AUDIO_CUE_CHIME]: 520,
  [AUDIO_CUE_SURGE]: 1200,
});

// Cyberpunk minor pentatonic (C5, D#5, F5, G5, A#5, C6, D#6) for transit/crosswalk chimes.
const CHIME_SCALE_HZ = [523.25, 622.25, 698.46, 783.99, 932.33, 1046.5, 1244.51];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function createNoiseBuffer(ctx, durationSec, pink) {
  const sampleRate = ctx.sampleRate || 48000;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);

  if (!pink) {
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    data[i] = clamp((b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11, -1, 1);
    b6 = white * 0.115926;
  }
  return buffer;
}

export class NeonAudioEngine {
  /**
   * @param {{ muted?: boolean, volume?: number }} [options]
   */
  constructor({ muted = false, volume = 0.68 } = {}) {
    this._muted = Boolean(muted);
    this._volume = clamp(Number.isFinite(volume) ? volume : 0.68, 0, 1);

    /** @type {AudioContext | null} */
    this._ctx = null;
    /** @type {GainNode | null} */
    this._masterGain = null;
    /** @type {DynamicsCompressorNode | null} */
    this._limiter = null;
    /** @type {AudioBuffer | null} */
    this._whiteBuf = null;
    /** @type {AudioBuffer | null} */
    this._pinkBuf = null;

    // Ambient wet-asphalt rain bed (patter + fine drizzle hiss)
    /** @type {AudioBufferSourceNode | null} */
    this._rainLowSrc = null;
    /** @type {BiquadFilterNode | null} */
    this._rainLowFilter = null;
    /** @type {GainNode | null} */
    this._rainLowGain = null;

    /** @type {AudioBufferSourceNode | null} */
    this._rainHissSrc = null;
    /** @type {BiquadFilterNode | null} */
    this._rainHissFilter = null;
    /** @type {GainNode | null} */
    this._rainHissGain = null;

    // Ambient cyber-city low synth pad / distant urban hum
    /** @type {OscillatorNode | null} */
    this._padOscA = null;
    /** @type {OscillatorNode | null} */
    this._padOscB = null;
    /** @type {OscillatorNode | null} */
    this._padSubOsc = null;
    /** @type {OscillatorNode | null} */
    this._padLfo = null;
    /** @type {GainNode | null} */
    this._padLfoDepth = null;
    /** @type {BiquadFilterNode | null} */
    this._padFilter = null;
    /** @type {GainNode | null} */
    this._padGain = null;

    // Distant traffic wash (soft lowpass pink noise modulated by rush hour & altitude)
    /** @type {AudioBufferSourceNode | null} */
    this._cityWashSrc = null;
    /** @type {BiquadFilterNode | null} */
    this._cityWashFilter = null;
    /** @type {GainNode | null} */
    this._cityWashGain = null;

    this._ambientClock = 0;
    this._rainBlend = 1.0;
    this._activeVoices = 0;
    this._lastCueMs = Object.create(null);
    /** @type {Array<{ kind: number, name: string, entityId: number, pitch: number, dist: number, intensity: number, at: number }>} */
    this._recentCues = [];
    this._disposed = false;
  }

  unlock() {
    if (this._disposed) return false;
    const AudioCtx =
      typeof globalThis !== 'undefined'
        ? /** @type {any} */ (globalThis).AudioContext || /** @type {any} */ (globalThis).webkitAudioContext || null
        : null;
    if (!AudioCtx) return false;

    if (!this._ctx) {
      let ctx;
      try {
        ctx = new AudioCtx();
      } catch (_err) {
        return false;
      }
      this._ctx = ctx;
      this._buildGraph(ctx);
    }

    if (this._ctx && typeof this._ctx.resume === 'function' && this._ctx.state === 'suspended') {
      try {
        const res = this._ctx.resume();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_err) {
        // Ignore restricted autoplay resume errors
      }
    }

    this._applyMasterGain();
    return true;
  }

  isUnlocked() {
    if (!this._ctx || this._disposed) return false;
    return this._ctx.state === undefined || this._ctx.state === 'running';
  }

  setMuted(muted) {
    this._muted = Boolean(muted);
    this._applyMasterGain();
    if (this._muted) this._silenceAmbient(0.06);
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

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._safeStop(this._rainLowSrc);
    this._safeStop(this._rainHissSrc);
    this._safeStop(this._padOscA);
    this._safeStop(this._padOscB);
    this._safeStop(this._padSubOsc);
    this._safeStop(this._padLfo);
    this._safeStop(this._cityWashSrc);

    this._safeDisconnect(this._rainLowSrc);
    this._safeDisconnect(this._rainLowFilter);
    this._safeDisconnect(this._rainLowGain);
    this._safeDisconnect(this._rainHissSrc);
    this._safeDisconnect(this._rainHissFilter);
    this._safeDisconnect(this._rainHissGain);
    this._safeDisconnect(this._padOscA);
    this._safeDisconnect(this._padOscB);
    this._safeDisconnect(this._padSubOsc);
    this._safeDisconnect(this._padLfo);
    this._safeDisconnect(this._padLfoDepth);
    this._safeDisconnect(this._padFilter);
    this._safeDisconnect(this._padGain);
    this._safeDisconnect(this._cityWashSrc);
    this._safeDisconnect(this._cityWashFilter);
    this._safeDisconnect(this._cityWashGain);
    this._safeDisconnect(this._limiter);
    this._safeDisconnect(this._masterGain);

    this._rainLowSrc = null;
    this._rainLowFilter = null;
    this._rainLowGain = null;
    this._rainHissSrc = null;
    this._rainHissFilter = null;
    this._rainHissGain = null;
    this._padOscA = null;
    this._padOscB = null;
    this._padSubOsc = null;
    this._padLfo = null;
    this._padLfoDepth = null;
    this._padFilter = null;
    this._padGain = null;
    this._cityWashSrc = null;
    this._cityWashFilter = null;
    this._cityWashGain = null;
    this._limiter = null;
    this._masterGain = null;
    this._whiteBuf = null;
    this._pinkBuf = null;

    const ctx = this._ctx;
    this._ctx = null;
    if (ctx && typeof ctx.close === 'function') {
      try {
        const res = ctx.close();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch (_err) {
        // Ignore close errors
      }
    }
  }

  _buildGraph(ctx) {
    const master = ctx.createGain();
    master.gain.value = this._muted ? 0 : this._volume;
    this._masterGain = master;

    if (typeof ctx.createDynamicsCompressor === 'function') {
      const lim = ctx.createDynamicsCompressor();
      lim.threshold.value = -12;
      lim.knee.value = 16;
      lim.ratio.value = 8;
      lim.attack.value = 0.005;
      lim.release.value = 0.16;
      master.connect(lim);
      lim.connect(ctx.destination);
      this._limiter = lim;
    } else {
      master.connect(ctx.destination);
    }

    this._whiteBuf = createNoiseBuffer(ctx, 2.5, false);
    this._pinkBuf = createNoiseBuffer(ctx, 3.5, true);

    const t0 = ctx.currentTime;

    // 1. Rain patter on wet asphalt (pink noise -> warm low/mid bandpass)
    const rainLowSrc = ctx.createBufferSource();
    rainLowSrc.buffer = this._pinkBuf;
    rainLowSrc.loop = true;
    const rainLowFilter = ctx.createBiquadFilter();
    rainLowFilter.type = 'bandpass';
    rainLowFilter.frequency.value = 1280;
    rainLowFilter.Q.value = 0.52;
    const rainLowGain = ctx.createGain();
    rainLowGain.gain.value = 0;
    rainLowSrc.connect(rainLowFilter);
    rainLowFilter.connect(rainLowGain);
    rainLowGain.connect(master);
    rainLowSrc.start(t0);
    this._rainLowSrc = rainLowSrc;
    this._rainLowFilter = rainLowFilter;
    this._rainLowGain = rainLowGain;

    // 2. Fine neon-lit drizzle hiss (white noise -> soft high bandpass)
    const rainHissSrc = ctx.createBufferSource();
    rainHissSrc.buffer = this._whiteBuf;
    rainHissSrc.loop = true;
    const rainHissFilter = ctx.createBiquadFilter();
    rainHissFilter.type = 'bandpass';
    rainHissFilter.frequency.value = 3400;
    rainHissFilter.Q.value = 0.65;
    const rainHissGain = ctx.createGain();
    rainHissGain.gain.value = 0;
    rainHissSrc.connect(rainHissFilter);
    rainHissFilter.connect(rainHissGain);
    rainHissGain.connect(master);
    rainHissSrc.start(t0);
    this._rainHissSrc = rainHissSrc;
    this._rainHissFilter = rainHissFilter;
    this._rainHissGain = rainHissGain;

    // 3. Cyber-city low synth pad / distant electrical hum (A1 + E2 + sub A0)
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 175;
    padFilter.Q.value = 1.9;
    const padGain = ctx.createGain();
    padGain.gain.value = 0;

    const padOscA = ctx.createOscillator();
    padOscA.type = 'sawtooth';
    padOscA.frequency.value = 55.0; // A1
    const gA = ctx.createGain();
    gA.gain.value = 0.42;

    const padOscB = ctx.createOscillator();
    padOscB.type = 'triangle';
    padOscB.frequency.value = 82.62; // E2 slightly detuned warm fifth
    const gB = ctx.createGain();
    gB.gain.value = 0.34;

    const padSubOsc = ctx.createOscillator();
    padSubOsc.type = 'sine';
    padSubOsc.frequency.value = 55.28; // slow beating shimmer
    const gSub = ctx.createGain();
    gSub.gain.value = 0.45;

    const padLfo = ctx.createOscillator();
    padLfo.type = 'sine';
    padLfo.frequency.value = 0.085;
    const padLfoDepth = ctx.createGain();
    padLfoDepth.gain.value = 48;
    padLfo.connect(padLfoDepth);
    padLfoDepth.connect(padFilter.frequency);

    padOscA.connect(gA);
    padOscB.connect(gB);
    padSubOsc.connect(gSub);
    gA.connect(padFilter);
    gB.connect(padFilter);
    gSub.connect(padFilter);
    padFilter.connect(padGain);
    padGain.connect(master);

    padOscA.start(t0);
    padOscB.start(t0);
    padSubOsc.start(t0);
    padLfo.start(t0);
    this._padOscA = padOscA;
    this._padOscB = padOscB;
    this._padSubOsc = padSubOsc;
    this._padLfo = padLfo;
    this._padLfoDepth = padLfoDepth;
    this._padFilter = padFilter;
    this._padGain = padGain;

    // 4. Distant urban rumble / highway traffic wash
    const washSrc = ctx.createBufferSource();
    washSrc.buffer = this._pinkBuf;
    washSrc.loop = true;
    const washFilter = ctx.createBiquadFilter();
    washFilter.type = 'lowpass';
    washFilter.frequency.value = 210;
    washFilter.Q.value = 0.7;
    const washGain = ctx.createGain();
    washGain.gain.value = 0;
    washSrc.connect(washFilter);
    washFilter.connect(washGain);
    washGain.connect(master);
    washSrc.start(t0);
    this._cityWashSrc = washSrc;
    this._cityWashFilter = washFilter;
    this._cityWashGain = washGain;
  }

  _applyMasterGain() {
    if (!this._ctx || !this._masterGain) return;
    const now = this._ctx.currentTime;
    const target = this._muted ? 0 : this._volume;
    const g = this._masterGain.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(target, now, 0.035);
  }

  _silenceAmbient(tau = 0.09) {
    if (!this._ctx) return;
    const now = this._ctx.currentTime;
    if (this._rainLowGain) this._rainLowGain.gain.setTargetAtTime(0, now, tau);
    if (this._rainHissGain) this._rainHissGain.gain.setTargetAtTime(0, now, tau);
    if (this._padGain) this._padGain.gain.setTargetAtTime(0, now, tau);
    if (this._cityWashGain) this._cityWashGain.gain.setTargetAtTime(0, now, tau);
  }

  /**
   * Syncs the Web Audio 3D listener pose to the active camera every frame.
   * @param {Float32Array | number[]} camPos
   * @param {Float32Array | number[]} camFwd
   * @param {Float32Array | number[]} [camUp]
   */
  updateListener(camPos, camFwd, camUp = [0, 1, 0]) {
    if (!this._ctx || !this._ctx.listener || !camPos || !camFwd) return;
    const l = /** @type {any} */ (this._ctx.listener);
    const now = this._ctx.currentTime;
    const px = Number(camPos[0]) || 0;
    const py = Number(camPos[1]) || 0;
    const pz = Number(camPos[2]) || 0;
    const fx = Number(camFwd[0]) || 0;
    const fy = Number(camFwd[1]) || 0;
    const fz = Number(camFwd[2]) || -1;
    const ux = Number(camUp[0]) || 0;
    const uy = Number(camUp[1]) || 1;
    const uz = Number(camUp[2]) || 0;

    if (l.positionX && typeof l.positionX.setTargetAtTime === 'function') {
      l.positionX.setTargetAtTime(px, now, 0.025);
      l.positionY.setTargetAtTime(py, now, 0.025);
      l.positionZ.setTargetAtTime(pz, now, 0.025);
      l.forwardX.setTargetAtTime(fx, now, 0.025);
      l.forwardY.setTargetAtTime(fy, now, 0.025);
      l.forwardZ.setTargetAtTime(fz, now, 0.025);
      l.upX.setTargetAtTime(ux, now, 0.025);
      l.upY.setTargetAtTime(uy, now, 0.025);
      l.upZ.setTargetAtTime(uz, now, 0.025);
    } else if (typeof l.setPosition === 'function' && typeof l.setOrientation === 'function') {
      l.setPosition(px, py, pz);
      l.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  /**
   * Drives ambient rain hiss, low cyber-city synth pad, and distant urban hum.
   * @param {Float32Array | number[] | null} telemetry
   * @param {Float32Array | number[] | null} camPos
   * @param {number} dt
   * @param {boolean} [paused]
   * @param {{ rainOn?: boolean, rushHour?: boolean, neonIntensity?: number, blackout?: number } | null} [overrides]
   */
  updateAmbient(telemetry, camPos, dt, paused = false, overrides = null) {
    if (this._disposed || !this._ctx || !this._rainLowGain || !this._padGain || !this._cityWashGain) return;
    if (this._muted || paused) {
      this._silenceAmbient(0.06);
      return;
    }

    const step = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0.016;
    this._ambientClock += step;
    const t = this._ambientClock;
    const now = this._ctx.currentTime;

    const tel = telemetry && telemetry.length >= 21 ? telemetry : null;
    const rainOn = overrides && overrides.rainOn !== undefined
      ? (overrides.rainOn ? 1 : 0)
      : tel
        ? clamp(Number(tel[12]) || 0, 0, 1)
        : 1;
    const neonIntensity = overrides && overrides.neonIntensity !== undefined
      ? clamp(Number(overrides.neonIntensity) || 0, 0, 2)
      : tel
        ? clamp(Number(tel[13]) || 1.0, 0, 2)
        : 1.0;
    const rushHour = overrides && overrides.rushHour !== undefined
      ? (overrides.rushHour ? 1 : 0)
      : tel
        ? clamp(Number(tel[19]) || 0, 0, 1)
        : 0;
    const blackout = overrides && overrides.blackout !== undefined
      ? clamp(Number(overrides.blackout) || 0, 0, 1)
      : tel
        ? clamp(Number(tel[20]) || 0, 0, 1)
        : 0.0;

    // Smooth rain crossfade
    this._rainBlend += (rainOn - this._rainBlend) * (1 - Math.exp(-3.0 * step));

    // Camera altitude shapes perspective: closer to street = crisper rain, high sky = warmer city hum
    const camY = camPos ? Math.max(0, Number(camPos[1]) || 0) : 60;
    const altNorm = clamp((camY - 16) / 240, 0, 1);

    const rainShimmer = 0.88 + 0.12 * Math.sin(t * 0.37) * Math.sin(t * 0.19 + 0.8);
    const rainLowTarget = this._rainBlend * (0.062 - altNorm * 0.026) * rainShimmer;
    const rainHissTarget = this._rainBlend * (0.032 - altNorm * 0.021) * rainShimmer;
    this._rainLowFilter.frequency.setTargetAtTime(1450 - altNorm * 580 + Math.sin(t * 0.25) * 90, now, 0.16);
    this._rainHissFilter.frequency.setTargetAtTime(3800 - altNorm * 1450, now, 0.16);
    this._rainLowGain.gain.setTargetAtTime(Math.max(0, rainLowTarget), now, 0.15);
    this._rainHissGain.gain.setTargetAtTime(Math.max(0, rainHissTarget), now, 0.15);

    // Subtle cyber pad modulation — breathes slowly and dips during power surge blackout
    const powerScale = clamp(1.0 - blackout * 0.68, 0.22, 1.0);
    const neonLift = clamp(0.75 + neonIntensity * 0.25, 0.65, 1.35);
    const slowSwell = 0.82 + 0.18 * Math.sin(t * 0.14);
    const padTarget = (0.044 + altNorm * 0.028) * powerScale * neonLift * slowSwell;
    const padCutoff = (155 + altNorm * 95 + rushHour * 42 + Math.sin(t * 0.11) * 28) * powerScale;
    this._padFilter.frequency.setTargetAtTime(clamp(padCutoff, 75, 420), now, 0.22);
    this._padGain.gain.setTargetAtTime(padTarget, now, 0.2);

    // Distant chord drift (very subtle harmonic motion on pad upper voice)
    if (this._padOscB) {
      const chordLift = blackout > 0.3 ? 73.42 : 82.62; // drops E2 -> D2 briefly in blackout
      this._padOscB.frequency.setTargetAtTime(chordLift + Math.sin(t * 0.09) * 0.25, now, 0.35);
    }

    // Urban low traffic wash
    const washTarget = (0.024 + rushHour * 0.026 + altNorm * 0.018) * (0.9 + 0.1 * Math.sin(t * 0.43));
    const washCutoff = 190 + rushHour * 140 + altNorm * 110;
    this._cityWashFilter.frequency.setTargetAtTime(washCutoff, now, 0.18);
    this._cityWashGain.gain.setTargetAtTime(washTarget, now, 0.16);
  }

  _createSpatialEmitter(x, y, z, vx, vy, vz, dist, dur, t0, fallbackPan, kind = 0) {
    const ctx = this._ctx;
    if (!ctx || !this._masterGain) return { node: null, manualAtt: 1 };

    const isBig = kind === AUDIO_CUE_SURGE || kind === AUDIO_CUE_SIREN;
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    const minCutoff = isBig ? 2800 : 1850;
    lpf.frequency.value = clamp(12000 * Math.exp(-dist * (isBig ? 0.0045 : 0.009)), minCutoff, 12000);
    lpf.Q.value = 0.6;
    lpf.connect(this._masterGain);

    if (typeof ctx.createPanner === 'function') {
      const p = ctx.createPanner();
      try {
        p.panningModel = 'HRTF';
      } catch (_err) {
        p.panningModel = 'equalpower';
      }
      p.distanceModel = 'inverse';
      p.refDistance = isBig ? 65.0 : 28.0;
      p.rolloffFactor = isBig ? 0.35 : 0.58;
      p.maxDistance = 420.0;

      const x1 = x + vx * dur;
      const y1 = y + vy * dur;
      const z1 = z + vz * dur;
      const pa = /** @type {any} */ (p);
      if (pa.positionX && typeof pa.positionX.setValueAtTime === 'function') {
        pa.positionX.setValueAtTime(x, t0);
        pa.positionY.setValueAtTime(y, t0);
        pa.positionZ.setValueAtTime(z, t0);
        pa.positionX.linearRampToValueAtTime(x1, t0 + dur);
        pa.positionY.linearRampToValueAtTime(y1, t0 + dur);
        pa.positionZ.linearRampToValueAtTime(z1, t0 + dur);
      } else if (typeof p.setPosition === 'function') {
        p.setPosition(x, y, z);
      }
      p.connect(lpf);
      return { node: p, manualAtt: 1.0 };
    }

    if (typeof ctx.createStereoPanner === 'function') {
      const sp = ctx.createStereoPanner();
      sp.pan.value = clamp(fallbackPan, -0.9, 0.9);
      sp.connect(lpf);
      return { node: sp, manualAtt: clamp(36.0 / (36.0 + dist), 0.14, 1.0) };
    }

    return { node: lpf, manualAtt: clamp(36.0 / (36.0 + dist), 0.14, 1.0) };
  }

  _claimVoice(holdSec) {
    if (this._activeVoices >= MAX_ACTIVE_VOICES) return false;
    this._activeVoices++;
    const ms = Math.max(40, Math.ceil((holdSec + 0.08) * 1000));
    setTimeout(() => {
      if (this._activeVoices > 0) this._activeVoices--;
    }, ms);
    return true;
  }

  _safeStop(node) {
    if (!node || typeof node.stop !== 'function') return;
    try { node.stop(); } catch (_err) {}
  }

  _safeDisconnect(node) {
    if (!node || typeof node.disconnect !== 'function') return;
    try { node.disconnect(); } catch (_err) {}
  }

  _recordCue(kind, entityId, pitch, dist, intensity) {
    const name = CUE_NAMES[kind] || `CUE_${kind}`;
    this._recentCues.unshift({
      kind,
      name,
      entityId: Number.isFinite(entityId) ? Math.round(entityId) : -1,
      pitch: Number.isFinite(pitch) ? pitch : 1,
      dist: Number.isFinite(dist) ? dist : 0,
      intensity: Number.isFinite(intensity) ? intensity : 0,
      at: nowMs(),
    });
    if (this._recentCues.length > MAX_RECENT_CUES) {
      this._recentCues.length = MAX_RECENT_CUES;
    }
  }

  /**
   * Plays drained ECS audio cues using 3D HRTF emitters and Doppler velocity ramps.
   * @param {Float32Array | number[]} cues
   * @param {Float32Array | number[]} camPos
   * @param {Float32Array | number[]} camRight
   * @param {boolean} [paused]
   */
  playEcsCues(cues, camPos, camRight, paused = false) {
    if (this._disposed || paused || !cues || cues.length < AUDIO_CUE_STRIDE) return;

    const camX = camPos ? Number(camPos[0]) || 0 : 0;
    const camY = camPos ? Number(camPos[1]) || 0 : 0;
    const camZ = camPos ? Number(camPos[2]) || 0 : 0;
    const rightX = camRight ? Number(camRight[0]) || 0 : 1;
    const rightZ = camRight ? Number(camRight[2]) || 0 : 0;

    const count = Math.floor(cues.length / AUDIO_CUE_STRIDE);
    const msNow = nowMs();
    const canPlay = Boolean(this._ctx && !this._muted && this._masterGain);
    const batchKindCount = Object.create(null);

    for (let i = 0; i < count; i++) {
      const o = i * AUDIO_CUE_STRIDE;
      const kind = Math.round(Number(cues[o]) || 0);
      if (kind < AUDIO_CUE_SIREN || kind > AUDIO_CUE_SURGE) continue;

      const seen = batchKindCount[kind] || 0;
      const allowChord = (kind === AUDIO_CUE_FLYBY && seen < 2) || (kind === AUDIO_CUE_CHIME && seen < 2);
      const minGap = CUE_MIN_INTERVAL_MS[kind] || 180;
      const prev = this._lastCueMs[kind] || 0;
      if (seen === 0) {
        if (msNow - prev < minGap) continue;
        this._lastCueMs[kind] = msNow;
      } else if (!allowChord) {
        continue;
      }
      batchKindCount[kind] = seen + 1;

      const x = Number(cues[o + 1]) || 0;
      const y = Number(cues[o + 2]) || 0;
      const z = Number(cues[o + 3]) || 0;
      const vx = Number(cues[o + 4]) || 0;
      const vy = Number(cues[o + 5]) || 0;
      const vz = Number(cues[o + 6]) || 0;
      const intensity = clamp(Number(cues[o + 7]) || 0.5, 0.02, 1.8);
      const pitch = clamp(Number(cues[o + 8]) || 1.0, 0.35, 2.5);
      const duration = clamp(Number(cues[o + 9]) || 0.45, 0.08, 3.2);
      const entityId = Number.isFinite(cues[o + 10]) ? Math.round(cues[o + 10]) : -1;
      const timbre = clamp(Number(cues[o + 11]) || Math.random(), 0, 1);

      const toX = x - camX;
      const toY = y - camY;
      const toZ = z - camZ;
      const dist = Math.hypot(toX, toY, toZ);
      const pan = clamp((toX * rightX + toZ * rightZ) / Math.max(dist, 4.0), -0.9, 0.9);
      const vRadial = dist > 0.25 ? (vx * toX + vy * toY + vz * toZ) / dist : 0;
      const doppler = clamp(1.0 / (1.0 + vRadial / SPEED_OF_SOUND), 0.9, 1.12);

      this._recordCue(kind, entityId, pitch, dist, intensity);

      if (!canPlay || !this._claimVoice(duration)) continue;

      const t0 = this._ctx.currentTime + seen * 0.06 + Math.random() * 0.025;
      const emitter = this._createSpatialEmitter(x, y, z, vx, vy, vz, dist, duration, t0, pan, kind);
      if (!emitter.node) continue;

      const effLevel = intensity * emitter.manualAtt;
      const effPitch = pitch * doppler;

      switch (kind) {
        case AUDIO_CUE_SIREN:
          this._playSiren(emitter.node, effLevel, effPitch, duration, pan, t0);
          break;
        case AUDIO_CUE_FLYBY:
          this._playFlyby(emitter.node, effLevel, effPitch, duration, timbre, t0);
          break;
        case AUDIO_CUE_HORN:
          this._playHorn(emitter.node, effLevel, effPitch, duration, timbre, t0);
          break;
        case AUDIO_CUE_NEON_HUM:
          this._playNeonHum(emitter.node, effLevel, effPitch, duration, timbre, t0);
          break;
        case AUDIO_CUE_CHIME:
          this._playChime(emitter.node, effLevel, effPitch, duration, timbre, t0);
          break;
        case AUDIO_CUE_SURGE:
          this._playSurge(emitter.node, effLevel, effPitch, duration, t0);
          break;
      }
    }
  }

  // Distant two-tone cyber siren sweep with soft wet-canyon slapback echo
  _playSiren(out, level, pitch, duration, pan, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.9, 2.8);
    const amp = clamp(level * 0.14, 0.008, 0.22);
    const hiHz = clamp(780 * pitch, 520, 1280);
    const loHz = hiHz * 0.78;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(loHz, t0);
    osc.frequency.linearRampToValueAtTime(hiHz, t0 + dur * 0.28);
    osc.frequency.linearRampToValueAtTime(loHz, t0 + dur * 0.62);
    osc.frequency.linearRampToValueAtTime(hiHz * 0.96, t0 + dur * 0.92);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = (hiHz + loHz) * 0.55;
    bp.Q.value = 3.2;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, t0 + dur * 0.12);
    env.gain.exponentialRampToValueAtTime(amp * 0.72, t0 + dur * 0.76);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(bp);
    bp.connect(env);
    env.connect(out);

    // Distant canyon echo
    if (typeof ctx.createDelay === 'function' && typeof ctx.createStereoPanner === 'function') {
      const delay = ctx.createDelay(0.8);
      delay.delayTime.value = 0.29;
      const echoLp = ctx.createBiquadFilter();
      echoLp.type = 'lowpass';
      echoLp.frequency.value = 1400;
      const echoGain = ctx.createGain();
      echoGain.gain.value = 0.26;
      const echoPan = ctx.createStereoPanner();
      echoPan.pan.value = clamp(-pan * 0.5, -0.85, 0.85);
      env.connect(delay);
      delay.connect(echoLp);
      echoLp.connect(echoGain);
      echoGain.connect(echoPan);
      echoPan.connect(this._masterGain);
    }

    osc.start(t0);
    osc.stop(t0 + dur + 0.06);
  }

  // Moving spinner/shuttle whoosh with subtle turbine whine
  _playFlyby(out, level, pitch, duration, timbre, t0) {
    const ctx = this._ctx;
    if (!ctx || !this._pinkBuf) return;
    const dur = clamp(duration, 0.35, 1.8);
    const amp = clamp(level * 0.32, 0.012, 0.42);
    const peakT = t0 + dur * (0.36 + timbre * 0.14);

    const src = ctx.createBufferSource();
    src.buffer = this._pinkBuf;
    src.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(clamp(320 * pitch, 180, 620), t0);
    bp.frequency.exponentialRampToValueAtTime(clamp(1240 * pitch, 650, 2300), peakT);
    bp.frequency.exponentialRampToValueAtTime(clamp(280 * pitch, 150, 560), t0 + dur);
    bp.Q.value = 1.15;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, peakT);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(bp);
    bp.connect(env);
    env.connect(out);
    src.start(t0, Math.random() * 1.6, dur + 0.05);

    // Anti-grav turbine whine
    const whine = ctx.createOscillator();
    whine.type = 'triangle';
    const wBase = clamp((150 + timbre * 95) * pitch, 110, 380);
    whine.frequency.setValueAtTime(wBase * 1.25, t0);
    whine.frequency.exponentialRampToValueAtTime(wBase * 0.72, t0 + dur);
    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.0001, t0);
    wg.gain.exponentialRampToValueAtTime(amp * 0.18, peakT);
    wg.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    whine.connect(wg);
    wg.connect(out);
    whine.start(t0);
    whine.stop(t0 + dur + 0.04);
  }

  // Short futuristic dual-tone horn blip
  _playHorn(out, level, pitch, duration, timbre, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.12, 0.55);
    const amp = clamp(level * 0.14, 0.008, 0.2);
    const f1 = clamp((280 + timbre * 90) * pitch, 190, 540);
    const f2 = f1 * (timbre > 0.5 ? 1.25 : 1.189); // major or minor third

    const filt = ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = f1 * 2.1;
    filt.Q.value = 1.8;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(amp, t0 + 0.014);
    env.gain.setValueAtTime(amp * 0.85, t0 + dur * 0.72);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const o1 = ctx.createOscillator();
    o1.type = 'sawtooth';
    o1.frequency.setValueAtTime(f1, t0);
    const o2 = ctx.createOscillator();
    o2.type = 'sawtooth';
    o2.frequency.setValueAtTime(f2, t0);

    o1.connect(filt);
    o2.connect(filt);
    filt.connect(env);
    env.connect(out);

    o1.start(t0);
    o2.start(t0);
    o1.stop(t0 + dur + 0.03);
    o2.stop(t0 + dur + 0.03);
  }

  // Subtle buzzing neon transformer harmonic burst
  _playNeonHum(out, level, pitch, duration, timbre, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.25, 1.4);
    const amp = clamp(level * 0.09, 0.005, 0.14);
    const baseHz = (timbre > 0.5 ? 120 : 100) * clamp(pitch, 0.75, 1.45);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(baseHz, t0);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = baseHz * 3.0;
    bp.Q.value = 4.2;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(amp, t0 + 0.02);
    env.gain.exponentialRampToValueAtTime(amp * 0.65, t0 + dur * 0.65);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    // Subtle electrical flicker AM
    const amGain = ctx.createGain();
    amGain.gain.value = 0.75;
    const amOsc = ctx.createOscillator();
    amOsc.type = 'square';
    amOsc.frequency.value = 18 + timbre * 22;
    const amDepth = ctx.createGain();
    amDepth.gain.value = 0.22;
    amOsc.connect(amDepth);
    amDepth.connect(amGain.gain);

    osc.connect(bp);
    bp.connect(env);
    env.connect(amGain);
    amGain.connect(out);

    osc.start(t0);
    amOsc.start(t0);
    osc.stop(t0 + dur + 0.04);
    amOsc.stop(t0 + dur + 0.04);
  }

  // Soft pentatonic cyberpunk crosswalk / transit chime
  _playChime(out, level, pitch, duration, timbre, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.35, 1.5);
    const amp = clamp(level * 0.14, 0.008, 0.22);
    const idx = Math.floor(timbre * CHIME_SCALE_HZ.length) % CHIME_SCALE_HZ.length;
    const f0 = CHIME_SCALE_HZ[idx] * clamp(pitch, 0.75, 1.5);

    const o1 = ctx.createOscillator();
    o1.type = 'sine';
    o1.frequency.setValueAtTime(f0, t0);

    const o2 = ctx.createOscillator();
    o2.type = 'triangle';
    o2.frequency.setValueAtTime(f0 * 2.0, t0);
    const g2 = ctx.createGain();
    g2.gain.value = 0.28;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, t0 + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    o1.connect(env);
    o2.connect(g2);
    g2.connect(env);
    env.connect(out);

    o1.start(t0);
    o2.start(t0);
    o1.stop(t0 + dur + 0.05);
    o2.stop(t0 + dur + 0.05);
  }

  // Deep sub-bass power surge drop + high-voltage crackle burst
  _playSurge(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.8, 2.4);
    const amp = clamp(level * 0.42, 0.04, 0.56);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(clamp(132 * pitch, 85, 190), t0);
    sub.frequency.exponentialRampToValueAtTime(32, t0 + dur * 0.72);

    const subEnv = ctx.createGain();
    subEnv.gain.setValueAtTime(0.0001, t0);
    subEnv.gain.linearRampToValueAtTime(amp, t0 + 0.018);
    subEnv.gain.exponentialRampToValueAtTime(amp * 0.36, t0 + dur * 0.45);
    subEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    sub.connect(subEnv);
    subEnv.connect(out);
    sub.start(t0);
    sub.stop(t0 + dur + 0.08);

    // Electric arc crackle burst
    if (this._whiteBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this._whiteBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2800, t0);
      bp.frequency.exponentialRampToValueAtTime(520, t0 + dur * 0.45);
      bp.Q.value = 1.6;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t0);
      ng.gain.linearRampToValueAtTime(amp * 0.28, t0 + 0.008);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.48);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      src.start(t0, Math.random() * 0.9, dur * 0.52);
    }
  }
}
