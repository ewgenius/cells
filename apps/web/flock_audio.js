// Flock 3D — Zero-dependency Web Audio API 3D HRTF per-bird emitter soundscape
// Matches examples/flock audio cue ABI stride-12 layout:
// [kind, x, y, z, vx, vy, vz, intensity, pitch, duration, bird_id, timbre_seed]

export const AUDIO_CUE_STRIDE = 12;
export const AUDIO_CUE_CHIRP = 1;
export const AUDIO_CUE_SQUAWK = 2;
export const AUDIO_CUE_TRILL = 3;
export const AUDIO_CUE_WING_WHOOSH = 4;
export const AUDIO_CUE_HAWK_CRY = 5;
export const AUDIO_CUE_PLOP = 6;
export const AUDIO_CUE_SPLASH = 7;

const MAX_RECENT_CUES = 16;
const MAX_ACTIVE_VOICES = 14;
const SPEED_OF_SOUND = 343.0;

const CUE_NAMES = Object.freeze({
  [AUDIO_CUE_CHIRP]: 'CHIRP',
  [AUDIO_CUE_SQUAWK]: 'SQUAWK',
  [AUDIO_CUE_TRILL]: 'TRILL',
  [AUDIO_CUE_WING_WHOOSH]: 'WHOOSH',
  [AUDIO_CUE_HAWK_CRY]: 'HAWK',
  [AUDIO_CUE_PLOP]: 'PLOP',
  [AUDIO_CUE_SPLASH]: 'SPLASH',
});

// Relaxed per-kind spacing (ms) so multiple individual 3D birds overlap naturally.
const CUE_MIN_INTERVAL_MS = Object.freeze({
  [AUDIO_CUE_CHIRP]: 34,
  [AUDIO_CUE_SQUAWK]: 85,
  [AUDIO_CUE_TRILL]: 110,
  [AUDIO_CUE_WING_WHOOSH]: 180,
  [AUDIO_CUE_HAWK_CRY]: 1300,
  [AUDIO_CUE_PLOP]: 120,
  [AUDIO_CUE_SPLASH]: 240,
});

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

export class FlockAudioEngine {
  /**
   * @param {{ muted?: boolean, volume?: number }} [options]
   */
  constructor({ muted = false, volume = 0.72 } = {}) {
    this._muted = Boolean(muted);
    this._volume = clamp(Number.isFinite(volume) ? volume : 0.72, 0, 1);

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

    /** @type {AudioBufferSourceNode | null} */
    this._breezeSrc = null;
    /** @type {BiquadFilterNode | null} */
    this._breezeFilter = null;
    /** @type {GainNode | null} */
    this._breezeGain = null;

    /** @type {AudioBufferSourceNode | null} */
    this._murmurSrc = null;
    /** @type {BiquadFilterNode | null} */
    this._murmurFilter = null;
    /** @type {GainNode | null} */
    this._murmurGain = null;

    // 3-layer aerodynamic flight-wind bus (Follow Bird & Hawk 3P)
    /** @type {AudioBufferSourceNode | null} */
    this._flightLowSrc = null;
    /** @type {BiquadFilterNode | null} */
    this._flightLowFilter = null;
    /** @type {StereoPannerNode | null} */
    this._flightLowPan = null;
    /** @type {GainNode | null} */
    this._flightLowGain = null;

    /** @type {AudioBufferSourceNode | null} */
    this._flightAirSrc = null;
    /** @type {BiquadFilterNode | null} */
    this._flightAirFilter = null;
    /** @type {StereoPannerNode | null} */
    this._flightAirPan = null;
    /** @type {GainNode | null} */
    this._flightAirGain = null;
    /** @type {OscillatorNode | null} */
    this._flightLfo = null;
    /** @type {GainNode | null} */
    this._flightLfoDepth = null;

    /** @type {AudioBufferSourceNode | null} */
    this._flightWhistleSrc = null;
    /** @type {BiquadFilterNode | null} */
    this._flightWhistleFilter = null;
    /** @type {GainNode | null} */
    this._flightWhistleGain = null;

    this._ambientClock = 0;
    this._activeVoices = 0;
    this._lastCueMs = Object.create(null);
    /** @type {Array<{ kind: number, name: string, birdId: number, pitch: number, dist: number, intensity: number, at: number }>} */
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
    this._safeStop(this._breezeSrc);
    this._safeStop(this._murmurSrc);
    this._safeStop(this._flightLowSrc);
    this._safeStop(this._flightAirSrc);
    this._safeStop(this._flightLfo);
    this._safeStop(this._flightWhistleSrc);
    this._safeDisconnect(this._breezeSrc);
    this._safeDisconnect(this._breezeFilter);
    this._safeDisconnect(this._breezeGain);
    this._safeDisconnect(this._murmurSrc);
    this._safeDisconnect(this._murmurFilter);
    this._safeDisconnect(this._murmurGain);
    this._safeDisconnect(this._flightLowSrc);
    this._safeDisconnect(this._flightLowFilter);
    this._safeDisconnect(this._flightLowPan);
    this._safeDisconnect(this._flightLowGain);
    this._safeDisconnect(this._flightAirSrc);
    this._safeDisconnect(this._flightAirFilter);
    this._safeDisconnect(this._flightAirPan);
    this._safeDisconnect(this._flightAirGain);
    this._safeDisconnect(this._flightLfo);
    this._safeDisconnect(this._flightLfoDepth);
    this._safeDisconnect(this._flightWhistleSrc);
    this._safeDisconnect(this._flightWhistleFilter);
    this._safeDisconnect(this._flightWhistleGain);
    this._safeDisconnect(this._limiter);
    this._safeDisconnect(this._masterGain);
    this._breezeSrc = null;
    this._breezeFilter = null;
    this._breezeGain = null;
    this._murmurSrc = null;
    this._murmurFilter = null;
    this._murmurGain = null;
    this._flightLowSrc = null;
    this._flightLowFilter = null;
    this._flightLowPan = null;
    this._flightLowGain = null;
    this._flightAirSrc = null;
    this._flightAirFilter = null;
    this._flightAirPan = null;
    this._flightAirGain = null;
    this._flightLfo = null;
    this._flightLfoDepth = null;
    this._flightWhistleSrc = null;
    this._flightWhistleFilter = null;
    this._flightWhistleGain = null;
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
      lim.threshold.value = -10;
      lim.knee.value = 14;
      lim.ratio.value = 8;
      lim.attack.value = 0.004;
      lim.release.value = 0.14;
      master.connect(lim);
      lim.connect(ctx.destination);
      this._limiter = lim;
    } else {
      master.connect(ctx.destination);
    }

    this._whiteBuf = createNoiseBuffer(ctx, 2.0, false);
    this._pinkBuf = createNoiseBuffer(ctx, 3.0, true);

    const breezeSrc = ctx.createBufferSource();
    breezeSrc.buffer = this._pinkBuf;
    breezeSrc.loop = true;
    const breezeFilter = ctx.createBiquadFilter();
    breezeFilter.type = 'lowpass';
    breezeFilter.frequency.value = 340;
    breezeFilter.Q.value = 0.7;
    const breezeGain = ctx.createGain();
    breezeGain.gain.value = 0;
    breezeSrc.connect(breezeFilter);
    breezeFilter.connect(breezeGain);
    breezeGain.connect(master);
    breezeSrc.start(ctx.currentTime);
    this._breezeSrc = breezeSrc;
    this._breezeFilter = breezeFilter;
    this._breezeGain = breezeGain;

    const murmurSrc = ctx.createBufferSource();
    murmurSrc.buffer = this._pinkBuf;
    murmurSrc.loop = true;
    const murmurFilter = ctx.createBiquadFilter();
    murmurFilter.type = 'bandpass';
    murmurFilter.frequency.value = 620;
    murmurFilter.Q.value = 0.9;
    const murmurGain = ctx.createGain();
    murmurGain.gain.value = 0;
    murmurSrc.connect(murmurFilter);
    murmurFilter.connect(murmurGain);
    murmurGain.connect(master);
    murmurSrc.start(ctx.currentTime);
    this._murmurSrc = murmurSrc;
    this._murmurFilter = murmurFilter;
    this._murmurGain = murmurGain;

    // 1. Low body airflow rush (pink noise -> LP -> optional StereoPanner -> gain)
    const flLowSrc = ctx.createBufferSource();
    flLowSrc.buffer = this._pinkBuf;
    flLowSrc.loop = true;
    const flLowFilter = ctx.createBiquadFilter();
    flLowFilter.type = 'lowpass';
    flLowFilter.frequency.value = 180;
    flLowFilter.Q.value = 0.8;
    const flLowGain = ctx.createGain();
    flLowGain.gain.value = 0;
    flLowSrc.connect(flLowFilter);
    if (typeof ctx.createStereoPanner === 'function') {
      const flLowPan = ctx.createStereoPanner();
      flLowPan.pan.value = 0;
      flLowFilter.connect(flLowPan);
      flLowPan.connect(flLowGain);
      this._flightLowPan = flLowPan;
    } else {
      flLowFilter.connect(flLowGain);
    }
    flLowGain.connect(master);
    flLowSrc.start(ctx.currentTime);
    this._flightLowSrc = flLowSrc;
    this._flightLowFilter = flLowFilter;
    this._flightLowGain = flLowGain;

    // 2. Mid/high feathered air-whoosh (white noise -> modulated BP -> optional StereoPanner -> gain)
    const flAirSrc = ctx.createBufferSource();
    flAirSrc.buffer = this._whiteBuf;
    flAirSrc.loop = true;
    const flAirFilter = ctx.createBiquadFilter();
    flAirFilter.type = 'bandpass';
    flAirFilter.frequency.value = 720;
    flAirFilter.Q.value = 1.8;
    const flAirGain = ctx.createGain();
    flAirGain.gain.value = 0;
    const flLfo = ctx.createOscillator();
    flLfo.type = 'sine';
    flLfo.frequency.value = 2.6;
    const flLfoDepth = ctx.createGain();
    flLfoDepth.gain.value = 40;
    flLfo.connect(flLfoDepth);
    flLfoDepth.connect(flAirFilter.frequency);
    flAirSrc.connect(flAirFilter);
    if (typeof ctx.createStereoPanner === 'function') {
      const flAirPan = ctx.createStereoPanner();
      flAirPan.pan.value = 0;
      flAirFilter.connect(flAirPan);
      flAirPan.connect(flAirGain);
      this._flightAirPan = flAirPan;
    } else {
      flAirFilter.connect(flAirGain);
    }
    flAirGain.connect(master);
    flAirSrc.start(ctx.currentTime);
    flLfo.start(ctx.currentTime);
    this._flightAirSrc = flAirSrc;
    this._flightAirFilter = flAirFilter;
    this._flightAirGain = flAirGain;
    this._flightLfo = flLfo;
    this._flightLfoDepth = flLfoDepth;

    // 3. High-speed dive whistle (narrow BP on white noise)
    const flWhSrc = ctx.createBufferSource();
    flWhSrc.buffer = this._whiteBuf;
    flWhSrc.loop = true;
    const flWhFilter = ctx.createBiquadFilter();
    flWhFilter.type = 'bandpass';
    flWhFilter.frequency.value = 1280;
    flWhFilter.Q.value = 6.2;
    const flWhGain = ctx.createGain();
    flWhGain.gain.value = 0;
    flWhSrc.connect(flWhFilter);
    flWhFilter.connect(flWhGain);
    flWhGain.connect(master);
    flWhSrc.start(ctx.currentTime);
    this._flightWhistleSrc = flWhSrc;
    this._flightWhistleFilter = flWhFilter;
    this._flightWhistleGain = flWhGain;
  }

  _applyMasterGain() {
    if (!this._ctx || !this._masterGain) return;
    const now = this._ctx.currentTime;
    const target = this._muted ? 0 : this._volume;
    const g = this._masterGain.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(target, now, 0.03);
  }

  _silenceAmbient(tau = 0.08) {
    if (!this._ctx) return;
    const now = this._ctx.currentTime;
    if (this._breezeGain) this._breezeGain.gain.setTargetAtTime(0, now, tau);
    if (this._murmurGain) this._murmurGain.gain.setTargetAtTime(0, now, tau);
    if (this._flightLowGain) this._flightLowGain.gain.setTargetAtTime(0, now, tau);
    if (this._flightAirGain) this._flightAirGain.gain.setTargetAtTime(0, now, tau);
    if (this._flightWhistleGain) this._flightWhistleGain.gain.setTargetAtTime(0, now, tau);
  }

  /**
   * Drives the 3-layer aerodynamic flight-wind bus from relative airspeed & wind angle.
   * @param {{ active?: boolean, ias?: number, headwind?: number, crosswind?: number, dive?: number, bank?: number, windSpeed?: number } | null} flightWind
   * @param {number} dt
   * @param {boolean} [paused]
   */
  updateFlightWind(flightWind, dt, paused = false) {
    if (this._disposed || !this._ctx || !this._flightLowGain || !this._flightAirGain || !this._flightWhistleGain) return;
    const now = this._ctx.currentTime;
    if (!flightWind || !flightWind.active || paused || this._muted) {
      this._flightLowGain.gain.setTargetAtTime(0, now, 0.14);
      this._flightAirGain.gain.setTargetAtTime(0, now, 0.14);
      this._flightWhistleGain.gain.setTargetAtTime(0, now, 0.14);
      return;
    }

    const step = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0.016;
    const ias = Math.max(0, Number(flightWind.ias) || 0);
    const headwind = clamp(Number(flightWind.headwind) || 0, -1, 1);
    const crosswind = clamp(Number(flightWind.crosswind) || 0, -1, 1);
    const dive = clamp(Number(flightWind.dive) || 0, 0, 1);
    const bankAbs = clamp(Math.abs(Number(flightWind.bank) || 0), 0, 1.2);
    const windSpeed = clamp(Number(flightWind.windSpeed) || 0, 0, 15);

    const iasNorm = clamp((ias - 3.5) / 26.0, 0, 1.35);
    const headFactor = 1.0 + headwind * 0.24; // Sharper into headwind, softer tailwind
    const crossAbs = Math.abs(crosswind);
    const panVal = clamp(crosswind * 0.55, -0.6, 0.6);

    const lowFreq = clamp(140 + iasNorm * 380 + dive * 120 + headwind * 45, 140, 640);
    const lowGain = clamp((iasNorm * 0.17 + dive * 0.06 + bankAbs * 0.03) * (0.9 + 0.18 * headFactor), 0, 0.28);

    const airFreq = clamp(520 + iasNorm * 1380 + headwind * 320 + dive * 420, 520, 2600);
    const airQ = clamp(1.6 + crossAbs * 0.8 + dive * 0.6, 1.6, 3.0);
    const airGain = clamp((Math.pow(clamp(iasNorm, 0, 1.25), 1.25) * 0.14 + dive * 0.075 + crossAbs * windSpeed * 0.005) * headFactor, 0, 0.26);

    const lfoFreq = clamp(2.1 + crossAbs * 2.8 + bankAbs * 2.2 + iasNorm * 1.4, 1.8, 7.5);
    const lfoDepth = clamp(35 + crossAbs * 190 + bankAbs * 135 + iasNorm * 95, 25, 420);

    const whistleAmt = clamp(Math.max((ias - 17.0) / 14.0, (dive - 0.2) / 0.8), 0, 1);
    const whistleFreq = clamp(950 + iasNorm * 820 + dive * 480 + headwind * 110, 950, 2400);
    const whistleGain = clamp(whistleAmt * whistleAmt * 0.075, 0, 0.09);

    const tau = clamp(0.055 + step * 0.2, 0.04, 0.12);
    if (this._flightLowFilter) this._flightLowFilter.frequency.setTargetAtTime(lowFreq, now, tau);
    if (this._flightLowPan) this._flightLowPan.pan.setTargetAtTime(panVal, now, 0.08);
    this._flightLowGain.gain.setTargetAtTime(lowGain, now, tau);

    if (this._flightAirFilter) {
      this._flightAirFilter.frequency.setTargetAtTime(airFreq, now, tau);
      this._flightAirFilter.Q.setTargetAtTime(airQ, now, 0.08);
    }
    if (this._flightAirPan) this._flightAirPan.pan.setTargetAtTime(panVal, now, 0.08);
    if (this._flightLfo) this._flightLfo.frequency.setTargetAtTime(lfoFreq, now, 0.1);
    if (this._flightLfoDepth) this._flightLfoDepth.gain.setTargetAtTime(lfoDepth, now, 0.1);
    this._flightAirGain.gain.setTargetAtTime(airGain, now, tau);

    if (this._flightWhistleFilter) this._flightWhistleFilter.frequency.setTargetAtTime(whistleFreq, now, tau);
    this._flightWhistleGain.gain.setTargetAtTime(whistleGain, now, tau);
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
      l.positionX.setTargetAtTime(px, now, 0.02);
      l.positionY.setTargetAtTime(py, now, 0.02);
      l.positionZ.setTargetAtTime(pz, now, 0.02);
      l.forwardX.setTargetAtTime(fx, now, 0.02);
      l.forwardY.setTargetAtTime(fy, now, 0.02);
      l.forwardZ.setTargetAtTime(fz, now, 0.02);
      l.upX.setTargetAtTime(ux, now, 0.02);
      l.upY.setTargetAtTime(uy, now, 0.02);
      l.upZ.setTargetAtTime(uz, now, 0.02);
    } else if (typeof l.setPosition === 'function' && typeof l.setOrientation === 'function') {
      l.setPosition(px, py, pz);
      l.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  /**
   * Creates a true 3D HRTF PannerNode moving along the bird's velocity vector
   * through a distance-dependent air-absorption low-pass filter.
   */
  _createSpatialEmitter(x, y, z, vx, vy, vz, dist, dur, t0, fallbackPan, kind = 0) {
    const ctx = this._ctx;
    if (!ctx || !this._masterGain) return { node: null, manualAtt: 1 };

    const isCarrying = kind === AUDIO_CUE_HAWK_CRY || kind === AUDIO_CUE_WING_WHOOSH || kind === AUDIO_CUE_SQUAWK;
    // Air absorption: distant birds sound warmer; burst/hawk events keep clearer presence across the lakefront.
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    const minCutoff = isCarrying ? 3600 : 2100;
    lpf.frequency.value = clamp(12000 * Math.exp(-dist * (isCarrying ? 0.014 : 0.022)), minCutoff, 12000);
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
      p.refDistance = isCarrying ? 36.0 : 18.0;
      p.rolloffFactor = isCarrying ? 0.45 : 0.72;
      p.maxDistance = 180.0;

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
      sp.pan.value = clamp(fallbackPan, -0.88, 0.88);
      sp.connect(lpf);
      return { node: sp, manualAtt: clamp(22.0 / (22.0 + dist), 0.14, 1.0) };
    }

    return { node: lpf, manualAtt: clamp(22.0 / (22.0 + dist), 0.14, 1.0) };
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

  _recordCue(kind, birdId, pitch, dist, intensity) {
    const name = CUE_NAMES[kind] || `CUE_${kind}`;
    this._recentCues.unshift({
      kind,
      name,
      birdId: Number.isFinite(birdId) ? Math.round(birdId) : -1,
      pitch: Number.isFinite(pitch) ? pitch : 0,
      dist: Number.isFinite(dist) ? dist : 0,
      intensity: Number.isFinite(intensity) ? intensity : 0,
      at: nowMs(),
    });
    if (this._recentCues.length > MAX_RECENT_CUES) {
      this._recentCues.length = MAX_RECENT_CUES;
    }
  }

  updateAmbient(telemetry, camPos, dt, paused = false, hawkPose = null, allowWhoosh = false) {
    if (this._disposed || !this._ctx || !this._breezeGain || !this._murmurGain) return;
    if (this._muted || paused) {
      this._silenceAmbient(0.05);
      return;
    }

    const step = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0.016;
    this._ambientClock += step;
    const t = this._ambientClock;
    const now = this._ctx.currentTime;

    const diveBoost = allowWhoosh && hawkPose ? clamp((Number(hawkPose.diveTuck) || 0) * 1.1, 0, 1.1) : 0;
    const gust = 0.5 + 0.35 * Math.sin(t * 0.21) + 0.15 * Math.sin(t * 0.53 + 1.1);
    this._breezeFilter.frequency.setTargetAtTime(260 + gust * 220 + diveBoost * 520, now, 0.14);
    this._breezeGain.gain.setTargetAtTime(0.026 + gust * 0.024 + diveBoost * 0.065, now, 0.12);

    let murmurAmp = 0.008;
    let murmurFreq = 520;
    if (telemetry && telemetry.length >= 16) {
      const total = Math.max(1, Number(telemetry[1]) || 1);
      const flying = Math.max(0, Number(telemetry[2]) || 0);
      const burst = Math.max(0, Number(telemetry[4]) || 0);
      const hawkOn = Number(telemetry[6]) > 0.5 || Boolean(hawkPose);
      const cx = Number(telemetry[13]) || 0;
      const cy = Number(telemetry[14]) || 9;
      const cz = Number(telemetry[15]) || 0;
      const camX = camPos ? Number(camPos[0]) || 0 : 0;
      const camY = camPos ? Number(camPos[1]) || 5 : 5;
      const camZ = camPos ? Number(camPos[2]) || 30 : 30;
      const dist = Math.hypot(cx - camX, cy - camY, cz - camZ);
      const prox = clamp(32.0 / (32.0 + dist), 0.18, 1.0);
      const burstRatio = clamp(burst / total, 0, 1);
      const airborneRatio = clamp((flying + burst * 2.2) / total, 0, 2.2);
      const flutter = 0.78 + 0.22 * Math.sin(t * (hawkOn ? 9.5 : 5.8)) * Math.sin(t * 2.3 + 0.7);
      const hawkLift = hawkOn ? 1.48 + diveBoost * 0.35 : 1.0;

      if (allowWhoosh) {
        murmurAmp = clamp(0.012 + prox * airborneRatio * 0.085 * flutter * hawkLift + burstRatio * 0.12, 0, 0.26);
        murmurFreq = 460 + prox * 380 + burstRatio * 680 + (hawkOn ? 240 : 0) + diveBoost * 340 + Math.sin(t * 1.4) * 55;
      } else {
        murmurAmp = clamp(0.006 + prox * clamp(flying / total, 0, 1) * 0.028 * flutter, 0, 0.038);
        murmurFreq = 420 + prox * 220 + Math.sin(t * 1.2) * 35;
      }
    }

    this._murmurFilter.frequency.setTargetAtTime(murmurFreq, now, 0.10);
    this._murmurGain.gain.setTargetAtTime(murmurAmp, now, 0.10);
  }

  playEcsCues(cues, camPos, camRight, paused = false, allowWhoosh = false) {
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
      if (kind < AUDIO_CUE_CHIRP || kind > AUDIO_CUE_SPLASH) continue;
      if (kind === AUDIO_CUE_WING_WHOOSH && !allowWhoosh) continue;

      const seenInBatch = batchKindCount[kind] || 0;
      const allowChord = (kind === AUDIO_CUE_SQUAWK && seenInBatch < 4) || (kind === AUDIO_CUE_WING_WHOOSH && seenInBatch < 2);
      const minGap = CUE_MIN_INTERVAL_MS[kind] || 40;
      const prev = this._lastCueMs[kind] || 0;
      if (seenInBatch === 0) {
        if (msNow - prev < minGap) continue;
        this._lastCueMs[kind] = msNow;
      } else if (!allowChord) {
        continue;
      }
      batchKindCount[kind] = seenInBatch + 1;

      const x = Number(cues[o + 1]) || 0;
      const y = Number(cues[o + 2]) || 0;
      const z = Number(cues[o + 3]) || 0;
      const vx = Number(cues[o + 4]) || 0;
      const vy = Number(cues[o + 5]) || 0;
      const vz = Number(cues[o + 6]) || 0;
      const intensity = clamp(Number(cues[o + 7]) || 0.5, 0.02, 1.8);
      const pitch = clamp(Number(cues[o + 8]) || 1.0, 0.35, 2.8);
      const duration = clamp(Number(cues[o + 9]) || 0.16, 0.05, 2.5);
      const birdId = Number.isFinite(cues[o + 10]) ? Math.round(cues[o + 10]) : -1;
      const timbre = clamp(Number(cues[o + 11]) || Math.random(), 0, 1);

      const toX = x - camX;
      const toY = y - camY;
      const toZ = z - camZ;
      const dist = Math.hypot(toX, toY, toZ);
      const pan = clamp((toX * rightX + toZ * rightZ) / Math.max(dist, 2.0), -0.88, 0.88);
      // Radial speed toward/away from camera drives subtle Doppler shift.
      const vRadial = dist > 0.2 ? (vx * toX + vy * toY + vz * toZ) / dist : 0;
      const doppler = clamp(1.0 / (1.0 + vRadial / SPEED_OF_SOUND), 0.92, 1.09);

      this._recordCue(kind, birdId, pitch, dist, intensity);

      if (!canPlay || !this._claimVoice(duration)) continue;

      const chordStagger = seenInBatch * 0.055;
      const jitterDelay = chordStagger + Math.random() * 0.038;
      const t0 = this._ctx.currentTime + jitterDelay;
      const emitter = this._createSpatialEmitter(x, y, z, vx, vy, vz, dist, duration, t0, pan, kind);
      if (!emitter.node) continue;

      const effLevel = intensity * emitter.manualAtt;
      const effPitch = pitch * doppler;

      switch (kind) {
        case AUDIO_CUE_CHIRP:
          this._playChirpMotif(emitter.node, effLevel, effPitch, duration, timbre, t0);
          break;
        case AUDIO_CUE_SQUAWK:
          this._playSquawkMotif(emitter.node, effLevel, effPitch, duration, timbre, t0);
          break;
        case AUDIO_CUE_TRILL:
          this._playTrillMotif(emitter.node, effLevel, effPitch, duration, timbre, t0);
          break;
        case AUDIO_CUE_WING_WHOOSH:
          this._playWingFlutter(emitter.node, effLevel, effPitch, duration, timbre, t0);
          break;
        case AUDIO_CUE_HAWK_CRY:
          this._playHawkCry(emitter.node, effLevel, effPitch, duration, pan, t0);
          break;
        case AUDIO_CUE_PLOP:
          this._playWaterPlop(emitter.node, effLevel, effPitch, duration, t0);
          break;
        case AUDIO_CUE_SPLASH:
          this._playWaterSplash(emitter.node, effLevel, effPitch, duration, t0);
          break;
      }
    }
  }

  // 5 randomized starling chirp motifs selected per bird via timbre_seed
  _playChirpMotif(out, level, pitch, duration, timbre, t0) {
    const motif = Math.floor(timbre * 5) % 5;
    if (motif === 1) {
      // Rapid double-note "chip-chip"
      this._synthSyrinxNote(out, level * 0.9, pitch * 1.05, duration * 0.44, t0, 1.28, 0.78);
      this._synthSyrinxNote(out, level * 0.75, pitch * (0.94 + Math.random() * 0.16), duration * 0.44, t0 + duration * 0.52, 1.32, 0.72);
    } else if (motif === 2) {
      // Ascending twilight whistle
      this._synthSyrinxNote(out, level * 0.85, pitch * 0.92, duration * 0.95, t0, 1.52, 1.46);
    } else if (motif === 3) {
      // Triple descending twitter "ti-ti-ti"
      for (let s = 0; s < 3; s++) {
        this._synthSyrinxNote(out, level * (0.8 - s * 0.12), pitch * (1.14 - s * 0.11), duration * 0.28, t0 + s * duration * 0.32, 1.22, 0.84);
      }
    } else if (motif === 4) {
      // Starling click-chirp (sharp beak click + harmonic glide)
      this._synthBeakClick(out, level * 0.65, t0);
      this._synthSyrinxNote(out, level * 0.92, pitch, duration * 0.86, t0 + 0.016, 1.38, 0.82);
    } else {
      // Crisp rising-falling "tseep"
      this._synthSyrinxNote(out, level, pitch, duration, t0, 1.35, 0.76);
    }
  }

  _synthBeakClick(out, level, t0) {
    const ctx = this._ctx;
    if (!ctx || !this._whiteBuf) return;
    const src = ctx.createBufferSource();
    src.buffer = this._whiteBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 3400;
    const g = ctx.createGain();
    const amp = clamp(level * 0.18, 0.004, 0.22);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(amp, t0 + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.014);
    src.connect(hp);
    hp.connect(g);
    g.connect(out);
    src.start(t0, Math.random() * 0.8, 0.02);
  }

  _synthSyrinxNote(out, level, pitch, duration, t0, peakMul, endMul) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.04, 0.32);
    const baseHz = clamp((2000 + Math.random() * 1450) * pitch, 1750, 4800);
    const peakHz = clamp(baseHz * (peakMul + (Math.random() - 0.5) * 0.14), 1900, 5200);
    const endHz = clamp(baseHz * (endMul + (Math.random() - 0.5) * 0.14), 1650, 4600);
    const amp = clamp(level * 0.18, 0.004, 0.28);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, t0 + dur * 0.15);
    env.gain.exponentialRampToValueAtTime(amp * 0.56, t0 + dur * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    env.connect(out);

    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(baseHz, t0);
    osc1.frequency.exponentialRampToValueAtTime(peakHz, t0 + dur * 0.34);
    osc1.frequency.exponentialRampToValueAtTime(endHz, t0 + dur);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    const g2 = ctx.createGain();
    g2.gain.value = 0.20 + Math.random() * 0.12;
    osc2.frequency.setValueAtTime(baseHz * 1.498, t0);
    osc2.frequency.exponentialRampToValueAtTime(peakHz * 1.502, t0 + dur * 0.34);
    osc2.frequency.exponentialRampToValueAtTime(endHz * 1.49, t0 + dur);

    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(36 + Math.random() * 58, t0);
    modGain.gain.setValueAtTime(75 + Math.random() * 140, t0);
    modGain.gain.exponentialRampToValueAtTime(14, t0 + dur);
    mod.connect(modGain);
    modGain.connect(osc1.frequency);

    osc1.connect(env);
    osc2.connect(g2);
    g2.connect(env);
    osc1.start(t0);
    osc2.start(t0);
    mod.start(t0);
    const stopAt = t0 + dur + 0.025;
    osc1.stop(stopAt);
    osc2.stop(stopAt);
    mod.stop(stopAt);
  }

  // 3 randomized alarm squawk motifs
  _playSquawkMotif(out, level, pitch, duration, timbre, t0) {
    const motif = Math.floor(timbre * 3) % 3;
    if (motif === 1) {
      // Double alarm "krr-krr"
      this._synthSquawkBurst(out, level * 0.9, pitch * 1.04, duration * 0.44, t0);
      this._synthSquawkBurst(out, level * 0.8, pitch * 0.92, duration * 0.46, t0 + duration * 0.50);
    } else if (motif === 2) {
      // Agitated higher flutter-screech
      this._synthSquawkBurst(out, level, pitch * 1.18, duration * 0.95, t0);
    } else {
      // Sharp downward chatter
      this._synthSquawkBurst(out, level, pitch, duration, t0);
    }
  }

  _synthSquawkBurst(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.08, 0.36);
    const amp = clamp(level * 0.30, 0.01, 0.42);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(clamp(1650 * pitch, 950, 3200), t0);
    bp.frequency.exponentialRampToValueAtTime(clamp(1080 * pitch, 680, 2200), t0 + dur);
    bp.Q.value = 2.8 + Math.random() * 1.6;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(amp, t0 + 0.014);
    env.gain.exponentialRampToValueAtTime(amp * 0.62, t0 + dur * 0.48);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    const startHz = clamp((760 + Math.random() * 320) * pitch, 460, 1900);
    saw.frequency.setValueAtTime(startHz, t0);
    saw.frequency.exponentialRampToValueAtTime(startHz * 0.64, t0 + dur);

    const raspMod = ctx.createOscillator();
    const raspGain = ctx.createGain();
    raspMod.frequency.setValueAtTime(78 + Math.random() * 48, t0);
    raspGain.gain.value = 95 + Math.random() * 65;
    raspMod.connect(raspGain);
    raspGain.connect(saw.frequency);

    saw.connect(bp);
    let noiseSrc = null;
    if (this._whiteBuf) {
      noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this._whiteBuf;
      const ng = ctx.createGain();
      ng.gain.value = 0.24 + Math.random() * 0.14;
      noiseSrc.connect(ng);
      ng.connect(bp);
    }

    bp.connect(env);
    env.connect(out);

    saw.start(t0);
    raspMod.start(t0);
    if (noiseSrc) noiseSrc.start(t0, Math.random() * 0.9, dur + 0.02);
    const stopAt = t0 + dur + 0.03;
    saw.stop(stopAt);
    raspMod.stop(stopAt);
  }

  // 3 randomized roost chatter trill motifs
  _playTrillMotif(out, level, pitch, duration, timbre, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const motif = Math.floor(timbre * 3) % 3;
    const dur = clamp(duration, 0.16, 0.72);
    const amp = clamp(level * 0.16, 0.004, 0.22);
    const baseMul = motif === 1 ? 0.88 : motif === 2 ? 1.12 : 1.0;
    const carrierHz = clamp((1850 + Math.random() * 980) * pitch * baseMul, 1300, 4000);
    const vibratoHz = motif === 1 ? 16 + Math.random() * 8 : motif === 2 ? 32 + Math.random() * 14 : 24 + Math.random() * 10;

    const osc = ctx.createOscillator();
    osc.type = motif === 1 ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(carrierHz, t0);
    osc.frequency.exponentialRampToValueAtTime(carrierHz * (1.06 + Math.random() * 0.16), t0 + dur * 0.5);
    osc.frequency.exponentialRampToValueAtTime(carrierHz * (0.86 + Math.random() * 0.12), t0 + dur);

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(vibratoHz, t0);
    lfoGain.gain.setValueAtTime(190 + Math.random() * 210, t0);
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = carrierHz * 1.1;
    bp.Q.value = 1.6 + Math.random() * 1.0;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, t0 + 0.032);
    env.gain.exponentialRampToValueAtTime(amp * 0.72, t0 + dur * 0.68);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(bp);
    bp.connect(env);
    env.connect(out);
    osc.start(t0);
    lfo.start(t0);
    const stopAt = t0 + dur + 0.03;
    osc.stop(stopAt);
    lfo.stop(stopAt);
  }

  // Localized 3D wing-beat flutter noise burst (6-11 Hz AM on pink noise + low-mid body rush)
  _playWingFlutter(out, level, pitch, duration, _timbre, t0) {
    const ctx = this._ctx;
    if (!ctx || !this._pinkBuf) return;
    const dur = clamp(duration, 0.24, 1.3);
    const amp = clamp(level * 0.48, 0.02, 0.62);

    const src = ctx.createBufferSource();
    src.buffer = this._pinkBuf;
    src.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    const loHz = clamp(280 * pitch, 180, 680);
    const hiHz = clamp(1480 * pitch, 820, 2900);
    bp.frequency.setValueAtTime(loHz, t0);
    bp.frequency.exponentialRampToValueAtTime(hiHz, t0 + dur * 0.32);
    bp.frequency.exponentialRampToValueAtTime(loHz * 1.15, t0 + dur);
    bp.Q.value = 0.75 + Math.random() * 0.45;

    const bodyLp = ctx.createBiquadFilter();
    bodyLp.type = 'lowpass';
    bodyLp.frequency.setValueAtTime(clamp(320 * pitch, 180, 520), t0);
    const bodyGain = ctx.createGain();
    bodyGain.gain.value = 0.55;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, t0 + dur * 0.16);
    env.gain.exponentialRampToValueAtTime(amp * 0.52, t0 + dur * 0.64);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    // Organic rhythmic wingbeat flutter modulation
    const amGain = ctx.createGain();
    amGain.gain.value = 0.72;
    const amOsc = ctx.createOscillator();
    amOsc.type = 'sine';
    amOsc.frequency.setValueAtTime(6.0 + Math.random() * 5.0, t0);
    const amDepth = ctx.createGain();
    amDepth.gain.value = 0.28;
    amOsc.connect(amDepth);
    amDepth.connect(amGain.gain);

    src.connect(bp);
    bp.connect(env);
    src.connect(bodyLp);
    bodyLp.connect(bodyGain);
    bodyGain.connect(env);
    env.connect(amGain);
    amGain.connect(out);

    src.start(t0, Math.random() * 1.5, dur + 0.05);
    amOsc.start(t0);
    amOsc.stop(t0 + dur + 0.05);
  }

  _playHawkCry(out, level, pitch, duration, pan, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.55, 1.85);
    const amp = clamp(level * 0.38, 0.02, 0.52);

    const startHz = clamp(3200 * pitch, 2400, 4400);
    const endHz = clamp(1600 * pitch, 1100, 2400);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(startHz, t0);
    osc.frequency.exponentialRampToValueAtTime(startHz * 1.03, t0 + dur * 0.08);
    osc.frequency.exponentialRampToValueAtTime(endHz, t0 + dur);

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    const subGain = ctx.createGain();
    subGain.gain.value = 0.45;
    sub.frequency.setValueAtTime(startHz, t0);
    sub.frequency.exponentialRampToValueAtTime(endHz, t0 + dur);

    const filt = ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(startHz, t0);
    filt.frequency.exponentialRampToValueAtTime(endHz * 1.05, t0 + dur);
    filt.Q.value = 9.5;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, t0 + 0.055);
    env.gain.exponentialRampToValueAtTime(amp * 0.68, t0 + dur * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(filt);
    sub.connect(subGain);
    subGain.connect(filt);
    filt.connect(env);
    env.connect(out);

    // Subtle diffused lakeside slapback echo
    if (typeof ctx.createDelay === 'function' && typeof ctx.createStereoPanner === 'function') {
      const delay = ctx.createDelay(0.6);
      delay.delayTime.value = 0.24;
      const echoLp = ctx.createBiquadFilter();
      echoLp.type = 'lowpass';
      echoLp.frequency.value = 1950;
      const echoGain = ctx.createGain();
      echoGain.gain.value = 0.22;
      const echoPan = ctx.createStereoPanner();
      echoPan.pan.value = clamp(-pan * 0.45, -0.8, 0.8);
      env.connect(delay);
      delay.connect(echoLp);
      echoLp.connect(echoGain);
      echoGain.connect(echoPan);
      echoPan.connect(this._masterGain);
    }

    osc.start(t0);
    sub.start(t0);
    const stopAt = t0 + dur + 0.05;
    osc.stop(stopAt);
    sub.stop(stopAt);
  }

  // Crisp rising-bubble water plop for bread crumbs, cast bobber, and bite dip
  _playWaterPlop(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.08, 0.36);
    const amp = clamp(level * 0.28, 0.008, 0.36);
    const f0 = clamp((230 + Math.random() * 90) * pitch, 140, 560);
    const f1 = clamp(f0 * (2.25 + Math.random() * 0.45), 360, 1300);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t0);
    osc.frequency.exponentialRampToValueAtTime(f1, t0 + dur * 0.55);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, t0 + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * 0.72);

    osc.connect(env);
    env.connect(out);
    osc.start(t0);
    osc.stop(t0 + dur);
  }

  // Filtered pink-noise splash burst + low thump for fish breach and hookset
  _playWaterSplash(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx || !this._pinkBuf) return;
    const dur = clamp(duration, 0.24, 0.95);
    const amp = clamp(level * 0.34, 0.012, 0.44);

    const src = ctx.createBufferSource();
    src.buffer = this._pinkBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(clamp(1650 * pitch, 800, 3200), t0);
    bp.frequency.exponentialRampToValueAtTime(clamp(540 * pitch, 320, 1200), t0 + dur);
    bp.Q.value = 0.75;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(amp, t0 + 0.025);
    env.gain.exponentialRampToValueAtTime(amp * 0.42, t0 + dur * 0.40);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(bp);
    bp.connect(env);
    env.connect(out);
    src.start(t0, Math.random() * 1.2, dur + 0.05);

    this._playWaterPlop(out, level * 0.85, pitch * 0.82, 0.22, t0);
  }
}
