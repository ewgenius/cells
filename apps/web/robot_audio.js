// Robot 3D — Zero-dependency Web Audio procedural robotics sound engine
// Reacts to AUDIO_CUE_STRIDE=12 cues (IMPACT, STEP, SERVO, PING, DROP)
// plus continuous subtle servo hum modulated by max_torque_norm & joint motion.

import {
  AUDIO_CUE_STRIDE,
  AUDIO_CUE_IMPACT,
  AUDIO_CUE_STEP,
  AUDIO_CUE_SERVO,
  AUDIO_CUE_PING,
  AUDIO_CUE_DROP,
  JOINT_STRIDE,
} from './robot_constants.js';

const MAX_RECENT_CUES = 24;
const MAX_ACTIVE_VOICES = 14;

const CUE_NAMES = Object.freeze({
  [AUDIO_CUE_IMPACT]: 'IMPACT',
  [AUDIO_CUE_STEP]: 'STEP',
  [AUDIO_CUE_SERVO]: 'SERVO',
  [AUDIO_CUE_PING]: 'PING',
  [AUDIO_CUE_DROP]: 'DROP',
});

const CUE_MIN_INTERVAL_MS = Object.freeze({
  [AUDIO_CUE_IMPACT]: 65,
  [AUDIO_CUE_STEP]: 110,
  [AUDIO_CUE_SERVO]: 120,
  [AUDIO_CUE_PING]: 260,
  [AUDIO_CUE_DROP]: 130,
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

function createNoiseBuffer(ctx, durationSec) {
  const sampleRate = ctx.sampleRate || 48000;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

export class RobotAudioEngine {
  /**
   * @param {{ muted?: boolean, volume?: number }} [options]
   */
  constructor({ muted = false, volume = 0.62 } = {}) {
    this._muted = Boolean(muted);
    this._volume = clamp(Number.isFinite(volume) ? volume : 0.62, 0, 1);

    this._ctx = null;
    this._masterGain = null;
    this._limiter = null;
    this._noiseBuf = null;

    // Continuous servo actuator hum bed
    this._humOscA = null;
    this._humOscB = null;
    this._humFilter = null;
    this._humGain = null;
    this._humNoiseSrc = null;
    this._humNoiseFilter = null;
    this._humNoiseGain = null;

    this._prevAngles = new Float32Array(12);
    this._hasPrevAngles = false;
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
        // Ignore restricted autoplay resume errors
      }
    }

    this._applyMasterGain();
    return true;
  }

  setMuted(muted) {
    this._muted = Boolean(muted);
    this._applyMasterGain();
    if (this._muted) this._silenceHum(0.05);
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

    this._noiseBuf = createNoiseBuffer(ctx, 1.5);
    const t0 = ctx.currentTime;

    // Continuous subtle brushless servo whine & mechanical bed
    const humFilter = ctx.createBiquadFilter();
    humFilter.type = 'bandpass';
    humFilter.frequency.value = 260;
    humFilter.Q.value = 2.6;

    const humGain = ctx.createGain();
    humGain.gain.value = 0;

    const oscA = ctx.createOscillator();
    oscA.type = 'triangle';
    oscA.frequency.value = 112;
    const gA = ctx.createGain();
    gA.gain.value = 0.55;

    const oscB = ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.value = 224.8;
    const gB = ctx.createGain();
    gB.gain.value = 0.18;

    oscA.connect(gA);
    oscB.connect(gB);
    gA.connect(humFilter);
    gB.connect(humFilter);
    humFilter.connect(humGain);
    humGain.connect(master);

    oscA.start(t0);
    oscB.start(t0);

    // Subtle actuator gear hiss
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = this._noiseBuf;
    nSrc.loop = true;
    const nFilter = ctx.createBiquadFilter();
    nFilter.type = 'bandpass';
    nFilter.frequency.value = 1100;
    nFilter.Q.value = 3.2;
    const nGain = ctx.createGain();
    nGain.gain.value = 0;
    nSrc.connect(nFilter);
    nFilter.connect(nGain);
    nGain.connect(master);
    nSrc.start(t0);

    this._humOscA = oscA;
    this._humOscB = oscB;
    this._humFilter = humFilter;
    this._humGain = humGain;
    this._humNoiseSrc = nSrc;
    this._humNoiseFilter = nFilter;
    this._humNoiseGain = nGain;
  }

  _applyMasterGain() {
    if (!this._ctx || !this._masterGain) return;
    const now = this._ctx.currentTime;
    const target = this._muted ? 0 : this._volume;
    const g = this._masterGain.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(target, now, 0.03);
  }

  _silenceHum(tau = 0.06) {
    if (!this._ctx) return;
    const now = this._ctx.currentTime;
    if (this._humGain) this._humGain.gain.setTargetAtTime(0, now, tau);
    if (this._humNoiseGain) this._humNoiseGain.gain.setTargetAtTime(0, now, tau);
  }

  _claimVoice(holdSec) {
    if (this._activeVoices >= MAX_ACTIVE_VOICES) return false;
    this._activeVoices += 1;
    const ms = Math.max(40, Math.ceil((holdSec + 0.06) * 1000));
    setTimeout(() => {
      if (this._activeVoices > 0) this._activeVoices -= 1;
    }, ms);
    return true;
  }

  _recordCue(kind, entityId, intensity, pitch, x) {
    this._recentCues.unshift({
      kind,
      name: CUE_NAMES[kind] || `CUE_${kind}`,
      entityId: Number.isFinite(entityId) ? Math.round(entityId) : -1,
      intensity: Number.isFinite(intensity) ? intensity : 0,
      pitch: Number.isFinite(pitch) ? pitch : 1,
      x: Number.isFinite(x) ? x : 0,
      at: nowMs(),
    });
    if (this._recentCues.length > MAX_RECENT_CUES) {
      this._recentCues.length = MAX_RECENT_CUES;
    }
  }

  /**
   * Modulates the continuous subtle servo hum from peak torque and joint angular velocity.
   * @param {Float32Array | number[] | null} telemetry
   * @param {Float32Array | number[] | null} joints
   * @param {number} jointCount
   * @param {number} dt
   * @param {boolean} paused
   */
  updateContinuous(telemetry, joints, jointCount, dt, paused = false) {
    if (this._disposed || !this._ctx || !this._humGain || !this._humOscA || !this._humOscB) return;
    if (this._muted || paused) {
      this._silenceHum(0.05);
      return;
    }

    const step = Math.max(0.004, Number.isFinite(dt) ? dt : 0.016);
    const maxTorque = telemetry && telemetry.length > 19 ? clamp(Number(telemetry[19]) || 0, 0, 1.5) : 0;
    const mode = telemetry && telemetry.length > 2 ? Math.round(Number(telemetry[2]) || 0) : 0;

    let angSpeedSum = 0;
    let activeCount = 0;
    const jCount = Math.min(jointCount | 0, 12);
    if (joints && jCount > 0) {
      for (let i = 0; i < jCount; i++) {
        const o = i * JOINT_STRIDE;
        const ang = Number(joints[o + 6]) || 0;
        const enabled = (Number(joints[o + 9]) || 0) > 0.5;
        if (this._hasPrevAngles && enabled) {
          angSpeedSum += Math.abs(ang - this._prevAngles[i]) / step;
          activeCount += 1;
        }
        this._prevAngles[i] = ang;
      }
      this._hasPrevAngles = true;
    }

    const avgVel = activeCount > 0 ? clamp(angSpeedSum / (activeCount * 3.5), 0, 1.4) : 0;
    const isRagdoll = mode === 5;
    const drive = isRagdoll ? 0 : clamp(maxTorque * 0.55 + avgVel * 0.65, 0, 1.2);

    const now = this._ctx.currentTime;
    const baseHz = 96 + drive * 165 + avgVel * 75;
    this._humOscA.frequency.setTargetAtTime(baseHz, now, 0.06);
    this._humOscB.frequency.setTargetAtTime(baseHz * 2.01, now, 0.06);
    this._humFilter.frequency.setTargetAtTime(220 + drive * 640, now, 0.08);
    this._humGain.gain.setTargetAtTime(drive * 0.032, now, 0.08);

    if (this._humNoiseFilter && this._humNoiseGain) {
      this._humNoiseFilter.frequency.setTargetAtTime(780 + avgVel * 1900, now, 0.07);
      this._humNoiseGain.gain.setTargetAtTime(avgVel * 0.016, now, 0.07);
    }
  }

  /**
   * Plays drained robotics audio cues (stride-12).
   * @param {Float32Array | number[]} cues
   * @param {boolean} [paused]
   */
  playCues(cues, paused = false) {
    if (this._disposed || paused || !cues || cues.length < AUDIO_CUE_STRIDE) return;

    const count = Math.floor(cues.length / AUDIO_CUE_STRIDE);
    const msNow = nowMs();
    const canPlay = Boolean(this._ctx && !this._muted && this._masterGain);

    for (let i = 0; i < count; i++) {
      const o = i * AUDIO_CUE_STRIDE;
      const kind = Math.round(Number(cues[o]) || 0);
      if (kind < AUDIO_CUE_IMPACT || kind > AUDIO_CUE_DROP) continue;

      const minGap = CUE_MIN_INTERVAL_MS[kind] || 90;
      const prev = this._lastCueMs[kind] || 0;
      if (msNow - prev < minGap) continue;
      this._lastCueMs[kind] = msNow;

      const x = Number(cues[o + 1]) || 0;
      const intensity = clamp(Number(cues[o + 4]) || 0.5, 0.05, 1.8);
      const pitch = clamp(Number(cues[o + 5]) || 1.0, 0.4, 2.4);
      const duration = clamp(Number(cues[o + 6]) || 0.16, 0.04, 1.2);
      const entityId = Number.isFinite(cues[o + 7]) ? Math.round(cues[o + 7]) : -1;

      this._recordCue(kind, entityId, intensity, pitch, x);
      if (!canPlay || !this._claimVoice(duration)) continue;

      const ctx = this._ctx;
      const t0 = ctx.currentTime + Math.random() * 0.008;
      let dest = this._masterGain;
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.value = clamp(x * 0.25, -0.75, 0.75);
        panner.connect(this._masterGain);
        dest = panner;
      }

      switch (kind) {
        case AUDIO_CUE_IMPACT:
          this._playImpact(dest, intensity, pitch, duration, t0);
          break;
        case AUDIO_CUE_STEP:
          this._playStep(dest, intensity, pitch, duration, t0);
          break;
        case AUDIO_CUE_SERVO:
          this._playServo(dest, intensity, pitch, duration, t0);
          break;
        case AUDIO_CUE_PING:
          this._playPing(dest, intensity, pitch, duration, t0);
          break;
        case AUDIO_CUE_DROP:
          this._playDrop(dest, intensity, pitch, duration, t0);
          break;
      }
    }
  }

  _playImpact(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.08, 0.55);
    const amp = clamp(level * 0.34, 0.02, 0.52);

    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(clamp(165 * pitch, 68, 360), t0);
    thud.frequency.exponentialRampToValueAtTime(42, t0 + dur * 0.78);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t0);
    tg.gain.linearRampToValueAtTime(amp, t0 + 0.006);
    tg.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    thud.connect(tg);
    tg.connect(out);
    thud.start(t0);
    thud.stop(t0 + dur + 0.03);

    if (this._noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(clamp(1400 * pitch, 480, 4200), t0);
      bp.Q.value = 1.9;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t0);
      ng.gain.linearRampToValueAtTime(amp * 0.45, t0 + 0.004);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.min(dur, 0.16));
      src.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      src.start(t0, Math.random() * 0.6, Math.min(dur, 0.18));
    }
  }

  _playStep(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.05, 0.22);
    const amp = clamp(level * 0.20, 0.015, 0.30);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(clamp(125 * pitch, 70, 240), t0);
    osc.frequency.exponentialRampToValueAtTime(48, t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(amp, t0 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(out);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);

    if (this._noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuf;
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.value = 920 * clamp(pitch, 0.7, 1.5);
      hp.Q.value = 1.4;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t0);
      ng.gain.linearRampToValueAtTime(amp * 0.28, t0 + 0.003);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.055);
      src.connect(hp);
      hp.connect(ng);
      ng.connect(out);
      src.start(t0, Math.random() * 0.5, 0.07);
    }
  }

  _playServo(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.06, 0.38);
    const amp = clamp(level * 0.08, 0.008, 0.14);
    const f0 = clamp(320 * pitch, 180, 960);

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(f0 * 0.92, t0);
    osc.frequency.exponentialRampToValueAtTime(f0 * 1.18, t0 + dur * 0.5);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.96, t0 + dur);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = f0 * 1.4;
    bp.Q.value = 3.5;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(amp, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(bp);
    bp.connect(g);
    g.connect(out);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  _playPing(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.08, 0.42);
    const amp = clamp(level * 0.09, 0.008, 0.14);
    const f0 = clamp(1280 * pitch, 720, 2400);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t0);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(amp, t0 + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(out);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  _playDrop(out, level, pitch, duration, t0) {
    const ctx = this._ctx;
    if (!ctx) return;
    const dur = clamp(duration, 0.10, 0.40);
    const amp = clamp(level * 0.22, 0.02, 0.34);

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(clamp(540 * pitch, 260, 900), t0);
    osc.frequency.exponentialRampToValueAtTime(clamp(160 * pitch, 90, 320), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(amp, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(out);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  _safeStop(node) {
    if (!node || typeof node.stop !== 'function') return;
    try { node.stop(); } catch {}
  }

  _safeDisconnect(node) {
    if (!node || typeof node.disconnect !== 'function') return;
    try { node.disconnect(); } catch {}
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._safeStop(this._humOscA);
    this._safeStop(this._humOscB);
    this._safeStop(this._humNoiseSrc);
    this._safeDisconnect(this._humOscA);
    this._safeDisconnect(this._humOscB);
    this._safeDisconnect(this._humFilter);
    this._safeDisconnect(this._humGain);
    this._safeDisconnect(this._humNoiseSrc);
    this._safeDisconnect(this._humNoiseFilter);
    this._safeDisconnect(this._humNoiseGain);
    this._safeDisconnect(this._limiter);
    this._safeDisconnect(this._masterGain);
    this._humOscA = null;
    this._humOscB = null;
    this._humFilter = null;
    this._humGain = null;
    this._humNoiseSrc = null;
    this._humNoiseFilter = null;
    this._humNoiseGain = null;
    this._limiter = null;
    this._masterGain = null;
    this._noiseBuf = null;
    const ctx = this._ctx;
    this._ctx = null;
    if (ctx && typeof ctx.close === 'function') {
      try {
        const res = ctx.close();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {}
    }
  }
}
