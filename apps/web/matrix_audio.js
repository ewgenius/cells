// Matrix Time Playground — Time-dilated procedural Web Audio engine
// Handles all 10 cue kinds (1=footstep .. 10=fork_split) plus continuous ambient dilation bed.

import {
  AUDIO_CUE_STRIDE,
  AUDIO_CUE_FOOTSTEP,
  AUDIO_CUE_JUMP,
  AUDIO_CUE_LAND,
  AUDIO_CUE_GRAB,
  AUDIO_CUE_THROW,
  AUDIO_CUE_IMPACT,
  AUDIO_CUE_BULLET_FIRE,
  AUDIO_CUE_TIME_SLOW,
  AUDIO_CUE_REWIND_PULSE,
  AUDIO_CUE_FORK_SPLIT,
  AUDIO_CUE_NAMES,
} from './matrix_constants.js';

const MAX_RECENT_CUES = 28;
const MAX_ACTIVE_VOICES = 16;

const CUE_MIN_INTERVAL_MS = Object.freeze({
  [AUDIO_CUE_FOOTSTEP]: 120,
  [AUDIO_CUE_JUMP]: 140,
  [AUDIO_CUE_LAND]: 120,
  [AUDIO_CUE_GRAB]: 90,
  [AUDIO_CUE_THROW]: 100,
  [AUDIO_CUE_IMPACT]: 55,
  [AUDIO_CUE_BULLET_FIRE]: 48,
  [AUDIO_CUE_TIME_SLOW]: 180,
  [AUDIO_CUE_REWIND_PULSE]: 110,
  [AUDIO_CUE_FORK_SPLIT]: 160,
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

export class MatrixAudioEngine {
  /**
   * @param {{ muted?: boolean, volume?: number }} [options]
   */
  constructor({ muted = false, volume = 0.60 } = {}) {
    this._muted = Boolean(muted);
    this._volume = clamp(Number.isFinite(volume) ? volume : 0.60, 0, 1);

    this._ctx = null;
    this._masterGain = null;
    this._limiter = null;
    this._noiseBuf = null;

    // Continuous Matrix bay / time-dilation drone bed
    this._droneOscA = null;
    this._droneOscB = null;
    this._droneFilter = null;
    this._droneGain = null;
    this._shimmerSrc = null;
    this._shimmerFilter = null;
    this._shimmerGain = null;

    this._lastTimeScale = 1.0;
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
    if (this._muted) this._silenceBed(0.05);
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
      lim.threshold.value = -9;
      lim.knee.value = 14;
      lim.ratio.value = 8;
      lim.attack.value = 0.003;
      lim.release.value = 0.16;
      master.connect(lim);
      lim.connect(ctx.destination);
      this._limiter = lim;
    } else {
      master.connect(ctx.destination);
    }

    this._noiseBuf = createNoiseBuffer(ctx, 2.0);
    const t0 = ctx.currentTime;

    // Subtle deep Matrix construct sub-drone
    const droneFilter = ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.value = 180;
    droneFilter.Q.value = 2.4;

    const droneGain = ctx.createGain();
    droneGain.gain.value = 0;

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.value = 55;
    const gA = ctx.createGain();
    gA.gain.value = 0.45;

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.value = 110.3;
    const gB = ctx.createGain();
    gB.gain.value = 0.35;

    oscA.connect(gA);
    oscB.connect(gB);
    gA.connect(droneFilter);
    gB.connect(droneFilter);
    droneFilter.connect(droneGain);
    droneGain.connect(master);

    oscA.start(t0);
    oscB.start(t0);

    // Filtered noise shimmer for Bullet-Time air / Rewind reverse sweep
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = this._noiseBuf;
    nSrc.loop = true;
    const nFilter = ctx.createBiquadFilter();
    nFilter.type = 'bandpass';
    nFilter.frequency.value = 1400;
    nFilter.Q.value = 3.8;
    const nGain = ctx.createGain();
    nGain.gain.value = 0;
    nSrc.connect(nFilter);
    nFilter.connect(nGain);
    nGain.connect(master);
    nSrc.start(t0);

    this._droneOscA = oscA;
    this._droneOscB = oscB;
    this._droneFilter = droneFilter;
    this._droneGain = droneGain;
    this._shimmerSrc = nSrc;
    this._shimmerFilter = nFilter;
    this._shimmerGain = nGain;
  }

  _applyMasterGain() {
    if (!this._ctx || !this._masterGain) return;
    const now = this._ctx.currentTime;
    const target = this._muted ? 0 : this._volume;
    const g = this._masterGain.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(target, now, 0.03);
  }

  _silenceBed(tau = 0.06) {
    if (!this._ctx) return;
    const now = this._ctx.currentTime;
    if (this._droneGain) this._droneGain.gain.setTargetAtTime(0, now, tau);
    if (this._shimmerGain) this._shimmerGain.gain.setTargetAtTime(0, now, tau);
  }

  _claimVoice(holdSec) {
    if (this._activeVoices >= MAX_ACTIVE_VOICES) return false;
    this._activeVoices += 1;
    const ms = Math.max(40, Math.ceil((holdSec + 0.08) * 1000));
    setTimeout(() => {
      if (this._activeVoices > 0) this._activeVoices -= 1;
    }, ms);
    return true;
  }

  _recordCue(kind, entityId, intensity, pitch, timeScale, x) {
    this._recentCues.unshift({
      kind,
      name: AUDIO_CUE_NAMES[kind] || `CUE_${kind}`,
      entityId: Number.isFinite(entityId) ? Math.round(entityId) : -1,
      intensity: Number.isFinite(intensity) ? intensity : 0,
      pitch: Number.isFinite(pitch) ? pitch : 1,
      timeScale: Number.isFinite(timeScale) ? timeScale : 1,
      x: Number.isFinite(x) ? x : 0,
      at: nowMs(),
    });
    if (this._recentCues.length > MAX_RECENT_CUES) {
      this._recentCues.length = MAX_RECENT_CUES;
    }
  }

  /**
   * Modulate continuous ambient bed for Bullet-Time bass dive and Rewind shimmer.
   * @param {Float32Array | number[] | null} telemetry
   * @param {boolean} paused
   */
  updateContinuous(telemetry, paused) {
    if (!this._ctx || this._muted || paused || this._ctx.state !== 'running') {
      this._silenceBed(0.08);
      return;
    }
    const timeScale = clamp(telemetry ? telemetry[2] : 1.0, 0.0, 2.0);
    const rewinding = telemetry ? (telemetry[3] || 0) > 0.5 : false;
    const bulletAmt = clamp((0.85 - timeScale) / 0.85, 0, 1);
    const now = this._ctx.currentTime;

    // Subtle pitch-dive on drone during Bullet-Time
    const baseFreq = rewinding ? 82 : (55 - bulletAmt * 18);
    if (this._droneOscA) this._droneOscA.frequency.setTargetAtTime(baseFreq, now, 0.12);
    if (this._droneOscB) this._droneOscB.frequency.setTargetAtTime(baseFreq * (rewinding ? 2.5 : 1.502), now, 0.12);
    if (this._droneFilter) {
      this._droneFilter.frequency.setTargetAtTime(rewinding ? 480 : 120 + bulletAmt * 160, now, 0.12);
    }
    if (this._droneGain) {
      const targetGain = rewinding ? 0.065 : (0.012 + bulletAmt * 0.060);
      this._droneGain.gain.setTargetAtTime(targetGain, now, 0.10);
    }

    if (this._shimmerFilter && this._shimmerGain) {
      const shimmerFreq = rewinding ? 2600 + Math.sin(now * 16) * 900 : 620 + bulletAmt * 420;
      const shimmerGain = rewinding ? 0.055 : bulletAmt * 0.022;
      this._shimmerFilter.frequency.setTargetAtTime(shimmerFreq, now, 0.06);
      this._shimmerGain.gain.setTargetAtTime(shimmerGain, now, 0.08);
    }

    this._lastTimeScale = timeScale;
  }

  /**
   * Direct cue trigger for UI actions (e.g. toggling bullet-time or forking).
   */
  triggerEffect(kind, intensity = 0.85, timeScale = this._lastTimeScale) {
    this._playOne(kind, 0, 0, 0, intensity, 1.0, 0.35, -1, timeScale);
  }

  playDash(intensity = 0.8) {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const dur = 0.20;
    if (!this._claimVoice(dur)) return;
    const ctx = this._ctx;
    const t = ctx.currentTime;
    const vol = clamp(intensity, 0.1, 1.0);
    const n = ctx.createBufferSource();
    n.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(1900, t);
    f.frequency.exponentialRampToValueAtTime(340, t + dur);
    f.Q.value = 1.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.22 * vol, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f);
    f.connect(g);
    g.connect(this._masterGain);
    n.start(t);
    n.stop(t + dur + 0.02);
  }

  playShockwave(intensity = 0.95) {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const dur = 0.52;
    if (!this._claimVoice(dur)) return;
    const ctx = this._ctx;
    const t = ctx.currentTime;
    const vol = clamp(intensity, 0.1, 1.0);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(32, t + dur);
    og.gain.setValueAtTime(0.001, t);
    og.gain.linearRampToValueAtTime(0.32 * vol, t + 0.012);
    og.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(og);
    og.connect(this._masterGain);
    osc.start(t);
    osc.stop(t + dur + 0.03);

    const n = ctx.createBufferSource();
    n.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(2200, t);
    f.frequency.exponentialRampToValueAtTime(180, t + dur);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(0.18 * vol, t + 0.01);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f);
    f.connect(ng);
    ng.connect(this._masterGain);
    n.start(t);
    n.stop(t + dur + 0.03);
  }

  playPunch(hits = 0, combo = 0) {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const hit = hits > 0;
    const dur = hit ? 0.16 : 0.11;
    if (!this._claimVoice(dur)) return;
    const ctx = this._ctx;
    const t = ctx.currentTime;
    const step = clamp(Number.isFinite(combo) ? combo : 0, 0, 3);
    const pitchBoost = 1.0 + step * 0.11;

    // Crisp martial-arts jab whoosh
    const n = ctx.createBufferSource();
    n.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(1600 * pitchBoost, t);
    f.frequency.exponentialRampToValueAtTime(520 * pitchBoost, t + dur);
    f.Q.value = 2.0;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(hit ? 0.24 : 0.14, t + 0.008);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f);
    f.connect(ng);
    ng.connect(this._masterGain);
    n.start(t);
    n.stop(t + dur + 0.02);

    if (hit) {
      // Punchy body impact thud + combo transient snap
      const osc = ctx.createOscillator();
      const og = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(210 * pitchBoost, t);
      osc.frequency.exponentialRampToValueAtTime(54, t + dur);
      og.gain.setValueAtTime(0.001, t);
      og.gain.linearRampToValueAtTime(0.32, t + 0.004);
      og.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(og);
      og.connect(this._masterGain);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  playKick(hits = 0, airborne = false) {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const hit = hits > 0;
    const dur = hit ? 0.26 : 0.19;
    if (!this._claimVoice(dur)) return;
    const ctx = this._ctx;
    const t = ctx.currentTime;
    const airMul = airborne ? 1.24 : 1.0;

    // Sweeping spinning/flying kick air whip
    const n = ctx.createBufferSource();
    n.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(980 * airMul, t);
    f.frequency.exponentialRampToValueAtTime(260, t + dur);
    f.Q.value = airborne ? 2.4 : 1.5;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(hit ? 0.28 : 0.18, t + 0.015);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f);
    f.connect(ng);
    ng.connect(this._masterGain);
    n.start(t);
    n.stop(t + dur + 0.02);

    if (hit) {
      // Heavy kinetic kick bass boom
      const osc = ctx.createOscillator();
      const og = ctx.createGain();
      osc.type = 'sawtooth';
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(640, t);
      lp.frequency.exponentialRampToValueAtTime(90, t + dur);
      osc.frequency.setValueAtTime(165 * airMul, t);
      osc.frequency.exponentialRampToValueAtTime(36, t + dur);
      og.gain.setValueAtTime(0.001, t);
      og.gain.linearRampToValueAtTime(0.36, t + 0.005);
      og.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(lp);
      lp.connect(og);
      og.connect(this._masterGain);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    }
  }

  playWallJump() {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const dur = 0.22;
    if (!this._claimVoice(dur)) return;
    const ctx = this._ctx;
    const t = ctx.currentTime;

    // Boot kick-off thump against marble pillar/wall
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(175, t);
    osc.frequency.exponentialRampToValueAtTime(52, t + 0.11);
    og.gain.setValueAtTime(0.001, t);
    og.gain.linearRampToValueAtTime(0.24, t + 0.005);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(og);
    og.connect(this._masterGain);
    osc.start(t);
    osc.stop(t + 0.14);

    // Rising flip air whip
    const n = ctx.createBufferSource();
    n.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(480, t);
    f.frequency.exponentialRampToValueAtTime(1750, t + dur);
    f.Q.value = 1.9;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(0.16, t + 0.025);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f);
    f.connect(ng);
    ng.connect(this._masterGain);
    n.start(t);
    n.stop(t + dur + 0.02);
  }

  playRagdollHit(intensity = 0.95) {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const dur = 0.42;
    if (!this._claimVoice(dur)) return;
    const ctx = this._ctx;
    const t = ctx.currentTime;
    const vol = clamp(intensity, 0.15, 1.0);

    // Heavy body-slam sub thump
    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(128, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + dur);
    og.gain.setValueAtTime(0.001, t);
    og.gain.linearRampToValueAtTime(0.42 * vol, t + 0.006);
    og.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(og);
    og.connect(this._masterGain);
    osc.start(t);
    osc.stop(t + dur + 0.03);

    // Filtered crunch / impact slap noise burst
    const n = ctx.createBufferSource();
    n.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(1350, t);
    f.frequency.exponentialRampToValueAtTime(220, t + 0.28);
    f.Q.value = 1.1;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(0.32 * vol, t + 0.005);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    n.connect(f);
    f.connect(ng);
    ng.connect(this._masterGain);
    n.start(t);
    n.stop(t + 0.31);
  }

  playKatanaSlash(hits = 0, combo = 0) {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const hit = hits > 0;
    const dur = hit ? 0.34 : 0.24;
    if (!this._claimVoice(dur)) return;
    const ctx = this._ctx;
    const t = ctx.currentTime;
    const step = clamp(Number.isFinite(combo) ? combo : 0, 0, 3);
    const pBoost = 1.0 + step * 0.08;

    // Razor-sharp air slice whoosh
    const n = ctx.createBufferSource();
    n.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(4400 * pBoost, t);
    f.frequency.exponentialRampToValueAtTime(860, t + dur * 0.72);
    f.Q.value = 3.2;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime(hit ? 0.30 : 0.20, t + 0.012);
    ng.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.78);
    n.connect(f);
    f.connect(ng);
    ng.connect(this._masterGain);
    n.start(t);
    n.stop(t + dur + 0.02);

    // Metallic high-carbon steel *shing* harmonic ring
    const ringA = ctx.createOscillator();
    const ringB = ctx.createOscillator();
    const rg = ctx.createGain();
    ringA.type = 'sine';
    ringB.type = 'triangle';
    ringA.frequency.setValueAtTime(2480 * pBoost, t);
    ringA.frequency.exponentialRampToValueAtTime(3260 * pBoost, t + 0.09);
    ringA.frequency.exponentialRampToValueAtTime(2180 * pBoost, t + dur);
    ringB.frequency.setValueAtTime(3920 * pBoost, t);
    ringB.frequency.exponentialRampToValueAtTime(4680 * pBoost, t + 0.08);
    ringB.frequency.exponentialRampToValueAtTime(3440 * pBoost, t + dur);
    rg.gain.setValueAtTime(0.001, t);
    rg.gain.linearRampToValueAtTime(hit ? 0.14 : 0.09, t + 0.008);
    rg.gain.exponentialRampToValueAtTime(0.001, t + dur);
    ringA.connect(rg);
    ringB.connect(rg);
    rg.connect(this._masterGain);
    ringA.start(t);
    ringB.start(t);
    ringA.stop(t + dur + 0.02);
    ringB.stop(t + dur + 0.02);

    if (hit) {
      // Crisp kinetic cleave impact snap
      const imp = ctx.createOscillator();
      const ig = ctx.createGain();
      imp.type = 'triangle';
      imp.frequency.setValueAtTime(240 * pBoost, t);
      imp.frequency.exponentialRampToValueAtTime(48, t + 0.16);
      ig.gain.setValueAtTime(0.001, t);
      ig.gain.linearRampToValueAtTime(0.32, t + 0.004);
      ig.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      imp.connect(ig);
      ig.connect(this._masterGain);
      imp.start(t);
      imp.stop(t + 0.18);
    }
  }

  playDismember(intensity = 0.95) {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const dur = 0.44;
    if (!this._claimVoice(dur)) return;
    const ctx = this._ctx;
    const t = ctx.currentTime;
    const vol = clamp(intensity, 0.2, 1.0);

    // 1. Sharp metallic katana cleave transient
    const sh = ctx.createBufferSource();
    sh.buffer = this._noiseBuf;
    const sf = ctx.createBiquadFilter();
    sf.type = 'bandpass';
    sf.frequency.setValueAtTime(5600, t);
    sf.frequency.exponentialRampToValueAtTime(640, t + 0.22);
    sf.Q.value = 2.6;
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.001, t);
    sg.gain.linearRampToValueAtTime(0.34 * vol, t + 0.006);
    sg.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    sh.connect(sf);
    sf.connect(sg);
    sg.connect(this._masterGain);
    sh.start(t);
    sh.stop(t + 0.26);

    // 2. Heavy cyber-armor crunch & severance burst
    const cr = ctx.createBufferSource();
    cr.buffer = this._noiseBuf;
    const cf = ctx.createBiquadFilter();
    cf.type = 'lowpass';
    cf.frequency.setValueAtTime(1450, t + 0.012);
    cf.frequency.exponentialRampToValueAtTime(190, t + 0.34);
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.001, t);
    cg.gain.linearRampToValueAtTime(0.28 * vol, t + 0.016);
    cg.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
    cr.connect(cf);
    cf.connect(cg);
    cg.connect(this._masterGain);
    cr.start(t);
    cr.stop(t + 0.36);

    // 3. Punchy low sub-drop thud + high-carbon steel zing
    const sub = ctx.createOscillator();
    const subG = ctx.createGain();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(170, t);
    sub.frequency.exponentialRampToValueAtTime(34, t + dur);
    subG.gain.setValueAtTime(0.001, t);
    subG.gain.linearRampToValueAtTime(0.38 * vol, t + 0.005);
    subG.gain.exponentialRampToValueAtTime(0.001, t + dur);
    sub.connect(subG);
    subG.connect(this._masterGain);
    sub.start(t);
    sub.stop(t + dur + 0.02);

    const zing = ctx.createOscillator();
    const zingG = ctx.createGain();
    zing.type = 'sine';
    zing.frequency.setValueAtTime(2960, t);
    zing.frequency.exponentialRampToValueAtTime(1820, t + 0.28);
    zingG.gain.setValueAtTime(0.001, t);
    zingG.gain.linearRampToValueAtTime(0.11 * vol, t + 0.006);
    zingG.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    zing.connect(zingG);
    zingG.connect(this._masterGain);
    zing.start(t);
    zing.stop(t + 0.30);
  }

  playCues(flatCues, paused = false) {
    if (!flatCues || flatCues.length < AUDIO_CUE_STRIDE) return;
    const count = Math.floor(flatCues.length / AUDIO_CUE_STRIDE);
    for (let i = 0; i < count; i++) {
      const o = i * AUDIO_CUE_STRIDE;
      const kind = Math.round(flatCues[o]);
      const x = flatCues[o + 1] || 0;
      const y = flatCues[o + 2] || 0;
      const z = flatCues[o + 3] || 0;
      const intensity = clamp(flatCues[o + 4] ?? 0.7, 0.05, 1.5);
      const pitch = clamp(flatCues[o + 5] ?? 1.0, 0.25, 2.5);
      const duration = clamp(flatCues[o + 6] ?? 0.22, 0.05, 1.5);
      const entityId = flatCues[o + 7] ?? -1;
      const tScale = clamp(flatCues[o + 8] ?? this._lastTimeScale, 0.05, 2.0);
      this._recordCue(kind, entityId, intensity, pitch, tScale, x);
      if (!paused) {
        this._playOne(kind, x, y, z, intensity, pitch, duration, entityId, tScale);
      }
    }
  }

  _makePanner(ctx, x) {
    if (typeof ctx.createStereoPanner !== 'function') return this._masterGain;
    const p = ctx.createStereoPanner();
    p.pan.value = clamp(x * 0.06, -0.75, 0.75);
    p.connect(this._masterGain);
    return p;
  }

  _playOne(kind, x, _y, _z, intensity, pitch, duration, _entityId, timeScale) {
    if (!this._ctx || this._muted || this._ctx.state !== 'running') return;
    const ms = nowMs();
    const minGap = CUE_MIN_INTERVAL_MS[kind] ?? 75;
    if (ms - (this._lastCueMs[kind] || 0) < minGap) return;
    this._lastCueMs[kind] = ms;

    const ctx = this._ctx;
    const t = ctx.currentTime;
    const dest = this._makePanner(ctx, x);
    // Gentle pitch-scaling factor tied to time_scale (never collapses to silence)
    const dilation = clamp(0.45 + 0.55 * clamp(timeScale, 0.0, 1.5), 0.45, 1.35);
    const stretch = clamp(1.0 / clamp(0.38 + 0.62 * timeScale, 0.38, 1.35), 0.75, 2.5);
    const pMul = pitch * dilation;
    const vol = clamp(intensity, 0.08, 1.0);

    switch (kind) {
      case AUDIO_CUE_FOOTSTEP: {
        const dur = 0.07 * stretch;
        if (!this._claimVoice(dur)) return;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(145 * pMul, t);
        osc.frequency.exponentialRampToValueAtTime(52 * pMul, t + dur);
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.11 * vol, t + 0.006);
        g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(g);
        g.connect(dest);
        osc.start(t);
        osc.stop(t + dur + 0.02);
        break;
      }

      case AUDIO_CUE_JUMP: {
        const dur = 0.22 * stretch;
        if (!this._claimVoice(dur)) return;
        const n = ctx.createBufferSource();
        n.buffer = this._noiseBuf;
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.setValueAtTime(320 * pMul, t);
        f.frequency.exponentialRampToValueAtTime(980 * pMul, t + dur);
        f.Q.value = 1.6;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.14 * vol, t + 0.03);
        g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        n.connect(f);
        f.connect(g);
        g.connect(dest);
        n.start(t);
        n.stop(t + dur + 0.02);
        break;
      }

      case AUDIO_CUE_LAND: {
        const dur = 0.16 * stretch;
        if (!this._claimVoice(dur)) return;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(125 * pMul, t);
        osc.frequency.exponentialRampToValueAtTime(38 * pMul, t + dur);
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.28 * vol, t + 0.008);
        g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(g);
        g.connect(dest);
        osc.start(t);
        osc.stop(t + dur + 0.02);
        break;
      }

      case AUDIO_CUE_GRAB: {
        const dur = 0.24;
        if (!this._claimVoice(dur)) return;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(180 * pitch, t);
        osc.frequency.exponentialRampToValueAtTime(420 * pitch, t + 0.09);
        osc.frequency.exponentialRampToValueAtTime(310 * pitch, t + dur);
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.16 * vol, t + 0.025);
        g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(g);
        g.connect(dest);
        osc.start(t);
        osc.stop(t + dur + 0.02);
        break;
      }

      case AUDIO_CUE_THROW: {
        const dur = 0.26 * stretch;
        if (!this._claimVoice(dur)) return;
        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(220 * pMul, t);
        osc.frequency.exponentialRampToValueAtTime(52 * pMul, t + dur * 0.7);
        og.gain.setValueAtTime(0.22 * vol, t);
        og.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.75);
        osc.connect(og);
        og.connect(dest);
        osc.start(t);
        osc.stop(t + dur);

        const n = ctx.createBufferSource();
        n.buffer = this._noiseBuf;
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.setValueAtTime(1800 * pMul, t);
        f.frequency.exponentialRampToValueAtTime(360 * pMul, t + dur);
        f.Q.value = 1.4;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.001, t);
        ng.gain.linearRampToValueAtTime(0.20 * vol, t + 0.014);
        ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
        n.connect(f);
        f.connect(ng);
        ng.connect(dest);
        n.start(t);
        n.stop(t + dur + 0.02);
        break;
      }

      case AUDIO_CUE_IMPACT: {
        const dur = clamp(duration * stretch, 0.08, 0.42);
        if (!this._claimVoice(dur)) return;
        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(155 * pMul, t);
        osc.frequency.exponentialRampToValueAtTime(42 * pMul, t + dur);
        og.gain.setValueAtTime(0.001, t);
        og.gain.linearRampToValueAtTime(0.22 * vol, t + 0.006);
        og.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(og);
        og.connect(dest);
        osc.start(t);
        osc.stop(t + dur + 0.02);
        break;
      }

      case AUDIO_CUE_BULLET_FIRE: {
        const dur = 0.24 * stretch;
        if (!this._claimVoice(dur)) return;
        // Brassy transient crack + low tail
        const n = ctx.createBufferSource();
        n.buffer = this._noiseBuf;
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.setValueAtTime(2400 * pMul, t);
        f.frequency.exponentialRampToValueAtTime(380 * pMul, t + dur);
        f.Q.value = 1.9;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.001, t);
        ng.gain.linearRampToValueAtTime(0.28 * vol, t + 0.004);
        ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
        n.connect(f);
        f.connect(ng);
        ng.connect(dest);
        n.start(t);
        n.stop(t + dur + 0.02);

        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(520 * pMul, t);
        osc.frequency.exponentialRampToValueAtTime(72 * pMul, t + dur * 0.9);
        og.gain.setValueAtTime(0.14 * vol, t);
        og.gain.exponentialRampToValueAtTime(0.001, t + dur * 0.95);
        osc.connect(og);
        og.connect(dest);
        osc.start(t);
        osc.stop(t + dur + 0.02);
        break;
      }

      case AUDIO_CUE_TIME_SLOW: {
        // Iconic Matrix bass-drop whoosh
        const dur = 0.72;
        if (!this._claimVoice(dur)) return;
        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'sawtooth';
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(920, t);
        filter.frequency.exponentialRampToValueAtTime(68, t + dur);
        filter.Q.value = 3.2;
        osc.frequency.setValueAtTime(165, t);
        osc.frequency.exponentialRampToValueAtTime(34, t + dur);
        og.gain.setValueAtTime(0.001, t);
        og.gain.linearRampToValueAtTime(0.28 * vol, t + 0.04);
        og.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(filter);
        filter.connect(og);
        og.connect(this._masterGain);
        osc.start(t);
        osc.stop(t + dur + 0.04);
        break;
      }

      case AUDIO_CUE_REWIND_PULSE: {
        // Reverse-sweep cyan shimmer
        const dur = 0.19;
        if (!this._claimVoice(dur)) return;
        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(240, t);
        osc.frequency.exponentialRampToValueAtTime(980, t + dur * 0.85);
        og.gain.setValueAtTime(0.001, t);
        og.gain.exponentialRampToValueAtTime(0.11 * vol, t + dur * 0.82);
        og.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(og);
        og.connect(this._masterGain);
        osc.start(t);
        osc.stop(t + dur + 0.02);
        break;
      }

      case AUDIO_CUE_FORK_SPLIT: {
        // Crystalline parallel-branch chord split
        const dur = 0.56;
        if (!this._claimVoice(dur)) return;
        const freqs = [329.63, 493.88, 659.25, 987.77];
        for (let i = 0; i < freqs.length; i++) {
          const osc = ctx.createOscillator();
          const og = ctx.createGain();
          osc.type = i < 2 ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(freqs[i], t);
          osc.frequency.exponentialRampToValueAtTime(freqs[i] * (i % 2 === 0 ? 1.015 : 0.985), t + dur);
          og.gain.setValueAtTime(0.001, t);
          og.gain.linearRampToValueAtTime(0.08 * vol, t + 0.015 + i * 0.018);
          og.gain.exponentialRampToValueAtTime(0.001, t + dur);
          osc.connect(og);
          og.connect(this._masterGain);
          osc.start(t + i * 0.012);
          osc.stop(t + dur + 0.04);
        }
        break;
      }

      default:
        break;
    }
  }

  dispose() {
    this._disposed = true;
    try { this._droneOscA?.stop(); } catch {}
    try { this._droneOscB?.stop(); } catch {}
    try { this._shimmerSrc?.stop(); } catch {}
    try { this._ctx?.close(); } catch {}
    this._ctx = null;
    this._masterGain = null;
    this._limiter = null;
    this._droneOscA = null;
    this._droneOscB = null;
    this._shimmerSrc = null;
  }
}
