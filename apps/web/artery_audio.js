// Procedural Web Audio heartbeat, arterial flow & micro-probe game SFX engine.
// Synced directly to ECS audio cues: 1 = S1_LUB, 2 = S2_DUB, 4..9 = game cues.

export const AUDIO_CUE_STRIDE = 8;
export const CUE_S1_LUB = 1;
export const CUE_S2_DUB = 2;
export const CUE_PROPEL = 4;
export const CUE_LASER = 5;
export const CUE_KILL = 6;
export const CUE_HIT = 7;
export const CUE_WIN = 8;
export const CUE_INJECT = 9;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class ArteryAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.limiter = null;
    this.flowGain = null;
    this.flowFilter = null;
    this.flowSource = null;
    this._noiseBuf = null;
    this.muted = false;
    this.unlocked = false;
    this._pulseStrength = 1.0;
    this._disposed = false;
  }

  isMuted() {
    return this.muted;
  }

  isUnlocked() {
    return this.unlocked && this.ctx !== null && this.ctx.state === 'running';
  }

  async unlock() {
    if (this._disposed) return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    if (!this.ctx) {
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this._buildGraph();
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        return false;
      }
    }

    this.unlocked = this.ctx.state === 'running';
    this._applyMasterGain(0.08);
    return this.unlocked;
  }

  _buildGraph() {
    const ctx = this.ctx;
    if (!ctx) return;

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -10;
    this.limiter.knee.value = 18;
    this.limiter.ratio.value = 6;
    this.limiter.attack.value = 0.004;
    this.limiter.release.value = 0.14;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0.0 : 0.72;

    this.masterGain.connect(this.limiter);
    this.limiter.connect(ctx.destination);

    // Continuous brown/pink noise arterial flow whoosh bed
    const len = ctx.sampleRate * 3;
    const noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let prev = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      // Blend pink + brown noise for warm deep vascular rush
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      const pink = (b0 + b1 + b2 + white * 0.015) * 1.4;
      prev = (prev + 0.035 * white) / 1.035;
      ch[i] = clamp(pink * 0.45 + prev * 1.8, -0.95, 0.95);
    }

    this.flowSource = ctx.createBufferSource();
    this.flowSource.buffer = noiseBuf;
    this.flowSource.loop = true;

    this.flowFilter = ctx.createBiquadFilter();
    this.flowFilter.type = 'lowpass';
    this.flowFilter.frequency.value = 140;
    this.flowFilter.Q.value = 0.8;

    this.flowGain = ctx.createGain();
    this.flowGain.gain.value = 0.0;

    this.flowSource.connect(this.flowFilter);
    this.flowFilter.connect(this.flowGain);
    this.flowGain.connect(this.masterGain);
    this.flowSource.start();

    // Short reusable white-noise buffer for game SFX bursts
    const sfxLen = Math.floor(ctx.sampleRate * 0.5);
    const sfxBuf = ctx.createBuffer(1, sfxLen, ctx.sampleRate);
    const sfxCh = sfxBuf.getChannelData(0);
    for (let i = 0; i < sfxLen; i++) {
      sfxCh[i] = Math.random() * 2 - 1;
    }
    this._noiseBuf = sfxBuf;
  }

  _applyMasterGain(tau = 0.05) {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const targetGain = this.muted ? 0.0 : 0.72;
    this.masterGain.gain.setTargetAtTime(targetGain, now, tau);
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._applyMasterGain(0.04);
    if (!this.muted && this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  _triggerLub(intensity, bpm) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const amp = clamp(intensity * (0.65 + 0.35 * this._pulseStrength), 0.12, 1.0);
    const rateScale = clamp(bpm / 72.0, 0.7, 1.5);
    const dur = clamp(0.24 / Math.sqrt(rateScale), 0.14, 0.30);

    // Deep sub-bass cardiac muscle body ("lub")
    const oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.setValueAtTime(56.0, now);
    oscA.frequency.exponentialRampToValueAtTime(32.0, now + dur);

    const gA = ctx.createGain();
    gA.gain.setValueAtTime(0.0001, now);
    gA.gain.linearRampToValueAtTime(0.62 * amp, now + 0.018);
    gA.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    // Muffled valve thump harmonic
    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(98.0, now);
    oscB.frequency.exponentialRampToValueAtTime(46.0, now + 0.11);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(165.0, now);
    lp.Q.value = 1.1;

    const gB = ctx.createGain();
    gB.gain.setValueAtTime(0.0001, now);
    gB.gain.linearRampToValueAtTime(0.24 * amp, now + 0.009);
    gB.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

    oscA.connect(gA);
    gA.connect(this.masterGain);
    oscB.connect(lp);
    lp.connect(gB);
    gB.connect(this.masterGain);

    oscA.start(now);
    oscA.stop(now + dur + 0.02);
    oscB.start(now);
    oscB.stop(now + 0.15);
  }

  _triggerDub(intensity, bpm) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const amp = clamp(intensity * (0.58 + 0.32 * this._pulseStrength), 0.10, 0.92);
    const rateScale = clamp(bpm / 72.0, 0.7, 1.5);
    const dur = clamp(0.17 / Math.sqrt(rateScale), 0.10, 0.22);

    // Tighter higher aortic/pulmonic closure ("dub")
    const oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.setValueAtTime(72.0, now);
    oscA.frequency.exponentialRampToValueAtTime(42.0, now + dur);

    const gA = ctx.createGain();
    gA.gain.setValueAtTime(0.0001, now);
    gA.gain.linearRampToValueAtTime(0.46 * amp, now + 0.012);
    gA.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(132.0, now);
    oscB.frequency.exponentialRampToValueAtTime(64.0, now + 0.085);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(210.0, now);
    lp.Q.value = 1.2;

    const gB = ctx.createGain();
    gB.gain.setValueAtTime(0.0001, now);
    gB.gain.linearRampToValueAtTime(0.18 * amp, now + 0.007);
    gB.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

    oscA.connect(gA);
    gA.connect(this.masterGain);
    oscB.connect(lp);
    lp.connect(gB);
    gB.connect(this.masterGain);

    oscA.start(now);
    oscA.stop(now + dur + 0.02);
    oscB.start(now);
    oscB.stop(now + 0.11);
  }

  _triggerPropel(intensity) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const amp = clamp(intensity, 0.25, 1.0);

    // Crisp hydrodynamic sub-thump
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145.0, now);
    osc.frequency.exponentialRampToValueAtTime(48.0, now + 0.13);

    const gOsc = ctx.createGain();
    gOsc.gain.setValueAtTime(0.0001, now);
    gOsc.gain.linearRampToValueAtTime(0.36 * amp, now + 0.008);
    gOsc.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

    osc.connect(gOsc);
    gOsc.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.16);

    // Short filtered fluid burst push
    if (this._noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(520.0, now);
      bp.frequency.exponentialRampToValueAtTime(180.0, now + 0.11);
      bp.Q.value = 1.6;
      const gN = ctx.createGain();
      gN.gain.setValueAtTime(0.0001, now);
      gN.gain.linearRampToValueAtTime(0.24 * amp, now + 0.01);
      gN.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
      src.connect(bp);
      bp.connect(gN);
      gN.connect(this.masterGain);
      src.start(now);
      src.stop(now + 0.13);
    }
  }

  _triggerLaser(intensity) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const amp = clamp(intensity, 0.25, 1.0);

    // Tight high-tech descending chirp zap
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1760.0, now);
    osc.frequency.exponentialRampToValueAtTime(240.0, now + 0.095);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1600.0, now);
    bp.frequency.exponentialRampToValueAtTime(520.0, now + 0.095);
    bp.Q.value = 2.1;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.22 * amp, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.105);

    osc.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  _triggerKill(intensity, pitch) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const amp = clamp(intensity, 0.25, 1.0);
    const pScale = clamp(pitch || 1.0, 0.75, 1.75);

    // Bright crisp harmonic pop/chime
    const oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.setValueAtTime(580.0 * pScale, now);
    oscA.frequency.exponentialRampToValueAtTime(980.0 * pScale, now + 0.065);

    const gA = ctx.createGain();
    gA.gain.setValueAtTime(0.0001, now);
    gA.gain.linearRampToValueAtTime(0.24 * amp, now + 0.005);
    gA.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(1160.0 * pScale, now);
    oscB.frequency.exponentialRampToValueAtTime(1540.0 * pScale, now + 0.08);

    const gB = ctx.createGain();
    gB.gain.setValueAtTime(0.0001, now);
    gB.gain.linearRampToValueAtTime(0.11 * amp, now + 0.004);
    gB.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

    oscA.connect(gA);
    gA.connect(this.masterGain);
    oscB.connect(gB);
    gB.connect(this.masterGain);
    oscA.start(now);
    oscA.stop(now + 0.18);
    oscB.start(now);
    oscB.stop(now + 0.15);
  }

  _triggerHit(intensity) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const amp = clamp(intensity, 0.3, 1.0);

    // Muffled low crunch warning thud
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(128.0, now);
    osc.frequency.exponentialRampToValueAtTime(38.0, now + 0.19);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(280.0, now);
    lp.frequency.exponentialRampToValueAtTime(95.0, now + 0.19);
    lp.Q.value = 1.4;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.32 * amp, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.21);

    osc.connect(lp);
    lp.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.22);

    if (this._noiseBuf) {
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuf;
      const nLp = ctx.createBiquadFilter();
      nLp.type = 'lowpass';
      nLp.frequency.setValueAtTime(420.0, now);
      nLp.frequency.exponentialRampToValueAtTime(120.0, now + 0.14);
      const gN = ctx.createGain();
      gN.gain.setValueAtTime(0.0001, now);
      gN.gain.linearRampToValueAtTime(0.22 * amp, now + 0.006);
      gN.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);
      src.connect(nLp);
      nLp.connect(gN);
      gN.connect(this.masterGain);
      src.start(now);
      src.stop(now + 0.16);
    }
  }

  _triggerWin(intensity) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const amp = clamp(intensity, 0.35, 1.0);
    // Warm ascending triumphant major triad (C5, E5, G5, C6)
    const freqs = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < freqs.length; i++) {
      const t0 = now + i * 0.085;
      const osc = ctx.createOscillator();
      osc.type = i === 3 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freqs[i], t0);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.18 * amp, t0 + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.62);

      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.65);
    }
  }

  _triggerInject(intensity) {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this._noiseBuf) return;
    const now = ctx.currentTime;
    const amp = clamp(intensity, 0.2, 1.0);

    // Pressurized syringe hiss / whoosh
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2200.0, now);
    bp.frequency.exponentialRampToValueAtTime(640.0, now + 0.22);
    bp.Q.value = 1.8;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.20 * amp, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.26);
  }

  /**
   * @param {Float32Array} flatCues STRIDE = 8: [kind, intensity, pitch, bpm, phase, flux, 0, 0]
   * @param {boolean} paused
   */
  playCues(flatCues, paused) {
    if (paused || this.muted || !this.ctx || this.ctx.state !== 'running' || !flatCues) return;
    const count = Math.floor(flatCues.length / AUDIO_CUE_STRIDE);
    for (let i = 0; i < count; i++) {
      const base = i * AUDIO_CUE_STRIDE;
      const kind = Math.round(flatCues[base]);
      const intensity = flatCues[base + 1] || 0.7;
      const pitch = flatCues[base + 2] || 1.0;
      const bpm = flatCues[base + 3] || 72;

      if (kind === CUE_S1_LUB) {
        this._triggerLub(intensity, bpm);
      } else if (kind === CUE_S2_DUB) {
        this._triggerDub(intensity, bpm);
      } else if (kind === CUE_PROPEL) {
        this._triggerPropel(intensity);
      } else if (kind === CUE_LASER) {
        this._triggerLaser(intensity);
      } else if (kind === CUE_KILL) {
        this._triggerKill(intensity, pitch);
      } else if (kind === CUE_HIT) {
        this._triggerHit(intensity);
      } else if (kind === CUE_WIN) {
        this._triggerWin(intensity);
      } else if (kind === CUE_INJECT) {
        this._triggerInject(intensity);
      }
    }
  }

  /**
   * Update continuous systolic blood-flow whoosh from telemetry.
   * @param {Float32Array} tel 16-float telemetry array
   * @param {boolean} paused
   */
  updateContinuous(tel, paused) {
    if (!this.ctx || !this.flowGain || !this.flowFilter || !tel) return;
    const now = this.ctx.currentTime;
    const sysWave = clamp(tel[4] || 0, 0, 1.5);
    const avgSpeed = clamp(tel[10] || 0, 0, 3.0);
    const pulseStr = clamp(tel[14] ?? 1.0, 0.2, 2.2);
    this._pulseStrength = pulseStr;

    if (paused || this.muted || this.ctx.state !== 'running') {
      this.flowGain.gain.setTargetAtTime(0.0, now, 0.08);
      return;
    }

    const baseGain = 0.025 + avgSpeed * 0.018;
    const swellGain = sysWave * 0.068 * clamp(pulseStr, 0.5, 1.6);
    const targetCutoff = 115 + avgSpeed * 65 + sysWave * 210;

    this.flowGain.gain.setTargetAtTime(clamp(baseGain + swellGain, 0.0, 0.19), now, 0.055);
    this.flowFilter.frequency.setTargetAtTime(clamp(targetCutoff, 85, 560), now, 0.055);
  }

  dispose() {
    this._disposed = true;
    try {
      if (this.flowSource) this.flowSource.stop();
    } catch {}
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
    this.limiter = null;
    this.flowGain = null;
    this.flowFilter = null;
    this.flowSource = null;
    this._noiseBuf = null;
    this.unlocked = false;
  }
}
